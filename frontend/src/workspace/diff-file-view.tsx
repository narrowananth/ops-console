import { type SessionDiffFile, SessionDiffStatus } from '@ops-console/shared';
import { Fragment, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { TokenText, useDiffTokens } from '../components/ui/diff-tokens';
import { useStored } from '../lib/remember';
import type { ReviewComment } from './review-comments';

type Sign = '+' | '-' | ' ';
/**
 * One line of a file's diff, numbered from the hunk header above it. `index` is its place in the rows drawn; `source`
 * its place in the file's lines, null for an unchanged line shown from the file between hunks.
 */
export type DiffRow = {
  index: number;
  source: number | null;
  sign: Sign;
  text: string;
  hunk: boolean;
  old: number | null;
  new: number | null;
};

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function numberedRows(lines: SessionDiffFile['lines']): DiffRow[] {
  let old = 0;
  let next = 0;
  return lines.map((line, index) => {
    const base = { index, source: index, sign: line.sign, text: line.text };
    const hunk = line.sign === ' ' ? HUNK.exec(line.text) : null;
    if (hunk) {
      old = Number(hunk[1]);
      next = Number(hunk[2]);
      return { ...base, hunk: true, old: null, new: null };
    }
    if (line.sign === '+') return { ...base, hunk: false, old: null, new: next++ };
    if (line.sign === '-') return { ...base, hunk: false, old: old++, new: null };
    return { ...base, hunk: false, old: old++, new: next++ };
  });
}

/** Unchanged lines hidden between two hunks, or before the first or after the last: new-side lines `from` to `to`. */
export type Gap = { key: number; from: number; to: number; offset: number };
/** How much of each gap shows: lines from its top and from its bottom. */
export type Opened = Record<number, { top: number; bottom: number }>;
/** The lines one press of Expand up or down shows. */
export const EXPAND_STEP = 20;

/**
 * The rows with the hidden unchanged lines the operator opened put back from `text` (the file's new side), and a gap
 * row where lines stay hidden. With no text yet a gap row stands in for each gap, its size from the hunk headers; the
 * gap after the last hunk shows only once the text says how long the file is.
 */
export function rowsWithContext(
  base: DiffRow[],
  text: string[] | null,
  opened: Opened,
): ({ gap: Gap; hidden: number } | DiffRow)[] {
  const out: ({ gap: Gap; hidden: number } | DiffRow)[] = [];
  let lastNew = 0;
  let lastOld = 0;
  let key = 0;
  const context = (gap: Gap, from: number, to: number) => {
    for (let line = from; line <= to; line++) {
      out.push({
        index: -1,
        source: null,
        sign: ' ',
        text: text?.[line - 1] ?? '',
        hunk: false,
        old: line + gap.offset,
        new: line,
      });
    }
  };
  const place = (gap: Gap) => {
    const size = gap.to - gap.from + 1;
    if (size <= 0) return;
    const shown = opened[gap.key] ?? { top: 0, bottom: 0 };
    const top = text ? Math.min(shown.top, size) : 0;
    const bottom = text ? Math.min(shown.bottom, size - top) : 0;
    context(gap, gap.from, gap.from + top - 1);
    if (size - top - bottom > 0) out.push({ gap, hidden: size - top - bottom });
    context(gap, gap.to - bottom + 1, gap.to);
  };
  for (const row of base) {
    if (row.hunk) {
      const hunk = HUNK.exec(row.text);
      if (hunk) {
        const oldStart = Number(hunk[1]);
        const newStart = Number(hunk[2]);
        place({ key: key++, from: lastNew + 1, to: newStart - 1, offset: oldStart - newStart });
      }
    } else {
      if (row.new !== null) lastNew = row.new;
      if (row.old !== null) lastOld = row.old;
    }
    out.push(row);
  }
  if (text !== null && base.some((row) => row.hunk)) {
    const total = text.at(-1) === '' ? text.length - 1 : text.length;
    place({ key: key++, from: lastNew + 1, to: total, offset: lastOld - lastNew });
  }
  let index = 0;
  return out.map((item) => ('gap' in item ? item : { ...item, index: index++ }));
}

const isHunkLine = (line: { hunk?: boolean }) => line.hunk === true;

/** The line number a row reads as: the old side's for a removed line, the new side's for the rest. */
const lineOf = (row: DiffRow) => (row.sign === '-' ? row.old : row.new);

/** T3 Code's range label: `+12`, `+12 to +15` when every line is added, `7 to 9` for a mix. */
export function rangeLabel(rows: DiffRow[]): string {
  const first = rows[0];
  const last = rows.at(-1);
  const from = first ? lineOf(first) : null;
  const to = last ? lineOf(last) : null;
  if (!first || from === null || to === null || from > to) return rows.length === 1 ? 'line' : `${rows.length} lines`;
  const marker = first.sign !== ' ' && rows.every((row) => row.sign === first.sign) ? first.sign : '';
  return from === to ? `${marker}${from}` : `${marker}${from} to ${marker}${to}`;
}

/**
 * Where the picked rows are in `after`, a new drawing of the file: the same lines nearest to where they were, or null
 * when they are gone.
 */
export function movedPick(
  before: DiffRow[],
  after: DiffRow[],
  pick: { from: number; to: number },
): { from: number; to: number } | null {
  const start = Math.min(pick.from, pick.to);
  const picked = before.slice(start, Math.max(pick.from, pick.to) + 1);
  if (picked.length === 0) return null;
  const same = (row: DiffRow, other: DiffRow | undefined) =>
    other !== undefined &&
    row.hunk === other.hunk &&
    (row.hunk || (row.sign === other.sign && row.text === other.text));
  // Lines above that came or went move the numbers, so the place is measured in line numbers where there are some.
  const place = (row: DiffRow | undefined, index: number) => row?.new ?? row?.old ?? index;
  const from = place(picked[0], start);
  let best: number | null = null;
  let distance = Number.POSITIVE_INFINITY;
  for (let at = 0; at + picked.length <= after.length; at++) {
    const away = Math.abs(place(after[at], at) - from);
    if (away < distance && picked.every((row, index) => same(row, after[at + index]))) {
      best = at;
      distance = away;
    }
  }
  return best === null ? null : { from: best + pick.from - start, to: best + pick.to - start };
}

const excerptOf = (rows: DiffRow[]) => rows.map((row) => `${row.sign}${row.text}`).join('\n');

const LOOK: Record<Sign, { row: string; gutter: string; sign: string }> = {
  '+': { row: 'bg-diff-add', gutter: 'bg-diff-add-strong text-diff-add-text', sign: 'text-diff-add-text' },
  '-': { row: 'bg-diff-del', gutter: 'bg-diff-del-strong text-diff-del-text', sign: 'text-diff-del-text' },
  ' ': { row: '', gutter: 'text-neutral-500', sign: '' },
};
const SIGN: Record<Sign, string> = { '+': '+', '-': '−', ' ': '' };
const GUTTER =
  'w-px cursor-pointer select-none px-2 text-right align-top whitespace-nowrap hover:underline focus-visible:outline-2 focus-visible:outline-accent';
const STATUS_WORD: Record<SessionDiffStatus, string> = {
  [SessionDiffStatus.Added]: 'added',
  [SessionDiffStatus.Modified]: 'modified',
  [SessionDiffStatus.Deleted]: 'deleted',
  [SessionDiffStatus.Renamed]: 'renamed',
};

export type NewComment = Pick<ReviewComment, 'file' | 'rangeLabel' | 'anchor' | 'text' | 'excerpt'>;

/**
 * One file's lines, unified or side by side. Clicking a line number picks it; shift-click or a drag down the numbers
 * picks a range. A box under the range takes a comment (Comment, mod+Enter) or quotes the lines as they are (Quote);
 * the comment joins the composer's chips. Comments made here show under their line with Remove.
 */
export function DiffFileView({
  file,
  layout,
  wrap,
  comments,
  draftKey,
  find,
  context,
  onComment,
  onRemoveComment,
}: {
  file: SessionDiffFile;
  layout: 'unified' | 'split';
  wrap: boolean;
  /** This file's comments in this diff. */
  comments: ReviewComment[];
  /** Where the words of a comment not added yet are kept: they are there when lines of this file are picked again. */
  draftKey: string;
  /** The text to mark, and the line of the file (its place in `file.lines`) Find is on. */
  find: { query: string; current: number | null };
  /** The file's new side, for the hidden lines between hunks: read once the operator asks to see some. */
  context?: FileContext;
  onComment: (comment: NewComment) => void;
  onRemoveComment: (id: string) => void;
}) {
  const [opened, setOpened] = useState<Opened>({});
  const base = useMemo(() => numberedRows(file.lines), [file.lines]);
  const text = context?.lines ?? null;
  const items = useMemo(() => rowsWithContext(base, text, opened), [base, text, opened]);
  const rows = useMemo(() => items.filter((item): item is DiffRow => !('gap' in item)), [items]);
  const tokens = useDiffTokens(rows, file.name, isHunkLine);
  // A press waits for the file's text, then opens the lines it asked for.
  const [asked, setAsked] = useState<{ key: number; top: number; bottom: number } | null>(null);
  useEffect(() => {
    if (asked === null || text === null) return;
    setOpened((now) => {
      const was = now[asked.key] ?? { top: 0, bottom: 0 };
      return { ...now, [asked.key]: { top: was.top + asked.top, bottom: was.bottom + asked.bottom } };
    });
    setAsked(null);
  }, [asked, text]);
  const expand = (gap: Gap, top: number, bottom: number) => {
    if (text === null) context?.load();
    setAsked({ key: gap.key, top, bottom });
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new version of the file hides its lines again
  useEffect(() => setOpened({}), [file.lines]);
  const [picked, setPicked] = useState<{ from: number; to: number } | null>(null);
  const [drafting, setDrafting] = useState(false);
  const dragging = useRef<number | null>(null);
  // The agent changed the file, or hidden lines opened: the pick and its comment box follow their lines.
  const drawn = useRef(rows);
  useLayoutEffect(() => {
    const before = drawn.current;
    drawn.current = rows;
    if (before !== rows) setPicked((now) => now && movedPick(before, rows, now));
  }, [rows]);
  useEffect(() => {
    const up = () => {
      if (dragging.current === null) return;
      dragging.current = null;
      setDrafting(true);
    };
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, []);

  const range = picked ? { from: Math.min(picked.from, picked.to), to: Math.max(picked.from, picked.to) } : null;
  const pickedRows = range ? rows.slice(range.from, range.to + 1).filter((row) => !row.hunk) : [];
  const isPicked = (index: number) => range !== null && index >= range.from && index <= range.to;

  const press = (index: number, shift: boolean) => {
    setDrafting(false);
    if (shift && picked) {
      setPicked({ from: picked.from, to: index });
      setDrafting(true);
      return;
    }
    dragging.current = index;
    setPicked({ from: index, to: index });
  };
  const enter = (index: number) => {
    if (dragging.current !== null) setPicked({ from: dragging.current, to: index });
  };
  const tooLong = (row: DiffRow) => wrap && row.text.length > SCREEN_READER_MAX_LINE_CHARS;
  const gutter = (row: DiffRow, number: number | null, side: 'old' | 'new') => (
    <td
      className={`${GUTTER} ${isPicked(row.index) ? 'bg-accent-200 text-text' : LOOK[row.sign].gutter}`}
      aria-label={
        number === null
          ? undefined
          : `${side === 'old' ? 'Old' : 'New'} line ${number}${tooLong(row) ? `. ${LONG_LINE_NOTE}` : ''}`
      }
      onMouseDown={(event) => {
        if (number === null || event.button !== 0) return;
        event.preventDefault();
        press(row.index, event.shiftKey);
      }}
      onMouseEnter={() => enter(row.index)}
      onKeyDown={(event) => {
        if (number !== null && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          press(row.index, event.shiftKey);
          setDrafting(true);
        }
      }}
      tabIndex={number === null ? undefined : -1}
      data-line-number={number ?? undefined}
    >
      {number ?? ''}
    </td>
  );
  const code = (row: DiffRow) => {
    const found = find.query !== '' && row.text.toLowerCase().includes(find.query.toLowerCase());
    const highlighted = found ? undefined : tokens(row.index);
    return highlighted ? (
      <TokenText tokens={highlighted} />
    ) : (
      <Marked text={row.text} query={find.query} current={row.source !== null && find.current === row.source} />
    );
  };
  const gapRow = (gap: Gap, hidden: number, span: number) => (
    <GapRow
      key={`gap-${gap.key}`}
      hidden={hidden}
      span={span}
      first={gap.from === 1}
      pending={asked?.key === gap.key && (context?.pending ?? false)}
      error={asked?.key === gap.key ? (context?.error ?? null) : null}
      available={context !== undefined}
      onExpand={(top, bottom) => expand(gap, top, bottom)}
    />
  );

  const last = pickedRows.at(-1);
  const draftBox =
    drafting && last ? (
      <CommentBox
        draftKey={draftKey}
        label={rangeLabel(pickedRows)}
        onCancel={() => {
          setPicked(null);
          setDrafting(false);
        }}
        onSubmit={(words) => {
          onComment({
            file: file.name,
            rangeLabel: rangeLabel(pickedRows),
            anchor: last.sign === '-' ? { side: 'old', line: last.old ?? 0 } : { side: 'new', line: last.new ?? 0 },
            text: words,
            excerpt: excerptOf(pickedRows),
          });
          setPicked(null);
          setDrafting(false);
        }}
      />
    ) : null;
  /** What shows under a row: the comments anchored on it, and the draft box under the last picked row. */
  const below = (row: DiffRow): ReactNode => {
    const anchored = comments.filter((comment) =>
      comment.anchor.side === 'old'
        ? row.sign === '-' && row.old === comment.anchor.line
        : row.sign !== '-' && row.new === comment.anchor.line,
    );
    const draft = last?.index === row.index ? draftBox : null;
    if (anchored.length === 0 && draft === null) return null;
    return (
      <>
        {anchored.map((comment) => (
          <SavedComment key={comment.id} comment={comment} onRemove={() => onRemoveComment(comment.id)} />
        ))}
        {draft}
      </>
    );
  };
  const textCell = wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre';

  if (layout === 'split') {
    const pairs = paired(items);
    return (
      <div className="overflow-x-auto [container-type:inline-size]">
        <table aria-label={`${file.name}, ${STATUS_WORD[file.status]}`} className={`${TABLE} table-fixed`}>
          <colgroup>
            <col className="w-12" />
            <col className="w-5" />
            <col />
            <col className="w-12" />
            <col className="w-5" />
            <col />
          </colgroup>
          <tbody>
            {pairs.map((pair, at) =>
              'gap' in pair ? (
                gapRow(pair.gap, pair.hidden, 6)
              ) : 'hunk' in pair ? (
                <HunkRow key={pair.hunk.index} text={pair.hunk.text} span={6} />
              ) : (
                // biome-ignore lint/suspicious/noArrayIndexKey: pairs sit by position
                <Fragment key={at}>
                  <tr data-row={pair.right?.index ?? pair.left?.index}>
                    {pair.left ? (
                      <>
                        {gutter(pair.left, pair.left.old, 'old')}
                        <td
                          className={`w-px select-none pr-1 pl-1.5 align-top ${LOOK[pair.left.sign].row} ${LOOK[pair.left.sign].sign}`}
                        >
                          {SIGN[pair.left.sign]}
                        </td>
                        <td
                          aria-hidden={tooLong(pair.left) || undefined}
                          className={`pr-3 ${textCell} ${LOOK[pair.left.sign].row}`}
                        >
                          {code(pair.left)}
                        </td>
                      </>
                    ) : (
                      <td colSpan={3} className="bg-neutral-200/60" />
                    )}
                    {pair.right ? (
                      <>
                        {gutter(pair.right, pair.right.new, 'new')}
                        <td
                          className={`w-px select-none pr-1 pl-1.5 align-top ${LOOK[pair.right.sign].row} ${LOOK[pair.right.sign].sign}`}
                        >
                          {SIGN[pair.right.sign]}
                        </td>
                        <td
                          aria-hidden={tooLong(pair.right) || undefined}
                          className={`pr-3 ${textCell} ${LOOK[pair.right.sign].row}`}
                        >
                          {code(pair.right)}
                        </td>
                      </>
                    ) : (
                      <td colSpan={3} className="bg-neutral-200/60" />
                    )}
                  </tr>
                  <Below span={6} node={pairBelow(pair, below)} />
                </Fragment>
              ),
            )}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div className="overflow-x-auto [container-type:inline-size]">
      <table aria-label={`${file.name}, ${STATUS_WORD[file.status]}`} className={TABLE}>
        <tbody>
          {items.map((row) =>
            'gap' in row ? (
              gapRow(row.gap, row.hidden, 4)
            ) : row.hunk ? (
              <HunkRow key={row.index} text={row.text} span={4} />
            ) : (
              <Fragment key={row.index}>
                <tr data-row={row.index} className={isPicked(row.index) ? 'bg-accent-100' : LOOK[row.sign].row}>
                  {gutter(row, row.old, 'old')}
                  {gutter(row, row.new, 'new')}
                  <td className={`w-px select-none pr-1 pl-3 align-top ${LOOK[row.sign].sign}`}>{SIGN[row.sign]}</td>
                  <td aria-hidden={tooLong(row) || undefined} className={`pr-4 ${textCell}`}>
                    {code(row)}
                  </td>
                </tr>
                <Below span={4} node={below(row)} />
              </Fragment>
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}

const TABLE = 'min-w-full border-collapse font-mono text-xs leading-5';

/**
 * A wrapped line longer than this is hidden from screen readers, with a note on its number instead: Chromium describes
 * every row of a wrapped line before it paints, and a one-line file of a few MB froze the window for most of a minute.
 */
export const SCREEN_READER_MAX_LINE_CHARS = 100_000;
export const LONG_LINE_NOTE = 'This line is too long for screen readers. Turn off wrapping to read it.';

type GapItem = { gap: Gap; hidden: number };
type Pair = GapItem | { hunk: DiffRow } | { left: DiffRow | null; right: DiffRow | null };

const isRow = (item: GapItem | DiffRow | undefined): item is DiffRow => item !== undefined && !('gap' in item);

/** Removed lines face the added lines that replace them; unchanged lines sit on both sides. */
function paired(items: (GapItem | DiffRow)[]): Pair[] {
  const out: Pair[] = [];
  let index = 0;
  while (index < items.length) {
    const item = items[index] as GapItem | DiffRow;
    if ('gap' in item) {
      out.push(item);
      index++;
      continue;
    }
    const row = item;
    const rows = items;
    if (row.hunk) {
      out.push({ hunk: row });
      index++;
    } else if (row.sign === ' ') {
      out.push({ left: row, right: row });
      index++;
    } else {
      const removed: DiffRow[] = [];
      const added: DiffRow[] = [];
      for (let next = rows[index]; isRow(next) && next.sign === '-' && !next.hunk; next = rows[index])
        removed.push(rows[index++] as DiffRow);
      for (let next = rows[index]; isRow(next) && next.sign === '+'; next = rows[index])
        added.push(rows[index++] as DiffRow);
      for (let at = 0; at < Math.max(removed.length, added.length); at++) {
        out.push({ left: removed[at] ?? null, right: added[at] ?? null });
      }
    }
  }
  return out;
}

function pairBelow(pair: { left: DiffRow | null; right: DiffRow | null }, below: (row: DiffRow) => ReactNode) {
  const left = pair.left && pair.left !== pair.right ? below(pair.left) : null;
  const right = pair.right ? below(pair.right) : null;
  if (left === null && right === null) return null;
  return (
    <>
      {left}
      {right}
    </>
  );
}

/** The file's new side for Expand: its lines once read, and the read's state. */
export type FileContext = { lines: string[] | null; pending: boolean; error: string | null; load: () => void };

/** Hidden unchanged lines: Expand up and down show `EXPAND_STEP` more from either end, Expand all the rest. */
function GapRow({
  hidden,
  span,
  first,
  pending,
  error,
  available,
  onExpand,
}: {
  hidden: number;
  span: number;
  /** The gap starts at the top of the file: only Expand down makes sense. */
  first: boolean;
  pending: boolean;
  error: string | null;
  available: boolean;
  onExpand: (top: number, bottom: number) => void;
}) {
  const lines = `${hidden} hidden ${hidden === 1 ? 'line' : 'lines'}`;
  return (
    <tr className="bg-diff-hunk/60 text-diff-hunk-text" data-find-ignore="">
      <td colSpan={span} className="px-2 py-0.5 font-body">
        <span className="flex items-center gap-1.5 text-xs">
          {available && hidden > EXPAND_STEP && !first && (
            <button
              type="button"
              aria-label={`Expand down ${EXPAND_STEP} lines`}
              title={`Show ${EXPAND_STEP} more lines under the hunk above`}
              onClick={() => onExpand(EXPAND_STEP, 0)}
              className={GAP_BUTTON}
            >
              ↓
            </button>
          )}
          {available && hidden > EXPAND_STEP && (
            <button
              type="button"
              aria-label={`Expand up ${EXPAND_STEP} lines`}
              title={`Show ${EXPAND_STEP} more lines over the hunk below`}
              onClick={() => onExpand(0, EXPAND_STEP)}
              className={GAP_BUTTON}
            >
              ↑
            </button>
          )}
          {available ? (
            <button
              type="button"
              aria-label={`Expand all ${lines}`}
              title="Show the unchanged lines hidden here"
              onClick={() => onExpand(hidden, 0)}
              className={`${GAP_BUTTON} px-1.5`}
            >
              {pending ? 'Reading the file…' : `⋯ ${lines}`}
            </button>
          ) : (
            <span className="px-1.5">⋯ {lines}</span>
          )}
          {error && (
            <span role="alert" className="text-accent-700">
              Could not read the file: {error}
            </span>
          )}
        </span>
      </td>
    </tr>
  );
}

const GAP_BUTTON =
  'cursor-pointer rounded border-0 bg-transparent px-1 py-0 font-body text-xs text-diff-hunk-text hover:bg-diff-hunk hover:underline';

function HunkRow({ text, span }: { text: string; span: number }) {
  return (
    <tr className="bg-diff-hunk text-diff-hunk-text">
      <td colSpan={span} className="px-3 py-0.5 whitespace-pre">
        {text}
      </td>
    </tr>
  );
}

function Below({ span, node }: { span: number; node: ReactNode }) {
  if (node === null || node === undefined) return null;
  return (
    <tr>
      <td colSpan={span} className="border-y border-line bg-surface p-0">
        <div className="sticky left-0 flex w-[min(100cqw,56rem)] flex-col gap-2 px-3 py-2.5 font-body whitespace-normal [overflow-wrap:anywhere]">
          {node}
        </div>
      </td>
    </tr>
  );
}

/** The text with each match of Find marked; the match Find is on marked stronger. */
function Marked({ text, query, current }: { text: string; query: string; current: boolean }) {
  const needle = query.toLowerCase();
  if (needle === '' || !text.toLowerCase().includes(needle)) return <>{text}</>;
  const parts: ReactNode[] = [];
  const lower = text.toLowerCase();
  let at = 0;
  for (let found = lower.indexOf(needle); found !== -1; found = lower.indexOf(needle, at)) {
    if (found > at) parts.push(text.slice(at, found));
    parts.push(
      <mark
        key={found}
        data-find-current={current ? '' : undefined}
        className={`rounded-[2px] text-text ${current ? 'bg-warn outline-1 outline-warn' : 'bg-warn/40'}`}
      >
        {text.slice(found, found + needle.length)}
      </mark>,
    );
    at = found + needle.length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}

/** The comment box under picked lines: Comment sends words with them, Quote sends the lines alone. */
function CommentBox({
  draftKey,
  label,
  onCancel,
  onSubmit,
}: {
  draftKey: string;
  label: string;
  onCancel: () => void;
  onSubmit: (text: string) => void;
}) {
  const [words, setWords] = useStored(draftKey, z.string(), '', 'typing');
  const cancel = () => {
    setWords('');
    onCancel();
  };
  const submit = () => {
    setWords('');
    onSubmit(words);
  };
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => box.current?.focus(), []);
  return (
    <form
      aria-label={`Comment on lines ${label}`}
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (words.trim()) submit();
      }}
    >
      <span className="text-xs text-neutral-700">Lines {label}</span>
      <textarea
        ref={box}
        aria-label="Comment"
        rows={3}
        value={words}
        placeholder="Tell the agent what to change here"
        onChange={(event) => setWords(event.target.value)}
        onKeyDown={(event) => {
          // T3 Code's comment shortcut: mod+Enter comments, Escape cancels.
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey) {
            event.preventDefault();
            if (words.trim()) submit();
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            cancel();
          }
        }}
        className="w-full resize-y rounded-md border border-divider bg-card px-2 py-1.5 font-body text-xs text-text outline-none focus:border-accent-400"
      />
      <div className="flex justify-end gap-1.5">
        <button type="button" onClick={cancel} className={BOX_BUTTON}>
          Cancel
        </button>
        <button
          type="button"
          title="Send these lines to the agent as they are, with any words typed"
          onClick={submit}
          className={BOX_BUTTON}
        >
          Quote
        </button>
        <button
          type="submit"
          disabled={!words.trim()}
          className={`${BOX_BUTTON} bg-accent text-on-fill hover:bg-accent-600`}
        >
          Comment
        </button>
      </div>
    </form>
  );
}

function SavedComment({ comment, onRemove }: { comment: ReviewComment; onRemove: () => void }) {
  return (
    <div className="flex items-start gap-2 text-xs" data-review-comment={comment.id}>
      <span className="flex-none rounded bg-neutral-200 px-1.5 py-0.5 font-mono text-[11px] text-neutral-700">
        {comment.rangeLabel}
      </span>
      <span className="min-w-0 flex-1 text-text">
        {comment.text.trim() || <em className="text-neutral-700">Quoted</em>}
      </span>
      <button
        type="button"
        aria-label={`Remove the comment on ${comment.rangeLabel}`}
        onClick={onRemove}
        className="flex-none cursor-pointer border-0 bg-transparent p-0 text-neutral-600 hover:text-text"
      >
        Remove
      </button>
    </div>
  );
}

const BOX_BUTTON =
  'cursor-pointer rounded-md border border-line bg-card px-2.5 py-1 text-xs text-text hover:bg-neutral-200 disabled:cursor-default disabled:opacity-50';
