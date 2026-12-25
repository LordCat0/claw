/**
 * checks a color the way it was written in the code, short ones like #f00 are fine too.
 * @param text - color as written in the code.
 * @returns the error message, or nothing when it is a hex color.
 */
export function colorError (text: string) {
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(text)) {
    return `"${text}" is not a color, use hex like "#ff0000" or "#f00".`;
  }
}
