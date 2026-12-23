/**
 * The composer's own undo history (t3code's grouped undo). Typing groups by word: the letters of a word and the space
 * after it are one step, and a pause of a second starts another. Deleting groups the same way. A paste, a chip, a list
 * or code edit, and anything the page puts in are each a step of their own, so a chip comes back or goes whole.
 */

/** The message's text and where the cursor was in it. */
export type Snapshot = { text: string; caret: number };

/** What one change was, for grouping. */
export type EditKind = 'type' | 'space' | 'delete' | 'other';

/** A pause this long between two keys starts a new step. */
export const UNDO_GROUP_MS = 1000;
/** Steps kept back. */
const LIMIT = 200;

export type History = {
  /** The state before each step, oldest first. */
  past: Snapshot[];
  /** Steps undone, the next to redo last. */
  future: Snapshot[];
  last: { kind: EditKind; at: number } | null;
};

export const emptyHistory = (): History => ({ past: [], future: [], last: null });

/** Whether a change of `kind` at `now` joins the step before it. */
function joins(last: History['last'], kind: EditKind, now: number): boolean {
  if (last === null || kind === 'other' || now - last.at >= UNDO_GROUP_MS) return false;
  if (kind === last.kind) return true;
  // The space after a word belongs to the word; the next word is a step of its own.
  return kind === 'space' && last.kind === 'type';
}

/** Records a change: `before` is the state it changed. */
export function record(history: History, before: Snapshot, kind: EditKind, now: number): History {
  const last = { kind, at: now };
  if (joins(history.last, kind, now)) return { ...history, future: [], last };
  return { past: [...history.past, before].slice(-LIMIT), future: [], last };
}

/** Steps back from `current`; null when nothing is left to undo. */
export function undo(history: History, current: Snapshot): { history: History; to: Snapshot } | null {
  const to = history.past.at(-1);
  if (to === undefined) return null;
  return { history: { past: history.past.slice(0, -1), future: [...history.future, current], last: null }, to };
}

/** Steps forward again from `current`; null when nothing was undone. */
export function redo(history: History, current: Snapshot): { history: History; to: Snapshot } | null {
  const to = history.future.at(-1);
  if (to === undefined) return null;
  return { history: { past: [...history.past, current], future: history.future.slice(0, -1), last: null }, to };
}

/** The kind of a browser edit, from its `beforeinput` type and data. */
export function kindOfInput(inputType: string, data: string | null): EditKind {
  if (inputType === 'insertText' || inputType === 'insertCompositionText' || inputType === 'insertReplacementText')
    return data !== null && /^\s+$/.test(data) ? 'space' : 'type';
  if (inputType.startsWith('delete') && inputType !== 'deleteByCut' && inputType !== 'deleteByDrag') return 'delete';
  return 'other';
}
