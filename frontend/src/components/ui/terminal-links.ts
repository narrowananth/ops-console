/** A file a terminal printed, with the line and column it named, from 1. */
export type FileTarget = { path: string; line?: number; column?: number };

/**
 * A link in a line of terminal output: an address, or a file with the readings to try in order. `start` and `end` index
 * the line's text.
 */
export type TerminalLink =
  | { kind: 'url'; start: number; end: number; text: string; url: string }
  | { kind: 'file'; start: number; end: number; text: string; targets: FileTarget[] };

/**
 * Lines that name a file in a way the plain path rule cannot read, mostly because the path holds spaces: each
 * reads the whole line, with groups `path`, `line` and maybe `column`. The order is the order they are tried.
 */
const FORMATS: RegExp[] = [
  // Python: `  File "/w/my dir/app.py", line 3, in main`.
  /File "(?<path>[^"]+)", line (?<line>\d+)/d,
  // Vitest names a frame's source from the root, after the function if any: ` ❯ tests/my dir/a.test.ts:3:13`.
  /^\s+❯ (?:[^\s/:]+ )?(?<path>(?=[^:]*\/)[^\s:"`<>](?:[^:"`<>])*?):(?<line>\d+):(?<column>\d+)\s*$/d,
  // Node and Bun stack frames: `    at run (/w/my dir/a.js:3:9)` and `    at /w/my dir/a.js:3:9`.
  /^\s*at (?:.+? \()?(?<path>(?:\/(?!\/)|[A-Za-z]:[\\/]|file:\/\/)[^()]+?):(?<line>\d+):(?<column>\d+)\)?\s*$/d,
  // rustc: ` --> src/my mod/main.rs:2:18`.
  /^\s*--> (?<path>.+?):(?<line>\d+):(?<column>\d+)\s*$/d,
  // tsc and pyright: `src/my dir/a.ts:3:5 - error TS2322: ...`.
  /^\s*(?<path>[^\s:"`<>][^:"`<>]*?\.\w+):(?<line>\d+):(?<column>\d+) - (?:error|warning)\b/d,
  // tsc, MSBuild and the .NET compilers: `src/my dir/a.ts(3,5): error TS2322: ...`.
  /^\s*(?<path>[^\s:"`<>][^:"`<>]*?\.\w+)\((?<line>\d+)(?:,\s?(?<column>\d+))?\):\s+(?:fatal )?(?:error|warning)\b/d,
  // gcc, clang, Swift, SwiftLint and other compilers: `/w/my dir/t.swift:1:11: warning: ...`.
  /^(?<path>(?:[A-Za-z]:)?[^\s:"`<>][^:"`<>]*?\.\w+):(?<line>\d+):(?<column>\d+): (?:fatal error|error|warning|note)\b/d,
  // RuboCop: `my dir/t.rb:2:3: W: [Correctable] Lint/UselessAssignment: ...`.
  /^(?<path>[^\s:"`<>][^:"`<>]*?):(?<line>\d+):(?<column>\d+): [CRIWEF]: /d,
  // ShellCheck heads each finding with the script: `In my dir/build.sh line 3:`.
  /^In (?<path>.+?) line (?<line>\d+):\s*$/d,
  // RSpec lists failed examples to rerun: `rspec ./spec/my dir/a_spec.rb:2 # A eq`.
  /^rspec (?<path>.+?\.rb):(?<line>\d+)(?= # )/d,
  // Go stack frames: `\t/w/my dir/main.go:12 +0x1d`.
  /^\s+(?<path>(?:\/(?!\/)|[A-Za-z]:\/)[^:]+\.go):(?<line>\d+)(?: \+0x[0-9a-f]+)?\s*$/d,
  // Bash: `./my dir/run.sh: line 3: foo: command not found`.
  /^(?<path>(?:~|\.{1,2})?\/[^:]+|[^\s:][^:]*\.(?:sh|bash)): line (?<line>\d+): /d,
  // PHP: `PHP Fatal error: ... in /w/my dir/a.php on line 3`.
  / in (?<path>(?:\/|[A-Za-z]:[\\/])[^:]+?\.php) on line (?<line>\d+)/d,
  // Perl: `Died at /w/my dir/app.pl line 3.`.
  /\bat (?<path>.+?\.p[lm]) line (?<line>\d+)\b/d,
  // ESLint's stylish report and other tools head a block with the file alone on its line.
  /^(?<path>(?:\/(?!\/)|[A-Za-z]:[\\/])[^:"`<>]*\.\w+)\s*$/d,
];

const URL_PATTERN = /\bhttps?:\/\/[^\s"'`<>]+/g;
/** Addresses of other schemes (`redis://`, `postgres://`) and SCP-style Git remotes: their tails are not files. */
const NOT_FILES = [/\b[a-z][a-z\d+.-]+:\/\/[^\s"'`<>]+/gi, /(?<![\w.@-])[\w.-]+@[\w.-]+:[^\s"'`<>]+/g];
/** A quoted path, spaces and all, with the position after it: `'my dir/a.ts':3` or `"C:\My Folder\a.cs"`. */
const QUOTED =
  /(["'`])(?<path>(?:~|\.{1,2})?[\\/]?[^"'`\r\n]*?(?:[\\/][^"'`\r\n]*|\.[A-Za-z][\w-]*))\1(?<at>(?::\d+){1,2})?/g;
/** A path with its spaces escaped, as a shell prints one: `my\ dir/a.ts:3`. */
const ESCAPED = /(?<![\w\\])(?:~|\.{1,2})?\/?(?:[\w.@+-]|\\ )+(?:\/(?:[\w.@+-]|\\ )+)+(?::\d+(?::\d+)?)?/g;
/**
 * A path: rooted (`/`, `./`, `../`, `~/`, a drive) or bare, with the `:line:column`, `:line` or `(line,column)` after
 * it. A bare one links only with a folder and a file name, or with a position: a word with a slash, as `and/or`, does not.
 */
const PATH =
  /(?<![\w./~@$+\\-])(?<path>(?:~[\\/]|\.{1,2}[\\/]|[\\/]|[A-Za-z]:[\\/])?(?:[\w.@+$-]+[\\/])*[\w.@+$-]+)(?<at>(?::\d+){1,2}|\(\d+(?:, ?\d+)?\))?/g;
const ROOTED = /^(?:~[\\/]|\.{1,2}[\\/]|[\\/]|[A-Za-z]:[\\/])/;
const FILE_NAME = /(?:^|[\\/])[\w@+$-][\w.@+$-]*\.[A-Za-z][\w-]*$/;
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

/**
 * The links in one line of terminal output: addresses, then files in the formats compilers, test runners, linters and
 * stack traces print, then quoted, escaped and plain paths. A part of the line is one link at most.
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
    if (end <= start || overlaps(taken(), start, end)) return;
    links.push({ kind: 'file', start, end, text: line.slice(start, end), targets });
  };

  for (const format of FORMATS) {
    const match = format.exec(line);
    const span = match?.indices?.groups?.path;
    const groups = match?.groups;
    if (!match || !span || !groups?.path || !groups.line) continue;
    const last = match.indices?.groups?.column ?? match.indices?.groups?.line ?? span;
    const path = groups.path.startsWith('file://') ? decodeURI(groups.path.replace(/^file:\/\//, '')) : groups.path;
    const end = Math.max(span[1], last[1]);
    // `(3,5)` ends with its bracket.
    const closed = line.charAt(end) === ')' && line.slice(span[1], end).startsWith('(') ? end + 1 : end;
    addFile(span[0], closed, [
      { path, line: Number(groups.line), ...(groups.column ? { column: Number(groups.column) } : {}) },
    ]);
  }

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
