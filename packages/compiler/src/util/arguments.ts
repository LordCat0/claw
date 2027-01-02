import type { FunctionDeclaration, FunctionExpression } from '../types.ts';

export interface Parameter {
  name: string;
  optional?: boolean;
}

/**
 * lists the parameters of a function and which ones a call can leave out.
 * @param node - function declaration or expression.
 * @returns the parameters in order.
 */
export function parametersOf (
  node: FunctionDeclaration | FunctionExpression
): Parameter[] {
  return node.params.map((name, i) => ({
    name,
    optional: !!(node.defaults?.[i] || node.optional?.[i])
  }));
}

/**
 * counts how many arguments a call needs before defaults can do the rest.
 * @param params - parameters of the function being called.
 * @returns the lowest number of arguments that works.
 */
export function requiredCount (params: Pick<Parameter, 'optional'>[]) {
  return params.map(param => !param.optional).lastIndexOf(true) + 1;
}

/**
 * checks that a call has the right number of arguments.
 * @param params - parameters of the function being called.
 * @param count - number of arguments in the call.
 * @returns what went wrong, or undefined.
 */
export function argumentProblem (params: Pick<Parameter, 'optional'>[], count: number) {
  const required = requiredCount(params);

  if (count >= required && count <= params.length) {
    return;
  }

  const expected = required < params.length
    ? `${required} to ${params.length}`
    : params.length;

  return `Function expects ${expected} arguments, got ${count}.`;
}
