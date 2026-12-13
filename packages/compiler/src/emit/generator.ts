import Optimizer from './optimize.ts';
import type Compiler from '../compiler.ts';
import type TypeChecker from '../type-checker.ts';
import { structType, type StructType } from '../check/values.ts';
import {
  NodeType,
  type Adapter,
  type Binding,
  type Bindings,
  type ConditionalExpression,
  type Expression,
  type ObjectBinding,
  type ScratchInput,
  type Statement,
  type VarDeclaration,
  type VariableBinding
} from '../types.ts';
import ListOperations from '../blocks/categories/lists.ts';
import Blocks from './blocks.ts';
import Calls from './calls.ts';
import Flow from './flow.ts';
import Operators from './operators.ts';
import Procedures from './procedures.ts';
import type Scope from './scope.ts';

export default class Generator extends Blocks {
  readonly types: TypeChecker;
  readonly testing: boolean;
  readonly lists = new ListOperations(this);
  readonly procedures = new Procedures(this);
  private calls = new Calls(this);
  private flow = new Flow(this);
  private operators = new Operators(this);

  constructor (
    project: Compiler,
    types: TypeChecker,
    adapter: Adapter,
    testing: boolean,
    id: () => string
  ) {
    super(project.root, project.stage, project.consoleList, adapter, id);
    this.types = types;
    this.testing = testing;
  }

  resolveBinding (node: Expression, scope: Scope): Binding | undefined {
    if (node.type === NodeType.FunctionExpression) {
      return this.procedures.bind(node, scope);
    }

    if (node.type === NodeType.Identifier) {
      return scope.resolve(node.name);
    }

    if (node.type !== NodeType.MemberExpression) {
      return;
    }

    const object = this.resolveBinding(node.object, scope);

    if (object?.kind !== 'object') {
      return;
    }

    if (!Object.hasOwn(object.members, node.property)) {
      throw new Error(`"${node.property}" is not a member of this object.`);
    }

    return object.members[node.property];
  }

  struct (
    type: StructType,
    fields: VariableBinding[],
    constant: boolean
  ): ObjectBinding {
    const members: Bindings = Object.create(null);

    for (const [name, property] of Object.entries(type.properties)) {
      const { offset, width } = property;
      const nested = structType(property.type);
      members[name] = nested
        ? this.struct(nested, fields.slice(offset, offset + width), constant)
        : fields[offset];
    }

    return {
      kind: 'object',
      members,
      struct: {
        type,
        fields,
        constant
      }
    };
  }

  values (node: Expression, scope: Scope): ScratchInput[] {
    const type = this.types.facts(node).struct;

    if (!type) {
      return [this.value(node, scope)];
    }

    switch (node.type) {
      case NodeType.StructLiteral: {
        const result: ScratchInput[] = [];

        for (const { name, value } of node.properties) {
          const next = scope.createChild();
          const fields = this.values(value, next);

          if (next.firstBlock) {
            result.forEach((input, i) => {
              result[i] = this.capture(input, scope);
            });
            this.extend(scope, next);
          }

          const { offset } = type.properties[name];
          fields.forEach((input, i) => {
            result[offset + i] = input;
          });
        }

        return result;
      }

      case NodeType.ConditionalExpression:
        return this.conditional(node, scope, true);
      case NodeType.CallExpression:
        return this.calls.emit(node, scope, true);
      default: {
        const binding = this.resolveBinding(node, scope);

        if (binding?.kind === 'object' && binding.struct) {
          return binding.struct.fields.map(field => this.read(field));
        }

        if (node.type === NodeType.MemberExpression) {
          return this.member(node, scope);
        }

        throw new Error('Expected a struct value.');
      }
    }
  }

  private member (
    node: Extract<Expression, { type: 'MemberExpression' }>,
    scope: Scope
  ) {
    const type = this.types.facts(node.object).struct;
    const { offset, width } = type.properties[node.property];

    return this.values(node.object, scope).slice(offset, offset + width);
  }

  literalNumber (input: ScratchInput) {
    if (
      input?.[0] === 1 &&
      Array.isArray(input[1]) &&
      [4, 5].includes(Number(input[1][0]))
    ) {
      return Number(input[1][1]);
    }

    return NaN;
  }

  value (node: Expression, scope: Scope, asValue = true): ScratchInput {
    node = this.types.facts(node).enumMember ?? node;

    if (asValue && this.types.facts(node).struct) {
      throw new Error('Expected a scalar value.');
    }

    switch (node.type) {
      case NodeType.NumberLiteral:
        return [1, [5, String(node.value)]];
      case NodeType.StringLiteral:
        return [1, [10, node.value]];
      case NodeType.BooleanLiteral:
        return this.booleanLiteral(node.value);
      case NodeType.UnaryExpression: {
        const value = this.value(node.value, scope);

        if (node.operator === '!') {
          return this.not(this.boolean(value));
        }

        if (node.value.type === NodeType.NumberLiteral) {
          return this.number(-node.value.value);
        }

        return this.reporter('operator_subtract', {
          NUM1: this.number(0),
          NUM2: value
        });
      }

      case NodeType.BinaryExpression:
        return this.operators.binary(node.operator, node.left, node.right, scope);
      case NodeType.ConditionalExpression:
        return this.conditional(node, scope, asValue)[0];
      case NodeType.CallExpression:
        return this.calls.emit(node, scope, asValue)[0];
      case NodeType.IndexExpression:
        return this.listTarget(node, scope).read();
      case NodeType.UpdateExpression:
        return this.update(node.argument, node.operator, scope, asValue);
      case NodeType.ArrayExpression:
        throw new Error('Use the list keyword to declare a list.');
      case NodeType.StructLiteral:
        throw new Error('A struct literal requires a struct type.');
      default: {
        const binding = this.resolveBinding(node, scope);

        if (binding?.kind === 'variable') {
          return this.read(binding);
        }

        if (node.type === NodeType.MemberExpression) {
          if (this.types.facts(node.object).struct) {
            return this.member(node, scope)[0];
          }

          if (node.property === 'length' || node.property === 'contents') {
            return this.listTarget(node, scope).read();
          }
        }

        throw new Error('Expected a variable.');
      }
    }
  }

  private conditional (
    node: ConditionalExpression,
    scope: Scope,
    asValue: boolean
  ): ScratchInput[] {
    const truth = this.types.literalTruth(node.test);

    if (truth !== undefined) {
      const selected = truth ? node.consequent : node.alternate;

      return asValue
        ? this.values(selected, scope)
        : [this.value(selected, scope, false)];
    }

    const test = this.boolean(this.value(node.test, scope));
    const width = this.types.facts(node).struct?.fields.length ?? 1;
    const result = Array.from({
      length: asValue ? width : 0
    }, () => this.temporary(scope));

    const arm = (expression: Expression) => {
      const local = scope.createChild();

      if (asValue) {
        const fields = this.values(expression, local);
        result.forEach((variable, i) => this.write(variable, fields[i], local));
      } else {
        this.statement(
          {
            type: NodeType.ExpressionStatement,
            expression
          },
          local
        );
      }

      return local;
    };
    this.branch(scope, test, arm(node.consequent), arm(node.alternate));

    return asValue ? result.map(variable => this.read(variable)) : [scope.lastBlock];
  }

  private listTarget (
    node: Extract<Expression, { type: 'IndexExpression' | 'MemberExpression' }>,
    scope: Scope,
    writing = false
  ) {
    const list = this.lists.resolve(node.object, scope);

    if (!list) {
      throw new Error('Expected a list.');
    }

    if (
      writing &&
      node.type === NodeType.MemberExpression &&
      node.property !== 'length'
    ) {
      throw new Error('Only the length property of a list can be assigned.');
    }

    const index =
      node.type === NodeType.IndexExpression ? this.value(node.index, scope) : null;
    const target = this.lists.target(list, index, scope, writing);

    if (node.type === NodeType.MemberExpression && node.property === 'contents') {
      target.read = () => this.lists.contents(list);
    }

    return target;
  }

  private update (
    node: Expression,
    operator: string,
    scope: Scope,
    asValue: boolean
  ) {
    const binding = this.resolveBinding(node, scope);
    const delta = this.number(operator === '++' ? 1 : -1);

    if (binding?.kind === 'variable') {
      let old: ScratchInput;

      if (asValue) {
        const numeric = this.reporter('operator_add', {
          NUM1: this.read(binding),
          NUM2: this.number(0)
        });
        old = this.capture(numeric, scope);
      }

      this.change(binding, delta, scope);

      return old ?? scope.lastBlock;
    }

    if (
      node.type !== NodeType.IndexExpression &&
      node.type !== NodeType.MemberExpression
    ) {
      throw new Error('This variable cannot be incremented or decremented.');
    }

    const target = this.listTarget(node, scope, true);
    const old = asValue ? this.capture(target.read(), scope) : null;

    if (node.type === NodeType.MemberExpression) {
      target.changeLength(operator === '++');
    } else {
      target.write(
        this.reporter('operator_add', {
          NUM1: old ?? target.read(),
          NUM2: delta
        })
      );
    }

    return asValue ? old : scope.lastBlock;
  }

  private assign (node: Extract<Statement, { type: 'Assignment' }>, scope: Scope) {
    const { target, value, operator } = node;
    const binding = this.resolveBinding(target, scope);

    if (binding?.kind === 'object' && binding.struct) {
      if (binding.struct.constant || operator) {
        throw new Error('This struct cannot be reassigned.');
      }

      let values = this.values(value, scope);

      if (value.type === NodeType.StructLiteral) {
        values = values.map(input => this.capture(input, scope));
      }

      binding.struct.fields.forEach((field, i) =>
        this.write(field, values[i], scope)
      );
    } else if (binding?.kind === 'list') {
      if (binding.constant || operator) {
        throw new Error('This list cannot be reassigned.');
      }

      this.lists.assign(binding, value, scope);
    } else if (binding?.kind === 'variable') {
      if (
        operator === '+' &&
        binding.storage &&
        (scope.internal ||
          (this.operators.numeric(target) && this.operators.numeric(value)))
      ) {
        const next = scope.createChild();
        const amount = this.value(value, next);

        if (!next.firstBlock) {
          this.change(binding, amount, scope);

          return;
        }

        const old = this.capture(this.read(binding), scope);
        this.extend(scope, next);
        this.write(
          binding,
          this.reporter('operator_add', {
            NUM1: old,
            NUM2: amount
          }),
          scope
        );
      } else {
        const input = operator
          ? this.operators.binary(operator, target, value, scope)
          : this.value(value, scope);
        this.write(binding, input, scope);
      }
    } else if (
      target.type === NodeType.IndexExpression ||
      target.type === NodeType.MemberExpression
    ) {
      const item = this.listTarget(target, scope, true);
      item.write(
        operator
          ? this.operators.binary(operator, target, value, scope, item.read())
          : this.value(value, scope)
      );
    } else {
      throw new Error('This variable cannot be set.');
    }
  }

  private declaration (node: VarDeclaration, scope: Scope) {
    const { name, init, constant, list } = node;
    const type = this.types.facts(node).struct;

    if (list) {
      const binding = this.lists.create(name, constant);
      this.lists.assign(binding, init, scope, true);
      scope.define(name, binding);

      return;
    }

    if (type) {
      const values = this.values(init, scope);
      const fields = type.fields.map((field, i) => {
        const variable = this.variable(name + '.' + field, scope);
        this.write(variable, values[i], scope);
        variable.constant = constant;

        return variable;
      });
      scope.define(name, this.struct(type, fields, constant));

      return;
    }

    const alias = init && this.resolveBinding(init, scope);

    if (alias?.kind === 'function' || (alias?.kind === 'object' && !alias.struct)) {
      scope.define(name, alias);

      return;
    }

    const value: ScratchInput = init ? this.value(init, scope) : [1, [10, '']];
    const variable = this.variable(name, scope);
    this.write(variable, value, scope);
    variable.constant = constant;
    scope.define(name, variable);
  }

  statements (body: Statement[], scope: Scope) {
    this.flow.statements(body, scope);
  }

  statement (node: Statement, scope: Scope): void {
    switch (node.type) {
      case NodeType.Block: {
        const local = scope.createChild();
        this.statements(node.body, local);
        this.extend(scope, local);
        break;
      }

      case NodeType.ExpressionStatement: {
        const expression = node.expression;

        if (
          expression.type !== NodeType.CallExpression &&
          this.types.facts(expression).struct
        ) {
          this.values(expression, scope);
          break;
        }

        const result = this.value(expression, scope, false);

        if (Array.isArray(result)) {
          this.capture(result, scope);
        }

        break;
      }

      case NodeType.VarDeclaration:
        return this.declaration(node, scope);
      case NodeType.Assignment:
        return this.assign(node, scope);
      case NodeType.IfStatement: {
        const test = this.boolean(this.value(node.test, scope));
        const yes = scope.createChild();
        const no = scope.createChild();
        this.statements(node.consequent.body, yes);

        if (node.alternate) {
          this.statement(node.alternate, no);
        }

        this.branch(scope, test, yes, no);
        break;
      }

      case NodeType.ForStatement:
      case NodeType.WhileStatement:
      case NodeType.RepeatStatement:
        return this.flow.loop(node, scope);
      case NodeType.SwitchStatement:
        return this.flow.switch(node, scope);
      case NodeType.BreakStatement:
      case NodeType.ContinueStatement: {
        const stop = node.type === NodeType.BreakStatement;
        const state = stop ? scope.breakState : scope.loopState;

        if (!state) {
          throw new Error(
            stop
              ? '"break" can only be used inside a loop or switch.'
              : '"continue" can only be used inside a loop.'
          );
        }

        this.write(state, this.number(stop ? 2 : 1), scope);
        break;
      }

      case NodeType.FunctionDeclaration:
        this.procedures.bind(node, scope);
        break;

      case NodeType.ReturnStatement:
        this.procedures.returnValues(
          node.value ? this.values(node.value, scope) : [],
          scope
        );
        break;

      case NodeType.ThrowStatement:
        this.procedures.throwValue(this.value(node.value, scope), scope);
        break;

      case NodeType.TryStatement:
        this.procedures.attempt(node, scope);
        break;

      case NodeType.ImportStatement:
      case NodeType.ExportStatement:
        throw new Error('Imports and exports are only allowed at module scope.');
    }
  }

  finish () {
    this.procedures.preserveLocals();
    new Optimizer(this.root).run();
  }
}
