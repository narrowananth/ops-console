/** `a "b c" d` into words. Inside double quotes, `""` is one `"`. */
export function splitCommand(text: string): string[] {
  return [...text.matchAll(/"((?:[^"]|"")*)"|'([^']*)'|(\S+)/g)].map(
    (match) => match[1]?.replaceAll('""', '"') ?? match[2] ?? match[3] ?? '',
  );
}

/** Words back into one line `splitCommand` reads as the same words. */
export function joinCommand(words: string[]): string {
  return words.map((word) => (/^$|[\s"']/.test(word) ? `"${word.replaceAll('"', '""')}"` : word)).join(' ');
}
