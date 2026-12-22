import { z } from 'zod';

/**
 * Session row layout: where each piece of a row in the Sessions list sits. A row has three lines; an item on `hidden`
 * does not show. Modelled on t3code's sidebar row layout, with the pieces a Session row has.
 */
export const SESSION_ROW_LINES = ['top', 'middle', 'bottom', 'hidden'] as const;
export type SessionRowLine = (typeof SESSION_ROW_LINES)[number];

// Ids are kept in browsers, so never rename one.
export const SESSION_ROW_ITEMS = [
  'repoIcon',
  'repoName',
  'status',
  'time',
  'stateDot',
  'title',
  'branch',
  'pullRequest',
  'model',
  'spacer',
] as const;
export type SessionRowItem = (typeof SESSION_ROW_ITEMS)[number];

export const SESSION_ROW_ITEM_LABELS: Record<SessionRowItem, string> = {
  repoIcon: 'Repo icon',
  repoName: 'Repo name',
  status: 'Status',
  time: 'Last active',
  stateDot: 'State dot',
  title: 'Title',
  branch: 'Branch',
  pullRequest: 'Pull request',
  model: 'Model',
  spacer: 'Spacer',
};

export type SessionRowLayout = Readonly<Record<SessionRowLine, readonly SessionRowItem[]>>;

/** The row as it looked before rows could be arranged. */
export const DEFAULT_SESSION_ROW_LAYOUT: SessionRowLayout = {
  top: ['repoIcon', 'repoName', 'spacer', 'status', 'time'],
  middle: ['stateDot', 'title'],
  bottom: ['branch', 'spacer', 'pullRequest', 'model'],
  hidden: [],
};

const MAX_SPACERS = 6;

/**
 * A stored layout, read leniently: unknown items and repeats drop out, the title never hides, and an item the stored
 * layout leaves out goes back to its default line, so a browser keeps every piece across builds.
 */
export function parseSessionRowLayout(value: unknown): SessionRowLayout {
  const record = z.record(z.string(), z.array(z.string())).safeParse(value);
  if (!record.success) return DEFAULT_SESSION_ROW_LAYOUT;
  const placed = new Set<string>();
  let spacers = 0;
  const lines = Object.fromEntries(
    SESSION_ROW_LINES.map((line) => {
      const items = (record.data[line] ?? []).filter((item): item is SessionRowItem => {
        if (!(SESSION_ROW_ITEMS as readonly string[]).includes(item)) return false;
        if (item === 'spacer') return line !== 'hidden' && ++spacers <= MAX_SPACERS;
        if (item === 'title' && line === 'hidden') return false;
        if (placed.has(item)) return false;
        placed.add(item);
        return true;
      });
      return [line, items];
    }),
  ) as Record<SessionRowLine, SessionRowItem[]>;
  for (const line of SESSION_ROW_LINES) {
    for (const item of DEFAULT_SESSION_ROW_LAYOUT[line]) {
      if (item === 'spacer' || placed.has(item)) continue;
      placed.add(item);
      lines[line].push(item);
    }
  }
  return lines;
}

/**
 * The layout with the item at `from` (a line and an index in it) moved to `to`. A spacer dragged to `hidden` goes away;
 * the title cannot be hidden.
 */
export function moveSessionRowItem(
  layout: SessionRowLayout,
  from: { line: SessionRowLine; index: number },
  to: { line: SessionRowLine; index: number },
): SessionRowLayout {
  const item = layout[from.line][from.index];
  if (item === undefined) return layout;
  if (item === 'title' && to.line === 'hidden') return layout;
  const next = Object.fromEntries(SESSION_ROW_LINES.map((line) => [line, [...layout[line]]])) as Record<
    SessionRowLine,
    SessionRowItem[]
  >;
  next[from.line].splice(from.index, 1);
  if (item === 'spacer' && to.line === 'hidden') return next;
  const at = from.line === to.line && to.index > from.index ? to.index - 1 : to.index;
  next[to.line].splice(Math.max(0, Math.min(at, next[to.line].length)), 0, item);
  return next;
}

/** The layout with one more spacer at the end of `line`, while fewer than the most a layout holds. */
export function addSessionRowSpacer(
  layout: SessionRowLayout,
  line: Exclude<SessionRowLine, 'hidden'>,
): SessionRowLayout {
  const spacers = SESSION_ROW_LINES.flatMap((one) => layout[one]).filter((item) => item === 'spacer').length;
  if (spacers >= MAX_SPACERS) return layout;
  return { ...layout, [line]: [...layout[line], 'spacer'] };
}
