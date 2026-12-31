/** A script prints each of its parts after a line `@@name`. */
export function sections(text: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  let lines: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('@@')) {
      lines = [];
      found.set(line.slice(2), lines);
    } else if (line.trim() !== '') lines.push(line);
  }
  return found;
}

export function numberIn(text: string | undefined): number | null {
  const value = Number.parseFloat(text ?? '');
  return Number.isFinite(value) ? value : null;
}
