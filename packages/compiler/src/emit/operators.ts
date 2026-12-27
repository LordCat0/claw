import {
  NodeType,
  type BinaryExpression,
  type Expression,
  type ScratchInput,
  type Statement,
  type TemplateLiteral
} from '../types.ts';
import { isNumber } from '../check/values.ts';
import type Scope from './scope.ts';
import type Generator from './generator.ts';

const arithmetic: Record<string, string> = {
  '+': 'operator_add',
  '-': 'operator_subtract',
  '*': 'operator_multiply',
  '/': 'operator_divide',
  '%': 'operator_mod'
};
const comparison: Record<string, string> = {
  '>': 'operator_gt',
  '<': 'operator_lt',
  '==': 'operator_equals',
  '!=': 'operator_equals',
  '<=': 'operator_gt',
  '>=': 'operator_lt'
};

export default class Operators {
  private code: Generator;

  constructor (code: Generator) {
    this.code = code;
  }

  /**
   * checks whether syntax or type facts guarantee a numeric value.
   * @param node - operand to inspect.
   * @returns whether it is known to produce a number.
   */
  numeric (node: Expression) {
    const type = this.code.types.facts(node).expressionType;

    return node.type === NodeType.NumberLiteral || isNumber(type);
  }

  /**
   * checks for a literal that could never pass the runtime number check.
   * @param node - operand to inspect.
   * @returns whether it is a string literal that doesn't look like a number.
   */
  private text (node: Expression) {
    return (
      node.type === NodeType.StringLiteral &&
      (node.value.trim() === '' || Number.isNaN(Number(node.value)))
    );
  }

  /**
   * evaluates operands in order and chooses the matching scratch operator.
   * @param node - binary expression or compound assignment being emitted.
   * @param lhs - left operand expression.
   * @param rhs - right operand expression.
   * @param scope - scope receiving evaluation blocks.
   * @param [left] - already evaluated left input, if available.
   * @returns the operator's result input.
   */
  binary (
    node: BinaryExpression | Extract<Statement, { type: 'Assignment' }>,
    lhs: Expression,
    rhs: Expression,
    scope: Scope,
    left = this.code.value(lhs, scope)
  ) {
    const code = this.code;
    const { operator } = node;
    const next = scope.createChild();
    const right = code.value(rhs, next);

    if (operator === '&&' || operator === '||') {
      return this.logical(operator === '&&', left, right, scope, next, rhs);
    }

    if (next.firstBlock) {
      left = code.capture(left, scope);
      code.extend(scope, next);
    }

    if (operator === '+' && !scope.internal) {
      if (code.types.facts(node).joins || this.text(lhs) || this.text(rhs)) {
        return this.join(left, right);
      }

      const checkLeft = !this.numeric(lhs);
      const checkRight = !this.numeric(rhs);

      if (checkLeft || checkRight) {
        return this.dynamicSum(left, right, scope, checkLeft, checkRight);
      }
    }

    if (arithmetic[operator]) {
      return code.reporter(arithmetic[operator], {
        NUM1: left,
        NUM2: right
      });
    }

    const result = code.reporter(comparison[operator], {
      OPERAND1: left,
      OPERAND2: right
    });

    return ['!=', '<=', '>='].includes(operator) ? code.not(result) : result;
  }

  /**
   * checks whether an expression only uses literals, names, and operators.
   * @param node - expression to inspect.
   * @returns whether it only uses literals, names, and operators.
   */
  private pure (node: Expression): boolean {
    switch (node.type) {
      case NodeType.BinaryExpression:
        return this.pure(node.left) && this.pure(node.right);
      case NodeType.UnaryExpression:
        return this.pure(node.value);
      case NodeType.NumberLiteral:
      case NodeType.StringLiteral:
      case NodeType.BooleanLiteral:
      case NodeType.Identifier:
        return true;
      case NodeType.MemberExpression:
        return !!this.code.types.facts(node).exported;
      default:
        return false;
    }
  }

  /**
   * skips the right operand when needed to avoid unwanted side effects.
   * @param and - whether this is logical and rather than logical or.
   * @param left - evaluated left input.
   * @param right - right input built in the next scope.
   * @param scope - scope receiving the result and branch blocks.
   * @param next - pending side effects from the right operand.
   * @param rhs - right expression used to check for side effects.
   * @returns the boolean result input.
   */
  private logical (
    and: boolean,
    left: ScratchInput,
    right: ScratchInput,
    scope: Scope,
    next: Scope,
    rhs: Expression
  ) {
    const code = this.code;
    const rightBlock = code.root.blocks[String(right[1])];
    const sensor =
      rightBlock?.opcode.startsWith('sensing_') &&
      Object.keys(rightBlock.inputs).length === 0;

    if (!next.firstBlock && (scope.internal || sensor || this.pure(rhs))) {
      return code.reporter(and ? 'operator_and' : 'operator_or', {
        OPERAND1: code.boolean(left),
        OPERAND2: code.boolean(right)
      });
    }

    const result = code.temporary(scope);
    code.write(result, code.boolean(left), scope);

    const condition = code.equals(code.read(result), [
      1,
      [10, and ? 'true' : 'false']
    ]);
    code.write(result, code.boolean(right), next);
    code.branch(scope, condition, next);

    return code.read(result);
  }

  /**
   * glues a template's text and values together, skipping any empty text.
   * @param node - template literal to emit.
   * @param scope - scope receiving evaluation blocks.
   * @returns the joined text input.
   */
  template (node: TemplateLiteral, scope: Scope) {
    const code = this.code;
    const text = (value: string): ScratchInput | undefined => {
      if (value) {
        return [1, [10, value]];
      }
    };
    let result = text(node.quasis[0]);

    node.expressions.forEach((expression, index) => {
      const next = scope.createChild();
      const value = code.value(expression, next);

      // grab what we have so far before the next part gets a chance to change it
      if (next.firstBlock) {
        if (result) {
          result = code.capture(result, scope);
        }

        code.extend(scope, next);
      }

      result = result ? this.join(result, value) : value;

      const after = text(node.quasis[index + 1]);

      if (after) {
        result = this.join(result, after);
      }
    });

    return result ?? [1, [10, '']];
  }

  private join (left: ScratchInput, right: ScratchInput) {
    return this.code.reporter('operator_join', {
      STRING1: left,
      STRING2: right
    });
  }

  /**
   * chooses numeric addition or text joining by checking the values at runtime.
   * @param left - evaluated left input.
   * @param right - evaluated right input.
   * @param scope - scope receiving the numeric check and branches.
   * @param checkLeft - whether the left value needs a numeric check.
   * @param checkRight - whether the right value needs a numeric check.
   * @returns the sum or joined text input.
   */
  private dynamicSum (
    left: ScratchInput,
    right: ScratchInput,
    scope: Scope,
    checkLeft: boolean,
    checkRight: boolean
  ) {
    // nobody knows the types here, so numeric text still adds
    const code = this.code;
    const result = code.temporary(scope);
    code.write(result, left, scope);
    left = code.read(result);
    right = code.capture(right, scope);

    const numeric = (value: ScratchInput) =>
      code.equals(
        value,
        code.reporter('operator_add', {
          NUM1: value,
          NUM2: code.number(0)
        })
      );
    const condition =
      checkLeft && checkRight
        ? code.reporter('operator_and', {
            OPERAND1: numeric(left),
            OPERAND2: numeric(right)
          })
        : numeric(checkLeft ? left : right);
    const sum = scope.createChild();
    const text = scope.createChild();
    code.change(result, right, sum);
    code.write(result, this.join(left, right), text);
    code.branch(scope, condition, sum, text);

    return code.read(result);
  }
}
