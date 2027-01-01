import Optimizer from './optimize.ts';
import type Compiler from '../compiler.ts';
import type TypeChecker from '../type-checker.ts';
import {
  READ_ONLY_TEXT,
  plainValueError,
  structType,
  type StructType
} from '../check/values.ts';
import {
  NodeType,
  isList,
  type Adapter,
  type Binding,
  type Bindings,
  type ConditionalExpression,
  type Expression,
  type FunctionBinding,
  type ListBinding,
  type Literal,
  type ObjectBinding,
  type ScratchInput,
  type Sprite,
  type Statement,
  type VarDeclaration,
  type VariableBinding
} from '../types.ts';
import ListOperations from '../blocks/categories/lists.ts';
import { CONST_LIST } from '../blocks/categories/list-bindings.ts';
import Blocks from './blocks.ts';
import Calls from './calls.ts';
import Debug from './debug.ts';
import Flow from './flow.ts';
import MathHelpers from './math.ts';
import Moves from './moves.ts';
import Operators from './operators.ts';
import Procedures from './procedures.ts';
import type Scope from './scope.ts';
import Strings from './strings.ts';

export default class Generator extends Blocks {
  readonly types: TypeChecker;
  readonly testing: boolean;
  readonly debug: Debug;
  readonly lists = new ListOperations(this);
  readonly procedures = new Procedures(this);
  readonly calls = new Calls(this);
  readonly flow = new Flow(this);
  readonly math = new MathHelpers(this);
  readonly moves = new Moves(this);
  readonly operators = new Operators(this);
  readonly strings = new Strings(this);
  // while and waitUntil loops, which can go on for as long as they like
  readonly openLoops: string[] = [];
  // variable names that could mean something else for every sprite
  contested: string[] = [];
  // every cloud variable in the project so far, keyed by name
  private readonly cloud: Record<string, VariableBinding>;
  // blocks that hold the script until shared modules are ready
  readonly gates: string[] = [];

  constructor (
    project: Compiler,
    types: TypeChecker,
    adapter: Adapter,
    testing: boolean,
    debug: boolean,
    id: () => string
  ) {
    super(project.root, project.stage, project.consoleList, adapter, id);
    this.cloud = project.cloud;
    this.types = types;
    this.testing = testing;
    this.debug = new Debug(this, debug);
  }

  /**
   * finds a name or object member, or binds an inline function.
   * @param node - name, member access, or function expression.
   * @param scope - scope to resolve the expression in.
   * @param [calls=false] - whether an indexed list may come from a call that emits blocks.
   * @returns the matching binding, or undefined.
   * @throws {Error} when an object does not have the requested member.
   */
  resolveBinding (
    node: Expression,
    scope: Scope,
    calls = false
  ): Binding | undefined {
    if (node.type === NodeType.FunctionExpression) {
      return this.procedures.bind(node, scope);
    }

    if (node.type === NodeType.Identifier) {
      return scope.resolve(node.name);
    }

    if (node.type === NodeType.IndexExpression) {
      return this.lists.item(node, scope, false, calls);
    }

    if (node.type !== NodeType.MemberExpression) {
      return;
    }

    const object = this.resolveBinding(node.object, scope, calls);

    if (object?.kind !== 'object') {
      return;
    }

    if (!Object.hasOwn(object.members, node.property)) {
      throw new Error(`"${node.property}" is not a member of this object.`);
    }

    return object.members[node.property];
  }

  /**
   * adds what a name turned out to be to an error about using it.
   * @param message - what went wrong.
   * @param node - expression that did not fit.
   * @param scope - scope the expression was resolved in.
   * @returns the error to throw.
   */
  misuse (message: string, node: Expression, scope: Scope) {
    if (node.type !== NodeType.Identifier) {
      return new Error(message);
    }

    const kind = scope.resolve(node.name)?.kind;
    const article = kind === 'object' ? 'an' : 'a';
    const reason = kind ? `is ${article} ${kind}` : 'is not defined here';

    return new Error(`${message} "${node.name}" ${reason}.`);
  }

  /**
   * builds nested member bindings over a struct's flat storage fields.
   * @param type - struct layout.
   * @param fields - bindings for the flattened storage slots.
   * @param constant - whether the whole struct is read-only.
   * @returns the struct binding with nested member access.
   */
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

  /**
   * emits a scalar or a struct's fields in order without repeating side effects.
   * @param node - scalar or struct expression.
   * @param scope - scope receiving evaluation blocks.
   * @returns one scalar input or the flattened struct inputs.
   */
  values (node: Expression, scope: Scope): ScratchInput[] {
    const type = this.types.facts(node).struct;

    if (!type) {
      return this.helperItem(node, scope) ?? [this.value(node, scope)];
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
        // an item of a list made on the spot, like ps.slice(1)[0]
        const binding =
          node.type === NodeType.IndexExpression
            ? this.lists.item(node, scope, true)
            : this.resolveBinding(node, scope);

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

  /**
   * reads a whole item inside the list helpers, which have no type facts to go on.
   * @param node - helper expression that may hold every field of a struct item.
   * @param scope - scope receiving evaluation blocks.
   * @returns the item's inputs, or undefined when the usual rules apply.
   */
  private helperItem (node: Expression, scope: Scope) {
    if (!scope.internal) {
      return;
    }

    if (node.type === NodeType.CallExpression) {
      return this.calls.emit(node, scope, true);
    }

    const binding =
      node.type === NodeType.Identifier ? scope.resolve(node.name) : undefined;

    if (binding?.kind === 'object' && binding.struct) {
      return binding.struct.fields.map(field => this.read(field));
    }
  }

  /**
   * selects a property's slots from a computed struct value.
   * @param node - property access on a struct expression.
   * @param scope - scope receiving object evaluation blocks.
   * @returns the inputs covering the selected property's slots.
   */
  private member (
    node: Extract<Expression, { type: 'MemberExpression' }>,
    scope: Scope
  ) {
    const type = this.types.facts(node.object).struct;
    const { offset, width } = type.properties[node.property];

    return this.values(node.object, scope).slice(offset, offset + width);
  }

  /**
   * reads a numeric literal input, returning nan for computed inputs.
   * @param input - scratch input to inspect.
   * @returns its numeric literal value, or nan for other inputs.
   */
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

  /**
   * finds the function an expression names or writes out, without emitting anything.
   * @param node - expression that might be a function.
   * @param scope - scope used to look up names.
   * @returns the function binding, or undefined.
   */
  callback (node: Expression, scope: Scope): FunctionBinding | undefined {
    if (
      node.type !== NodeType.Identifier &&
      node.type !== NodeType.MemberExpression &&
      node.type !== NodeType.FunctionExpression
    ) {
      return;
    }

    const binding = this.resolveBinding(node, scope);

    return binding?.kind === 'function' ? binding : undefined;
  }

  /**
   * emits an expression that might be a list, like a function argument.
   * @param node - list or scalar expression.
   * @param scope - scope receiving evaluation blocks.
   * @returns the list binding, or the scalar value input.
   */
  operand (node: Expression, scope: Scope): ListBinding | ScratchInput {
    if (node.type === NodeType.CallExpression) {
      const result = this.calls.result(node, scope);

      return isList(result) ? result : result[0];
    }

    return this.lists.resolve(node, scope) ?? this.value(node, scope);
  }

  /**
   * lends out a spare list, which goes back in the pool when the statement ends.
   * @param scope - scope owning the temporary pool.
   * @param [type] - struct held by each item, if any.
   * @returns the next spare list.
   */
  spare (scope: Scope, type?: StructType) {
    const pool = scope.temporaries;
    const index = pool.next++;

    // a spare for the wrong kind of item is no use, so swap it out
    if (!pool.lists[index] || pool.lists[index].struct?.type !== type) {
      pool.lists[index] = this.lists.create('$list', false, type, scope);
    }

    return pool.lists[index];
  }

  /**
   * turns a list into text when it shows up where a plain value goes.
   * @param list - list being used as a value.
   * @param scope - scope receiving the join helper call.
   * @param node - expression the list came from.
   * @returns the joined text input.
   * @throws {Error} when the list holds structs.
   */
  listValue (list: ListBinding, scope: Scope, node: Expression) {
    if (list.struct) {
      this.refuseStruct(node, list.struct.type, scope, true);
    }

    // same as list.join(), just like javascript does it
    return (this.lists.call(list, 'join', [], scope, true) as ScratchInput[])[0];
  }

  /**
   * fails on a struct used as a plain value, just like the type checker describes it.
   * @param node - expression holding the struct or the list of structs.
   * @param type - struct being used.
   * @param scope - scope the expression is emitted in.
   * @param [list=false] - whether it is a list of that struct.
   * @returns {never}
   * @throws {Error} always.
   */
  private refuseStruct (
    node: Expression,
    type: StructType,
    scope: Scope,
    list = false
  ): never {
    const misuse = this.types.facts(node).misuse ?? {
      node,
      message: plainValueError(type, list)
    };

    return this.debug.at(misuse.node, scope, () => {
      throw new Error(misuse.message);
    });
  }

  /**
   * emits a scalar expression and appends any blocks needed to evaluate it.
   * @param node - scalar expression to emit.
   * @param scope - scope receiving evaluation blocks.
   * @param [asValue=true] - whether a scalar result is required.
   * @returns the value input, or a command block id when the result is unused.
   * @throws {Error} when the expression cannot be used as a scalar value.
   */
  value (node: Expression, scope: Scope, asValue = true): ScratchInput {
    node = this.types.facts(node).enumMember ?? node;

    const { struct } = this.types.facts(node);

    if (asValue && struct) {
      this.refuseStruct(node, struct, scope);
    }

    switch (node.type) {
      case NodeType.NumberLiteral:
        // negatives skip the positive number slot, but infinity has to stay text
        if (node.value < 0 && Number.isFinite(node.value)) {
          return this.number(node.value);
        }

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
        return this.operators.binary(node, node.left, node.right, scope);
      case NodeType.TemplateLiteral:
        return this.operators.template(node, scope);
      case NodeType.ConditionalExpression:
        return this.conditional(node, scope, asValue)[0];
      case NodeType.CallExpression:
        return this.calls.emit(node, scope, asValue)[0];
      case NodeType.IndexExpression:
        return this.access(node, scope);
      case NodeType.UpdateExpression:
        return this.update(node.argument, node.operator, scope, asValue);
      case NodeType.ArrayExpression:
        // as text it's just the items with commas between, so no list needed
        return this.operators.template(
          {
            type: NodeType.TemplateLiteral,
            quasis: ['', ...node.elements.slice(1).map(() => ','), ''],
            expressions: node.elements
          },
          scope
        );
      case NodeType.StructLiteral:
        throw new Error('A struct literal requires a struct type.');
      default: {
        const binding = this.resolveBinding(node, scope);

        if (binding?.kind === 'variable') {
          return this.read(binding);
        }

        if (binding?.kind === 'list') {
          return this.listValue(binding, scope, node);
        }

        if (node.type === NodeType.MemberExpression) {
          if (this.types.facts(node.object).struct) {
            return this.member(node, scope)[0];
          }

          if (node.property === 'length' || node.property === 'contents') {
            return this.access(node, scope);
          }
        }

        throw this.misuse('Expected a variable.', node, scope);
      }
    }
  }

  /**
   * selects a known branch or stores the chosen branch's results in temporaries.
   * @param node - conditional expression.
   * @param scope - scope receiving the branch and any result storage.
   * @param asValue - whether to collect the branch's result.
   * @returns result inputs, or the last command block id in an array.
   */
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

    if (this.callback(node.consequent, scope) || this.callback(node.alternate, scope)) {
      throw new Error('Use an if statement to choose between functions.');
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

  /**
   * reads a list item, length, or contents, or a letter or length of a string.
   * @param node - index or property access.
   * @param scope - scope receiving access blocks.
   * @returns the value input.
   */
  private access (
    node: Extract<Expression, { type: 'IndexExpression' | 'MemberExpression' }>,
    scope: Scope
  ) {
    if (node.type === NodeType.IndexExpression) {
      const item = this.lists.item(node, scope, true);

      if (item?.kind === 'object') {
        this.refuseStruct(node, item.struct.type, scope);
      }

      return item ? this.read(item) : this.strings.read(node, scope);
    }

    const list = this.lists.resolve(node.object, scope);

    return list
      ? this.listSize(node, scope, false, list).read()
      : this.strings.read(node, scope);
  }

  /**
   * builds access to a list's length or contents for reading or writing.
   * @param node - list property access.
   * @param scope - scope receiving access blocks.
   * @param [writing=false] - whether this access will be assigned to.
   * @param [list] - list the object already resolved to.
   * @returns helpers for reading and updating the property.
   * @throws {Error} when the object is not a list or the property cannot be assigned.
   */
  private listSize (
    node: Extract<Expression, { type: 'MemberExpression' }>,
    scope: Scope,
    writing = false,
    list = this.lists.resolve(node.object, scope)
  ) {
    if (!list) {
      throw new Error(
        this.types.facts(node).text ? READ_ONLY_TEXT : 'Expected a list.'
      );
    }

    if (writing && node.property !== 'length') {
      throw new Error('Only the length property of a list can be assigned.');
    }

    if (writing && list.frozen) {
      throw new Error(CONST_LIST);
    }

    const target = this.lists.size(list, scope);

    if (node.property === 'contents') {
      if (list.struct) {
        throw new Error("Lists of structs don't have 'contents'.");
      }

      target.read = () => this.lists.contents(list);
    }

    return target;
  }

  /**
   * increments or decrements a target, saving the old value when it is used.
   * @param node - target of the update.
   * @param operator - increment or decrement operator.
   * @param scope - scope receiving the update blocks.
   * @param asValue - whether the old value is needed.
   * @returns the old value input, or the last command block id.
   * @throws {Error} when the target cannot be updated.
   */
  private update (
    node: Expression,
    operator: string,
    scope: Scope,
    asValue: boolean
  ) {
    const binding = this.resolveBinding(node, scope, true);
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

    if (node.type !== NodeType.MemberExpression) {
      throw this.misuse(
        'This variable cannot be incremented or decremented.',
        node,
        scope
      );
    }

    const target = this.listSize(node, scope, true);
    const old = asValue ? this.capture(target.read(), scope) : null;
    target.changeLength(operator === '++');

    return asValue ? old : scope.lastBlock;
  }

  /**
   * checks whether an input reads any of the given variables or lists.
   * @param input - input to inspect.
   * @param ids - ids of the variables or lists that are about to change.
   * @param resizing - whether the lists are about to change length too.
   * @returns whether the input depends on one of them.
   */
  private reads (input: ScratchInput, ids: string[], resizing: boolean): boolean {
    const id = input[1];

    if (Array.isArray(id)) {
      return id[0] === 12 && ids.includes(String(id[2]));
    }

    const block = this.root.blocks[String(id)];

    if (!block) {
      return false;
    }

    // swapping an item never changes how long its list is
    const source =
      block.opcode === 'data_lengthoflist' && !resizing
        ? undefined
        : block.fields.VARIABLE ?? block.fields.LIST;

    return (
      ids.includes(String(source?.[1])) ||
      Object.values(block.inputs).some(child => this.reads(child, ids, resizing))
    );
  }

  /**
   * saves the struct fields that would notice an earlier field being written first.
   * @param values - struct inputs, one per field.
   * @param ids - ids of the variables or lists each field gets written to.
   * @param scope - scope receiving any temporaries.
   * @param [resizing=false] - whether the fields get added to lists.
   * @returns inputs that are safe to write one at a time.
   */
  untangle (values: ScratchInput[], ids: string[], scope: Scope, resizing = false) {
    return values.map((input, i) =>
      this.reads(input, ids.slice(0, i), resizing) ? this.capture(input, scope) : input
    );
  }

  /**
   * writes a scalar, list, or struct assignment and handles compound operators.
   * @param node - assignment with its target, value, and optional operator.
   * @param scope - scope receiving the assignment blocks.
   * @returns {void}
   * @throws {Error} when the target cannot be assigned.
   */
  private assign (node: Extract<Statement, { type: 'Assignment' }>, scope: Scope) {
    const { target, value, operator } = node;
    const binding = this.resolveBinding(target, scope, true);

    if (binding?.kind === 'object' && binding.struct) {
      if (binding.struct.constant || operator) {
        throw new Error('This struct cannot be reassigned.');
      }

      const next = scope.createChild();
      let values = this.values(value, next);

      if (next.firstBlock) {
        binding.struct.fields[0].pin?.(scope);
        this.extend(scope, next);
      }

      const { fields } = binding.struct;

      // writing one field at a time must not change what the later fields read
      values =
        value.type === NodeType.StructLiteral
          ? values.map(input => this.capture(input, scope))
          : this.untangle(
              values,
              fields.map(field => field.storage?.[1] ?? field.list),
              scope
            );

      fields.forEach((field, i) =>
        this.write(field, values[i], scope)
      );
    } else if (binding?.kind === 'list') {
      if (binding.constant || operator) {
        throw new Error('This list cannot be reassigned.');
      }

      this.lists.assign(binding, value, scope);
    } else if (binding?.kind === 'variable') {
      if (value.type === NodeType.ArrayExpression && !operator) {
        throw new Error('Use the list keyword to declare a list.');
      }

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
        const next = scope.createChild();
        const input = operator
          ? this.operators.binary(node, target, value, next, this.read(binding))
          : this.value(value, next);

        if (next.firstBlock) {
          binding.pin?.(scope);
          this.extend(scope, next);
        }

        this.write(binding, input, scope);
      }
    } else if (target.type === NodeType.MemberExpression) {
      const size = this.listSize(target, scope, true);
      size.write(
        operator
          ? this.operators.binary(node, target, value, scope, size.read())
          : this.value(value, scope)
      );
    } else {
      throw this.misuse('This variable cannot be set.', target, scope);
    }
  }

  // sprites sharing a module all use the storage that the first one makes
  private allocate<T extends VariableBinding | ListBinding> (
    name: string,
    { shared }: Scope,
    create: (sprite: Sprite) => T
  ) {
    if (!shared) {
      return create(this.root);
    }

    shared[name] ??= create(this.stage);

    return {
      ...shared[name] as T
    };
  }

  /**
   * finds a cloud variable by name, adding it to the stage the first time.
   * nothing sets it when the project starts, since that would wipe the saved value.
   * @param name - name of the variable, which is all that the cloud knows it by.
   * @param start - value to show until the saved one arrives.
   * @returns the variable binding.
   * @throws {Error} when the same variable already starts with something else.
   */
  private cloudVariable (name: string, start: Literal['value']) {
    const value = typeof start === 'number' ? String(start) : start;
    const { variables } = this.stage;

    if (!this.cloud[name]) {
      const variable = this.variable(name, undefined, this.stage);
      variables[variable.storage[1]] = [variable.storage[0], value, true];
      this.cloud[name] = variable;
    }

    const variable = this.cloud[name];
    const [, known] = variables[variable.storage[1]];

    if (known !== value) {
      throw new Error(
        `Cloud variable "${name}" already starts with "${known}" somewhere else.`
      );
    }

    return {
      ...variable
    };
  }

  /**
   * binds a declaration and allocates the storage its initial value needs.
   * @param node - variable, list, or struct declaration.
   * @param scope - scope receiving the new binding and initialization blocks.
   * @returns {void}
   */
  private declaration (node: VarDeclaration, scope: Scope) {
    const { name, init, constant, list } = node;
    const facts = this.types.facts(node);

    if (node.cloud) {
      scope.define(
        name,
        this.cloudVariable(name, facts.start)
      );

      return;
    }

    const type = facts.struct ?? this.lists.itemType(node.annotation, scope);

    if (list) {
      const { procedure } = scope;

      // the returned local is the caller's list in disguise, so nothing gets copied later
      const binding: ListBinding = {
        ...(procedure?.local === node
          ? procedure.list
          : this.allocate(name, scope, sprite =>
              this.lists.create(name, constant, facts.itemStruct, scope, sprite)
            )),
        constant,
        frozen: constant
      };
      const { lastBlock } = scope;
      this.lists.assign(binding, init, scope, true);
      scope.define(name, binding);

      if (scope.topLevel) {
        const { blocks } = this.root;
        let id = lastBlock ? blocks[lastBlock].next : scope.firstBlock;

        for (; id; id = blocks[id].next) {
          this.moves.setups.push(id);
        }
      }

      return;
    }

    if (type) {
      const values = this.values(init, scope);
      const fields = type.fields.map((field, i) => {
        const label = name + '.' + field;
        const variable = this.allocate(label, scope, sprite =>
          this.variable(label, scope, sprite)
        );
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
    const variable = this.allocate(name, scope, sprite =>
      this.variable(name, scope, sprite)
    );
    this.write(variable, value, scope);
    variable.constant = constant;
    scope.define(name, variable);
  }

  statements (body: Statement[], scope: Scope) {
    this.flow.statements(body, scope);
  }

  /**
   * emits a statement into the current scope.
   * @param node - statement to emit.
   * @param scope - scope receiving its bindings and blocks.
   * @returns {void}
   * @throws {Error} when a statement is used in an unsupported location.
   */
  statement (node: Statement, scope: Scope): void {
    this.debug.at(node, scope, () => this.emitStatement(node, scope));
  }

  private emitStatement (node: Statement, scope: Scope): void {
    switch (node.type) {
      case NodeType.Block: {
        const local = scope.createChild();
        local.topLevel = scope.topLevel;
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
      case NodeType.ForOfStatement:
        return this.flow.each(node, scope);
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
        this.procedures.returnStatement(node, scope);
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

  /**
   * adds recursive local saving and optimizes the completed sprite.
   * @returns {void}
   */
  finish () {
    this.procedures.saveLocals();
    new Optimizer(this.root, name => this.broadcast(name)).run(this.gates);
  }
}
