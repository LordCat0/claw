import ClawSyntaxError from 'compiler/src/util/syntax-error.ts';
import type { Problem } from './protocol.ts';

const located = /^(?:.*?):(\d+):(\d+): (.*)$/s;

/**
 * picks apart a compiler error into messages with line numbers.
 * @param error - whatever the compiler threw.
 * @param file - the file we care about, other files lose their location.
 * @returns one problem per line of the error.
 */
export function readProblems (error: unknown, file: string): Problem[] {
  if (error instanceof ClawSyntaxError && error.file === file) {
    return [{
      message: error.reason,
      line: error.line,
      col: error.col
    }];
  }

  const text = error instanceof Error ? error.message : String(error);

  return text.split('\n').filter(Boolean).map(line => {
    const first = located.exec(line);

    if (first && line.startsWith(file + ':')) {
      return {
        message: first[3],
        line: Number(first[1]),
        col: Number(first[2])
      };
    }

    return {
      message: line
    };
  });
}
