/** A file a terminal printed, with the line and column it named, from 1. */
export type FileTarget = { path: string; line?: number; column?: number };

/**
 * A link in a line of terminal output: an address, or a file with the readings to try in order. `start` and `end` index
 * the line's text.
 */
export type TerminalLink =
  | { kind: 'url'; start: number; end: number; text: string; url: string }
  | { kind: 'file'; start: number; end: number; text: string; targets: FileTarget[] };

// No rule here knows which tool printed the line (t3code's matcher, which dropped its per-tool rules for the same
// reason). A position marker (`:3:5`, `(3,5)`, `", line 3`, ` on line 3`) ends a path; where the path starts is
// unclear once it may hold spaces, so every plausible start is a reading, longest first, and the daemon opens the first
// that is a file.

/** The most readings one link sends; the open-file route takes at most this many. */
const MAX_READINGS = 8;

const URL_PATTERN = /\bhttps?:\/\/[^\s"'`<>]+/g;
/** Addresses of other schemes (`redis://`, `postgres://`) and SCP-style Git remotes: their tails are not files. */
const NOT_FILES = [/\b[a-z][a-z\d+.-]+:\/\/[^\s"'`<>]+/gi, /(?<![\w.@-])[\w.-]+@[\w.-]+:[^\s"'`<>]+/g];
/**
 * What ends a path and names its position: `:3`, `:3:5` (and a range after it), `(3)`, `(3,5)`, or the word `line`
 * after the name, quoted or not (`", line 3`, `: line 3`, ` on line 3`, ` line 3`).
 */
const MARKER =
  /(?<q>["'])?(?:(?::(?<l1>\d+)(?::(?<c1>\d+))?(?:-\d+(?::\d+)?)?)|(?:\((?<l2>\d+)(?:[,:] ?(?<c2>\d+))?\))|(?:(?:,|:| on)? line (?<l3>\d+)\b))/dg;
/** Where an unquoted path cannot reach back past: a bracket or quote it sits in, `: ` after a label, ` - `, a tab. */
const HARD_STOP = /["'`([<{]|: |\t| - | \| /g;
/** Words that start prose before a path, never the path itself: `In`, `at`, `File`, `Died at`. */
const PROSE = /^(?:in|at|from|file|see|error|warning|note|fatal|died|by|of|for|to|rspec|on|and|or)$/i;
/** The first word of a path: path characters only, with a drive, `~`, `./` or `/` before them. */
const FIRST_WORD = /^(?:[A-Za-z]:[\\/]|~|\.{1,2}[\\/]|[\\/])?[\w.@$+~\\/-]*$/;
const ROOTED = /^(?:~[\\/]|\.{1,2}[\\/]|[\\/]|[A-Za-z]:[\\/])/;
const FILE_NAME = /(?:^|[\\/])[\w@+$-][\w.@+$ -]*\.[A-Za-z][\w-]*$|(?:^|[\\/])\w*file$/i;
/** A quoted path, spaces and all, with the position after it: `'my dir/a.ts':3`, `"C:\My Folder\a.cs"`, `"a.py", line 3`. */
const QUOTED =
  /(["'`])(?<path>(?:~|\.{1,2})?[\\/]?[^"'`\r\n]*?(?:[\\/][^"'`\r\n]*|\.[A-Za-z][\w-]*))\1(?<at>(?::\d+){1,2}|(?:,|:)? line \d+)?/g;
/** A path with its spaces escaped, as a shell prints one: `my\ dir/a.ts:3`. */
const ESCAPED = /(?<![\w\\])(?:~|\.{1,2})?\/?(?:[\w.@+-]|\\ )+(?:\/(?:[\w.@+-]|\\ )+)+(?::\d+(?::\d+)?)?/g;
/**
 * A path with no position: rooted (`/`, `./`, `../`, `~/`, a drive) or bare. A bare one links only with a folder and a
 * file name: a word with a slash, as `and/or`, does not.
 */
const PATH =
  /(?<![\w./~@$+\\-])(?<path>(?:~[\\/]|\.{1,2}[\\/]|[\\/]|[A-Za-z]:[\\/])?(?:[\w.@+$-]+[\\/])*[\w.@+$-]+)(?<at>(?::\d+){1,2}|\(\d+(?:, ?\d+)?\))?/g;
/** An HTTP method before a path names a route, not a file: `GET /api/users`. */
const ROUTE_BEFORE = /\b(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS) $/;
const TRAILING = /[.,;:!?]+$/;
const CLOSERS: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

/** The position a path ends with: `:3`, `:3:5` or `(3,5)`. */
function positionOf(at: string | undefined): Pick<FileTarget, 'line' | 'column'> {
  const match = at ? /(\d+)(?:\D+(\d+))?/.exec(at) : null;
  if (!match) return {};
  return { line: Number(match[1]), ...(match[2] ? { column: Number(match[2]) } : {}) };
}

/** An address without the punctuation that ends a sentence or a closing bracket it never opened. */
function trimUrl(text: string): string {
  let end = text.replace(TRAILING, '').length;
  for (;;) {
    const last = text.charAt(end - 1);
    const opener = CLOSERS[last];
    if (opener === undefined) break;
    const body = text.slice(0, end);
    if (body.split(opener).length - 1 >= body.split(last).length - 1) break;
    end -= 1;
    end = text.slice(0, end).replace(TRAILING, '').length;
  }
  return text.slice(0, end);
}

const overlaps = (links: { start: number; end: number }[], start: number, end: number) =>
  links.some((one) => start < one.end && one.start < end);

/** Whether `text` reads as a path: a folder or a file name, a first word of path characters, no version number. */
function looksLikePath(text: string): boolean {
  if (text === '' || text !== text.trim() || /^[.\\/]+$/.test(text) || /^\d+(?:\.\d+)+$/.test(text)) return false;
  const [first = ''] = text.split(' ');
  if (!FIRST_WORD.test(first) || /^[-~.]+$/.test(first) || (text.includes(' ') && PROSE.test(first))) return false;
  if (first.startsWith('-')) return false;
  // A path starts once: a later word that starts a path from a root means the words before it are not the path's.
  if (
    text
      .split(' ')
      .slice(1)
      .some((word) => ROOTED.test(word))
  )
    return false;
  const folders = /[\\/]/.test(text);
  // A name with a space needs a folder: `notes and todo.md` is prose.
  if (text.includes(' ') && !folders) return false;
  return folders || FILE_NAME.test(text);
}

/** The readings of a path that ends at `end` in `line` and starts no further back than `from`, longest first. */
function readingsBefore(line: string, from: number, end: number): number[] {
  const starts: number[] = [];
  for (let at = from; at < end; at++) {
    const before = at === from ? ' ' : line.charAt(at - 1);
    if (before !== ' ' || line.charAt(at) === ' ') continue;
    if (looksLikePath(line.slice(at, end))) starts.push(at);
  }
  return starts;
}

/** The readings to send: all of them up to the limit, and always the shortest, a path with no space. */
function capped(targets: FileTarget[]): FileTarget[] {
  if (targets.length <= MAX_READINGS) return targets;
  return [...targets.slice(0, MAX_READINGS - 1), targets[targets.length - 1] as FileTarget];
}

/**
 * The links in one line of terminal output: addresses; quoted and escaped paths; each position marker with the path
 * before it, read every way it may start; then plain paths with no position. A part of the line is one link at most.
 */
export function findLinks(line: string): TerminalLink[] {
  const links: TerminalLink[] = [];
  const blocked: { start: number; end: number }[] = [];
  for (const match of line.matchAll(URL_PATTERN)) {
    const text = trimUrl(match[0]);
    links.push({ kind: 'url', start: match.index, end: match.index + text.length, text, url: text });
  }
  for (const pattern of NOT_FILES) {
    for (const match of line.matchAll(pattern))
      blocked.push({ start: match.index, end: match.index + match[0].length });
  }
  const taken = () => [...links, ...blocked];
  const addFile = (start: number, end: number, targets: FileTarget[]) => {
    if (end <= start || targets.length === 0 || overlaps(taken(), start, end)) return;
    links.push({ kind: 'file', start, end, text: line.slice(start, end), targets: capped(targets) });
  };

  for (const match of line.matchAll(QUOTED)) {
    const path = match.groups?.path ?? '';
    if (!ROOTED.test(path) && !FILE_NAME.test(path)) continue;
    addFile(match.index, match.index + match[0].length, [{ path, ...positionOf(match.groups?.at) }]);
  }

  for (const match of line.matchAll(ESCAPED)) {
    if (!match[0].includes('\\ ')) continue;
    const [, path = '', at] = /^(.*?)((?::\d+){1,2})?$/.exec(match[0]) ?? [];
    addFile(match.index, match.index + match[0].length, [{ path: path.replaceAll('\\ ', ' '), ...positionOf(at) }]);
  }

  for (const match of line.matchAll(MARKER)) {
    const groups = match.groups ?? {};
    const lineNumber = Number(groups.l1 ?? groups.l2 ?? groups.l3);
    const column = groups.c1 ?? groups.c2;
    const position = { line: lineNumber, ...(column ? { column: Number(column) } : {}) };
    const end = match.index;
    const before = line.slice(0, end);
    // A quoted path took its link above.
    if (groups.q) continue;
    let from = 0;
    for (const stop of before.matchAll(HARD_STOP)) from = stop.index + stop[0].length;
    if (ROUTE_BEFORE.test(line.slice(0, from))) continue;
    const starts = readingsBefore(line, from, end).filter((start) => !ROUTE_BEFORE.test(line.slice(0, start)));
    const first = starts[0];
    if (first === undefined) continue;
    addFile(
      first,
      end + match[0].length,
      starts.map((start) => ({ path: line.slice(start, end), ...position })),
    );
  }

  // A rooted file alone on its line, spaces and all, as a linter heads the findings under it.
  const alone = line.trim();
  if (ROOTED.test(alone) && FILE_NAME.test(alone) && !/["'`<>]/.test(alone)) {
    const start = line.indexOf(alone);
    addFile(start, start + alone.length, [{ path: alone }]);
  }

  for (const match of line.matchAll(PATH)) {
    const raw = match.groups?.path ?? '';
    const at = match.groups?.at;
    const path = at ? raw : raw.replace(TRAILING, '');
    const rooted = ROOTED.test(path) && path.length > 1 && !/^[\\/.~]+$/.test(path);
    const named = FILE_NAME.test(path);
    const folders = /[\\/]/.test(path.replace(ROOTED, ''));
    if (!rooted && !(named && (folders || at))) continue;
    if (ROUTE_BEFORE.test(line.slice(0, match.index))) continue;
    addFile(match.index, match.index + path.length + (at?.length ?? 0), [{ path, ...positionOf(at) }]);
  }
  return links.sort((a, b) => a.start - b.start);
}
