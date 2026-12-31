import { parseFileRef } from '@ops-console/shared';

/**
 * The console's Markdown reader, GitHub flavoured. It makes a tree of text and elements; raw HTML in it stays an `html`
 * node for the renderer to sanitise, and a link keeps its address only when it is http, https or mailto.
 */

export type Inline =
  | { t: 'text'; text: string }
  | { t: 'code'; text: string }
  | { t: 'strong'; children: Inline[] }
  | { t: 'em'; children: Inline[] }
  | { t: 'del'; children: Inline[] }
  | { t: 'link'; href: string; children: Inline[] }
  /** A link to a file (`src/a.ts:12`) or a Session (`session:<id>`): the renderer decides what it opens. */
  | { t: 'ref'; href: string; children: Inline[] }
  | { t: 'image'; alt: string; src: string }
  | { t: 'html'; html: string }
  | { t: 'commit'; sha: string; href: string }
  | { t: 'person'; name: string }
  /** TeX, read only where math is on; `display` for `$$…$$` and `\[…\]`. */
  | { t: 'math'; tex: string; display: boolean };

/**
 * What a pull request's text links and marks, the way its Git host draws it: commit hashes and `#123` link to the host,
 * and `@Name` for a person on the pull request, or any `@login` where `logins` is on, reads as a chip.
 */
export type HostRefs = {
  /** The host's address for a commit up to its hash, such as `https://github.com/example/app/commit/`. */
  commitBase: string | null;
  /** The same for a pull request, up to its number. */
  pullBase: string | null;
  /** Names `@Name` may match. */
  people: readonly string[];
  /** GitHub's `@login`: on GitHub any `@word` is a mention; on Bitbucket a name has spaces and comes from `people`. */
  logins: boolean;
};

type ListItem = { checked: boolean | null; children: Block[] };
type Align = 'left' | 'center' | 'right' | null;
export type Block =
  | { t: 'heading'; level: number; children: Inline[] }
  | { t: 'paragraph'; children: Inline[] }
  | { t: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { t: 'table'; head: Inline[][]; rows: Inline[][][]; align: Align[] }
  | { t: 'quote'; children: Block[] }
  | { t: 'code'; lang: string; text: string }
  | { t: 'rule' }
  | { t: 'html'; html: string }
  | { t: 'math'; tex: string };

/** Quotes and lists inside each other read this deep; deeper lines stay text, so a hostile file cannot exhaust the stack. */
const MAX_NESTING = 8;
/** A link or image reads at most this many characters, so an opener with no end costs a bounded look. */
const SPAN_WINDOW = 1000;

const LINK_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

/**
 * The address, written out in full, when it is an absolute http, https or mailto one; null for anything else,
 * `javascript:` included. Written out, `http:api` is `http://api/` and cannot resolve against the console's own page.
 */
export function safeHref(href: string): string | null {
  try {
    const url = new URL(href);
    return LINK_SCHEMES.has(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/** A link's address when it names a file (`src/a.ts:12`, `./b.md`) or a Session (`session:<id>`); null otherwise. */
export function localRef(href: string): string | null {
  if (/^session:[\w-]+$/.test(href)) return href;
  return parseFileRef(href) ? href : null;
}

/** An image's address, written out in full, when it is http or https; null for anything else, `data:` included. */
export function safeImageSrc(src: string): string | null {
  const href = safeHref(src);
  return href?.startsWith('http') ? href : null;
}

const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp|avif|bmp|svg)$/i;

/**
 * An image's path in the Session's folder (`shots/home.png`, `./out/a.jpg`) when the address has no scheme and names an
 * image file; null otherwise. The daemon checks that the path stays inside the folder.
 */
export function localImagePath(src: string): string | null {
  const path = src.trim();
  if (path === '' || path.startsWith('//') || /^[A-Za-z][\w+.-]*:/.test(path)) return null;
  return IMAGE_FILE.test(path.split(/[?#]/)[0] ?? '') ? path : null;
}

const IMAGE = /!\[([^\]]*)\]\(\s*((?:[^\s()]|\([^\s()]*\))+)(?:\s+"[^"]*")?\s*\)/y;
const LINK = /\[((?:[^[\]]|\[[^\]]*\])+)\]\(\s*((?:[^\s()]|\([^\s()]*\))+)(?:\s+"[^"]*")?\s*\)/y;
// A span's opener is checked in `inlineAt` (what must follow it), so a failed search means no closer exists.
const STRONG = /(\*\*|__)([\s\S]*?\S)\1/y;
const DEL = /~~([\s\S]*?\S)~~/y;
const EM_STAR = /\*([\s\S]*?[^\s*])\*/y;
const EM_UNDERSCORE = /_([\s\S]*?[^\s_])_(?![A-Za-z0-9])/y;
const URL_TEXT = /https?:\/\/[^\s<>`]+/y;
/** An open tag's attributes, by CommonMark's grammar: a quoted value may hold `>`. */
const ATTRIBUTES = String.raw`(?:\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>\x60]+))?)*\s*\/?`;
const TAG_SOURCE = String.raw`<(?:([A-Za-z][A-Za-z0-9-]*)${ATTRIBUTES}|\/([A-Za-z][A-Za-z0-9-]*)\s*)>`;
const TAG = new RegExp(TAG_SOURCE, 'y');
/**
 * Names HTML knows, and any custom element's (it has a `-`). Another name, as in `Promise<void>` or `Vec<u8>`, stays
 * text.
 */
const HTML_NAMES = new Set(
  'a abbr address applet area article aside audio b base basefont bdi bdo big blink blockquote body br button canvas caption center cite code col colgroup data datalist dd del details dfn dialog dir div dl dt em embed fieldset figcaption figure font footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe img input ins kbd label legend li link main map mark marquee math menu menuitem meta meter nav noembed noframes noscript object ol optgroup option output p param picture plaintext pre progress q rp rt ruby s samp script search section select slot small source span strike strong style sub summary sup svg table tbody td template textarea tfoot th thead time title tr track tt u ul var video wbr xmp'.split(
    ' ',
  ),
);
const isHtmlName = (name: string) => name.includes('-') || HTML_NAMES.has(name.toLowerCase());
const AUTOLINK = /<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*)>/y;
const TRAILING = new Set('.,;:!?)]\'"');

function sticky(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

/** What one `parseInline` call learns as it reads, so no opener makes it look at the same text again. */
type Scan = {
  /** Where the search for a kind of closer found none: no later opener of that kind has one either. */
  failed: Map<string, number>;
  /** Where each run of backticks starts, by the run's length. */
  runs: Map<number, number[]> | null;
  /** The next `](` found, or -1 when no more follow: a link or image has one close after its opener. */
  middle: number | null;
  /** Where the last address that is no link ends: the `h` of another `http` inside it starts no new one. */
  addressSkip: number;
  /** The next `-->` found, or -1 when no more follow. */
  commentEnd: number | null;
  refs: HostRefs | null;
  /** How many raw `<a>`, `<code>` and like tags are open: text inside them links nothing. */
  rawOpen: number;
  /** `$…$`, `$$…$$`, `\(…\)` and `\[…\]` read as math. */
  math: boolean;
};

/** The span that opens at `at`, searched to its closer once per kind until a search finds none. */
function span(scan: Scan, kind: string, pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  if ((scan.failed.get(kind) ?? Number.POSITIVE_INFINITY) <= at) return null;
  const found = sticky(pattern, text, at);
  if (!found) scan.failed.set(kind, at);
  return found;
}

/** The link or image that opens at `at`, read through a bounded window and only when a `](` is near. */
function linkAt(pattern: RegExp, text: string, at: number, scan: Scan): RegExpExecArray | null {
  if (scan.middle === null || (scan.middle !== -1 && scan.middle < at)) scan.middle = text.indexOf('](', at);
  if (scan.middle === -1 || scan.middle - at > SPAN_WINDOW) return null;
  return sticky(pattern, text.slice(at, at + SPAN_WINDOW), 0);
}

const solid = (char: string | undefined, not = ''): boolean => char !== undefined && char !== not && !/\s/.test(char);

function backtickRuns(text: string): Map<number, number[]> {
  const runs = new Map<number, number[]>();
  for (let at = text.indexOf('`'); at !== -1; ) {
    let end = at;
    while (text[end] === '`') end++;
    const starts = runs.get(end - at) ?? [];
    starts.push(at);
    runs.set(end - at, starts);
    at = text.indexOf('`', end);
  }
  return runs;
}

/** A code span: a run of backticks to the next run of the same length; with none, the run is text. */
function codeAt(text: string, at: number, scan: Scan): [Inline[], number] {
  let end = at;
  while (text[end] === '`') end++;
  const size = end - at;
  scan.runs ??= backtickRuns(text);
  const starts = scan.runs.get(size) ?? [];
  let low = 0;
  let high = starts.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((starts[mid] ?? 0) < end) low = mid + 1;
    else high = mid;
  }
  const close = starts[low];
  if (close === undefined) return [[{ t: 'text', text: '`'.repeat(size) }], size];
  return [[{ t: 'code', text: text.slice(end, close).trim() }], close + size - at];
}

/** Raw tags whose text links nothing: a hash in `<code>` stays code. */
const RAW_LINKLESS = new Set(['a', 'code', 'kbd', 'pre', 'samp', 'tt']);

/** Inline HTML at `at`: a comment, an autolink `<https://…>` or one open or closing tag. */
function htmlAt(text: string, at: number, scan: Scan): [Inline[], number] | null {
  if (text.startsWith('<!--', at)) {
    if (scan.commentEnd === null || (scan.commentEnd !== -1 && scan.commentEnd < at + 4))
      scan.commentEnd = text.indexOf('-->', at + 4);
    if (scan.commentEnd === -1) return null;
    const end = scan.commentEnd + 3;
    return [[{ t: 'html', html: text.slice(at, end) }], end - at];
  }
  const autolink = sticky(AUTOLINK, text, at);
  if (autolink) {
    const href = safeHref(autolink[1] ?? '');
    const children: Inline[] = [{ t: 'text', text: autolink[1] ?? '' }];
    return href ? [[{ t: 'link', href, children }], autolink[0].length] : null;
  }
  const tag = sticky(TAG, text, at);
  if (!tag || !isHtmlName(tag[1] ?? tag[2] ?? '')) return null;
  if (RAW_LINKLESS.has((tag[1] ?? '').toLowerCase()) && !tag[0].endsWith('/>')) scan.rawOpen++;
  if (RAW_LINKLESS.has((tag[2] ?? '').toLowerCase())) scan.rawOpen = Math.max(0, scan.rawOpen - 1);
  return [[{ t: 'html', html: tag[0] }], tag[0].length];
}

const SHA = /[0-9a-f]{7,40}(?![\w-])/y;
const PULL = /#(\d+)(?!\w)/y;
// A `/` after it is a package scope (`@types/node`), not a person.
const LOGIN = /@([A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38})(?![\w/-])/y;
const isWord = (char: string | undefined) => char !== undefined && /[\w-]/.test(char);
/** A hash after `/` or `.` is part of a path or an address with no scheme (`example.com/builds/a1b2c3d`). */
const inPath = (char: string | undefined) => char === '/' || char === '.';

/** A commit hash, `#123` or `@mention` at `at`, read only outside links and code. */
function refAt(text: string, at: number, scan: Scan, refs: HostRefs): [Inline[], number] | null {
  const char = text[at] ?? '';
  if (scan.rawOpen > 0 || at < scan.addressSkip || isWord(text[at - 1])) return null;
  if (refs.commitBase && /[0-9a-f]/.test(char) && !inPath(text[at - 1])) {
    const sha = sticky(SHA, text, at)?.[0];
    if (sha && /[a-f]/.test(sha) && /\d/.test(sha))
      return [[{ t: 'commit', sha: sha.slice(0, 7), href: refs.commitBase + sha }], sha.length];
  }
  if (refs.pullBase && char === '#') {
    const pull = sticky(PULL, text, at);
    if (pull) {
      const href = refs.pullBase + Number(pull[1]);
      return [[{ t: 'link', href, children: [{ t: 'text', text: pull[0] }] }], pull[0].length];
    }
  }
  if (char === '@') {
    const name = refs.people.find((person) => text.startsWith(person, at + 1) && !isWord(text[at + 1 + person.length]));
    if (name !== undefined) return [[{ t: 'person', name }], name.length + 1];
    const login = refs.logins ? sticky(LOGIN, text, at) : null;
    if (login) return [[{ t: 'person', name: login[1] ?? '' }], login[0].length];
  }
  return null;
}

/** Whether the text being parsed reads math: set by `parseMarkdown` for the length of one parse. */
let readingMath = false;

const ALNUM = /[A-Za-z0-9]/;
const SPACE = /\s/;

/**
 * Inline math at `at`, by t3code's rules: `$…$`, `$$…$$`, `\(…\)` and `\[…\]`. A dollar opens only when a non-space
 * follows it and no letter, digit or `$` comes before it; it closes at the next `$` with a non-space before it and no
 * letter or digit after it. Another `$` or a backtick before the close means none, so "$5 and $10", `$HOME,$PATH` and
 * a `$` in code stay text. A formula keeps to one paragraph.
 */
function mathAt(text: string, at: number): { node: Inline; length: number } | null {
  if (text[at] === '\\') {
    const open = text[at + 1];
    if (open !== '(' && open !== '[') return null;
    const close = open === '(' ? '\\)' : '\\]';
    const end = text.indexOf(close, at + 2);
    if (end === -1 || text.slice(at + 2, end).trim() === '' || text.slice(at + 2, end).includes('\n\n')) return null;
    return { node: { t: 'math', tex: text.slice(at + 2, end).trim(), display: open === '[' }, length: end + 2 - at };
  }
  if (text[at] !== '$') return null;
  const before = text[at - 1];
  if (before !== undefined && (ALNUM.test(before) || before === '$')) return null;
  const display = text[at + 1] === '$';
  const from = at + (display ? 2 : 1);
  if (from >= text.length || SPACE.test(text[from] ?? '')) return null;
  if (display) {
    const end = text.indexOf('$$', from);
    if (end === -1 || text.slice(from, end).includes('\n\n') || text.slice(from, end).trim() === '') return null;
    return { node: { t: 'math', tex: text.slice(from, end).trim(), display: true }, length: end + 2 - at };
  }
  for (let index = from; index < text.length; index++) {
    const char = text[index];
    if (char === '`' || (char === '\n' && text[index + 1] === '\n')) return null;
    if (char === '\\') {
      index++;
      continue;
    }
    if (char !== '$') continue;
    const after = text[index + 1];
    if (SPACE.test(text[index - 1] ?? '') || (after !== undefined && (ALNUM.test(after) || after === '$'))) return null;
    return { node: { t: 'math', tex: text.slice(from, index), display: false }, length: index + 1 - at };
  }
  return null;
}

/** One inline element read at `at`: the node and the length it took, or null when none starts there. */
function inlineAt(text: string, at: number, scan: Scan): [Inline[], number] | null {
  const char = text[at];
  if (char === '`') return codeAt(text, at, scan);
  if (scan.math && (char === '$' || char === '\\')) {
    const math = mathAt(text, at);
    if (math) return [[math.node], math.length];
  }
  if (char === '<') return htmlAt(text, at, scan);
  if (char === '!') {
    const image = linkAt(IMAGE, text, at, scan);
    return image ? [[{ t: 'image', alt: image[1] ?? '', src: image[2] ?? '' }], image[0].length] : null;
  }
  if (char === '[') {
    const link = linkAt(LINK, text, at, scan);
    if (!link) return null;
    const href = safeHref(link[2] ?? '');
    const children = parseInline(link[1] ?? '', null, scan.math);
    if (href) return [[{ t: 'link', href, children }], link[0].length];
    const ref = localRef(link[2] ?? '');
    return [ref ? [{ t: 'ref', href: ref, children }] : children, link[0].length];
  }
  if ((char === '*' || char === '_') && text[at + 1] === char && solid(text[at + 2])) {
    const strong = span(scan, char + char, STRONG, text, at);
    if (strong) return [[{ t: 'strong', children: parseInline(strong[2] ?? '', spanRefs(scan)) }], strong[0].length];
  }
  if (char === '~' && text[at + 1] === '~' && solid(text[at + 2])) {
    const del = span(scan, '~~', DEL, text, at);
    if (del) return [[{ t: 'del', children: parseInline(del[1] ?? '', spanRefs(scan)) }], del[0].length];
  }
  if (char === '*' || (char === '_' && !/[A-Za-z0-9]/.test(text[at - 1] ?? ''))) {
    if (solid(text[at + 1], char)) {
      const em = span(scan, char, char === '*' ? EM_STAR : EM_UNDERSCORE, text, at);
      if (em) return [[{ t: 'em', children: parseInline(em[1] ?? '', spanRefs(scan)) }], em[0].length];
    }
  }
  if (char === 'h' && at >= scan.addressSkip) {
    const found = sticky(URL_TEXT, text, at)?.[0];
    if (found) {
      let stop = found.length;
      while (stop > 0 && TRAILING.has(found[stop - 1] ?? '')) stop--;
      const address = found.slice(0, stop);
      const href = safeHref(address);
      if (href) return [[{ t: 'link', href, children: [{ t: 'text', text: address }] }], address.length];
      scan.addressSkip = at + found.length;
    }
  }
  return scan.refs ? refAt(text, at, scan, scan.refs) : null;
}

/** The refs a span's text reads with: none inside a raw link or code tag. */
const spanRefs = (scan: Scan) => (scan.rawOpen > 0 ? null : scan.refs);

/**
 * Text with `**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, links, images, bare addresses and inline HTML read out
 * of it.
 */
function parseInline(text: string, refs: HostRefs | null, math = readingMath): Inline[] {
  const out: Inline[] = [];
  const scan: Scan = {
    failed: new Map(),
    runs: null,
    middle: null,
    addressSkip: 0,
    commentEnd: null,
    refs,
    rawOpen: 0,
    math,
  };
  const push = (node: Inline) => {
    const last = out.at(-1);
    if (node.t === 'text' && last?.t === 'text') last.text += node.text;
    else out.push(node);
  };
  let at = 0;
  while (at < text.length) {
    const char = text[at] ?? '';
    // `\(` and `\[` open math before they escape a bracket.
    const tex = math && char === '\\' ? mathAt(text, at) : null;
    if (tex) {
      push(tex.node);
      at += tex.length;
      continue;
    }
    if (char === '\\' && /[\\`*_~[\]()!#<>|$-]/.test(text[at + 1] ?? '')) {
      push({ t: 'text', text: text[at + 1] ?? '' });
      at += 2;
      continue;
    }
    const read = inlineAt(text, at, scan);
    if (read) {
      for (const node of read[0]) push(node);
      at += read[1];
    } else {
      push({ t: 'text', text: char });
      at++;
    }
  }
  return out;
}

const HEADING = /^ {0,3}(#{1,6})\s+(.*)$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/;
const QUOTE = /^ {0,3}>\s?(.*)$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TABLE_RULE = /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?$/;
const tableRule = (line: string) => TABLE_RULE.test(line.trim());
const TASK = /^\[([ xX])\]\s+(.*)$/;

/** Elements whose tag opens an HTML block at the start of a line (GFM's sixth kind). */
const BLOCK_TAGS = new Set(
  'address article aside base basefont blockquote body caption center col colgroup dd details dialog dir div dl dt fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hr html iframe legend li link main menu menuitem nav noframes ol optgroup option p param search section summary table tbody td tfoot th thead title tr track ul'.split(
    ' ',
  ),
);
const RAW_OPEN = /^ {0,3}<(script|pre|style|textarea)(?=[\s>]|$)/i;
const COMMENT_OPEN = /^ {0,3}<!--/;
const TAG_OPEN = /^ {0,3}<\/?([A-Za-z][A-Za-z0-9-]*)(?=[\s/>]|$)/;
const LONE_TAG = new RegExp(String.raw`^ {0,3}${TAG_SOURCE}\s*$`);

/**
 * The kind of HTML block a line opens, by GFM's rules: `raw` (script, pre, style, textarea) runs to its closing tag,
 * `comment` to `-->`, `block` (a known block tag) and `lone` (any other tag alone on its line) to a blank line. Only
 * `lone` cannot interrupt a paragraph.
 */
function htmlBlock(line: string): 'raw' | 'comment' | 'block' | 'lone' | null {
  if (RAW_OPEN.test(line)) return 'raw';
  if (COMMENT_OPEN.test(line)) return 'comment';
  const name = TAG_OPEN.exec(line)?.[1]?.toLowerCase();
  if (name === undefined) return null;
  if (BLOCK_TAGS.has(name)) return 'block';
  return isHtmlName(name) && LONE_TAG.test(line) ? 'lone' : null;
}

const RAW_CLOSE = /<\/(?:script|pre|style|textarea)>/i;

/** Reads the HTML block that starts at `lines[from]`; returns its text and the index after it. */
function readHtml(lines: string[], from: number, kind: 'raw' | 'comment' | 'block' | 'lone'): [string, number] {
  if (kind === 'raw' || kind === 'comment') {
    const ends = (line: string) => (kind === 'raw' ? RAW_CLOSE.test(line) : line.includes('-->'));
    const first = lines[from] ?? '';
    let end = from;
    // The opener's own line can close it: `<!-- note -->`. With no closer the block runs to the end.
    if (!ends(kind === 'comment' ? first.slice(first.indexOf('<!--') + 4) : first)) {
      end = from + 1;
      while (end < lines.length && !ends(lines[end] ?? '')) end++;
      end = Math.min(end, lines.length - 1);
    }
    return [lines.slice(from, end + 1).join('\n'), end + 1];
  }
  let end = from;
  while (end < lines.length && (lines[end] ?? '').trim() !== '') end++;
  return [lines.slice(from, end).join('\n'), end];
}

/** A heading's text without its closing `#`s: `Title ##` reads as `Title`. */
function headingText(raw: string): string {
  const text = raw.trimEnd();
  let end = text.length;
  while (end > 0 && text[end - 1] === '#') end--;
  return end > 0 && end < text.length && /\s/.test(text[end - 1] ?? '') ? text.slice(0, end).trimEnd() : text;
}

const split = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());

const cells = (line: string, refs: HostRefs | null) =>
  split(line).map((cell) => parseInline(cell.replace(/\\\|/g, '|'), refs));

/** A column's alignment from its delimiter cell: `:---` left, `---:` right, `:---:` centre, `---` none. */
const alignOf = (rule: string): Align =>
  rule.startsWith(':') ? (rule.endsWith(':') ? 'center' : 'left') : rule.endsWith(':') ? 'right' : null;

const opensBlock = (line: string, next: string) =>
  HEADING.test(line) ||
  (line.trimStart().startsWith('<') && (htmlBlock(line) ?? 'lone') !== 'lone') ||
  RULE.test(line) ||
  FENCE.test(line) ||
  QUOTE.test(line) ||
  ITEM.test(line) ||
  (line.includes('|') && tableRule(next) && next.includes('-'));

const indentOf = (line: string) => line.length - line.trimStart().length;

/** The index of the first line at or after `from` that is not blank, or -1. */
function nextFilled(lines: string[], from: number): number {
  for (let at = from; at < lines.length; at++) if ((lines[at] ?? '').trim() !== '') return at;
  return -1;
}

/** Reads the list that starts at `lines[from]`; returns it and the index after it. */
function readList(lines: string[], from: number, depth: number, refs: HostRefs | null): [Block, number] {
  const first = ITEM.exec(lines[from] ?? '');
  const base = first?.[1]?.length ?? 0;
  const ordered = /\d/.test(first?.[2] ?? '');
  const items: ListItem[] = [];
  let at = from;
  while (at < lines.length) {
    const item = ITEM.exec(lines[at] ?? '');
    if (!item || (item[1]?.length ?? 0) !== base || /\d/.test(item[2] ?? '') !== ordered) break;
    const body: string[] = [item[3] ?? ''];
    at++;
    // The item owns the lines under it that sit deeper, and the blank line between them.
    while (at < lines.length) {
      const line = lines[at] ?? '';
      if (line.trim() === '') {
        const after = nextFilled(lines, at);
        if (after !== -1 && indentOf(lines[after] ?? '') > base) {
          for (; at < after; at++) body.push('');
          continue;
        }
        break;
      }
      if (indentOf(line) <= base) break;
      body.push(line.slice(Math.min(indentOf(line), base + 2)));
      at++;
    }
    const task = TASK.exec(body[0] ?? '');
    if (task) body[0] = task[2] ?? '';
    items.push({ checked: task ? task[1] !== ' ' : null, children: parseLines(body, refs, depth + 1) });
    // A blank line between items does not end the list while the next line is an item of it.
    const next = nextFilled(lines, at);
    if (next > at && ITEM.test(lines[next] ?? '') && indentOf(lines[next] ?? '') === base) at = next;
  }
  return [{ t: 'list', ordered, start: ordered ? Number.parseInt(first?.[2] ?? '1', 10) : 1, items }, at];
}

function parseLines(lines: string[], refs: HostRefs | null, depth = 0): Block[] {
  const nests = depth < MAX_NESTING;
  const out: Block[] = [];
  let at = 0;
  while (at < lines.length) {
    const line = lines[at] ?? '';
    if (line.trim() === '') {
      at++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const mark = fence[1] ?? '```';
      const text: string[] = [];
      at++;
      while (at < lines.length && !new RegExp(`^ {0,3}${mark[0]}{${mark.length},}\\s*$`).test(lines[at] ?? ''))
        text.push(lines[at++] ?? '');
      const closed = at < lines.length;
      at++;
      // A closed `math` fence is a formula; an unclosed one stays code.
      if (readingMath && closed && fence[2] === 'math') out.push({ t: 'math', tex: text.join('\n') });
      else out.push({ t: 'code', lang: fence[2] ?? '', text: text.join('\n') });
      continue;
    }
    const formula = readingMath ? displayMath(lines, at) : null;
    if (formula) {
      out.push({ t: 'math', tex: formula.tex });
      at = formula.next;
      continue;
    }
    const html = line.trimStart().startsWith('<') ? htmlBlock(line) : null;
    if (html) {
      const [text, next] = readHtml(lines, at, html);
      out.push({ t: 'html', html: text });
      at = next;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      out.push({
        t: 'heading',
        level: heading[1]?.length ?? 1,
        children: parseInline(headingText(heading[2] ?? ''), refs),
      });
      at++;
      continue;
    }
    if (RULE.test(line)) {
      out.push({ t: 'rule' });
      at++;
      continue;
    }
    if (nests && QUOTE.test(line)) {
      const inner: string[] = [];
      while (at < lines.length && QUOTE.test(lines[at] ?? '')) inner.push(QUOTE.exec(lines[at++] ?? '')?.[1] ?? '');
      out.push({ t: 'quote', children: parseLines(inner, refs, depth + 1) });
      continue;
    }
    if (nests && ITEM.test(line)) {
      const [list, next] = readList(lines, at, depth, refs);
      out.push(list);
      at = next;
      continue;
    }
    if (line.includes('|') && tableRule(lines[at + 1] ?? '') && (lines[at + 1] ?? '').includes('-')) {
      const head = cells(line, refs);
      const align = split(lines[at + 1] ?? '').map(alignOf);
      const rows: Inline[][][] = [];
      at += 2;
      while (at < lines.length && (lines[at] ?? '').trim() !== '' && (lines[at] ?? '').includes('|'))
        rows.push(cells(lines[at++] ?? '', refs));
      out.push({ t: 'table', head, rows, align });
      continue;
    }
    const text: string[] = [line.trim()];
    at++;
    while (at < lines.length && (lines[at] ?? '').trim() !== '' && !opensBlock(lines[at] ?? '', lines[at + 1] ?? ''))
      text.push((lines[at++] ?? '').trim());
    out.push({ t: 'paragraph', children: parseInline(text.join('\n'), refs) });
  }
  return out;
}

/**
 * A display formula that starts at `lines[from]`: a line opening with `$$` or `\[`, to the line that closes it, blank
 * lines inside included. Null when nothing closes it: an unclosed `$$` stays text.
 */
function displayMath(lines: string[], from: number): { tex: string; next: number } | null {
  const first = (lines[from] ?? '').trim();
  const open = first.startsWith('$$') ? '$$' : first.startsWith('\\[') ? '\\[' : null;
  if (open === null) return null;
  const close = open === '$$' ? '$$' : '\\]';
  const rest = first.slice(2);
  // `$$x$$` on one line, with nothing after it.
  if (rest.trimEnd().endsWith(close) && rest.trimEnd().length > close.length - 1) {
    const tex = rest.trimEnd().slice(0, -close.length).trim();
    return tex === '' ? null : { tex, next: from + 1 };
  }
  // A close with words after it on the opening line is inline math in a paragraph.
  if (rest.includes(close)) return null;
  const body = [rest];
  for (let at = from + 1; at < lines.length; at++) {
    const line = lines[at] ?? '';
    const end = line.indexOf(close);
    if (end === -1) {
      body.push(line);
      continue;
    }
    if (line.slice(end + close.length).trim() !== '') return null;
    body.push(line.slice(0, end));
    const tex = body.join('\n').trim();
    return tex === '' ? null : { tex, next: at + 1 };
  }
  return null;
}

/**
 * Markdown text as blocks: headings, paragraphs, lists with tasks, tables, quotes, fenced code, rules and HTML. With
 * `refs`, commit hashes, `#123` and mentions in its text read as the Git host draws them. With `math`, `$…$`, `$$…$$`,
 * `\(…\)`, `\[…\]` and closed `math` fences read as formulas outside code.
 */
export function parseMarkdown(source: string, refs: HostRefs | null = null, math = false): Block[] {
  // Longest name first, so `@Ananth Samuel` is not read as `@Ananth`.
  const people = refs
    ? [...new Set(refs.people)].filter((name) => name !== '').sort((a, b) => b.length - a.length)
    : [];
  // Checked here, once: a text may hold hundreds of thousands of `#123`, and a hash or number adds nothing to check.
  const checked = refs && {
    ...refs,
    people,
    commitBase: refs.commitBase && safeHref(refs.commitBase),
    pullBase: refs.pullBase && safeHref(refs.pullBase),
  };
  readingMath = math;
  try {
    return parseLines(source.replace(/\r\n?/g, '\n').split('\n'), checked);
  } finally {
    readingMath = false;
  }
}
