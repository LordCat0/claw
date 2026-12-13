import {
  NodeType,
  type Expression,
  type ScratchInput
} from '../types.ts';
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

  numeric (node: Expression) {
    const type = this.code.types.facts(node).expressionType;

    return (
      node.type === NodeType.NumberLiteral ||
      type === 'number' ||
      (typeof type === 'object' &&
        type.kind === 'literal' &&
        typeof type.value === 'number')
    );
  }

  private text (node: Expression) {
    return (
      node.type === NodeType.StringLiteral &&
      (node.value.trim() === '' || Number.isNaN(Number(node.value)))
    );
  }

  binary (
    operator: string,
    lhs: Expression,
    rhs: Expression,
    scope: Scope,
    left = this.code.value(lhs, scope)
  ) {
    const code = this.code;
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
      if (this.text(lhs) || this.text(rhs)) {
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
      default:
        return false;
    }
  }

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

  private join (left: ScratchInput, right: ScratchInput) {
    return this.code.reporter('operator_join', {
      STRING1: left,
      STRING2: right
    });
  }

  private dynamicSum (
    left: ScratchInput,
    right: ScratchInput,
    scope: Scope,
    checkLeft: boolean,
    checkRight: boolean
  ) {
    // Numeric strings still add. Only the genuinely ambiguous cases need both paths.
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
