import { sourceOf } from '../ast.ts';
import data from '../blocks/categories/data.ts';
import testing from '../blocks/testing.ts';
import {
  NodeType,
  type BlockOptions,
  type CallArguments,
  type Expression,
  type ForStatement,
  type ScratchInput,
  type Statement,
  type VariableBinding
} from '../types.ts';
import { declaredLater, findDeclaration } from '../util/declared-later.ts';
import type Generator from './generator.ts';
import type { default as Scope, SourceFrame } from './scope.ts';

const TRACE_PREFIX = '\n  at ';

type Identifier = Extract<Expression, { type: 'Identifier' }>;

// an error that already knows which line to blame
class LocatedError extends Error {
  early?: EarlyUse;
}

// a name that was needed before the code declaring it
interface EarlyUse {
  name: string;
  statement: Statement;
  // where the name is declared
  scope: Scope;
  // code that needed it
  source?: SourceFrame;
}

/**
 * remembers where code came from and writes it down in debug builds.
 * release builds never ask it for blocks, so they stay just as small.
 */
export default class Debug {
  readonly enabled: boolean;
  private code: Generator;
  private node?: object;
  private site?: VariableBinding;

  constructor (code: Generator, enabled: boolean) {
    this.code = code;
    this.enabled = enabled;
  }

  /**
   * points every error made while emitting at a node, at compile time and in traces.
   * nodes with no position (like ones a folding pass made up) keep the outer one.
   * @template T - result of the emit work.
   * @param node - syntax node being emitted.
   * @param scope - scope the node is emitted in.
   * @param emit - work to run while pointing at the node.
   * @returns whatever the emit work returns.
   * @throws {LocatedError} when the emit work fails in user code.
   */
  at<T> (node: object, scope: Scope, emit: () => T): T {
    const { location } = sourceOf(node);

    if (!location) {
      return emit();
    }

    const previous = this.node;
    this.node = node;

    try {
      return emit();
    } catch (error) {
      if (!scope.source) {
        throw error;
      }

      const place = `${scope.source.path}:${location.line}:${location.col}: `;
      let located = error as LocatedError;

      if (!(error instanceof LocatedError)) {
        const reason = error instanceof Error ? error.message : String(error);
        located = new LocatedError(place + reason, {
          cause: error
        });
        located.early = this.early(node, scope);
      }

      const advice = this.advice(located.early, node, scope);

      throw advice
        ? new LocatedError(place + advice, {
            cause: error
          })
        : located;
    } finally {
      this.node = previous;
    }
  }

  /**
   * finds a name in an expression or statement that gets declared later on.
   * @param node - syntax node to search, leaving out any code blocks inside it.
   * @param scope - scope the node is emitted in.
   * @returns the first name used too early, or undefined.
   */
  early (node: object, scope: Scope): EarlyUse | undefined {
    if ('type' in node) {
      if (node.type === NodeType.Identifier) {
        const { name } = node as Identifier;
        const found = !scope.resolve(name) && findDeclaration(name, scope);

        return found ? { ...found, name, source: scope.source } : undefined;
      }

      // the loop's own variables are gone by now, but they were there
      if (node.type === NodeType.ForStatement) {
        scope = scope.createChild();

        for (const init of (node as ForStatement).init) {
          if (init.type === NodeType.VarDeclaration) {
            scope.define(init.name, {
              kind: 'variable'
            });
          }
        }
      }
    }

    for (const [key, child] of Object.entries(node)) {
      const found =
        key !== 'body' && child && typeof child === 'object' && this.early(child, scope);

      if (found) {
        return found;
      }
    }
  }

  /**
   * explains what to move when a name is used before its declaration.
   * @param early - name that was needed too early, if that is what went wrong.
   * @param node - syntax node being emitted.
   * @param scope - scope the node is emitted in.
   * @returns the explanation, or undefined when moving this node would not help.
   */
  private advice (early: EarlyUse | undefined, node: object, scope: Scope) {
    // only code next to the declaration can move below it, not code in a function
    if (!early || early.scope.procedure !== scope.procedure) {
      return;
    }

    const later = declaredLater(early.statement, sourceOf(node).location);
    const call = 'type' in node && node.type === NodeType.CallExpression;
    const { name, source } = early;
    const user = source.label?.startsWith('fn ') ? `"${source.label.slice(3)}"` : 'This';

    return (
      later &&
      (source === scope.source
        ? `"${name}" ${later}`
        : `${user} uses "${name}", which ${later}`) +
        ` Move this${call ? ' call' : ''} below it.`
    );
  }

  /**
   * saves work for later without losing track of the current node.
   * @param scope - scope the work is emitted in.
   * @param emit - work to run later.
   * @returns a function that runs the work as if no time had passed.
   */
  later (scope: Scope, emit: () => void) {
    const { node } = this;

    return () => node ? this.at(node, scope, emit) : emit();
  }

  /**
   * describes the current node as one trace line.
   * @param scope - scope the node is emitted in.
   * @returns the trace line, or undefined outside debug builds and user code.
   */
  private frame (scope: Scope) {
    const location = this.node && sourceOf(this.node).location;

    if (!this.enabled || !scope.source || !location) {
      return;
    }

    const { file, label } = scope.source;
    const suffix = label ? ` (in ${label})` : '';

    return `${TRACE_PREFIX}${file}:${location.line}:${location.col}${suffix}`;
  }

  here (scope: Scope) {
    const frame = this.frame(scope);

    return frame === undefined ? undefined : this.text(frame);
  }

  /**
   * starts a fresh trace at a throw that leaves the current function.
   * @param scope - scope holding the throw.
   * @returns {void}
   */
  start (scope: Scope) {
    const frame = this.here(scope);

    if (frame) {
      this.code.write(this.trace(scope), frame, scope);
    }
  }

  /**
   * adds the current call site to a trace that is passing through.
   * @param scope - scope holding the call.
   * @returns the longer trace, or undefined when there is nothing to add.
   */
  unwind (scope: Scope) {
    const frame = this.here(scope);

    if (frame) {
      return this.join(this.code.read(this.trace(scope)), frame);
    }
  }

  /**
   * drops a breadcrumb as an error leaves a function through a call.
   * @param scope - exit branch after the call.
   * @returns {void}
   */
  pass (scope: Scope) {
    const trace = this.unwind(scope);

    if (trace) {
      this.code.write(this.trace(scope), trace, scope);
    }
  }

  /**
   * remembers which user line called a list helper, for when the helper gives up.
   * @param scope - user scope calling the helper.
   * @returns {void}
   */
  mark (scope: Scope) {
    const frame = this.here(scope);

    if (frame) {
      this.site ??= this.code.variable('$site');
      this.code.write(this.site, frame, scope);
    }
  }

  /**
   * builds the block that reports an uncaught error.
   * @param value - error value.
   * @param [trace] - trace lines to show under the error.
   * @returns the report block.
   */
  report (value: ScratchInput, trace?: ScratchInput): BlockOptions {
    const code = this.code;

    if (!trace) {
      const report = code.testing ? testing.fail : data.globals.print;

      return report.create(this.args(value), code);
    }

    const message = this.join(this.text('error: '), value);

    if (code.testing) {
      const block: BlockOptions = testing.fail.create(this.args(message), code);
      block.inputs.WHERE = trace;

      return block;
    }

    return data.globals.print.create(
      this.args(this.join(message, trace)),
      code
    );
  }

  /**
   * builds the report for a list helper that hit a bad index or length.
   * @param message - what went wrong.
   * @returns the report block.
   */
  fault (message: ScratchInput): BlockOptions {
    if (!this.enabled) {
      return data.globals.print.create(this.args(message), this.code);
    }

    this.site ??= this.code.variable('$site');

    return this.report(message, this.code.read(this.site));
  }

  /**
   * tags an assertion with the line it came from.
   * @param block - clawtest check block.
   * @param scope - scope holding the assertion.
   * @returns {void}
   */
  check (block: BlockOptions, scope: Scope) {
    const frame = this.here(scope);

    if (frame) {
      block.inputs.WHERE = frame;
    }
  }

  private trace (scope: Scope) {
    return (scope.script.trace ??= this.code.variable('$trace'));
  }

  private args (input: ScratchInput): CallArguments {
    return {
      inputs: [input],
      bodies: [],
      fields: []
    };
  }

  private text (value: string): ScratchInput {
    return [1, [10, value]];
  }

  private join (left: ScratchInput, right: ScratchInput) {
    return this.code.reporter('operator_join', {
      STRING1: left,
      STRING2: right
    });
  }
}
