/**
 * weighs the typing mistakes between two names. wrong letters cost more than extra,
 * missing or swapped ones, and accidentally doubled letters cost less.
 * @param from - name that was written.
 * @param to - name to compare it with.
 * @returns how far apart the names are, or 0 when they match.
 */
function distance (from: string, to: string) {
  const rows = [Array.from({ length: to.length + 1 }, (_, index) => index)];

  for (let i = 1; i <= from.length; i++) {
    const doubled = from[i - 1] === from[i - 2];
    const row = [i];

    for (let j = 1; j <= to.length; j++) {
      const wrong = from[i - 1] !== to[j - 1];
      const swapped = i > 1 && from[i - 1] === to[j - 2] && from[i - 2] === to[j - 1];

      row.push(Math.min(
        rows[i - 1][j] + (doubled ? 0.5 : 1),
        row[j - 1] + 1,
        rows[i - 1][j - 1] + (wrong ? 1.5 : 0),
        swapped ? rows[i - 2][j - 2] + 1 : Infinity
      ));
    }

    rows.push(row);
  }

  return rows[from.length][to.length];
}

/**
 * finds the name someone most likely meant, to put after an error message.
 * @param name - misspelled name.
 * @param names - names that would have worked.
 * @returns a question to add to the message, or nothing when no name is close.
 */
export function suggest (name: string, names: string[]) {
  let closest = '';
  let fewest = Infinity;

  for (const candidate of names) {
    const mistakes = distance(name.toLowerCase(), candidate.toLowerCase());

    // short names look alike without meaning the same, so give them less room
    if (mistakes < fewest && mistakes <= Math.min(2, candidate.length * 0.3)) {
      closest = candidate;
      fewest = mistakes;
    }
  }

  return closest && ` Did you mean '${closest}'?`;
}
