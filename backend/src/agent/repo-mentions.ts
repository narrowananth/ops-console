import { PULL_REQUEST_LINK, SESSION_LINK, splitElementPicks } from '@ops-console/shared';

/**
 * A `&name` token: `&` at the start of the text or after whitespace, an opening bracket or a quote, then name
 * characters. A dot is part of the name only when a name character follows, so a full stop ends the name. `&&` and a
 * `&` inside a word (`R&D`) name nothing.
 */
const MENTION = /(?<![^\s([{"'`])&((?:[A-Za-z0-9_-]|\.(?=[A-Za-z0-9_.-]))+)/g;

/**
 * The names the operator tagged with `&name` in `text`, in order of first appearance. A pull request's title, a
 * Session's title and a picked element's block are not their words.
 */
export function mentionedRepoNames(text: string): string[] {
  const words = splitElementPicks(text).text.replace(SESSION_LINK, 'x').replace(PULL_REQUEST_LINK, 'x');
  return [...new Set([...words.matchAll(MENTION)].map((match) => match[1] ?? ''))];
}
