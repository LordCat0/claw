import type { Token } from '../types.ts';

/**
 * an error in the source text that keeps its position apart from its message.
 */
export default class ClawSyntaxError extends Error {
  reason: string;
  line: number;
  col: number;
  file?: string;

  /**
   * describes a syntax error, starting with its file when there is one.
   * @param reason - what is wrong, without the position.
   * @param position - line and column of the problem.
   * @param [file] - file the source came from.
   */
  constructor (reason: string, { line, col }: Pick<Token, 'line' | 'col'>, file?: string) {
    super(
      file
        ? `${file}:${line}:${col}: ${reason}`
        : `${reason} at line ${line}, col ${col}`
    );
    this.reason = reason;
    this.line = line;
    this.col = col;
    this.file = file;
  }
}
