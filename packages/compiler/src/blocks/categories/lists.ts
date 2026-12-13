import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import ASTBuilder from '../../ast.ts';
import Tokenizer from '../../tokenizer.ts';
import { globals } from '../index.ts';
import { internals, listMethods } from './list-bindings.ts';
import data from './data.ts';
import {
  NodeType,
  type Expression,
  type FunctionBinding,
  type FunctionDeclaration,
  type ListBinding,
  type ScratchInput
} from '../../types.ts';
import type Generator from '../../emit/generator.ts';
import Scope from '../../emit/scope.ts';

const LIST_LIMIT = 200000;
const zero: ScratchInput = [1, [4, 0]];
const end: ScratchInput = [1, [4, LIST_LIMIT]];
const defaults: Record<string, ScratchInput[]> = {
  fill: [zero, end],
  lastIndexOf: [end],
  join: [[1, [10, ',']]]
};
const createsList = ['slice', 'copy', 'concat', 'splice', 'remove', 'map', 'filter'];
const returnsList = [...createsList, 'clear', 'fill', 'reverse', 'sort'];
export const listRuntimePath = fileURLToPath(
  new URL('../../internal/lists.claw', import.meta.url)
);
const listBlocks = data.internals.lists.members;

class ListOperations {
  private code: Generator;
  private helpers: Record<string, Scope>;

  readonly builtins = new Scope();
  private template: FunctionDeclaration;

  constructor (compiler: Generator) {
    this.code = compiler;
    this.helpers = {};
    this.builtins.internal = true;
    Object.assign(this.builtins.bindings, globals, internals);
  }

  private load () {
    if (this.template) {
      return;
    }

    const source = fs.readFileSync(listRuntimePath, 'utf8');
    const program = new ASTBuilder().build(new Tokenizer().tokenize(source));

    for (const node of program.body) {
      if (node.type !== NodeType.FunctionDeclaration) {
        continue;
      }

      if (node.name === 'listHelpers') {
        this.template = node;
      } else {
        this.code.procedures.bind(node, this.builtins);
      }
    }
  }

  private builtin (
    name: string | FunctionBinding,
    args: ScratchInput[],
    scope: Scope,
    asValue = true
  ) {
    this.load();

    const binding = typeof name === 'string' ? this.builtins.resolve(name) : name;

    if (binding.kind !== 'function') {
      throw new Error('Expected a list helper.');
    }

    return this.code.procedures.invoke(binding, args, scope, asValue)[0];
  }

  create (name: string, constant = false): ListBinding {
    const id = this.code.id();
    const field: ListBinding['field'] = [`${name}@${id}`, id];
    this.code.root.lists[id] = [field[0], []];

    return {
      kind: 'list',
      field,
      constant
    };
  }

  resolve (
    expression: Expression,
    scope: Scope,
    target?: ListBinding
  ): ListBinding | null {
    if (
      expression.type === NodeType.Identifier ||
      expression.type === NodeType.MemberExpression
    ) {
      const binding = this.code.resolveBinding(expression, scope);

      return binding?.kind === 'list' ? binding : null;
    }

    if (
      expression.type === NodeType.CallExpression &&
      expression.callee.type === NodeType.MemberExpression &&
      returnsList.includes(expression.callee.property)
    ) {
      const { object, property } = expression.callee;
      const source = this.resolve(object, scope);

      if (source) {
        const result = this.call(
          source,
          property,
          expression.arguments,
          scope,
          true,
          target
        );

        return result as ListBinding;
      }
    }

    return null;
  }

  private length (list: ListBinding) {
    return this.emitBlock(list, 'length');
  }

  contents (list: ListBinding) {
    return this.emitBlock(list, 'contents');
  }

  private integer (value: ScratchInput, scope: Scope) {
    const literal = this.code.literalNumber(value);

    if (Number.isInteger(literal) && Math.abs(literal) <= LIST_LIMIT) {
      return value;
    }

    const block = this.code.root.blocks[String(value[1])];

    if (block?.opcode === 'data_lengthoflist') {
      return value;
    }

    return this.builtin('integer', [value], scope);
  }

  target (
    list: ListBinding,
    input: ScratchInput | null,
    scope: Scope,
    writing: boolean
  ) {
    // An assignment can read and write the same index. Check it just once.
    let index = input && this.integer(input, scope);

    if (writing && index) {
      index = this.code.capture(index, scope);
    }

    return {
      read: () =>
        index
          ? this.emitBlock(list, 'item', [this.offset(index, 1)])
          : this.length(list),
      write: (value: ScratchInput) => {
        if (index) {
          this.callHelper('listSet', list, scope, [index, value], false);
        } else {
          this.callHelper(
            'listResize',
            list,
            scope,
            [this.integer(value, scope)],
            false
          );
        }
      },
      changeLength: (grow: boolean) => {
        if (grow) {
          this.add(list, [[1, [10, '']]], scope);
        } else {
          const empty = this.code.equals(this.length(list), zero);
          this.failIf(empty, 'List length cannot be negative.', scope);
          this.emitBlock(list, 'delete', [[1, [10, 'last']]], scope);
        }
      }
    };
  }

  assign (
    target: ListBinding,
    expression: Expression | null,
    scope: Scope,
    initializing = false
  ) {
    if (!expression || expression.type === NodeType.ArrayExpression) {
      const elements =
        expression?.type === NodeType.ArrayExpression ? expression.elements : [];

      if (elements.length > LIST_LIMIT) {
        throw new Error('List length exceeds the Scratch limit.');
      }

      const values = this.parseItems(elements, scope, !initializing);
      this.emitBlock(target, 'clear', [], scope);

      for (const value of values) {
        this.emitBlock(target, 'add', [value], scope);
      }

      return;
    }

    const source = this.resolve(
      expression,
      scope,
      initializing ? target : undefined
    );

    if (!source) {
      throw new Error('A list needs an array literal or another list.');
    }

    if (source !== target) {
      this.copy(source, target, scope);
    }
  }

  call (
    list: ListBinding,
    name: string,
    expressions: Expression[],
    scope: Scope,
    asValue: boolean,
    target?: ListBinding
  ): ScratchInput | ListBinding {
    if (!Object.hasOwn(listMethods, name)) {
      throw new Error(`Unknown list method "${name}".`);
    }

    const [minimum, maximum] = listMethods[name];

    if (expressions.length < minimum || expressions.length > maximum) {
      throw new Error(`Invalid number of arguments for list.${name}.`);
    }

    const compiler = this.code;
    const result =
      asValue && createsList.includes(name) ? target || this.create('$list') : null;

    if (name === 'map' || name === 'filter' || name === 'forEach') {
      if (name === 'forEach' && asValue) {
        throw new Error('This function does not return a value.');
      }

      this.transform(list, name, expressions[0], result, scope);

      return result || scope.lastBlock;
    }

    if (name === 'concat') {
      const values: (ListBinding | ScratchInput)[] = [];

      for (const expression of expressions) {
        if (expression.type === NodeType.ArrayExpression) {
          for (const value of this.parseItems(expression.elements, scope, true)) {
            values.push(value);
          }

          continue;
        }

        const source = this.resolve(expression, scope);
        values.push(source ?? this.parseItems([expression], scope, true)[0]);
      }

      if (result) {
        this.copy(list, result, scope);

        for (const value of values) {
          if (typeof value === 'object' && 'field' in value) {
            this.callHelper('listAppend', value, scope, [zero, end], false, result);
          } else {
            this.add(result, [value], scope);
          }
        }
      }

      return result || scope.lastBlock;
    }

    const mutates = ['push', 'unshift', 'insert', 'splice', 'remove'].includes(name);
    const inputs = this.parseItems(
      expressions,
      scope,
      mutates && expressions.length > 1
    );
    const [first, second] = inputs;

    switch (name) {
      case 'at': {
        const offset = compiler.literalNumber(first);

        if (offset === -1) {
          return this.emitBlock(list, 'item', [[1, [10, 'last']]]);
        }

        if (Number.isInteger(offset) && offset < 0 && offset >= -LIST_LIMIT) {
          return this.emitBlock(list, 'item', [
            this.offset(this.length(list), offset + 1)
          ]);
        }

        if (offset >= 0) {
          return this.target(list, first, scope, false).read();
        }

        return this.callHelper('listAt', list, scope, inputs, asValue);
      }

      case 'push':
        this.add(list, inputs, scope);

        return asValue ? this.length(list) : scope.lastBlock;

      case 'pop':
      case 'shift': {
        const index =
          name === 'pop' ? ([1, [10, 'last']] as ScratchInput) : compiler.number(1);
        const value = asValue
          ? compiler.capture(this.emitBlock(list, 'item', [index]), scope)
          : null;
        this.emitBlock(list, 'delete', [index], scope);

        return value || scope.lastBlock;
      }

      case 'clear':
        this.emitBlock(list, 'clear', [], scope);

        return asValue ? list : scope.lastBlock;

      case 'show':
      case 'hide':
        if (asValue) {
          throw new Error('This function does not return a value.');
        }

        return this.emitBlock(list, name, [], scope);

      case 'slice':
      case 'copy':
        if (result) {
          this.copy(list, result, scope, first ? [first, second || end] : undefined);
        }

        return result || scope.lastBlock;

      case 'insert':
      case 'unshift':
      case 'splice':
      case 'remove': {
        const position =
          name === 'unshift' || compiler.literalNumber(first) === 0
            ? zero
            : this.builtin('bound', [first, this.length(list)], scope);
        const removes = name === 'splice' || name === 'remove';
        const firstItem = removes ? 2 : 1;
        const values = name === 'unshift' ? inputs : inputs.slice(firstItem);

        if (removes) {
          const count =
            second || compiler.number(name === 'remove' ? 1 : LIST_LIMIT);
          this.remove(list, position, count, scope, result);
        }

        this.add(list, values, scope, position);

        return result || (asValue && !removes ? this.length(list) : scope.lastBlock);
      }

      case 'indexOf':
      case 'includes': {
        const fromStart = !second || compiler.literalNumber(second) === 0;

        if (fromStart && name === 'includes') {
          return this.emitBlock(list, 'contains', [first]);
        }

        const index = !fromStart
          ? this.callHelper('listIndexOf', list, scope, inputs, asValue)
          : this.offset(this.emitBlock(list, 'indexOf', [first]), -1);

        if (name === 'includes' && asValue) {
          return compiler.reporter('operator_gt', {
            OPERAND1: index,
            OPERAND2: compiler.number(-1)
          });
        }

        return index;
      }

      default: {
        const helperName = `list${name[0].toUpperCase()}${name.slice(1)}`;
        const returnsSource = returnsList.includes(name);
        inputs.push(...(defaults[name] || []).slice(inputs.length - minimum));

        const value = this.callHelper(
          helperName,
          list,
          scope,
          inputs,
          asValue && !returnsSource
        );

        return asValue && returnsSource ? list : value;
      }
    }
  }

  private remove (
    list: ListBinding,
    start: ScratchInput,
    count: ScratchInput,
    scope: Scope,
    result?: ListBinding
  ) {
    if (result) {
      this.emitBlock(result, 'clear', [], scope);
    }

    if (this.code.literalNumber(count) === 1) {
      const position = this.offset(start, 1);

      if (result) {
        const take = scope.createChild();
        this.emitBlock(
          result,
          'add',
          [this.emitBlock(list, 'item', [position])],
          take
        );

        const exists = this.code.reporter('operator_lt', {
          OPERAND1: start,
          OPERAND2: this.length(list)
        });
        this.code.branch(scope, exists, take);
      }

      this.emitBlock(list, 'delete', [position], scope);

      return;
    }

    const size = this.integer(count, scope);
    const removed = this.callHelper('listDeleteCount', list, scope, [start, size]);

    if (result) {
      this.callHelper('listTake', list, scope, [start, removed], false, result);
    }

    this.callHelper('listDelete', list, scope, [start, removed], false);
  }

  private emitBlock (
    list: ListBinding,
    method: keyof typeof listBlocks,
    inputs: ScratchInput[] = [],
    scope?: Scope
  ) {
    const compiler = this.code;
    const definition: FunctionBinding = listBlocks[method];
    const block = definition.create(
      {
        inputs: [null, ...inputs],
        fields: [list.field],
        bodies: []
      },
      compiler
    );

    return scope
      ? compiler.append(scope, block)
      : compiler.reporter(block.opcode, block.inputs, block.fields);
  }

  private offset (value: ScratchInput, offset: number) {
    const literal = this.code.literalNumber(value);

    if (Number.isFinite(literal)) {
      return this.code.number(literal + offset);
    }

    return this.code.reporter('operator_add', {
      NUM1: value,
      NUM2: this.code.number(offset)
    });
  }

  private parseItems (expressions: Expression[], scope: Scope, capture = false) {
    const values: ScratchInput[] = [];
    const compiler = this.code;

    for (const expression of expressions) {
      if (expression.type === NodeType.ArrayExpression) {
        throw new Error('Scratch list items must be scalar values.');
      }

      const next = scope.createChild();
      const value = compiler.value(expression, next);

      if (next.firstBlock) {
        values.forEach((previous, i) => {
          values[i] = compiler.capture(previous, scope);
        });
        compiler.extend(scope, next);
      }

      values.push(capture ? compiler.capture(value, scope) : value);
    }

    return values;
  }

  private add (
    list: ListBinding,
    values: ScratchInput[],
    scope: Scope,
    start?: ScratchInput
  ) {
    if (!values.length) {
      return;
    }

    const compiler = this.code;
    const full = compiler.reporter('operator_gt', {
      OPERAND1: this.length(list),
      OPERAND2: compiler.number(LIST_LIMIT - values.length)
    });
    this.failIf(full, 'List length exceeds the Scratch limit.', scope);

    for (const [index, value] of values.entries()) {
      if (start) {
        this.emitBlock(
          list,
          'insert',
          [this.offset(start, index + 1), value],
          scope
        );
      } else {
        this.emitBlock(list, 'add', [value], scope);
      }
    }
  }

  private failIf (condition: ScratchInput, message: string, scope: Scope) {
    const compiler = this.code;
    const failure = scope.createChild();
    this.builtin('fail', [[1, [10, message]]], failure, false);
    compiler.branch(scope, condition, failure);
  }

  private copy (
    source: ListBinding,
    target: ListBinding,
    scope: Scope,
    range?: ScratchInput[]
  ) {
    this.emitBlock(target, 'clear', [], scope);

    if (range) {
      this.callHelper('listAppend', source, scope, range, false, target);
    } else {
      this.callHelper(
        'listTake',
        source,
        scope,
        [zero, this.length(source)],
        false,
        target
      );
    }
  }

  private callHelper (
    name: string,
    source: ListBinding,
    scope: Scope,
    args: ScratchInput[],
    asValue = true,
    target?: ListBinding
  ) {
    const compiler = this.code;
    const sort = name === 'listSort';
    // Scratch list fields are fixed when a procedure is compiled.
    const key = `$${source.field[1]}:${sort ? 'sort' : target?.field[1] || ''}`;
    let helperScope = this.helpers[key];

    if (!helperScope) {
      helperScope = this.builtins.createChild();
      helperScope.define('source', source);

      if (sort) {
        target = this.create('$sort');
      }

      if (target) {
        helperScope.define('target', target);
      }

      this.load();

      for (const node of this.template.body.body) {
        if (node.type === NodeType.FunctionDeclaration) {
          compiler.procedures.bind(node, helperScope);
        }
      }

      this.helpers[key] = helperScope;
    }

    return this.builtin(
      helperScope.resolve(name) as FunctionBinding,
      args,
      scope,
      asValue
    );
  }

  private transform (
    source: ListBinding,
    method: string,
    expression: Expression,
    target: ListBinding | null,
    scope: Scope
  ) {
    const compiler = this.code;
    let callback = compiler.resolveBinding(expression, scope);

    if (
      callback?.kind !== 'function' ||
      callback.args.length > 3 ||
      callback.args.some(argument => typeof argument !== 'number') ||
      (callback.args.length === 3 && !callback.procedure)
    ) {
      throw new Error(
        `${method} needs a function with up to three value parameters.`
      );
    }

    if (callback.args.length === 3) {
      const { node, scope: parent } = callback.procedure;
      callback = compiler.procedures.bind(node, parent, source);
    }

    this.load();

    const helper = this.builtins.createChild();
    helper.parameters = callback.procedure?.scope.parameters ?? [];
    helper.define('callback', {
      ...callback,
      ignoreExtraArguments: true
    });
    helper.define('source', source);

    if (target) {
      helper.define('target', target);
      this.emitBlock(target, 'clear', [], scope);
    }

    const name = !target ? 'listEach' : method === 'map' ? 'listMap' : 'listFilter';
    const node = this.template.body.body.find(
      (node): node is FunctionDeclaration =>
        node.type === NodeType.FunctionDeclaration && node.name === name
    );
    this.builtin(compiler.procedures.bind(node, helper), [], scope, false);
  }
}

export default ListOperations;
