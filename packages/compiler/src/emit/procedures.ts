import { sourceOf } from '../ast.ts';
import { structType, type StructType } from '../type-checker.ts';
import control from '../blocks/categories/control.ts';
import { returnsList } from '../blocks/categories/lists.ts';
import { parametersOf } from '../util/arguments.ts';
import {
  NodeType,
  isList,
  type BlockOptions,
  type BoundArguments,
  type Mutation,
  type FunctionBinding,
  type FunctionDeclaration,
  type FunctionExpression,
  type Expression,
  type ListBinding,
  type ReturnStatement,
  type ScratchInput,
  type Statement,
  type TryStatement,
  type VarDeclaration,
  type VariableBinding
} from '../types.ts';
import Liveness from './liveness.ts';
import Scope, { Script } from './scope.ts';
import type Generator from './generator.ts';

const Stop = 1;
const Throw = 2;
const Return = 4;
const blank: ScratchInput = [1, [10, '']];
const blankText: Expression = {
  type: NodeType.StringLiteral,
  value: ''
};
// stands in for a list that only exists once the blocks are made
const unbuilt: ListBinding = {
  kind: 'list',
  field: ['', ''],
  constant: true
};

export interface Procedure {
  node: FunctionDeclaration | FunctionExpression;
  // the code this copy was made from, to notice copies that would never end
  sources: number[];
  shape: string;
  call: (inputs: ScratchInput[]) => BlockOptions;
  wrappers: Record<string, Procedure['call']>;
  script: Script;
  parameters: string[];
  locals: VariableBinding[];
  // lists made in here, each split into its struct fields
  lists: ListBinding[][];
  results: VariableBinding[];
  effects: number;
  reporter: boolean;
  callees: Procedure[];
  // ids of the scratch lists this function changes itself
  writes: string[];
  warp: boolean;
  // the list a call hands back, if the function returns one
  list?: ListBinding;
  // the local that is really that list, so returning it costs nothing
  local?: VarDeclaration;
}

export default class Procedures {
  private code: Generator;
  readonly definitions: Record<string, string> = Object.create(null);
  // definition blocks of the list helpers
  readonly helpers: string[] = [];
  private possibleExits = 0;
  private requiresCommands: Record<symbol, boolean> = Object.create(null);
  private active: Procedure[] = [];
  private scanning: object[] = [];
  // everything that needed a number for its key so far
  private numbered: object[] = [];
  readonly calls: {
    id: string;
    caller: Procedure;
    callee: Procedure;
  }[] = [];
  private entries: {
    id: string;
    callee: Procedure;
  }[] = [];

  constructor (code: Generator) {
    this.code = code;
  }

  /**
   * finds possible exits and functions that need command blocks before generation.
   * @param node - syntax node or child object to inspect.
   * @param [procedure] - enclosing function, if any.
   * @returns {void}
   */
  scan (node: object, procedure?: object) {
    const outer = procedure;

    if ('type' in node) {
      if (
        node.type === NodeType.FunctionDeclaration ||
        node.type === NodeType.FunctionExpression
      ) {
        procedure = node;
      }

      if (node.type === NodeType.ThrowStatement) {
        this.possibleExits |= Throw;
      }

      if (
        node.type === NodeType.Identifier &&
        'name' in node &&
        node.name === 'thread'
      ) {
        this.possibleExits |= Stop;
      }

      // use command blocks so recursive calls can save and restore locals.
      if (
        procedure &&
        (node.type === NodeType.CallExpression ||
          node.type === NodeType.ThrowStatement ||
          node.type === NodeType.TryStatement ||
          // debug builds check list indexes with a helper call
          (node.type === NodeType.IndexExpression && this.code.debug.enabled))
      ) {
        this.requiresCommands[sourceOf(procedure).id] = true;
      }
    }

    for (const [key, child] of Object.entries(node)) {
      if (child && typeof child === 'object') {
        // defaults run wherever the call is, not inside the function
        this.scan(child, key === 'defaults' ? outer : procedure);
      }
    }
  }

  /**
   * captures a function's scope and parameters for compilation when it is called.
   * @param node - function declaration or expression.
   * @param scope - scope captured by the function.
   * @param [bound] - lists and functions bound to some of the parameters.
   * @returns the deferred function binding.
   */
  bind (
    node: FunctionDeclaration | FunctionExpression,
    scope: Scope,
    bound: BoundArguments = {}
  ) {
    const signature = this.code.types.facts(node).procedure;
    const known = parametersOf(node);
    const params = node.params
      .map((_, i) => i)
      .filter(i => !bound[i]);
    const binding: FunctionBinding = {
      kind: 'function',
      blockType: 'command',
      args: params.map(() => 10),
      defaults: params.map(i =>
        node.defaults?.[i] ?? (known[i].optional ? blankText : undefined)
      ),
      structParams: params.map(i =>
        structType(signature?.params[i].type) ??
        this.code.lists.itemType(node.paramTypes?.[i], scope)
      ),
      procedure: {
        id: Symbol(),
        node,
        scope,
        bound
      }
    };

    if (!Object.keys(bound).length && node.type === NodeType.FunctionDeclaration) {
      scope.define(node.name, binding);
    }

    return binding;
  }

  /**
   * finds the function that a parameter defaults to.
   * @param binding - function being called.
   * @param index - parameter index.
   * @returns the same function binding every time, or undefined for other defaults.
   */
  defaultCallback ({ procedure, defaults }: FunctionBinding, index: number) {
    procedure.callbacks ??= {};
    procedure.callbacks[index] ??= this.code.callback(
      defaults[index],
      procedure.scope
    );

    return procedure.callbacks[index];
  }

  /**
   * gets the copy of a function made for some arguments, making it if needed.
   * @param binding - function being called.
   * @param scope - scope of the call, which lends a spare list for a returned one.
   * @param [bound] - lists and functions passed in, by parameter index.
   * @param [target] - list the caller wants a returned list built in.
   * @returns a function binding with those arguments baked in.
   */
  specialize (
    binding: FunctionBinding,
    scope: Scope,
    bound: BoundArguments = {},
    target?: ListBinding
  ): FunctionBinding {
    const variant = this.variant(binding, bound);
    const { procedure } = variant;
    procedure.handsBack ??= this.handsBack(
      procedure.node,
      procedure.scope,
      procedure.bound
    );

    if (procedure.handsBack !== true) {
      return variant;
    }

    // the returned list is one more list parameter, picked by whoever is calling
    const out = procedure.node.params.length;
    const result = this.code.types.facts(procedure.node).procedure?.result();
    const item = typeof result === 'object' && result.kind === 'array'
      ? structType(result.element)
      : undefined;
    const list = target ?? this.code.spare(scope, item);
    const filled = this.variant(variant, {
      [out]: list
    });
    filled.procedure.handsBack = list;

    return filled;
  }

  /**
   * numbers anything by identity, so it can be part of a key.
   * @param item - object to look up.
   * @returns the same number every time for the same object.
   */
  private number (item: object) {
    const index = this.numbered.indexOf(item);

    return index < 0 ? this.numbered.push(item) - 1 : index;
  }

  /**
   * finds or makes the copy of a function with some arguments baked in.
   * @param binding - function to copy.
   * @param bound - lists and functions to bake in, by parameter index.
   * @returns the copy, or the same binding when there is nothing to bake in.
   */
  private variant (binding: FunctionBinding, bound: BoundArguments) {
    if (!Object.keys(bound).length) {
      return binding;
    }

    const { procedure } = binding;
    const merged: BoundArguments = {
      ...procedure.bound,
      ...bound
    };
    const key = Object.entries(merged)
      .map(([index, value]) => {
        const id = isList(value)
          ? value.field[1]
          : this.number(value.procedure ?? value);

        return index + ':' + id;
      })
      .join(',');
    const variants = (procedure.variants ??= Object.create(null));

    if (!variants[key]) {
      let { scope } = procedure;

      for (const [index, value] of Object.entries(merged)) {
        if (!isList(value)) {
          scope = this.capturing(scope, value);
        } else if (!value.constant && Number(index) < procedure.node.params.length) {
          // params are read only, and that goes for list params too
          merged[Number(index)] = {
            ...value,
            constant: true
          };
        }
      }

      variants[key] = this.bind(procedure.node, scope, merged);
      variants[key].procedure.variants = variants;
    }

    return variants[key];
  }

  /**
   * lets a function pass along the parameters that its callback captured.
   * @param scope - scope the function was declared in.
   * @param callback - function it will be calling.
   * @returns the same scope, or one with the missing parameters.
   */
  private capturing (scope: Scope, callback: FunctionBinding) {
    const missing = callback.procedure?.scope.parameters.filter(
      name => !scope.parameters.includes(name)
    );

    if (!missing?.length) {
      return scope;
    }

    const wider = new Scope(scope);
    wider.parameters = [...scope.parameters, ...missing];

    return wider;
  }

  /**
   * works out which list a function hands back, before it gets compiled.
   * @param node - function to inspect.
   * @param scope - scope the function was declared in.
   * @param [bound] - lists and functions bound to its parameters.
   * @returns the list every return names, true when callers pick the list, or false.
   */
  private handsBack (
    node: FunctionDeclaration | FunctionExpression,
    scope: Scope,
    bound: BoundArguments = {}
  ): ListBinding | boolean {
    if (scope.internal || this.scanning.includes(node)) {
      return false;
    }

    // names get looked up before the body exists, so stand-ins have to do
    const probe = new Scope(scope);
    const variable: VariableBinding = {
      kind: 'variable'
    };

    for (const local of this.find(node.body, NodeType.VarDeclaration)) {
      probe.bindings[local.name] = local.list ? unbuilt : variable;
    }

    for (const loop of this.find(node.body, NodeType.ForOfStatement)) {
      probe.bindings[loop.name] = variable;
    }

    node.params.forEach((name, i) => {
      probe.bindings[name] = bound[i] ?? variable;
    });

    this.scanning.push(node);
    const returned = this.find(node.body, NodeType.ReturnStatement)
      .filter(({ value }) => value)
      .map(({ value }) => this.whichList(value, probe));
    this.scanning.pop();

    const [first] = returned;
    const result = this.code.types.facts(node).procedure?.result();
    const typed = typeof result === 'object' && result.kind === 'array';

    if (!returned.some(Boolean) && !(typed && returned.length)) {
      return false;
    }

    // every return names one list that's already there, so a call is just that list
    return typeof first === 'object' && returned.every(list => list === first)
      ? first
      : true;
  }

  /**
   * works out which list an expression is, without emitting anything.
   * @param node - expression to inspect.
   * @param scope - scope used to look up names.
   * @returns the list it names, true for a list that has to be built, or false.
   */
  whichList (node: Expression, scope: Scope): ListBinding | boolean {
    const type = this.code.types.facts(node).expressionType;
    const typed = typeof type === 'object' && type.kind === 'array';

    // untyped params hide lists from the type checker, so only trust a real answer
    if (type !== undefined && type !== 'any' && !typed) {
      return false;
    }

    if (node.type === NodeType.ArrayExpression) {
      return true;
    }

    if (node.type !== NodeType.CallExpression) {
      const list = this.code.lists.resolve(node, scope);

      // a list that isn't made yet still counts, it just can't be named
      return list === unbuilt || (list ?? typed);
    }

    const { callee } = node;

    if (
      callee.type === NodeType.MemberExpression &&
      this.whichList(callee.object, scope)
    ) {
      return returnsList.includes(callee.property);
    }

    const fn =
      callee.type !== NodeType.FunctionExpression &&
      this.code.resolveBinding(callee, scope);

    if (!fn || fn.kind !== 'function' || !fn.procedure) {
      return typed;
    }

    const bound: BoundArguments = {
      ...fn.procedure.bound
    };

    const matched = this.code.calls.match(fn, node.arguments);

    for (const [index, { node: argument, filled }] of matched.entries()) {
      const names = filled ? fn.procedure.scope : scope;
      const list = this.whichList(argument, names);
      const known = list === true
        ? unbuilt
        : list || this.code.callback(argument, names);

      if (known) {
        bound[index] = known;
      }
    }

    const result = this.handsBack(fn.procedure.node, fn.procedure.scope, bound);

    return result === unbuilt || result || typed;
  }

  /**
   * finds the one local a function's returns name, ignoring returns of anything else.
   * @param node - function to inspect.
   * @returns the local's top-level list declaration, if there is one.
   */
  private returnedLocal (node: FunctionDeclaration | FunctionExpression) {
    const names = this.find(node.body, NodeType.ReturnStatement)
      .map(({ value }) => value?.type === NodeType.Identifier && value.name)
      .filter(Boolean);

    if (names.some(name => name !== names[0])) {
      return;
    }

    return node.body.body.find((statement): statement is VarDeclaration =>
      statement.type === NodeType.VarDeclaration &&
      statement.list &&
      statement.name === names[0]
    );
  }

  /**
   * collects one kind of statement from a function body, skipping inner functions.
   * @param node - syntax node or child object to search.
   * @param type - statement type to collect.
   * @param [found] - statements found so far.
   * @returns the matching statements.
   */
  private find<Type extends Statement['type']> (
    node: object,
    type: Type,
    found: Extract<Statement, { type: Type }>[] = []
  ) {
    if ('type' in node) {
      if (
        node.type === NodeType.FunctionDeclaration ||
        node.type === NodeType.FunctionExpression
      ) {
        return found;
      }

      if (node.type === type) {
        found.push(node as Extract<Statement, { type: Type }>);
      }
    }

    for (const child of Object.values(node)) {
      if (child && typeof child === 'object') {
        this.find(child, type, found);
      }
    }

    return found;
  }

  /**
   * lists the names of parameters that take scalar or struct values.
   * @param binding - function binding to inspect.
   * @returns the parameter names that are not bound to lists or functions.
   */
  private scalarParams (binding: FunctionBinding) {
    const { node, bound } = binding.procedure;

    return node.params.filter((_, i) => !bound?.[i]);
  }

  /**
   * defines a function's list and function parameters in a scope.
   * @param binding - function binding with its arguments.
   * @param scope - scope receiving the bindings.
   * @returns {void}
   */
  private defineBound (binding: FunctionBinding, scope: Scope) {
    const { node, bound } = binding.procedure;

    for (const [index, value] of Object.entries(bound ?? {})) {
      // the list being handed back has no name of its own
      if (Number(index) < node.params.length) {
        scope.define(node.params[Number(index)], value);
      }
    }
  }

  /**
   * finds all code that a function and its callbacks were made from.
   * copies can go on forever, but there is only so much code to make them from.
   * @param binding - function to inspect.
   * @returns the numbers of its code and of its callbacks' code, in order.
   */
  private sources ({ procedure }: FunctionBinding): number[] {
    if (!procedure) {
      return [];
    }

    const found = [
      this.number(procedure.node),
      ...procedure.scope.procedure?.sources ?? [],
      ...Object.values(procedure.bound ?? {}).flatMap(value =>
        isList(value) ? [] : this.sources(value)
      )
    ];

    return found
      .filter((source, i) => found.indexOf(source) === i)
      .sort((a, b) => a - b);
  }

  /**
   * describes a copy by the code behind it and each of its callbacks.
   * @param binding - function binding with its arguments.
   * @returns text that repeats once copies start making more of themselves.
   */
  private shape ({ procedure: { scope, bound } }: FunctionBinding) {
    const callbacks = Object.entries(bound ?? {}).flatMap(([index, value]) =>
      isList(value) ? [] : [index + ':' + this.sources(value)]
    );

    return [scope.procedure?.sources ?? [], ...callbacks].join('|');
  }

  /**
   * builds a custom block definition and returns a builder for its calls.
   * @param scope - scope receiving the procedure definition.
   * @param name - base name for the custom block.
   * @param parameters - flattened scratch parameter names.
   * @param warp - whether the procedure runs without screen refresh.
   * @returns a function that builds calls from evaluated inputs.
   */
  define (scope: Scope, name: string, parameters: string[], warp: boolean) {
    const code = this.code;
    const ids = parameters.map(() => code.id());
    const mutation: Mutation = {
      tagName: 'mutation',
      children: [],
      warp,
      argumentids: JSON.stringify(ids),
      proccode: `${name}@${code.id()}` + ' %s'.repeat(ids.length)
    };
    const inputs: BlockOptions['inputs'] = {};
    parameters.forEach((parameter, i) => {
      const id = code.insertBlock({
        opcode: 'argument_reporter_string_number',
        shadow: true,
        fields: {
          VALUE: [parameter, null]
        }
      });
      inputs[ids[i]] = [1, id];
    });

    const prototype = code.insertBlock({
      opcode: 'procedures_prototype',
      shadow: true,
      inputs,
      mutation: {
        ...mutation,
        argumentnames: JSON.stringify(parameters),
        argumentdefaults: JSON.stringify(ids.map(() => ''))
      }
    });
    this.definitions[mutation.proccode] = code.append(scope, {
      opcode: 'procedures_definition',
      topLevel: true,
      inputs: {
        custom_block: [1, prototype]
      }
    });

    return (values: ScratchInput[]): BlockOptions => ({
      opcode: 'procedures_call',
      mutation: {
        ...mutation
      },
      inputs: Object.fromEntries(ids.map((id, i) => [id, values[i]]))
    });
  }

  /**
   * creates a function scope with fresh control state and flattened parameters.
   * @param binding - function binding to compile.
   * @param script - event script that owns the procedure storage.
   * @returns the new function scope with its parameter bindings.
   */
  private procedureScope (binding: FunctionBinding, script: Script) {
    const { node, scope } = binding.procedure;
    const code = this.code;
    const local = new Scope(scope, script);
    local.temporaries = {
      next: 0,
      values: [],
      lists: []
    };
    local.loopState = undefined;
    local.breakState = undefined;
    local.inTry = false;
    local.effects = {
      mask: 0
    };

    if (scope.source) {
      local.source = {
        ...scope.source,
        label: node.type === NodeType.FunctionDeclaration
          ? `fn ${node.name}`
          : 'anonymous fn'
      };
    }

    const parameters: string[] = [];
    const parameter = (name: string): VariableBinding => {
      const label = name + '@' + code.id();
      parameters.push(label);

      return {
        kind: 'variable',
        parameter: label,
        constant: true
      };
    };

    const names = this.scalarParams(binding);

    for (const [index, type] of binding.structParams.entries()) {
      const name = names[index];

      if (type) {
        const fields = type.fields.map(field => parameter(name + '.' + field));
        local.define(name, code.struct(type, fields, true));
      } else {
        local.define(name, parameter(name));
      }
    }

    this.defineBound(binding, local);

    local.parameters = [...parameters, ...scope.parameters];

    return local;
  }

  /**
   * builds a function once per script and shares possible exits around recursive calls.
   * @param binding - function binding to compile.
   * @param script - script owning the compiled procedure.
   * @param callerWarp - whether the calling code skips screen refresh.
   * @returns the cached or newly compiled procedure.
   */
  private compile (binding: FunctionBinding, script: Script, callerWarp: boolean) {
    const { node, scope, bound, handsBack } = binding.procedure;
    const arrow = node.type === NodeType.FunctionExpression && node.arrow;
    const warp = binding.procedure.warp ?? (arrow ? callerWarp : node.warp);

    // an arrow can get called from fast and slow code, so keep one copy of each
    const id = arrow && warp
      ? (binding.procedure.warpId ??= Symbol())
      : binding.procedure.id;
    const code = this.code;
    const existing = script.procedures[id];

    if (existing) {
      const start = this.active.indexOf(existing);

      if (start >= 0) {
        for (const member of this.active.slice(start)) {
          member.effects |= this.possibleExits;
        }
      }

      return existing;
    }

    const shape = this.shape(binding);

    // a new list or function each time around would make copies forever
    if (
      Object.keys(bound ?? {}).length &&
      this.active.some(procedure => procedure.node === node && procedure.shape === shape)
    ) {
      const kind = Object.values(bound).every(isList) ? 'list' : 'list or function';
      throw new Error(`A recursive call cannot use a different ${kind}.`);
    }

    const local = this.procedureScope(binding, script);
    const name = node.type === NodeType.FunctionDeclaration ? node.name : 'fn';
    const result = code.types.facts(node).procedure?.result();
    const annotation = node.returnType;
    const type =
      result ?? (annotation?.kind === 'reference' ? annotation.name : 'any');
    const width =
      handsBack || type === 'void' || type === 'never'
        ? 0
        : (structType(result)?.fields.length ?? 1);
    const reporter =
      !!code.adapter.procedureReturn &&
      width === 1 &&
      !scope.internal &&
      !this.requiresCommands[sourceOf(node).id];
    const list = typeof handsBack === 'object' ? handsBack : undefined;
    const procedure: Procedure = {
      node,
      sources: this.sources(binding),
      shape,
      call: this.define(local, name, local.parameters, warp),
      parameters: local.parameters,
      results: Array.from({
        length: reporter ? 0 : width
      }, () => code.variable('$result')),
      locals: [],
      lists: [],
      wrappers: Object.create(null),
      script,
      effects: 0,
      reporter,
      callees: [],
      writes: [],
      warp,
      list,
      local: list && this.returnedLocal(node)
    };

    if (scope.internal) {
      this.helpers.push(local.firstBlock);
    }

    local.procedure = procedure;
    script.procedures[id] = procedure;

    this.active.push(procedure);
    code.statements(node.body.body, local);
    this.active.pop();
    procedure.effects |= local.effects.mask;

    if (
      width &&
      !code.endsWithStop(local) &&
      code.types.facts(node).mayFallThrough
    ) {
      if (reporter) {
        code.append(local, code.adapter.procedureReturn.create(blank));
      } else {
        code.write(procedure.results[0], blank, local);
      }
    }

    return procedure;
  }

  /**
   * estimates how much work an expression would add when inlined.
   * @param node - return expression to inspect.
   * @returns its estimated block cost, or infinity when it should not be inlined.
   */
  private cost (node: Expression): number {
    switch (node.type) {
      case NodeType.Identifier:
      case NodeType.NumberLiteral:
      case NodeType.StringLiteral:
      case NodeType.BooleanLiteral:
        return 0;
      case NodeType.UnaryExpression:
        return 1 + this.cost(node.value);
      case NodeType.MemberExpression:
        return this.code.types.facts(node).exported ? 0 : 1 + this.cost(node.object);
      case NodeType.BinaryExpression:
        if (
          node.operator === '+' &&
          this.code.types.facts(node).expressionType !== 'number'
        ) {
          return Infinity;
        }

        return 1 + this.cost(node.left) + this.cost(node.right);

      default:
        return Infinity;
    }
  }

  /**
   * counts how many times a parameter, or each field of a struct parameter, is read.
   * @param node - expression or child object to search.
   * @param name - parameter name to count.
   * @param [type] - struct layout, when the parameter is a struct.
   * @param [counts] - running read counts for each flattened field.
   * @returns the number of reads of each field, or one count for a plain value.
   */
  private uses (
    node: object,
    name: string,
    type?: StructType,
    counts = Array.from({ length: type?.fields.length ?? 1 }, () => 0)
  ): number[] {
    const path: string[] = [];
    let root = node as Expression;

    while (root.type === NodeType.MemberExpression) {
      path.unshift(root.property);
      root = root.object;
    }

    if (root.type === NodeType.Identifier && root.name === name) {
      let layout = type;
      let offset = 0;
      let width = counts.length;

      // only count the fields that p.a.b actually touches
      for (const property of path) {
        const entry = layout?.properties[property];

        if (!entry) {
          break;
        }

        offset += entry.offset;
        width = entry.width;
        layout = structType(entry.type);
      }

      for (let i = offset; i < offset + width; i++) {
        counts[i]++;
      }

      return counts;
    }

    for (const child of Object.values(node)) {
      if (child && typeof child === 'object') {
        this.uses(child, name, type, counts);
      }
    }

    return counts;
  }

  /**
   * checks if an input only uses built-in reporters, so moving or dropping it is fine.
   * @param input - evaluated input to inspect.
   * @returns whether the input has no side effects.
   */
  private pure (input: ScratchInput): boolean {
    const id = input[1];

    if (!id || Array.isArray(id)) {
      return true;
    }

    const block = this.code.root.blocks[String(id)];

    if (!/^(argument|operator|data|sensing|motion|looks|sound)_/.test(block?.opcode)) {
      return false;
    }

    return Object.values(block.inputs).every(child => this.pure(child));
  }

  /**
   * finds the return expression of a function small enough to go without a call.
   * @param binding - function that may be small enough to inline.
   * @returns the expression, or undefined when a call is needed.
   */
  private shortReturn (binding: FunctionBinding) {
    const { node, scope, handsBack } = binding.procedure;
    const [statement] = node.body.body;

    if (
      scope.internal ||
      handsBack ||
      node.body.body.length !== 1 ||
      statement.type !== NodeType.ReturnStatement ||
      !statement.value ||
      this.code.types.facts(statement.value).struct ||
      this.cost(statement.value) > 4
    ) {
      return;
    }

    return statement.value;
  }

  /**
   * expands a small return expression when its inputs are safe to reuse.
   * @param binding - function that may be small enough to inline.
   * @param inputs - evaluated call inputs.
   * @param scope - scope receiving any inlined blocks.
   * @returns the inlined value input, or undefined when a call is needed.
   */
  private inline (binding: FunctionBinding, inputs: ScratchInput[], scope: Scope) {
    const { scope: parent } = binding.procedure;
    const expression = this.shortReturn(binding);
    const names = this.scalarParams(binding);

    if (!expression) {
      return;
    }

    const local = new Scope(parent, scope.script);
    local.temporaries = scope.temporaries;
    local.procedure = scope.procedure;

    let next = 0;

    binding.structParams.forEach((type, i) => {
      const name = names[i];
      const uses = this.uses(expression, name, type);
      const fields = uses.map((count, field): VariableBinding => {
        const input = inputs[next + field];

        // don't roll the dice twice when a parameter is reused.
        return {
          kind: 'variable',
          inline: count < 2 && this.pure(input)
            ? input
            // extension reporters might do stuff, so run them once and in order
            : this.code.capture(input, scope)
        };
      });
      next += uses.length;
      local.define(name, type ? this.code.struct(type, fields, true) : fields[0]);
    });

    this.defineBound(binding, local);

    // compiling it properly gives an error at the return
    if (this.code.callback(expression, local) || this.code.debug.early(expression, local)) {
      return;
    }

    const value = this.code.value(expression, local);
    this.code.extend(scope, local);

    return value;
  }

  /**
   * calls a function with captured parameters and handles its results and exits.
   * @param binding - function binding to call.
   * @param inputs - evaluated arguments to extend with captured parameters.
   * @param scope - scope receiving the call blocks.
   * @param asValue - whether result values are needed.
   * @returns result inputs, the returned list, or the last command block id in an array.
   */
  invoke (
    binding: FunctionBinding,
    inputs: ScratchInput[],
    scope: Scope,
    asValue: boolean
  ): ScratchInput[] | ListBinding {
    const code = this.code;
    const inline = asValue && this.inline(binding, inputs, scope);

    if (inline) {
      return [inline];
    }

    const { node, bound, handsBack } = binding.procedure;
    const [first] = node.body.body;

    // a function that only names a list has nothing to run
    if (
      typeof handsBack === 'object' &&
      !bound?.[node.params.length] &&
      first.type === NodeType.ReturnStatement &&
      (first.value?.type === NodeType.Identifier ||
        (first.value && code.types.facts(first.value).exported))
    ) {
      return asValue ? handsBack : [scope.lastBlock];
    }

    const procedure = this.compile(binding, scope.script, !!scope.procedure?.warp);

    for (const name of binding.procedure.scope.parameters) {
      inputs.push(code.argument(name));
    }

    const call = procedure.call(inputs);
    scope.procedure?.callees.push(procedure);

    if (asValue && procedure.reporter) {
      const block = code.adapter.procedureReturn.reporter(call);

      return [code.capture(code.report(block), scope)];
    }

    if (procedure.effects && !scope.procedure && !scope.inTry) {
      this.reset(scope);
    }

    if (binding.procedure.scope.internal) {
      code.debug.mark(scope);
    }

    const id = code.append(scope, call);

    if (scope.procedure) {
      this.calls.push({
        id,
        caller: scope.procedure,
        callee: procedure
      });
    } else {
      this.entries.push({
        id,
        callee: procedure
      });
    }

    if (procedure.effects) {
      this.propagate(scope, procedure.effects);
    }

    if (!asValue) {
      return [scope.lastBlock];
    }

    if (procedure.list) {
      return procedure.list;
    }

    return procedure.results.length
      ? procedure.results.map(result => code.read(result))
      : [blank];
  }

  /**
   * follows calls to find every function that one can end up running.
   * @param start - function to start from.
   * @returns the functions it can reach, including itself.
   */
  private reachable (start: Procedure) {
    const found = [start];

    // the list grows as we walk it, so this follows calls of calls too
    for (const { callees } of found) {
      for (const callee of callees) {
        if (!found.includes(callee)) {
          found.push(callee);
        }
      }
    }

    return found;
  }

  /**
   * checks whether calling a function can change a list, even through other functions.
   * @param binding - function about to be called.
   * @param ids - ids of the scratch lists that matter.
   * @param scope - scope of the call.
   * @returns whether any of the lists can change, which includes not knowing yet.
   */
  changes (binding: FunctionBinding, ids: string[], scope: Scope) {
    if (!binding.procedure || this.shortReturn(binding)) {
      return false;
    }

    const variant = this.specialize(binding, scope);
    const start = this.compile(variant, scope.script, !!scope.procedure?.warp);

    return this.reachable(start).some(procedure =>
      this.active.includes(procedure) || procedure.writes.some(id => ids.includes(id))
    );
  }

  /**
   * saves locals in scratch arguments and restores them after recursive calls.
   * lists that are read later get stacked up around the call.
   * @returns {void}
   */
  saveLocals () {
    const code = this.code;
    const liveness = new Liveness(code.root.blocks);
    const stacking: Procedure[] = [];
    const saves = this.calls
      .filter(({ caller, callee }) =>
        (callee.locals.length || callee.lists.length) &&
        this.reachable(callee).includes(caller)
      )
      .map(call => ({
        ...call,
        lists: call.callee.lists
          .map(columns => columns.filter(({ field }) =>
            liveness.needed(call.id, field[1])
          ))
          .filter(columns => columns.length)
      }));

    for (const { id, caller, callee, lists } of saves) {
      if (!callee.locals.length && !lists.length) {
        continue;
      }

      if (lists.length) {
        stacking.push(callee);
      }

      const warp = lists.length > 0 && (caller.warp || callee.warp);
      const key = [warp, ...lists.flat().map(({ field }) => field[1])].join();
      callee.wrappers[key] ??= this.wrap(callee, lists, warp);

      const block = code.root.blocks[id];
      const args = Object.values(block.inputs);
      const locals = callee.locals.map(variable => code.read(variable));
      const lengths = lists.map(([column]) => code.lists.length(column));
      Object.assign(
        block,
        callee.wrappers[key]([...args, ...locals, ...lengths])
      );
    }

    for (const { id, callee } of this.entries) {
      if (this.reachable(callee).some(procedure => stacking.includes(procedure))) {
        this.clearSaved(id, callee.script);
      }
    }
  }

  /**
   * builds the custom block that runs a function and puts its locals back afterwards.
   * @param callee - function being called again.
   * @param lists - lists to put back, with one column per saved struct field.
   * @param warp - whether all of it runs without screen refresh.
   * @returns a function that builds calls from arguments, locals and list lengths.
   */
  private wrap (callee: Procedure, lists: ListBinding[][], warp: boolean) {
    const code = this.code;
    const scope = new Scope();
    const saved = callee.locals.map(variable => variable.storage[0]);
    const lengths = lists.map(([{ field }]) => field[0]);
    const call = this.define(
      scope,
      '$recur',
      [...callee.parameters, ...saved, ...lengths],
      warp
    );
    const stack = lists.length && this.saved(callee.script);

    // a slow function can still move its lists around in one go
    const quickly = (name: string, emit: (scope: Scope) => void) => {
      if (warp) {
        emit(scope);

        return;
      }

      const body = new Scope();
      const helper = this.define(body, name, lengths, true);
      emit(body);
      code.append(scope, helper(lengths.map(length => code.argument(length))));
    };

    if (stack) {
      quickly('$save', body => {
        lists.forEach((columns, i) => {
          code.lists.move(
            columns.map(column => [column, stack]),
            code.argument(lengths[i]),
            body
          );
        });
      });
    }

    const args = callee.parameters.map(name => code.argument(name));
    code.append(scope, callee.call(args));
    callee.locals.forEach(({ storage }, i) => {
      code.write(
        {
          kind: 'variable',
          storage
        },
        code.argument(saved[i]),
        scope
      );
    });

    if (stack) {
      quickly('$load', body => {
        for (const [i, columns] of [...lists.entries()].reverse()) {
          columns.forEach(column => code.lists.clear(column, body));
          code.lists.move(
            [...columns].reverse().map(column => [stack, column]),
            code.argument(lengths[i]),
            body
          );
        }
      });
    }

    return call;
  }

  /**
   * empties the saved lists before a call, in case an earlier run got cut short.
   * @param id - call block outside of any function.
   * @param script - script the call belongs to.
   * @returns {void}
   */
  private clearSaved (id: string, script: Script) {
    const { blocks } = this.code.root;
    const parent = blocks[blocks[id].parent];

    if (!parent) {
      return;
    }

    const scope = new Scope();
    const clear = this.code.lists.clear(this.saved(script), scope);

    if (parent.next === id) {
      parent.next = clear;
    } else {
      const [name] = Object.entries(parent.inputs)
        .find(([, input]) => input[1] === id);
      parent.inputs[name] = [2, clear];
    }

    blocks[clear].parent = blocks[id].parent;
    blocks[clear].next = id;
    blocks[id].parent = clear;
  }

  private saved (script: Script) {
    return (script.saved ??= this.code.lists.create('$saved'));
  }

  private status (scope: Scope) {
    return (scope.script.status ??= this.code.variable('$exit'));
  }

  private error (scope: Scope) {
    return (scope.script.error ??= this.code.variable('$error'));
  }

  private reset (scope: Scope) {
    this.code.write(this.status(scope), this.code.number(0), scope);
  }

  private stop (scope: Scope) {
    return this.code.append(scope, control.thread.stop.create());
  }

  /**
   * records an exit reason for the caller and stops the current stack.
   * @param scope - scope leaving the current stack.
   * @param reason - exit flag to pass to the caller.
   * @returns the stop block id.
   */
  exit (scope: Scope, reason: number) {
    if (scope.inTry || scope.procedure) {
      scope.effects.mask |= reason;
      this.code.write(this.status(scope), this.code.number(reason), scope);
    }

    return this.stop(scope);
  }

  stopThread (scope: Scope) {
    return this.exit(scope, Stop);
  }

  /**
   * passes an error to the caller, or reports it and stops the project.
   * @param value - evaluated error value.
   * @param scope - scope receiving error and exit blocks.
   * @param [trace] - trace that came up from a called function, if any.
   * @returns the final stop block id.
   */
  throwValue (value: ScratchInput, scope: Scope, trace?: ScratchInput) {
    const code = this.code;

    if (scope.procedure || scope.inTry) {
      code.write(this.error(scope), value, scope);
      code.debug.start(scope);

      return this.exit(scope, Throw);
    }

    trace ??= code.debug.here(scope);
    code.append(scope, code.debug.report(value, trace));

    return code.append(scope, control.project.stopAll.create());
  }

  /**
   * emits a return statement, filling the caller's list or handing back values.
   * @param node - return statement to emit.
   * @param scope - function scope receiving the return blocks.
   * @returns the return or stop block id.
   * @throws {Error} when there is no enclosing function or the returns disagree.
   */
  returnStatement (node: ReturnStatement, scope: Scope) {
    const { value } = node;
    const { procedure } = scope;
    const code = this.code;

    if (!value || !procedure || code.types.facts(value).struct) {
      return this.returnValues(value ? code.values(value, scope) : [], scope);
    }

    if (procedure.list) {
      if (!this.whichList(value, scope)) {
        throw new Error('A function cannot return both lists and values.');
      }

      // the value might read the local sharing this list, so it can't be built in place
      code.lists.assign(procedure.list, value, scope, !procedure.local);

      return this.returnValues([], scope);
    }

    const type = code.types.facts(value).expressionType;

    // nothing comes back from a print, so just run it and leave
    if (type === 'void' || type === 'never') {
      code.value(value, scope, false);

      return this.returnValues([], scope);
    }

    if (code.callback(value, scope)) {
      throw new Error('A function cannot return another function.');
    }

    const result = code.operand(value, scope);

    if (isList(result)) {
      throw new Error(
        'Add a list return type like "-> any[]" so this function can return a list.'
      );
    }

    return this.returnValues([result], scope);
  }

  /**
   * returns through a reporter or result variables, passing through try blocks.
   * @param values - evaluated scalar or flattened struct results.
   * @param scope - function scope receiving the return blocks.
   * @returns the return or stop block id.
   * @throws {Error} when there is no enclosing function.
   */
  returnValues (values: ScratchInput[], scope: Scope) {
    const { procedure } = scope;

    if (!procedure) {
      throw new Error('Return statements can only be used inside of functions.');
    }

    if (procedure.reporter) {
      return this.code.append(
        scope,
        this.code.adapter.procedureReturn.create(values[0] ?? blank)
      );
    }

    procedure.results.forEach((variable, i) => {
      this.code.write(variable, values[i] ?? blank, scope);
    });

    if (scope.inTry) {
      return this.exit(scope, Return);
    }

    return this.stop(scope);
  }

  private is (scope: Scope, reason: number) {
    return this.code.equals(
      this.code.read(this.status(scope)),
      this.code.number(reason)
    );
  }

  /**
   * passes a called function's exit to the surrounding handler or script.
   * @param scope - scope that called the procedure.
   * @param mask - possible exit flags from the callee.
   * @returns {void}
   */
  private propagate (scope: Scope, mask: number) {
    const code = this.code;

    if (scope.procedure || scope.inTry) {
      scope.effects.mask |= mask;

      const exit = scope.createChild();

      if (mask & Throw) {
        code.debug.pass(exit);
      }

      this.stop(exit);
      code.branch(scope, code.not(this.is(scope, 0)), exit);

      return;
    }

    if (mask & Throw) {
      const failure = scope.createChild();
      const trace = code.debug.unwind(failure);
      this.throwValue(code.read(this.error(scope)), failure, trace);
      code.branch(scope, this.is(scope, Throw), failure);
    }

    if (mask & Stop) {
      const stop = scope.createChild();
      this.stop(stop);
      code.branch(scope, this.is(scope, Stop), stop);
    }
  }

  /**
   * runs a try block as a custom block and routes throws to its catch handler.
   * @param node - try statement and its catch handler.
   * @param scope - scope receiving the try call and handler blocks.
   * @returns {void}
   */
  attempt (node: TryStatement, scope: Scope) {
    const code = this.code;
    const body = scope.createChild();
    body.inTry = true;
    body.effects = {
      mask: 0
    };

    const call = this.define(body, '$try', scope.parameters, false);
    code.statements(node.body.body, body);

    const { mask } = body.effects;

    if (mask) {
      this.reset(scope);
    }

    code.append(scope, call(scope.parameters.map(name => code.argument(name))));

    if (mask & (Stop | Return)) {
      const exit = scope.createChild();

      if ((mask & Return) && !scope.inTry) {
        const returning = scope.createChild();
        this.reset(returning);
        this.stop(returning);
        code.branch(scope, this.is(scope, Return), returning);
      }

      if ((mask & Stop) || scope.inTry) {
        scope.effects.mask |= mask & (Stop | Return);
        this.stop(exit);

        const test =
          scope.inTry && (mask & Return)
            ? code.reporter('operator_or', {
                OPERAND1: this.is(scope, Return),
                OPERAND2: this.is(scope, Stop)
              })
            : this.is(scope, Stop);
        code.branch(scope, test, exit);
      }
    }

    // a lost break gets its usual error, even in a catch that never runs
    if ((mask & Throw) || code.flow.stray(node.handler, scope)) {
      const handler = scope.createChild();
      this.reset(handler);

      if (node.parameter) {
        const error = code.variable(node.parameter, scope);
        handler.define(node.parameter, error);
        code.write(error, code.read(this.error(scope)), handler);
      }

      code.statements(node.handler.body, handler);
      code.branch(scope, this.is(scope, Throw), handler);
    }
  }
}
