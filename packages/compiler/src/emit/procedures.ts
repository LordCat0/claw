import { sourceOf } from '../ast.ts';
import { structType, type StructType } from '../type-checker.ts';
import control from '../blocks/categories/control.ts';
import {
  NodeType,
  type BlockOptions,
  type Mutation,
  type FunctionBinding,
  type FunctionDeclaration,
  type FunctionExpression,
  type Expression,
  type ListBinding,
  type ScratchInput,
  type TryStatement,
  type VariableBinding
} from '../types.ts';
import Scope, { Script } from './scope.ts';
import type Generator from './generator.ts';

const Stop = 1;
const Throw = 2;
const Return = 4;
const blank: ScratchInput = [1, [10, '']];

export interface Procedure {
  call: (inputs: ScratchInput[]) => BlockOptions;
  wrapper?: Procedure['call'];
  parameters: string[];
  locals: VariableBinding[];
  results: VariableBinding[];
  effects: number;
  reporter: boolean;
  recursive: boolean;
  warp: boolean;
}

export default class Procedures {
  private code: Generator;
  private possibleExits = 0;
  private requiresCommands: Record<symbol, boolean> = Object.create(null);
  private active: Procedure[] = [];
  private calls: {
    id: string;
    caller: Procedure;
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

    for (const child of Object.values(node)) {
      if (child && typeof child === 'object') {
        this.scan(child, procedure);
      }
    }
  }

  /**
   * captures a function's scope and parameters for compilation when it is called.
   * @param node - function declaration or expression.
   * @param scope - scope captured by the function.
   * @param [list] - list bound to a callback's final parameter.
   * @returns the deferred function binding.
   */
  bind (
    node: FunctionDeclaration | FunctionExpression,
    scope: Scope,
    list?: ListBinding
  ) {
    const signature = this.code.types.facts(node).procedure;
    const params = list ? node.params.slice(0, -1) : node.params;
    const binding: FunctionBinding = {
      kind: 'function',
      blockType: 'command',
      args: params.map(() => 10),
      structParams: params.map((_, i) =>
        structType(signature?.params[i].type) ??
        this.code.lists.itemType(node.paramTypes?.[i], scope)
      ),
      procedure: {
        id: Symbol(),
        node,
        scope,
        list
      }
    };

    if (!list && node.type === NodeType.FunctionDeclaration) {
      scope.define(node.name, binding);
    }

    return binding;
  }

  /**
   * builds a custom block definition and returns a builder for its calls.
   * @param scope - scope receiving the procedure definition.
   * @param name - base name for the custom block.
   * @param parameters - flattened scratch parameter names.
   * @param warp - whether the procedure runs without screen refresh.
   * @returns a function that builds calls from evaluated inputs.
   */
  private define (scope: Scope, name: string, parameters: string[], warp: boolean) {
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
    code.append(scope, {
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
    const { node, scope, list } = binding.procedure;
    const code = this.code;
    const local = new Scope(scope, script);
    local.temporaries = {
      next: 0,
      values: []
    };
    local.loopState = undefined;
    local.breakState = undefined;
    local.inTry = false;
    local.effects = {
      mask: 0
    };

    if (scope.source) {
      local.source = {
        file: scope.source.file,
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

    for (const [index, type] of binding.structParams.entries()) {
      const name = node.params[index];

      if (type) {
        const fields = type.fields.map(field => parameter(name + '.' + field));
        local.define(name, code.struct(type, fields, true));
      } else {
        local.define(name, parameter(name));
      }
    }

    if (list) {
      local.define(node.params.at(-1), list);
    }

    local.parameters = [...parameters, ...scope.parameters];

    return local;
  }

  /**
   * builds a function once per script and marks any recursive calls.
   * @param binding - function binding to compile.
   * @param script - script owning the compiled procedure.
   * @param callerWarp - whether the calling code skips screen refresh.
   * @returns the cached or newly compiled procedure.
   */
  private compile (binding: FunctionBinding, script: Script, callerWarp: boolean) {
    const { node, scope } = binding.procedure;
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
          member.recursive = true;
          member.effects |= this.possibleExits;
        }
      }

      return existing;
    }

    const local = this.procedureScope(binding, script);
    const name = node.type === NodeType.FunctionDeclaration ? node.name : 'fn';
    const result = code.types.facts(node).procedure?.result();
    const annotation = node.returnType;
    const type =
      result ?? (annotation?.kind === 'reference' ? annotation.name : 'any');
    const width =
      type === 'void' || type === 'never'
        ? 0
        : (structType(result)?.fields.length ?? 1);
    const reporter =
      !!code.adapter.procedureReturn &&
      width === 1 &&
      !scope.internal &&
      !this.requiresCommands[sourceOf(node).id];
    const procedure: Procedure = {
      call: this.define(local, name, local.parameters, warp),
      parameters: local.parameters,
      results: Array.from({
        length: reporter ? 0 : width
      }, () => code.variable('$result')),
      locals: [],
      effects: 0,
      reporter,
      recursive: false,
      warp
    };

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
        return 1 + this.cost(node.object);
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
   * expands a small return expression when its inputs are safe to reuse.
   * @param binding - function that may be small enough to inline.
   * @param inputs - evaluated call inputs.
   * @param scope - scope receiving any inlined blocks.
   * @returns the inlined value input, or undefined when a call is needed.
   */
  private inline (binding: FunctionBinding, inputs: ScratchInput[], scope: Scope) {
    const { node, scope: parent, list } = binding.procedure;
    const [statement] = node.body.body;

    if (
      parent.internal ||
      node.body.body.length !== 1 ||
      statement.type !== NodeType.ReturnStatement ||
      !statement.value ||
      this.code.types.facts(statement.value).struct ||
      this.cost(statement.value) > 4
    ) {
      return;
    }

    const local = new Scope(parent, scope.script);
    local.temporaries = scope.temporaries;
    local.procedure = scope.procedure;

    let next = 0;

    binding.structParams.forEach((type, i) => {
      const name = node.params[i];
      const uses = this.uses(statement.value, name, type);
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

    if (list) {
      local.define(node.params.at(-1), list);
    }

    const value = this.code.value(statement.value, local);
    this.code.extend(scope, local);

    return value;
  }

  /**
   * calls a function with captured parameters and handles its results and exits.
   * @param binding - function binding to call.
   * @param inputs - evaluated arguments to extend with captured parameters.
   * @param scope - scope receiving the call blocks.
   * @param asValue - whether result values are needed.
   * @returns result inputs, or the last command block id in an array.
   */
  invoke (
    binding: FunctionBinding,
    inputs: ScratchInput[],
    scope: Scope,
    asValue: boolean
  ) {
    const code = this.code;
    const inline = asValue && this.inline(binding, inputs, scope);

    if (inline) {
      return [inline];
    }

    const procedure = this.compile(binding, scope.script, !!scope.procedure?.warp);

    for (const name of binding.procedure.scope.parameters) {
      inputs.push(code.argument(name));
    }

    const call = procedure.call(inputs);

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
    }

    if (procedure.effects) {
      this.propagate(scope, procedure.effects);
    }

    if (!asValue) {
      return [scope.lastBlock];
    }

    return procedure.results.length
      ? procedure.results.map(result => code.read(result))
      : [blank];
  }

  /**
   * saves locals in scratch arguments and restores them after recursive calls.
   * @returns {void}
   */
  saveLocals () {
    const code = this.code;

    for (const { id, caller, callee } of this.calls) {
      if (!caller.recursive || !callee.recursive || !callee.locals.length) {
        continue;
      }

      if (!callee.wrapper) {
        const scope = new Scope();
        const saved = callee.locals.map(variable => variable.storage[0]);
        const parameters = [...callee.parameters, ...saved];
        callee.wrapper = this.define(scope, '$recur', parameters, false);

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
      }

      const block = code.root.blocks[id];
      const args = Object.values(block.inputs);
      const locals = callee.locals.map(variable => code.read(variable));
      Object.assign(block, callee.wrapper([...args, ...locals]));
    }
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

    if (mask & Throw) {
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
