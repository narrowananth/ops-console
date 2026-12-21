/**
 * How the command palette ranks what it lists, after t3code's `packages/shared/src/paletteSearch.ts`: a query's words
 * each match a whole word, a word start, joined words ("vscode" for "VS Code"), the inside of a word in a Session title,
 * or, when nothing matched at a word start, a word with one typo. Matches fall into classes, and use only reorders a
 * class: typing more never makes a weaker match jump above a stronger one.
 */

export type SearchRange = { start: number; end: number };

/** Two words inside a whole field of the query's own words. */
const WHOLE_WORD = 1;
/** The bonus for a name equal to the whole query lifts a whole word to this. */
const WHOLE_NAME = 1.5;
const MID_WORD = 0.3;
const TYPO = 0.45;
/** Whole words typed together: exact, so above typos and mid-word hits, below a word start. */
const JOINED_WORDS = 0.6;
/** A match only in hidden keywords never lifts its group above one whose name matches. */
const KEYWORD_QUALITY = 0.65;
/** Below this, keyword prefixes match too much ("co" would list most settings); a keyword typed whole still counts. */
const KEYWORD_QUERY_MIN_LENGTH = 4;
/** A word of a query shorter than this never earns the whole-words tier. */
const WHOLE_WORDS_MIN_LENGTH = 3;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Activity recency halves every two weeks. */
const RECENCY_HALF_LIFE_MS = 14 * DAY_MS;
/** Use reorders matches of about the same quality, never more than this. */
const USE_BOOST_LIMIT = 2.5;
const PINNED_BOOST = 0.15;
const SETTLED_PENALTY = 0.15;

/** Palette limits: Sessions in a search, and the best rows other groups show beside matching Sessions. */
export const PALETTE_SESSION_LIMIT = 20;
export const PALETTE_SECONDARY_LIMIT = 3;
export const PALETTE_MESSAGE_LIMIT = 10;

const FILLER_WORDS = new Set(['a', 'an', 'and', 'for', 'in', 'of', 'on', 'the', 'to', 'with']);
const COMBINING_MARKS = /[̀-ͯ]/g;
const ALPHANUMERIC = /[\p{L}\p{N}]/u;
const DIGIT = /\p{N}/u;
const LOWERCASE = /\p{Ll}/u;
const UPPERCASE = /\p{Lu}/u;
const LETTER = /\p{L}/u;
const STROKE_LETTERS: Readonly<Record<string, string>> = { ł: 'l', ø: 'o', đ: 'd', ð: 'd', ħ: 'h', ı: 'i' };

function foldCharacter(character: string): string {
  // A typed straight apostrophe finds a curly one.
  return character
    .normalize('NFKD')
    .replace(COMBINING_MARKS, '')
    .toLowerCase()
    .replace('ς', 'σ')
    .replace(/[‘’]/, "'")
    .replace(/[łøđðħı]/, (letter) => STROKE_LETTERS[letter] ?? letter);
}

/**
 * `text` with case and accents folded one UTF-16 unit at a time, so offsets still read from `text` and a highlight
 * needs no mapping. A letter that folds to more or less than one unit ("ß") stays as it is.
 */
function foldInPlace(text: string): string {
  return text
    .replace(/[\u0080-￿]/g, (character) => {
      const folded = foldCharacter(character);
      return folded.length === 1 ? folded : character;
    })
    .toLowerCase();
}

/** Chinese and Japanese text has no spaces, so each ideograph or kana starts a word. */
function isCjk(character: string): boolean {
  const code = character.codePointAt(0) ?? 0;
  return (
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff)
  );
}

/**
 * Whether `character` starts a word: after a non-letter, at a camelCase or digit boundary, at the last capital of an
 * acronym ("JSONSchema"), or at any Chinese or Japanese character. A possessive ("Julius's") does not.
 */
function isWordStart(beforePrevious: string, previous: string, character: string, next: string): boolean {
  if (!ALPHANUMERIC.test(character)) return false;
  if ((previous === "'" || previous === '’') && ALPHANUMERIC.test(beforePrevious)) return false;
  return (
    previous === '' ||
    !ALPHANUMERIC.test(previous) ||
    (LOWERCASE.test(previous) && UPPERCASE.test(character)) ||
    (UPPERCASE.test(previous) && UPPERCASE.test(character) && LOWERCASE.test(next)) ||
    DIGIT.test(previous) !== DIGIT.test(character) ||
    isCjk(character)
  );
}

type SearchField = { text: string; wordStarts: Uint8Array; starts: number[] };

const fieldCache = new Map<string, SearchField>();
const FIELD_CACHE_LIMIT = 20_000;

function prepareField(source: string): SearchField {
  const cached = fieldCache.get(source);
  if (cached) return cached;
  if (fieldCache.size >= FIELD_CACHE_LIMIT) {
    const oldest = fieldCache.keys().next().value;
    if (oldest !== undefined) fieldCache.delete(oldest);
  }
  const wordStarts = new Uint8Array(source.length);
  const starts: number[] = [];
  for (let index = 0; index < source.length; index++) {
    if (isWordStart(source[index - 2] ?? '', source[index - 1] ?? '', source[index] ?? '', source[index + 1] ?? '')) {
      wordStarts[index] = 1;
      starts.push(index);
    }
  }
  const field = { text: foldInPlace(source), wordStarts, starts };
  fieldCache.set(source, field);
  return field;
}

const QUOTE_OR_SPACE = /["'`“”‘’\s]/;
const DOUBLE_QUOTE = /["“”]/;

/** Without the quotes and spaces around it, so a query's words never start or end with a quote. */
function unwrapQuery(query: string): string {
  let start = 0;
  let end = query.length;
  while (start < end && QUOTE_OR_SPACE.test(query[start] ?? '')) start++;
  while (end > start && QUOTE_OR_SPACE.test(query[end - 1] ?? '')) end--;
  return query.slice(start, end);
}

/** Double quotes around the whole query ask for its words together, as typed: "fix sidebar". */
function isExactQuery(query: string): boolean {
  const trimmed = query.trim();
  return trimmed.length > 2 && DOUBLE_QUOTE.test(trimmed[0] ?? '') && DOUBLE_QUOTE.test(trimmed.at(-1) ?? '');
}

/** `text` folded like a query's words, whitespace collapsed. */
export function foldWords(text: string): string {
  return foldInPlace(text.normalize('NFC'))
    .split(/\s+/)
    .filter((token) => token.length > 0)
    .join(' ');
}

/**
 * The folded, whitespace-collapsed query; empty when there is nothing to match. An exact query keeps straight double
 * quotes around its words, so scoring sees it.
 */
export function foldSearchQuery(query: string): string {
  const words = foldWords(unwrapQuery(query));
  return words.length > 0 && isExactQuery(query) ? `"${words}"` : words;
}

function exactPhrase(normalizedQuery: string): string | null {
  return normalizedQuery.length > 2 && normalizedQuery.startsWith('"') && normalizedQuery.endsWith('"')
    ? normalizedQuery.slice(1, -1)
    : null;
}

type Token = { text: string; isFiller: boolean; hasLetter: boolean; ownBoundary: boolean };

const toToken = (text: string): Token => ({
  text,
  isFiller: FILLER_WORDS.has(text),
  hasLetter: LETTER.test(text),
  // A token that opens with punctuation (".ts", "#12") brings its own boundary.
  ownBoundary: text.length > 0 && !ALPHANUMERIC.test(text[0] ?? ''),
});

/** Where the word that starts at `at` ends. */
function wordEnd(field: SearchField, at: number): number {
  let end = at + 1;
  while (end < field.text.length && field.wordStarts[end] === 0 && ALPHANUMERIC.test(field.text[end] ?? '')) end++;
  return end;
}

/** Whether `word` and `text` from `at` differ by at most one edit: a change, an insertion, a deletion or a swap. */
function withinOneEdit(word: string, text: string): boolean {
  if (word === text) return true;
  const diff = text.length - word.length;
  if (Math.abs(diff) > 1) return false;
  let index = 0;
  while (index < word.length && word[index] === text[index]) index++;
  if (diff === 0) {
    if (word.slice(index + 1) === text.slice(index + 1)) return true;
    // Two neighbours swapped.
    return (
      word[index] === text[index + 1] &&
      word[index + 1] === text[index] &&
      word.slice(index + 2) === text.slice(index + 2)
    );
  }
  if (diff === 1) return word.slice(index) === text.slice(index + 1);
  return word.slice(index + 1) === text.slice(index);
}

type TokenMatch = { score: number; ranges: SearchRange[] };

/**
 * People rarely mistype a first letter, so a typo keeps it, unless it swaps the first two of a longer word. Short
 * words take only a change of one letter at the same length.
 */
function matchTypo(field: SearchField, token: string): TokenMatch | null {
  const short = token.length <= 4;
  for (const start of field.starts) {
    const first = field.text[start];
    if (first !== token[0] && (token.length <= 3 || first !== token[1])) continue;
    const end = wordEnd(field, start);
    const word = field.text.slice(start, end);
    const lengths = short ? [token.length] : [token.length, token.length - 1, token.length + 1];
    for (const length of lengths) {
      if (length > word.length) continue;
      const part = word.slice(0, length);
      if (short ? sameLengthOneChange(token, part) : withinOneEdit(token, part))
        return { score: TYPO, ranges: [{ start, end: start + length }] };
    }
  }
  return null;
}

function sameLengthOneChange(token: string, part: string): boolean {
  if (token.length !== part.length) return false;
  let changes = 0;
  for (let index = 0; index < token.length; index++) if (token[index] !== part[index]) changes++;
  return changes <= 1;
}

/**
 * Whole words typed together ("vscode", "newsession"), from a word start. Short words followed by a short prefix are
 * noise inside a title ("inth" in "in thread"), so they count only at its start, before three letters, or whole.
 */
function matchJoined(field: SearchField, token: string): TokenMatch | null {
  const { text } = field;
  for (const start of field.starts) {
    if (text[start] !== token[0]) continue;
    const runs: SearchRange[] = [];
    let at = start;
    let rest = 0;
    while (rest < token.length && at < text.length) {
      const end = wordEnd(field, at);
      const left = token.length - rest;
      const word = text.slice(at, end);
      if (left <= word.length) {
        if (runs.length > 0 && word.startsWith(token.slice(rest))) {
          runs.push({ start: at, end: at + left });
          rest = token.length;
        }
        break;
      }
      if (!token.startsWith(word, rest)) break;
      runs.push({ start: at, end });
      rest += word.length;
      at = end;
      while (at < text.length && field.wordStarts[at] === 0) at++;
    }
    if (rest < token.length || runs.length < 2) continue;
    const last = runs[runs.length - 1] as SearchRange;
    const qualified =
      last.end === wordEnd(field, last.start) ||
      last.end - last.start >= 3 ||
      start === field.starts[0] ||
      runs.slice(0, -1).every((run) => run.end - run.start >= 3);
    if (qualified) return { score: JOINED_WORDS, ranges: runs };
  }
  return null;
}

/** One query word against one field: its best match there, or null. */
function matchToken(
  field: SearchField,
  token: Token,
  options: { typos: boolean; primary: boolean; midWord: boolean },
): TokenMatch | null {
  const { text } = field;
  const word = token.text;
  let best: TokenMatch | null = null;
  for (let index = text.indexOf(word); index !== -1; index = text.indexOf(word, index + 1)) {
    const end = index + word.length;
    if (field.wordStarts[index] === 1 || token.ownBoundary) {
      const whole = end >= text.length || field.wordStarts[end] === 1 || !ALPHANUMERIC.test(text[end] ?? '');
      if (whole) return { score: WHOLE_WORD, ranges: [{ start: index, end }] };
      let runEnd = end;
      while (runEnd < text.length && ALPHANUMERIC.test(text[runEnd] ?? '') && field.wordStarts[runEnd] === 0) runEnd++;
      const score = 0.7 + (0.2 * word.length) / (runEnd - index);
      if (!best || score > best.score) best = { score, ranges: [{ start: index, end }] };
    } else if (options.midWord && word.length >= 4 && !best) {
      best = { score: MID_WORD, ranges: [{ start: index, end }] };
    }
  }
  // Joined words count without the typo pass: a strong match elsewhere must not hide "VS Code" for "vscode".
  if ((!best || best.score <= MID_WORD) && options.primary && word.length >= 2) {
    const joined = matchJoined(field, word);
    if (joined) return joined;
  }
  if ((best && best.score > MID_WORD) || !options.typos || word.length < 3 || !token.hasLetter) return best;
  return matchTypo(field, word) ?? best;
}

export type WeightedField = {
  value: string;
  weight: number;
  /** Only a whole-word match counts, as for a short query against keywords. */
  wholeWords?: boolean;
  /** A hidden keyword: no typos, and only a match at a word start. */
  keyword?: boolean;
  /** Where the item lives (its Repo): it helps a match, but a word start there does not make the match strong. */
  context?: boolean;
  /** A word of four or more letters may match inside a word here; only Session titles allow it. */
  midWord?: boolean;
};

export type FieldsMatch = {
  /** About 0.3 (inside a word) to 1.5 (the whole name). */
  quality: number;
  /** Every word of three or more letters matched a whole word at full weight. */
  wholeWords: boolean;
  /** Every word matched at a word start, without a typo. */
  strong: boolean;
  /** Matched ranges in the first field, for highlighting. */
  ranges: SearchRange[];
};

function mergeRanges(ranges: readonly SearchRange[]): SearchRange[] {
  const merged: SearchRange[] = [];
  for (const range of [...ranges].sort((left, right) => left.start - right.start)) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}

/** Where `words` sit side by side in `field` as whole words. */
function findWholePhrase(field: SearchField, phrase: string): SearchRange | null {
  const { text } = field;
  const words = phrase.split(' ');
  for (let start = text.indexOf(words[0] ?? ''); start !== -1; start = text.indexOf(words[0] ?? '', start + 1)) {
    if (field.wordStarts[start] !== 1 && ALPHANUMERIC.test(words[0]?.[0] ?? '')) continue;
    let end = start;
    let fits = true;
    for (const [index, word] of words.entries()) {
      if (index > 0) {
        let next = end;
        while (next < text.length && /\s/.test(text[next] ?? '')) next++;
        if (next === end) {
          fits = false;
          break;
        }
        end = next;
      }
      if (!text.startsWith(word, end)) {
        fits = false;
        break;
      }
      end += word.length;
    }
    if (!fits) continue;
    if (end >= text.length || field.wordStarts[end] === 1 || !ALPHANUMERIC.test(text[end] ?? '')) return { start, end };
  }
  return null;
}

/**
 * An exact query: one field holds its words together as typed, as whole words. Typos, joined words, mid-word hits
 * and optional filler do not count.
 */
function matchExactPhrase(phrase: string, fields: readonly WeightedField[]): FieldsMatch | null {
  if (phrase.length === 0) return null;
  let best = 0;
  let primary: SearchRange | null = null;
  for (const [position, weighted] of fields.entries()) {
    if (weighted.value.length === 0) continue;
    const range = findWholePhrase(prepareField(weighted.value), phrase);
    if (range === null) continue;
    best = Math.max(best, weighted.weight);
    if (position === 0) primary = range;
  }
  if (best === 0) return null;
  const first = fields[0] ? prepareField(fields[0].value) : null;
  const wholeName = primary !== null && primary.start === 0 && primary.end === first?.text.length;
  const bonus = wholeName ? WHOLE_NAME - WHOLE_WORD : primary !== null && phrase.includes(' ') ? 0.25 : 0;
  return { quality: best + bonus, wholeWords: best >= WHOLE_WORD, strong: true, ranges: primary ? [primary] : [] };
}

/**
 * Every query word must match some field. Quality is the mean of each word's best weighted match, plus a bonus when
 * the first field equals the whole query or holds it as a phrase. A phrase-like query ("fix the sidebar") may leave
 * its filler words out.
 */
export function matchFields(
  normalizedQuery: string,
  fields: readonly WeightedField[],
  options: { typos?: boolean } = {},
): FieldsMatch | null {
  if (normalizedQuery.length === 0) return null;
  const phrase = exactPhrase(normalizedQuery);
  if (phrase !== null) return matchExactPhrase(phrase, fields);
  const tokens = normalizedQuery.split(' ').filter(Boolean).map(toToken);
  if (tokens.length === 0) return null;
  const fillerOptional = tokens.some((token) => !token.isFiller);
  const typos = options.typos ?? false;
  const ranges: SearchRange[] = [];
  let total = 0;
  let counted = 0;
  let notWhole = false;
  let strong = true;
  for (const token of tokens) {
    let best = 0;
    let atWordStart = false;
    let primaryRanges: SearchRange[] | null = null;
    for (const [index, weighted] of fields.entries()) {
      if (weighted.value.length === 0) continue;
      const field = prepareField(weighted.value);
      const primary = index === 0;
      const found = matchToken(field, token, {
        typos: typos && !weighted.keyword,
        primary,
        midWord: weighted.midWord ?? false,
      });
      if (!found) continue;
      if (found.score < (weighted.wholeWords ? WHOLE_WORD : weighted.keyword ? 0.7 : 0)) continue;
      if (primary) primaryRanges = found.ranges;
      if (found.score >= 0.7 && !weighted.context) atWordStart = true;
      best = Math.max(best, found.score * weighted.weight);
    }
    if (best === 0) {
      if (fillerOptional && token.isFiller) continue;
      return null;
    }
    strong &&= atWordStart;
    if (primaryRanges) ranges.push(...primaryRanges);
    total += best;
    counted += 1;
    if (token.isFiller) notWhole ||= !fillerOptional;
    else notWhole ||= token.text.length < WHOLE_WORDS_MIN_LENGTH || best < WHOLE_WORD;
  }
  let quality = total / counted;
  const first = fields[0]?.value ? prepareField(fields[0].value) : null;
  if (first) {
    if (first.text === normalizedQuery) quality += WHOLE_NAME - WHOLE_WORD;
    else if (tokens.length > 1 && first.text.includes(normalizedQuery)) quality += 0.25;
  }
  return { quality, wholeWords: !notWhole, strong, ranges: mergeRanges(ranges) };
}

export type SearchMatch = {
  score: number;
  quality: number;
  /** The quality its group ranks by, when lower than its own. */
  groupQuality?: number;
  strong: boolean;
  ranges: SearchRange[];
  wholeWords?: boolean;
  settled?: boolean;
  use?: number;
};

/**
 * The first term names the item; the rest are keywords. Keywords count for less, so hidden terms cannot lift a group
 * above a matching name, and a short query needs a whole keyword ("pr" for "Open pull requests").
 */
export function scoreSearchTerms(
  normalizedQuery: string,
  terms: readonly string[],
  options: { typos?: boolean } = {},
): SearchMatch | null {
  const words = normalizedQuery
    .replace(/"/g, '')
    .split(' ')
    .filter((word) => word.length > 0 && !FILLER_WORDS.has(word));
  const short = (words.length > 0 ? words.join(' ').length : normalizedQuery.length) < KEYWORD_QUERY_MIN_LENGTH;
  const fields: WeightedField[] = terms.map((value, index) =>
    index === 0 ? { value, weight: 1 } : { value, weight: short ? 0.8 : 0.6, wholeWords: short, keyword: true },
  );
  const match = matchFields(normalizedQuery, fields, options);
  if (match === null) return null;
  return {
    score: match.quality,
    quality: match.quality,
    strong: match.strong,
    ranges: match.ranges,
    wholeWords: match.wholeWords,
    ...(match.ranges.length === 0 ? { groupQuality: Math.min(match.quality, KEYWORD_QUALITY) } : {}),
  };
}

/** What a Session search reads: its title first, then its pull requests, branch and Repo. */
export type SessionSearchSubject = {
  title: string;
  branch: string | null;
  repoName: string | null;
  pullRequests: readonly number[];
  /** The operator's last activity in it, epoch ms. */
  activityAt: number | null;
  pinned: boolean;
  settled: boolean;
};

/** How much use lifts a Session: 1 for a stale one, about 2 for one active today; pinned a little more, settled less. */
function sessionUse(subject: SessionSearchSubject, now: number): number {
  const recency =
    subject.activityAt === null ? 0 : 2 ** (-Math.max(0, now - subject.activityAt) / RECENCY_HALF_LIFE_MS);
  return 1 + recency + (subject.pinned ? PINNED_BOOST : 0) - (subject.settled ? SETTLED_PENALTY : 0);
}

/**
 * Scores a Session for a query. Titles and pull request numbers count fully, branches less, the Repo's name least.
 * A Session's whole title never lifts its group above a command of that name.
 */
export function scoreSessionSearch(
  normalizedQuery: string,
  subject: SessionSearchSubject,
  now: number,
  options: { typos?: boolean } = {},
): SearchMatch | null {
  const fields: WeightedField[] = [
    { value: subject.title, weight: 1, midWord: true },
    ...subject.pullRequests.map((number) => ({ value: `#${number}`, weight: 1 })),
    ...(subject.branch ? [{ value: subject.branch, weight: 0.6 }] : []),
    ...(subject.repoName ? [{ value: subject.repoName, weight: 0.25, context: true }] : []),
  ];
  const match = matchFields(normalizedQuery, fields, options);
  if (match === null) return null;
  const use = sessionUse(subject, now);
  return {
    score: match.quality * Math.min(USE_BOOST_LIMIT, use),
    quality: match.quality,
    groupQuality: Math.min(match.quality, WHOLE_NAME - 0.01),
    strong: match.strong,
    ranges: match.ranges,
    wholeWords: match.wholeWords,
    settled: subject.settled,
    use,
  };
}

export function isWholeNameMatch(quality: number): boolean {
  return quality >= WHOLE_NAME;
}

/** Whole words and prefixes share a class, so "Compact" does not lift settings over "Compaction". */
function matchClass(quality: number): number {
  return isWholeNameMatch(quality) ? 3 : quality >= 0.7 ? 2 : quality >= 0.4 ? 1 : 0;
}

/** Use reorders equal match classes without crossing classes or lifting prefixes over whole words. */
function compareMatches(left: SearchMatch, right: SearchMatch): number {
  const rightClass = matchClass(right.quality);
  const leftClass = matchClass(left.quality);
  let delta = Math.min(rightClass, 2) - Math.min(leftClass, 2);
  if (delta) return delta;
  delta = rightClass - leftClass;
  if (delta) return delta;
  delta =
    ((right.wholeWords ?? right.quality >= WHOLE_WORD) ? 1 : 0) -
    ((left.wholeWords ?? left.quality >= WHOLE_WORD) ? 1 : 0);
  if (delta) return delta;
  delta = right.score - left.score;
  if (delta) return delta;
  delta = (left.settled ? 1 : 0) - (right.settled ? 1 : 0);
  if (delta) return delta;
  return (right.use ?? 0) - (left.use ?? 0);
}

export type Ranked<T> = { item: T; match: SearchMatch };

/**
 * Ranks each group's items and the groups by their best match class, keeping the given group order on ties. Typos
 * are tried only when no item matched every word at a word start: beside real matches they add noise.
 */
export function rankSearchGroups<G, T>(
  groups: readonly { group: G; items: readonly T[]; limit?: number }[],
  score: (item: T, options: { typos: boolean }) => SearchMatch | null,
): { group: G; ranked: Ranked<T>[] }[] {
  const rank = (typos: boolean) => {
    let hasStrong = false;
    const matched: { group: G; ranked: (Ranked<T> & { order: number })[]; best: number; order: number }[] = [];
    for (const [groupIndex, { group, items, limit }] of groups.entries()) {
      const ranked: (Ranked<T> & { order: number })[] = [];
      let best = -1;
      for (const [order, item] of items.entries()) {
        const match = score(item, { typos });
        if (match === null) continue;
        if (match.strong) hasStrong = true;
        best = Math.max(best, matchClass(match.groupQuality ?? match.quality));
        ranked.push({ item, match, order });
      }
      if (best < 0) continue;
      ranked.sort((left, right) => compareMatches(left.match, right.match) || left.order - right.order);
      matched.push({ group, ranked: limit === undefined ? ranked : ranked.slice(0, limit), best, order: groupIndex });
    }
    return { hasStrong, matched };
  };
  let result = rank(false);
  if (!result.hasStrong) result = rank(true);
  result.matched.sort((left, right) => right.best - left.best || left.order - right.order);
  return result.matched.map(({ group, ranked }) => ({
    group,
    ranked: ranked.map(({ item, match }) => ({ item, match })),
  }));
}

/**
 * The searchable part of a folder path, without the home folder, so the operator's user name does not match every
 * Repo: `/Users/name/code/app` is `code/app`.
 */
export function repoSearchPathTerm(folder: string): string {
  const segments = folder
    .replaceAll('\\', '/')
    .replace(/^[A-Za-z]:/, '')
    .split('/')
    .filter(Boolean);
  const lower = segments.map((segment) => segment.toLowerCase());
  let start = 0;
  if (lower[0] === 'users' || lower[0] === 'home') start = Math.min(2, segments.length);
  else if (lower[0] === 'root') start = 1;
  else if (lower[0] === 'var' && lower[1] === 'home') start = Math.min(3, segments.length);
  return segments.slice(start).join('/');
}
