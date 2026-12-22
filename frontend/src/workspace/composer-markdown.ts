/**
 * The rich composer's Markdown, worked on the message's plain text: list continuation, split and indent, code fences
 * and their language, wrap shortcuts, math spans, and the spans the editor styles as they are typed. Each edit names
 * the text it replaces and where the cursor lands after it; the editor applies it as one undo step.
 */

/** Replace `start..end` with `replacement`; the cursor goes to `caret` in the new text. */
export type TextEdit = { start: number; end: number; replacement: string; caret: number };

export const applyTextEdit = (text: string, edit: TextEdit) =>
  text.slice(0, edit.start) + edit.replacement + text.slice(edit.end);

const lineStartAt = (text: string, at: number) => text.lastIndexOf('\n', at - 1) + 1;
const lineEndAt = (text: string, at: number) => {
  const end = text.indexOf('\n', at);
  return end === -1 ? text.length : end;
};

/** A list item's marker: indent, bullet or number (`-`, `*`, `+`, `1.`, `1)`), the space after it, and a task box. */
const LIST_ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(\[[ xX]\][ \t]+)?/;
const QUOTE = /^([ \t]*(?:>[ \t]?)+)/;

type ListLine = { indent: string; marker: string; gap: string; task: string; head: number };

function listLine(line: string): ListLine | null {
  const match = LIST_ITEM.exec(line);
  if (!match) return null;
  const [all, indent = '', marker = '', gap = '', task = ''] = match;
  return { indent, marker, gap, task, head: all.length };
}

/** The marker of the item after `marker`: the same bullet, or the next number with the same closing mark. */
function nextMarker(marker: string): string {
  const number = /^(\d+)([.)])$/.exec(marker);
  return number ? `${Number(number[1]) + 1}${number[2]}` : marker;
}

/**
 * Enter in a list item or a quote that does not send: the item splits at the cursor and the new one gets the next
 * marker (a task comes back unticked). Enter in an empty item lifts it one level, and at the top level leaves the list.
 */
export function continueList(text: string, caret: number): TextEdit | null {
  const start = lineStartAt(text, caret);
  const end = lineEndAt(text, caret);
  const line = text.slice(start, end);
  const item = listLine(line);
  if (item) {
    if (caret - start < item.head) return null;
    if (line.slice(item.head).trim() === '') {
      if (item.indent.length > 0) {
        const lifted = item.indent.slice(Math.min(item.indent.length, indentWidth(item)));
        const replacement = `${lifted}${item.marker}${item.gap}${item.task}`;
        return { start, end, replacement, caret: start + replacement.length };
      }
      return { start, end, replacement: '', caret: start };
    }
    const task = item.task ? '[ ] ' : '';
    const replacement = `\n${item.indent}${nextMarker(item.marker)}${item.gap}${task}`;
    return { start: caret, end: caret, replacement, caret: caret + replacement.length };
  }
  const quote = QUOTE.exec(line)?.[1];
  if (quote !== undefined && caret - start >= quote.length) {
    if (line.slice(quote.length).trim() === '') return { start, end, replacement: '', caret: start };
    const replacement = `\n${quote}`;
    return { start: caret, end: caret, replacement, caret: caret + replacement.length };
  }
  return null;
}

/** How far a nested item sits under its parent: the parent's marker and gap, as CommonMark nests. */
const indentWidth = (item: ListLine) => Math.max(2, item.marker.length + item.gap.length);

/**
 * Tab (or Shift+Tab, `outdent`) on list items: each item line the selection touches moves one level in (or out). Null
 * when the selection holds no list item, so Tab keeps its own meaning.
 */
export function indentList(text: string, from: number, to: number, outdent: boolean): TextEdit | null {
  const start = lineStartAt(text, from);
  const end = lineEndAt(text, to);
  const lines = text.slice(start, end).split('\n');
  let changed = false;
  let shift = 0;
  const next = lines.map((line, index) => {
    const item = listLine(line);
    if (!item) return line;
    const step = indentWidth(item);
    if (outdent) {
      const remove = Math.min(step, item.indent.length);
      if (remove === 0) return line;
      changed = true;
      if (index === 0) shift -= remove;
      return line.slice(remove);
    }
    changed = true;
    if (index === 0) shift += step;
    return ' '.repeat(step) + line;
  });
  if (!changed) return null;
  const replacement = next.join('\n');
  const caret = from === to ? from + shift : to + replacement.length - (end - start);
  return { start, end, replacement, caret: Math.max(start, caret) };
}

/** A fenced code block: where its opening line sits, its language, and whether a closing fence ends it. */
export type CodeFence = {
  /** Start of the opening line. */
  open: number;
  /** Where the language starts and ends on the opening line. */
  infoStart: number;
  infoEnd: number;
  language: string;
  /** Start of the closing line; null for a block nothing closes yet. */
  close: number | null;
};

const FENCE = /^([ \t]{0,3})(`{3,}|~{3,})([ \t]*)([^\s`]*)[^\n`]*$/;

/** Every fenced code block in `text`, in order. */
export function codeFences(text: string): CodeFence[] {
  const fences: CodeFence[] = [];
  let open: (CodeFence & { mark: string }) | null = null;
  let at = 0;
  for (const line of text.split('\n')) {
    const match = FENCE.exec(line);
    if (match) {
      const [, indent = '', mark = '', gap = '', language = ''] = match;
      if (open === null) {
        const infoStart = at + indent.length + mark.length + gap.length;
        open = { open: at, infoStart, infoEnd: infoStart + language.length, language, close: null, mark };
      } else if (mark.startsWith(open.mark[0] ?? '`') && mark.length >= open.mark.length && language === '') {
        const { mark: _mark, ...fence } = open;
        fences.push({ ...fence, close: at });
        open = null;
      }
    }
    at += line.length + 1;
  }
  if (open !== null) {
    const { mark: _mark, ...fence } = open;
    fences.push(fence);
  }
  return fences;
}

/** The code block the cursor is in: on its opening line or inside it, not on or after its closing line. */
export function fenceAt(text: string, caret: number): CodeFence | null {
  return (
    codeFences(text).find((fence) => caret >= fence.open && (fence.close === null ? true : caret < fence.close)) ?? null
  );
}

/**
 * Enter in a code block adds a line (it never sends), keeping the line's indent. At the end of an opening fence that
 * nothing closes, the closing fence comes too and the cursor goes between them.
 */
export function codeBlockEnter(text: string, caret: number): TextEdit | null {
  const fence = fenceAt(text, caret);
  if (!fence) return null;
  const openEnd = lineEndAt(text, fence.open);
  if (caret <= openEnd && fence.close === null) {
    if (caret !== openEnd) return null;
    const indent = /^[ \t]*/.exec(text.slice(fence.open, openEnd))?.[0] ?? '';
    const mark = /`{3,}|~{3,}/.exec(text.slice(fence.open, openEnd))?.[0] ?? '```';
    const replacement = `\n${indent}\n${indent}${mark}`;
    return { start: caret, end: caret, replacement, caret: caret + 1 + indent.length };
  }
  if (caret <= openEnd) return null;
  const indent = /^[ \t]*/.exec(text.slice(lineStartAt(text, caret), caret))?.[0] ?? '';
  const replacement = `\n${indent}`;
  return { start: caret, end: caret, replacement, caret: caret + replacement.length };
}

/** Tab in a code block puts two spaces in; Shift+Tab takes up to two from the line's start. */
export function codeBlockTab(text: string, caret: number, outdent: boolean): TextEdit | null {
  const fence = fenceAt(text, caret);
  if (!fence || caret <= lineEndAt(text, fence.open)) return null;
  if (!outdent) return { start: caret, end: caret, replacement: '  ', caret: caret + 2 };
  const start = lineStartAt(text, caret);
  const remove = /^ {0,2}/.exec(text.slice(start))?.[0].length ?? 0;
  if (remove === 0) return null;
  return { start, end: start + remove, replacement: '', caret: Math.max(start, caret - remove) };
}

/** Sets the language on the opening line of the block at `fence`. */
export const setFenceLanguage = (fence: CodeFence, language: string, caret: number): TextEdit => ({
  start: fence.infoStart,
  end: fence.infoEnd,
  replacement: language,
  caret:
    caret > fence.infoEnd
      ? caret + language.length - (fence.infoEnd - fence.infoStart)
      : fence.infoStart + language.length,
});

/**
 * The Markdown keys (mod+B bold, mod+I italic, mod+E code, mod+Shift+X strikethrough): the selection is wrapped in the
 * marks, or unwrapped when they already hold it; with nothing selected the marks go in with the cursor between them.
 */
export function toggleWrap(text: string, from: number, to: number, mark: string): TextEdit {
  const n = mark.length;
  if (from >= n && text.slice(from - n, from) === mark && text.slice(to, to + n) === mark)
    return { start: from - n, end: to + n, replacement: text.slice(from, to), caret: to - n };
  const inner = text.slice(from, to);
  if (inner.length >= n * 2 && inner.startsWith(mark) && inner.endsWith(mark))
    return { start: from, end: to, replacement: inner.slice(n, -n), caret: to - n * 2 };
  return { start: from, end: to, replacement: `${mark}${inner}${mark}`, caret: to + (from === to ? n : n * 2) };
}

/** A span of the message the editor styles. */
export type Decoration = { kind: DecorationKind; start: number; end: number };
export const DECORATION_KINDS = ['fence', 'code', 'math', 'mark', 'heading', 'quote'] as const;
export type DecorationKind = (typeof DECORATION_KINDS)[number];

/**
 * Inline math: `$…$` on one line, with no space just inside either `$`, and no digit right after the closing one (so
 * prices stay text); `$$…$$` may run over lines. A `$` mention inside one is math, not a skill.
 */
export function mathSpans(
  text: string,
  skip: { start: number; end: number }[] = [],
): { start: number; end: number; display: boolean }[] {
  const spans: { start: number; end: number; display: boolean }[] = [];
  const inSkip = (at: number) => skip.some((one) => at >= one.start && at < one.end);
  const pattern = /\$\$([\s\S]+?)\$\$|\$(?![\s$])([^\n$]*?[^\s$\\])\$(?!\d)/g;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (inSkip(start)) continue;
    if (start > 0 && text[start - 1] === '\\') continue;
    spans.push({ start, end: start + match[0].length, display: match[1] !== undefined });
  }
  return spans;
}

/** The spans of `text` the rich composer styles: code blocks and inline code, math, emphasis, headings and quotes. */
export function decorations(text: string): Decoration[] {
  const out: Decoration[] = [];
  const blocks = codeFences(text).map((fence) => ({
    start: fence.open,
    end: fence.close === null ? text.length : lineEndAt(text, fence.close),
  }));
  for (const block of blocks) out.push({ kind: 'fence', ...block });
  const inBlock = (at: number) => blocks.some((block) => at >= block.start && at < block.end);
  const code: { start: number; end: number }[] = [];
  for (const match of text.matchAll(/(`+)([^`\n]|[^`\n][\s\S]*?[^`\n])\1(?!`)/g)) {
    const start = match.index ?? 0;
    if (inBlock(start) || match[0].includes('\n')) continue;
    code.push({ start, end: start + match[0].length });
    out.push({ kind: 'code', start, end: start + match[0].length });
  }
  const skip = [...blocks, ...code];
  for (const span of mathSpans(text, skip)) out.push({ kind: 'math', start: span.start, end: span.end });
  const free = (start: number, end: number) => !skip.some((one) => start < one.end && end > one.start);
  for (const match of text.matchAll(/\*\*(?!\s)[^*\n]+?(?<!\s)\*\*|__(?!\s)[^_\n]+?(?<!\s)__/g)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (!free(start, end)) continue;
    out.push({ kind: 'mark', start, end: start + 2 }, { kind: 'mark', start: end - 2, end });
  }
  let at = 0;
  for (const line of text.split('\n')) {
    if (!inBlock(at)) {
      const heading = /^#{1,6} \S/.exec(line);
      if (heading) out.push({ kind: 'heading', start: at, end: at + line.length });
      const quote = QUOTE.exec(line)?.[1];
      if (quote) out.push({ kind: 'quote', start: at, end: at + line.length });
      const item = listLine(line);
      if (item)
        out.push({ kind: 'mark', start: at + item.indent.length, end: at + item.indent.length + item.marker.length });
    }
    at += line.length + 1;
  }
  return out;
}

/** The languages the code block picker offers, by the name a fence takes; `''` is plain text. */
export const CODE_LANGUAGES: { value: string; label: string }[] = [
  { value: '', label: 'Plain text' },
  { value: 'bash', label: 'Bash' },
  { value: 'c', label: 'C' },
  { value: 'cpp', label: 'C++' },
  { value: 'csharp', label: 'C#' },
  { value: 'css', label: 'CSS' },
  { value: 'diff', label: 'Diff' },
  { value: 'dockerfile', label: 'Dockerfile' },
  { value: 'go', label: 'Go' },
  { value: 'graphql', label: 'GraphQL' },
  { value: 'html', label: 'HTML' },
  { value: 'java', label: 'Java' },
  { value: 'javascript', label: 'JavaScript' },
  { value: 'json', label: 'JSON' },
  { value: 'jsx', label: 'JSX' },
  { value: 'kotlin', label: 'Kotlin' },
  { value: 'latex', label: 'LaTeX' },
  { value: 'markdown', label: 'Markdown' },
  { value: 'mermaid', label: 'Mermaid' },
  { value: 'php', label: 'PHP' },
  { value: 'python', label: 'Python' },
  { value: 'ruby', label: 'Ruby' },
  { value: 'rust', label: 'Rust' },
  { value: 'sql', label: 'SQL' },
  { value: 'swift', label: 'Swift' },
  { value: 'toml', label: 'TOML' },
  { value: 'tsx', label: 'TSX' },
  { value: 'typescript', label: 'TypeScript' },
  { value: 'xml', label: 'XML' },
  { value: 'yaml', label: 'YAML' },
];
