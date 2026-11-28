/**
 * A `&name` token: `&` at the start of the text or after whitespace, an opening bracket or a quote, then name
 * characters. A dot is part of the name only when a name character follows, so a full stop ends the name. `&&` and a
 * `&` inside a word (`R&D`) name nothing.
 */
const MENTION = /(?<![^\s([{"'`])&((?:[A-Za-z0-9_-]|\.(?=[A-Za-z0-9_.-]))+)/g;

/** The names the operator tagged with `&name` in `text`, in order of first appearance. */
export function mentionedRepoNames(text: string): string[] {
  return [...new Set([...text.matchAll(MENTION)].map((match) => match[1] ?? ''))];
}
