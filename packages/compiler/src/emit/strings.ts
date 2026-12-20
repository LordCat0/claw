import {
  NodeType,
  type Expression,
  type ScratchInput
} from '../types.ts';
import type Scope from './scope.ts';
import type Generator from './generator.ts';

type Access = Extract<Expression, { type: 'IndexExpression' | 'MemberExpression' }>;

export default class Strings {
  private code: Generator;

  constructor (code: Generator) {
    this.code = code;
  }

  /**
   * reads a letter or the length of a string.
   * @param node - string index or property access.
   * @param scope - scope receiving evaluation blocks.
   * @returns the letter or length input.
   * @throws {Error} when the property is not a string property.
   */
  read (node: Access, scope: Scope): ScratchInput {
    if (node.type === NodeType.MemberExpression) {
      if (node.property !== 'length') {
        throw new Error(`Strings have no "${node.property}" property.`);
      }

      return this.code.reporter('operator_length', {
        STRING: this.code.value(node.object, scope)
      });
    }

    const [text, letter] = this.operands(node.object, node.index, scope);

    return this.code.reporter('operator_letter_of', {
      LETTER: letter,
      STRING: text
    });
  }

  /**
   * emits a string method call.
   * @param object - string the method is called on.
   * @param name - method name.
   * @param args - unevaluated method arguments.
   * @param scope - scope receiving evaluation blocks.
   * @returns the method result input.
   * @throws {Error} when the method or its arguments are invalid.
   */
  call (object: Expression, name: string, args: Expression[], scope: Scope) {
    if (name !== 'contains') {
      throw new Error(`Unknown string method "${name}".`);
    }

    if (args.length !== 1) {
      throw new Error('Invalid number of arguments for string.contains.');
    }

    const [text, part] = this.operands(object, args[0], scope, false);

    return this.code.reporter('operator_contains', {
      STRING1: text,
      STRING2: part
    });
  }

  /**
   * evaluates a string and a second operand in order, turning an index into a letter number.
   * @param object - string expression.
   * @param other - index or argument expression.
   * @param scope - scope receiving evaluation blocks.
   * @param [index=true] - whether the second operand is a zero based index.
   * @returns the string input and the second input.
   */
  private operands (
    object: Expression,
    other: Expression,
    scope: Scope,
    index = true
  ) {
    const code = this.code;
    let text = code.value(object, scope);
    const next = scope.createChild();
    const value = index ? this.position(other, next) : code.value(other, next);

    // grab the string first in case the other side changes it
    if (next.firstBlock) {
      text = code.capture(text, scope);
      code.extend(scope, next);
    }

    return [text, value];
  }

  /**
   * turns a zero based index into scratch's one based letter number.
   * @param node - index expression.
   * @param scope - scope receiving evaluation blocks.
   * @returns the letter number input.
   */
  private position (node: Expression, scope: Scope) {
    const code = this.code;
    let shift = 1;

    // s[i - 1] already did half the work, so just cancel it out
    if (
      node.type === NodeType.BinaryExpression &&
      node.right.type === NodeType.NumberLiteral &&
      Number.isFinite(node.right.value) &&
      (node.operator === '-' ||
        (node.operator === '+' && code.operators.numeric(node.left)))
    ) {
      shift += node.operator === '-' ? -node.right.value : node.right.value;
      node = node.left;
    }

    const value = code.value(node, scope);
    const literal = code.literalNumber(value);

    if (Number.isFinite(literal)) {
      return code.number(literal + shift);
    }

    if (shift === 0) {
      return value;
    }

    return code.reporter(shift < 0 ? 'operator_subtract' : 'operator_add', {
      NUM1: value,
      NUM2: code.number(Math.abs(shift))
    });
  }
}
