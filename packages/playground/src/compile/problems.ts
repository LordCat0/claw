import type { Problem } from './protocol.ts';

const located = /^(?:.*?):(\d+):(\d+): (.*)$/s;
const trailing = /^(.*) at line (\d+), col (\d+)$/s;

/**
 * picks apart a compiler error into messages with line numbers.
 * @param error - whatever the compiler threw.
 * @param file - the file we care about, other files lose their location.
 * @returns one problem per line of the error.
 */
export function readProblems (error: unknown, file: string): Problem[] {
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

    const second = trailing.exec(line);

    if (second) {
      return {
        message: second[1],
        line: Number(second[2]),
        col: Number(second[3])
      };
    }

    return {
      message: line
    };
  });
}
