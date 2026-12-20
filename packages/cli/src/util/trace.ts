import chalk from 'chalk';

const MAX_FRAMES = 12;

/**
 * tidies the "at file:line:col" lines a debug build writes after an error.
 * @param trace - trace lines, each starting with a line break and "  at ".
 * @returns the trace with repeats folded together, ready to print.
 */
export function formatTrace(trace: string) {
  const frames = trace.split('\n')
    .map(line => line.trim())
    .filter(line => line.startsWith('at '));
  const lines: string[] = [];

  for (let i = 0; i < frames.length;) {
    let repeats = 1;
    while (frames[i + repeats] === frames[i]) {
      repeats++;
    }

    lines.push(repeats > 1 ? `${frames[i]} (x${repeats})` : frames[i]);
    i += repeats;
  }

  const hidden = lines.length - MAX_FRAMES;
  if (hidden > 0) {
    lines.splice(MAX_FRAMES, hidden, `... ${hidden} more`);
  }

  return lines.map(line => chalk.dim(`\n  ${line}`)).join('');
}

/**
 * splits a printed debug error into its message and its trace.
 * @param text - console item that might hold a debug error.
 * @returns the message and formatted trace, or undefined when it is not one.
 */
export function parseError(text: string) {
  const start = text.indexOf('\n  at ');
  if (!text.startsWith('error: ') || start < 0) {
    return;
  }

  return {
    message: text.slice(0, start),
    trace: formatTrace(text.slice(start))
  };
}
