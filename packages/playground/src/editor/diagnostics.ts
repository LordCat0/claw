import type { Text } from '@codemirror/state';
import type { Diagnostic } from '@codemirror/lint';
import type { Problem } from '../compile/protocol.ts';

/**
 * turns compiler problems into squiggles under the right bit of code.
 * @param problems - problems from the compiler.
 * @param doc - the document they belong to.
 * @returns diagnostics for codemirror.
 */
export function toDiagnostics (problems: Problem[], doc: Text): Diagnostic[] {
  return problems.map(problem => {
    if (!problem.line) {
      return {
        from: 0,
        to: Math.min(doc.length, doc.line(1).length),
        severity: 'error',
        message: problem.message
      };
    }

    // problems past the last line (like a missing brace) point at the very end
    if (problem.line > doc.lines) {
      return {
        from: doc.length,
        to: doc.length,
        severity: 'error',
        message: problem.message
      };
    }

    const line = doc.line(problem.line);
    const from = Math.min(line.from + problem.col - 1, line.to);
    const word = /^\w+/.exec(line.text.slice(from - line.from))?.[0];
    const to = Math.min(from + (word?.length || 1), line.to);

    return {
      from,
      to: Math.max(to, from),
      severity: 'error',
      message: problem.message
    };
  });
}
