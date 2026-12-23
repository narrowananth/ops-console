import type { SkillMenuItem } from '@ops-console/shared';

/** How far a match sits from the best: lower ranks first. Name matches come before description matches. */
type Bases = { exact: number; prefix: number; boundary: number; includes: number; fuzzy?: number };

const NAME: Bases = { exact: 0, prefix: 2, boundary: 4, includes: 6, fuzzy: 100 };
const DESCRIPTION: Bases = { exact: 30, prefix: 32, boundary: 34, includes: 36 };

/** A word starts after one of these. */
const BOUNDARY = /[\s\-_/:]/;

const lengthPenalty = (value: string, query: string) => Math.min(64, Math.max(0, value.length - query.length));

/**
 * The letters of `query` in order inside `value`, with gaps allowed: `cvcm` finds `caveman-commit`. Null when they are
 * not all there; else a cost that grows with where the match starts, the gaps and how much longer `value` is.
 */
function subsequence(value: string, query: string): number | null {
  let from = 0;
  let first = -1;
  let previous = -1;
  let gaps = 0;
  for (const char of query) {
    const at = value.indexOf(char, from);
    if (at === -1) return null;
    if (first === -1) first = at;
    if (previous !== -1) gaps += at - previous - 1;
    previous = at;
    from = at + 1;
  }
  return first * 2 + gaps * 3 + lengthPenalty(value, query);
}

function score(value: string, query: string, bases: Bases): number | null {
  if (value === '') return null;
  if (value === query) return bases.exact;
  if (value.startsWith(query)) return bases.prefix + lengthPenalty(value, query);
  let at = value.indexOf(query);
  const firstAt = at;
  while (at !== -1) {
    if (at > 0 && BOUNDARY.test(value[at - 1] ?? '')) return bases.boundary + at * 2 + lengthPenalty(value, query);
    at = value.indexOf(query, at + 1);
  }
  if (firstAt !== -1) return bases.includes + firstAt * 2 + lengthPenalty(value, query);
  if (bases.fuzzy === undefined) return null;
  const fuzzy = subsequence(value, query);
  return fuzzy === null ? null : bases.fuzzy + fuzzy;
}

/** How well `item` matches `query` (lowercase, trimmed): null when it does not. */
export function skillScore(item: SkillMenuItem, query: string): number | null {
  const scores = [
    score(item.name.toLowerCase(), query, NAME),
    score(item.description.toLowerCase(), query, DESCRIPTION),
  ].filter((one): one is number => one !== null);
  return scores.length === 0 ? null : Math.min(...scores);
}

/**
 * The items that match `query`, best first (t3code's fuzzy skill search): an exact name, a name that starts with it, a
 * word inside a name, a name that holds it, then descriptions the same way, then names that hold its letters in
 * order. A tie keeps `tieBreak`'s order.
 */
export function searchSkills(
  items: SkillMenuItem[],
  query: string,
  tieBreak: (a: SkillMenuItem, b: SkillMenuItem) => number,
): SkillMenuItem[] {
  return items
    .flatMap((item) => {
      const found = skillScore(item, query);
      return found === null ? [] : [{ item, found }];
    })
    .sort((a, b) => a.found - b.found || tieBreak(a.item, b.item))
    .map(({ item }) => item);
}
