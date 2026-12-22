import { type Message, type Part, type ToolCall, ToolCallKind, ToolCallStatus } from '@ops-console/shared';
import { ToolCallVisibility } from '../lib/composer-settings';

/** A tool step or a file change: one row of the work log. */
export type WorkPart = Extract<Part, { kind: 'step' | 'diff' }>;

/** One part where it sits in its message: its index is its identity, as parts never reorder. */
export type Placed<P extends Part = Part> = { at: number; part: P };

/**
 * What a message draws, in order: a part as it is, a run of work log rows, or the work of a finished turn folded under
 * one row (t3code `MessagesTimeline` "Worked for").
 */
export type Segment =
  | { kind: 'part'; at: number; part: Part }
  | { kind: 'work'; at: number; rows: Placed<WorkPart>[] }
  | { kind: 'fold'; at: number; key: string; label: string; failed: boolean; segments: Segment[] };

const isWork = (part: Part): part is WorkPart =>
  (part.kind === 'step' && part.tool !== undefined) || part.kind === 'diff';

/** Parts that tell the turn's progress and fold away once it ends: work, and the agent's words before its reply. */
const foldable = (part: Part) =>
  isWork(part) || part.kind === 'text' || part.kind === 'code' || part.kind === 'result' || part.kind === 'comparison';

/** The agent's reply: words and tables, as against work, notices and cards. */
const replyPart = (part: Part) =>
  part.kind === 'text' || part.kind === 'code' || part.kind === 'result' || part.kind === 'comparison';

/**
 * The parts Settings › Chat › Tool calls in chat leaves in an agent's message, each at its own index: every one; all but
 * the steps that succeeded (a running or failed step stays); none of the work; or under Zen, only the reply after the
 * last work, with the notices and cards. The operator's own messages always show whole.
 */
export function shownParts(message: Message, visibility: ToolCallVisibility): Placed[] {
  const all = message.parts.map((part, at) => ({ at, part }));
  if (message.role !== 'agent' || visibility === ToolCallVisibility.ShowAll) return all;
  if (visibility === ToolCallVisibility.HideSuccessful)
    return all.filter(
      ({ part }) =>
        !isWork(part) ||
        (part.kind === 'step' && part.tool !== undefined && part.tool.status !== ToolCallStatus.Completed),
    );
  if (visibility === ToolCallVisibility.HideAll) return all.filter(({ part }) => !isWork(part));
  const lastWork = all.findLast(({ part }) => isWork(part))?.at ?? -1;
  return all.filter(({ part, at }) => !foldable(part) || (at > lastWork && replyPart(part)));
}

/** Runs of work rows grouped, every other part on its own. */
function grouped(parts: Placed[]): Segment[] {
  const out: Segment[] = [];
  for (const placed of parts) {
    const last = out.at(-1);
    if (isWork(placed.part)) {
      if (last?.kind === 'work') last.rows.push(placed as Placed<WorkPart>);
      else out.push({ kind: 'work', at: placed.at, rows: [placed as Placed<WorkPart>] });
    } else out.push({ kind: 'part', at: placed.at, part: placed.part });
  }
  return out;
}

/**
 * t3code's `formatDuration`: milliseconds under a second, tenths under ten seconds, then whole seconds, minutes and
 * hours, the unit picked after rounding so 59.5 seconds never reads as "60s".
 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0ms';
  if (ms < 1_000) return `${Math.max(1, Math.round(ms))}ms`;
  if (ms < 10_000) return `${Math.round(ms / 100) / 10}s`;
  const total = Math.round(ms / 1_000);
  if (total < 60) return `${total}s`;
  const hours = Math.floor(total / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const seconds = total % 60;
  if (hours === 0) return `${minutes}m ${seconds}s`;
  if (minutes > 0) return `${hours}h ${minutes}m ${seconds}s`;
  return seconds > 0 ? `${hours}h ${seconds}s` : `${hours}h`;
}

const elapsed = (from: string | undefined, to: string | null | undefined): number | null => {
  const start = from === undefined ? Number.NaN : Date.parse(from);
  const end = to ? Date.parse(to) : Number.NaN;
  // An entry with no timestamp reads as the epoch: no duration from it.
  return Number.isFinite(start) && Number.isFinite(end) && start > 0 && end >= start ? end - start : null;
};

/** The fold row's words: how long the turn worked, or that the operator stopped it. */
export function workedLabel(ms: number | null, stopped: boolean): string {
  const duration = ms === null ? null : formatDuration(ms);
  if (stopped) return duration ? `You stopped after ${duration}` : 'You stopped this response';
  return duration ? `Worked for ${duration}` : 'Worked';
}

/**
 * The segments of an agent message. While it streams, everything shows, work grouped. Once it ends, the work of each
 * stretch between Steers folds under one row: the first says how long the turn worked, each later one "Continued".
 * The reply after the last work, Steers, notices and cards (questions, plans, spawned Sessions, renders) stay out of
 * the fold, as do failed turns, whose work the operator needs to see.
 */
export function messageSegments(
  message: Message,
  startedAt?: string,
  visibility: ToolCallVisibility = ToolCallVisibility.ShowAll,
): Segment[] {
  const placed = shownParts(message, visibility);
  if (message.role !== 'agent' || message.status !== 'done') return grouped(placed);
  // Stretches split by Steers; the Steer itself stays visible between them.
  const stretches: Placed[][] = [[]];
  for (const one of placed) {
    if (one.part.kind === 'steer') stretches.push([one], []);
    else stretches.at(-1)?.push(one);
  }
  const out: Segment[] = [];
  let first = true;
  stretches.forEach((stretch, index) => {
    if (stretch.length === 1 && stretch[0]?.part.kind === 'steer') {
      out.push({ kind: 'part', at: stretch[0].at, part: stretch[0].part });
      return;
    }
    // The last stretch keeps its reply: the reply parts after its last work row.
    let replyFrom = stretch.length;
    if (index === stretches.length - 1) {
      while (replyFrom > 0) {
        const part = stretch[replyFrom - 1]?.part;
        if (!part || !replyPart(part)) break;
        replyFrom--;
      }
    }
    const body = stretch.slice(0, replyFrom);
    const hidden = body.filter((one) => foldable(one.part));
    // Words alone with no work make no fold: there is nothing to fold away.
    if (!hidden.some((one) => isWork(one.part))) {
      out.push(...grouped(stretch));
      first = first && stretch.length === 0;
      return;
    }
    const kept = body.filter((one) => !foldable(one.part));
    const label = first
      ? workedLabel(elapsed(startedAt ?? message.created_at, message.ended_at), message.stopped === true)
      : 'Continued';
    const failed = hidden.some((one) => one.part.kind === 'step' && one.part.tool?.status === ToolCallStatus.Failed);
    out.push({
      kind: 'fold',
      at: hidden[0]?.at ?? 0,
      key: `${message.id}:${index}`,
      label,
      failed,
      segments: grouped(hidden),
    });
    out.push(...grouped(kept), ...grouped(stretch.slice(replyFrom)));
    first = false;
  });
  return out;
}

/** What a work group did, as t3code's `toolGroupActionLabel` counts it. */
type Action = 'read' | 'edit' | 'command' | 'code-search' | 'file-search' | 'search' | 'other';

function actionOf(part: WorkPart): Action {
  if (part.kind === 'diff') return 'edit';
  switch (part.tool?.kind) {
    case ToolCallKind.Read:
      return 'read';
    case ToolCallKind.Command:
      return 'command';
    case ToolCallKind.Search:
      return 'code-search';
    case ToolCallKind.FileSearch:
      return 'file-search';
    case ToolCallKind.Web:
      return 'search';
    default:
      return 'other';
  }
}

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

function actionLabel(action: Action, count: number): string {
  switch (action) {
    case 'read':
      return `Read ${count} ${plural(count, 'file', 'files')}`;
    case 'edit':
      return `Changed ${count} ${plural(count, 'file', 'files')}`;
    case 'command':
      return `Ran ${count} ${plural(count, 'command', 'commands')}`;
    case 'code-search':
      return `Searched code ${count} ${plural(count, 'time', 'times')}`;
    case 'file-search':
      return 'Searched files';
    case 'search':
      return `Searched the web ${count} ${plural(count, 'time', 'times')}`;
    case 'other':
      return `Used ${count} ${plural(count, 'tool', 'tools')}`;
  }
}

/** Commands and edits first, then reads and searches, then other tools (t3code `summaryActionPriority`). */
const PRIORITY: Record<Action, number> = {
  command: 0,
  edit: 0,
  read: 1,
  'code-search': 1,
  'file-search': 1,
  search: 1,
  other: 2,
};

/** The labels are English, so the list is too. */
const CLAUSES = new Intl.ListFormat('en', { type: 'conjunction' });

const fileOf = (part: WorkPart) => (part.kind === 'diff' ? part.file : (part.tool?.path ?? null));

/**
 * A work group in a line: its two leading kinds of action, by priority then order, with the rest counted, such as
 * "Read 3 files and ran 2 commands". Reads and edits count files, a file read twice once. `failed` is whether any row
 * failed.
 */
export function summarizeWork(rows: WorkPart[]): { summary: string; failed: boolean } {
  const groups = new Map<Action, WorkPart[]>();
  for (const row of rows) {
    const action = actionOf(row);
    groups.set(action, [...(groups.get(action) ?? []), row]);
  }
  const summaries = [...groups].map(([action, parts], index) => {
    const files = new Set(parts.flatMap((part) => fileOf(part) ?? []));
    const fileless = parts.filter((part) => fileOf(part) === null).length;
    const count = action === 'read' || action === 'edit' ? files.size + fileless : parts.length;
    return { index, rows: parts.length, priority: PRIORITY[action], label: actionLabel(action, count) };
  });
  const selected = [...summaries]
    .sort((a, b) => a.priority - b.priority || a.index - b.index)
    .slice(0, 2)
    .sort((a, b) => a.index - b.index);
  const labels = selected.map((one) => one.label);
  const rest = rows.length - selected.reduce((sum, one) => sum + one.rows, 0);
  if (rest > 0) labels.push(`Performed ${rest} other ${plural(rest, 'action', 'actions')}`);
  const sentence = labels.map((label, index) => (index === 0 ? label : label.charAt(0).toLowerCase() + label.slice(1)));
  // t3code `joinClauses`: two clauses joined by "and", more by the locale's list ("a, b, and c").
  const summary = sentence.length <= 2 ? sentence.join(' and ') : CLAUSES.format(sentence);
  const failed = rows.some((row) => row.kind === 'step' && row.tool?.status === ToolCallStatus.Failed);
  return { summary, failed };
}

/** A path shown from the Repo's folder when it is inside it (t3code `formatWorkspaceRelativePath`). */
export function relativePath(path: string, root: string | null | undefined): string {
  if (!root) return path;
  const base = root.endsWith('/') ? root : `${root}/`;
  return path.startsWith(base) ? path.slice(base.length) : path;
}

/** The words of a tool step's row: what it did to what, by its status. */
export function toolLabel(tool: ToolCall, root?: string | null): { verb: string; subject: string | null } {
  const running = tool.status === ToolCallStatus.Running;
  const failed = tool.status === ToolCallStatus.Failed;
  const path = tool.path ? relativePath(tool.path, root) : null;
  switch (tool.kind) {
    case ToolCallKind.Command:
      if (!tool.command)
        return { verb: running ? 'Running command' : failed ? 'Failed command' : 'Ran command', subject: null };
      return { verb: running ? 'Running' : failed ? 'Failed' : 'Ran', subject: tool.command };
    case ToolCallKind.Read:
      return { verb: running ? 'Reading' : failed ? 'Failed to read' : 'Read', subject: path };
    case ToolCallKind.Search:
      return {
        verb: running ? 'Searching for' : failed ? 'Failed to search for' : 'Searched for',
        subject: [tool.pattern, path ? `in ${path}` : null].filter(Boolean).join(' ') || null,
      };
    case ToolCallKind.FileSearch:
      return {
        verb: running ? 'Finding files' : failed ? 'Failed to find files' : 'Found files',
        subject: [tool.pattern, path ? `in ${path}` : null].filter(Boolean).join(' ') || null,
      };
    case ToolCallKind.Web:
      if (tool.name === 'WebSearch') {
        const verb = running
          ? 'Searching the web for'
          : failed
            ? 'Failed to search the web for'
            : 'Searched the web for';
        return { verb, subject: tool.pattern ?? null };
      }
      return { verb: running ? 'Fetching' : failed ? 'Failed to fetch' : 'Fetched', subject: tool.pattern ?? null };
    default:
      return { verb: running ? 'Running' : failed ? 'Failed' : 'Used', subject: null };
  }
}

/** Claude Code's Read numbers each line (`   12→text`); the output panel shows the file's own lines. */
const NUMBERED = /^ *\d+(?:→|\t)/;

/** A read's output without its line numbers, when every line has one. */
export function readText(output: string): string {
  const lines = output.split('\n');
  return lines.every((line) => line === '' || NUMBERED.test(line))
    ? lines.map((line) => line.replace(NUMBERED, '')).join('\n')
    : output;
}
