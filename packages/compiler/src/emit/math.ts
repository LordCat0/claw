import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import ASTBuilder from '../ast.ts';
import Tokenizer from '../tokenizer.ts';
import { globals } from '../blocks/index.ts';
import { NodeType, type ScratchInput } from '../types.ts';
import Scope from './scope.ts';
import type Generator from './generator.ts';

const mathRuntimePath = fileURLToPath(
  new URL('../internal/math.claw', import.meta.url)
);

/**
 * calls math functions that are written in claw, since scratch has no block for them.
 */
export default class MathHelpers {
  private code: Generator;
  private helpers?: Scope;

  constructor (code: Generator) {
    this.code = code;
  }

  /**
   * parses the math helpers the first time one is needed.
   * @returns the scope holding every helper.
   */
  private load () {
    if (this.helpers) {
      return this.helpers;
    }

    const source = fs.readFileSync(mathRuntimePath, 'utf8');
    const program = new ASTBuilder().build(new Tokenizer().tokenize(source));
    this.helpers = new Scope();
    this.helpers.internal = true;
    Object.assign(this.helpers.bindings, globals);

    for (const node of program.body) {
      if (node.type === NodeType.FunctionDeclaration) {
        this.code.procedures.bind(node, this.helpers);
      }
    }

    return this.helpers;
  }

  /**
   * calls a math helper without any screen refresh.
   * @param name - helper name.
   * @param args - already evaluated numbers.
   * @param scope - scope receiving the call block.
   * @returns the helper's result.
   */
  call (name: string, args: ScratchInput[], scope: Scope) {
    const helper = this.load().resolve(name);

    if (helper?.kind !== 'function') {
      throw new Error('Expected a math helper.');
    }

    const result = this.code.procedures.invoke(helper, args, scope, true);

    return (result as ScratchInput[])[0];
  }
}
