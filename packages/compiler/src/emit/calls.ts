import {
  NodeType,
  isList,
  type BlockOptions,
  type CallArguments,
  type CallExpression,
  type Expression,
  type FunctionBinding,
  type ListBinding,
  type ScratchInput,
  type VariableBinding
} from '../types.ts';
import { structType } from '../type-checker.ts';
import { argumentProblem } from '../util/arguments.ts';
import { colorError } from '../util/color.ts';
import Scope, { Script } from './scope.ts';
import type Generator from './generator.ts';

// a propertyOf call where only the running project knows which sprite it means
interface Lookup {
  // the block that saves what it found
  id: string;
  property: string;
  who: ScratchInput;
  result: VariableBinding;
}

interface Argument {
  node: Expression;
  // the call left it out, so this is the default
  filled?: boolean;
}

export default class Calls {
  private code: Generator;
  readonly lookups: Lookup[] = [];
  readonly waiting: (() => void)[] = [];

  constructor (code: Generator) {
    this.code = code;
  }

  /**
   * resolves a call and sends it to the function or list method builder.
   * @param node - function or list method call.
   * @param scope - scope used for bindings and emitted blocks.
   * @param asValue - whether the result is needed.
   * @returns result inputs, or the last command block id in an array.
   * @throws {Error} when the callee or its result use is invalid.
   */
  emit (node: CallExpression, scope: Scope, asValue: boolean): ScratchInput[] {
    const result = this.result(node, scope, asValue);

    if (!isList(result)) {
      return result;
    }

    return [this.code.listValue(result, scope, node)];
  }

  /**
   * emits a call and gives back its list when it returns one.
   * @param node - function or list method call.
   * @param scope - scope used for bindings and emitted blocks.
   * @param [asValue=true] - whether the result is needed.
   * @param [target] - list a returned list should be built in.
   * @returns the returned list, or result inputs.
   */
  result (
    node: CallExpression,
    scope: Scope,
    asValue = true,
    target?: ListBinding
  ): ScratchInput[] | ListBinding {
    return this.code.debug.at(
      node,
      scope,
      () => this.call(node, scope, asValue, target)
    );
  }

  private call (
    node: CallExpression,
    scope: Scope,
    asValue: boolean,
    target?: ListBinding
  ): ScratchInput[] | ListBinding {
    const { callee, arguments: args } = node;
    const binding = this.code.resolveBinding(callee, scope);

    if (binding?.kind === 'function') {
      this.checkStruct(binding, node, scope, asValue);

      return this.invoke(binding, args, scope, asValue, target);
    }

    if (callee.type === NodeType.MemberExpression) {
      const list = this.code.lists.resolve(callee.object, scope);

      if (list) {
        const result = this.code.lists.call(
          callee.property === 'show' ? this.code.lists.titled(list, callee.object) : list,
          callee.property,
          args,
          scope,
          asValue
        );

        return result;
      }

      if (this.code.types.facts(callee).text) {
        return [this.code.strings.call(callee.object, callee.property, args, scope)];
      }
    }

    throw this.code.misuse('Expected a function.', callee, scope);
  }

  /**
   * adds the defaults of every parameter that a call leaves out.
   * @param fn - function being called.
   * @param expressions - arguments of the call.
   * @returns the arguments followed by the defaults.
   */
  match (fn: FunctionBinding, expressions: Expression[]) {
    const given = expressions.map((node): Argument => ({
      node
    }));
    const defaults = fn.defaults?.slice(expressions.length) ?? [];

    return given.concat(
      defaults
        .filter(Boolean)
        .map(node => ({
          node,
          filled: true
        }))
    );
  }

  /**
   * checks that a call knows about the struct it gets, which untyped callbacks can hide.
   * @param fn - function being called.
   * @param node - call to check.
   * @param scope - scope of the call.
   * @param asValue - whether the result is needed.
   * @returns {void}
   * @throws {Error} when the function returns a struct that the call did not expect.
   */
  private checkStruct (
    fn: FunctionBinding,
    node: CallExpression,
    scope: Scope,
    asValue: boolean
  ) {
    if (!asValue || !fn.procedure || scope.internal) {
      return;
    }

    const { types } = this.code;
    const struct = structType(types.facts(fn.procedure.node).procedure?.result());

    if (struct && struct !== types.facts(node).struct) {
      throw new Error(
        `This function needs a type that says it returns a '${struct.name}'.`
      );
    }
  }

  /**
   * checks arguments and emits a procedure, event, reporter, or command call.
   * @param fn - resolved function binding.
   * @param expressions - unevaluated call arguments.
   * @param scope - scope receiving the call blocks.
   * @param asValue - whether the result is needed.
   * @param [target] - list a returned list should be built in.
   * @returns result inputs, the returned list, or the last command block id in an array.
   * @throws {Error} when the arguments, event placement, or result use is invalid.
   */
  private invoke (
    fn: FunctionBinding,
    expressions: Expression[],
    scope: Scope,
    asValue: boolean,
    target?: ListBinding
  ): ScratchInput[] | ListBinding {
    const code = this.code;

    if (fn.blockType === 'hat' && !scope.topLevel) {
      throw new Error(
        'Event handlers must be declared outside functions, try blocks, ' +
        'loops and if or switch statements.'
      );
    }

    if (fn.ignoreExtraArguments) {
      expressions = expressions.slice(0, fn.args.length);
    }

    const params = fn.args.map((_, i) => ({
      optional: !!fn.defaults?.[i]
    }));
    const problem = argumentProblem(params, expressions.length);

    if (problem) {
      throw new Error(problem);
    }

    const [first] = expressions;
    const list =
      fn.args[0] === 'list' &&
      first.type === NodeType.Identifier &&
      scope.resolve(first.name);

    // raw list blocks touch every field of a list of structs
    if (list && list.kind === 'list' && list.struct) {
      return code.lists.spread(fn, list, expressions.slice(1), scope);
    }

    const before = scope.lastBlock;
    const args = this.arguments(fn, expressions, scope);

    if (fn.procedure) {
      const variant = code.procedures.specialize(fn, scope, args.bound, target);

      return code.procedures.invoke(variant, args.inputs, scope, asValue);
    }

    if (asValue && fn.blockType !== 'reporter') {
      throw new Error('This function does not return a value.');
    }

    if (fn.compute) {
      const { inputs } = args;
      const number = (index: number) =>
        code.operators.numeric(expressions[index])
          ? inputs[index]
          : code.reporter('operator_add', {
              NUM1: inputs[index],
              NUM2: code.number(0)
            });

      return [fn.compute({
        inputs,
        number,
        scope
      }, code)];
    }

    const block = fn.create(args, code);

    if (block.opcode === 'clawtest_check') {
      code.debug.check(block, scope);
    }

    if (
      block.opcode === 'sensing_of' &&
      String(block.fields.PROPERTY[0]).startsWith('$')
    ) {
      throw new Error('Compiler variables are private.');
    }

    if (
      block.opcode === 'sensing_of' &&
      block.inputs.OBJECT[0] !== 1 &&
      code.contested.includes(String(block.fields.PROPERTY[0]).split('.')[0])
    ) {
      return [this.lookup(block, args.inputs[1], scope)];
    }

    if (fn.blockType === 'hat') {
      const id = code.insertBlock(block);
      const node = expressions[fn.args.indexOf('body')];
      this.waiting.push(code.debug.later(scope, () => {
        const body = this.callback(node, scope, new Scope(scope, new Script()));
        code.root.blocks[id].next = body;

        if (body) {
          code.root.blocks[body].parent = id;
        }
      }));
      // hats can read these inputs later, so keep their temporaries out of the pool.
      scope.temporaries.values.splice(0, scope.temporaries.next);
      scope.temporaries.lists.splice(0, scope.temporaries.next);
      scope.temporaries.next = 0;

      return [scope.lastBlock];
    }

    if (block.opcode === 'control_wait_until' && scope.lastBlock !== before) {
      return [this.waitLoop(fn, expressions, args.inputs[0], scope)];
    }

    if (fn.blockType === 'reporter') {
      return [code.report(block, fn.resultType === 'boolean')];
    }

    if (
      block.opcode === 'control_stop' &&
      block.fields.STOP_OPTION[0] === 'this script'
    ) {
      return [code.procedures.stopThread(scope)];
    }

    if (block.opcode === 'control_delete_this_clone') {
      const body = scope.createChild();
      code.append(body, block);

      return [code.branch(scope, code.booleanLiteral(true), body)];
    }

    return [code.append(scope, block)];
  }

  /**
   * reads a variable of whichever sprite a name turns out to be.
   * some of them could keep it on the stage, so those get added once every sprite is built.
   * @param block - propertyOf block.
   * @param name - name of the sprite.
   * @param scope - scope receiving the lookup.
   * @returns the value that was found.
   */
  private lookup (block: BlockOptions, name: ScratchInput, scope: Scope) {
    const { code } = this;
    const property = String(block.fields.PROPERTY[0]);
    const who = code.capture(name, scope);
    const result = code.temporary(scope);
    block.inputs.OBJECT = [3, who[1], block.inputs.OBJECT[2]];
    this.lookups.push({
      id: code.write(result, code.report(block), scope),
      property,
      who,
      result
    });

    return code.read(result);
  }

  /**
   * waits for a condition that takes a few blocks to work out, checking it every tick.
   * @param fn - wait until binding.
   * @param expressions - call arguments holding the condition.
   * @param first - condition as it was before waiting.
   * @param scope - scope receiving the loop.
   * @returns the loop block id.
   */
  private waitLoop (
    fn: FunctionBinding,
    expressions: Expression[],
    first: ScratchInput,
    scope: Scope
  ) {
    const code = this.code;
    const body = scope.createChild();
    const [again] = this.arguments(fn, expressions, body).inputs;
    let ready = first;

    // a plain function leaves its answer in the same variable every time
    if (!Array.isArray(first[1]) || String(first) !== String(again)) {
      const variable = code.temporary(scope);
      code.write(variable, first, scope);
      code.write(variable, again, body);
      ready = code.read(variable);
    }

    const id = code.append(scope, {
      opcode: 'control_while',
      inputs: {
        CONDITION: code.not(ready)
      }
    });
    code.attachSubstack(id, 'SUBSTACK', body);
    code.openLoops.push(id);

    return id;
  }

  /**
   * fills in event callbacks once every name in the file exists.
   * @returns {void}
   */
  finishEvents () {
    for (const finish of this.waiting.splice(0)) {
      finish();
    }
  }

  /**
   * emits a callback's body into its own stack.
   * @param node - function given as the callback.
   * @param scope - scope of the call taking the callback.
   * @param body - scope receiving the body.
   * @returns the first block of the body.
   * @throws {Error} when the callback is not a function that works without arguments.
   */
  private callback (node: Expression, scope: Scope, body: Scope) {
    const callback = this.code.resolveBinding(node, scope);

    if (
      callback?.kind !== 'function' ||
      callback.args.some((_, i) => !callback.defaults?.[i]) ||
      callback.blockType !== 'command'
    ) {
      throw new Error('Block bodies require a function without parameters.');
    }

    this.invoke(callback, [], body, false);

    return body.firstBlock;
  }

  /**
   * writes out a color in full, since projects only load with all six digits.
   * @param text - color as written in the code.
   * @returns the color as #rrggbb.
   * @throws {Error} when the text is not a hex color.
   */
  private color (text: string) {
    const error = colorError(text);

    if (error) {
      throw new Error(error);
    }

    return text.replace(/^#(.)(.)(.)$/, '#$1$1$2$2$3$3');
  }

  /**
   * evaluates one argument of a claw function.
   * @param fn - function being called.
   * @param node - argument or default to evaluate.
   * @param index - which parameter it is for.
   * @param scope - scope receiving evaluation blocks.
   * @param [filled=false] - whether this is the parameter's default.
   * @returns its inputs, or a list or function that needs no inputs at all.
   */
  private operand (
    fn: FunctionBinding,
    node: Expression,
    index: number,
    scope: Scope,
    filled = false
  ): ScratchInput[] | ListBinding | FunctionBinding {
    const { code } = this;
    const callback = filled
      ? code.procedures.defaultCallback(fn, index)
      : code.callback(node, scope);

    if (callback) {
      return callback;
    }

    if (fn.structParams[index]) {
      return code.values(node, scope);
    }

    const operand = code.operand(node, scope);

    return isList(operand) ? operand : [operand];
  }

  /**
   * evaluates arguments in order and binds dropdowns, callbacks, and data names.
   * @param fn - binding describing the expected arguments.
   * @param expressions - arguments in source order.
   * @param scope - scope used for bindings and side effects.
   * @returns the evaluated inputs, dropdown fields, and body stacks.
   * @throws {Error} when a dropdown, data name, or callback is invalid.
   */
  private arguments (
    fn: FunctionBinding,
    expressions: Expression[],
    scope: Scope
  ): CallArguments {
    const code = this.code;
    const args: CallArguments = {
      inputs: [],
      fields: [],
      bodies: [],
      bound: {}
    };
    const { inputs, fields, bodies, bound } = args;
    const matched = this.match(fn, expressions);
    let offset = 0;

    for (const [i, kind] of fn.args.entries()) {
      const { node: expression, filled } = matched[i];
      const node = code.types.facts(expression).enumMember ?? expression;
      const literal =
        node.type === NodeType.NumberLiteral ||
        node.type === NodeType.StringLiteral ||
        node.type === NodeType.BooleanLiteral;
      const struct = fn.structParams?.[i];

      // calls through an untyped callback were not checked yet
      if (struct && !scope.internal && code.types.facts(node).struct !== struct) {
        throw new Error(`Expected a '${struct.name}' value.`);
      }

      if (
        literal &&
        (typeof kind !== 'number' || node.type !== NodeType.BooleanLiteral)
      ) {
        fields[i] = [node.value, null];
      }

      const dynamicBroadcast =
        kind === 'broadcast' && !literal && fn.blockType !== 'hat';

      if (typeof kind === 'number' || dynamicBroadcast) {
        if (
          typeof kind === 'number' &&
          literal &&
          node.type !== NodeType.BooleanLiteral
        ) {
          const text = String(node.value);
          inputs[i + offset] = [1, [kind, kind === 9 ? this.color(text) : text]];
          continue;
        }

        const next = filled
          ? scope.createGuest(fn.procedure.scope)
          : scope.createChild();
        let values: ScratchInput[];

        if (fn.procedure) {
          const evaluate = () => this.operand(fn, expression, i, next, filled);
          // mistakes in a default belong to the default, not to the call
          const operand = filled
            ? code.debug.at(expression, next, evaluate)
            : evaluate();

          if (Array.isArray(operand)) {
            values = operand;
          } else {
            bound[i] = operand;
            values = [];
          }
        } else {
          values = [code.value(node, next)];

          const [[mode, value]] = values;

          // an imported asset's name is already plain text here
          if (dynamicBroadcast && mode === 1 && Array.isArray(value)) {
            values = [[1, [11, ...code.broadcast(String(value[1]))]]];
          }
        }

        if (next.firstBlock) {
          inputs.forEach((input, index) => {
            inputs[index] = code.capture(input, scope);
          });
          code.extend(scope, next);
        }

        values.forEach((value, index) => {
          inputs[i + offset + index] = value;
        });
        offset += values.length - 1;
      } else if (kind === 'body') {
        // event bodies have to wait, they might use names from further down
        if (fn.blockType !== 'hat') {
          bodies[i] = this.callback(node, scope, scope.createChild());
        }
      } else if (kind === 'list' && node.type === NodeType.Identifier) {
        const list = scope.resolve(node.name);

        if (list?.kind !== 'list') {
          throw new Error('Expected a list.');
        }

        fields[i] = list.field;
      } else if (!literal) {
        throw new Error('Block dropdowns and data names require a literal value.');
      } else if (kind === 'field') {
        fields[i] = [String(node.value), null];
      } else if (kind === 'variable') {
        const variable = scope.resolve(String(node.value));

        if (variable?.kind !== 'variable' || !variable.storage) {
          throw new Error(`"${node.value}" is not a variable.`);
        }

        fields[i] = variable.storage;
      } else if (kind === 'broadcast') {
        fields[i] = code.broadcast(String(node.value));
        inputs[i] = [1, [11, ...fields[i]]];
      }
    }

    return args;
  }
}
