/**
 * The control sequences a program sends to ask its terminal something: its kind (DA1, DA2, DA3), the cursor position
 * and status (DSR), a mode (DECRQM), its version (XTVERSION), the keyboard protocol (kitty), the window size, a colour
 * (OSC 4, 10, 11, 12) and a setting or capability (DECRQSS, XTGETTCAP). A viewer's xterm answers each one it is
 * written, as input to the program.
 */
const QUERY =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal escape sequences
  /\u001b\[(?:[>=]?0?c|\??[56]n|\??\d*\$p|>0?q|\?u|1[4689]t)|\u001b\](?:1[0-2]|4;\d+);\?(?:\u0007|\u001b\\)|\u001bP[$+]q[^\u001b\u0007]*(?:\u0007|\u001b\\)/g;

/** Most query text a process keeps for the next viewer while none watches. */
export const MAX_WAITING_QUERIES = 4096;

/**
 * `data` without its queries, for the output kept for a later viewer, and the queries it held. Kept output written to
 * a late viewer must not ask again: the answers would reach a program that asked long ago, as stray typed text.
 */
export function splitQueries(data: string): { kept: string; queries: string[] } {
  const queries: string[] = [];
  const kept = data.replace(QUERY, (query) => {
    queries.push(query);
    return '';
  });
  return { kept, queries };
}

/** `waiting` with `more` after it, its oldest queries dropped past `MAX_WAITING_QUERIES` characters. */
export function queueQueries(waiting: string[], more: string[]): string[] {
  const all = [...waiting, ...more];
  let length = all.reduce((total, query) => total + query.length, 0);
  while (length > MAX_WAITING_QUERIES && all.length > 0) length -= all.shift()?.length ?? 0;
  return all;
}
