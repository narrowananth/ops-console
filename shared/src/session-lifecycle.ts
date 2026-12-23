import { z } from 'zod';

/** Who settled a Session: the operator, or auto-settle for inactivity or its pull request. */
export enum SettledBy {
  Operator = 'operator',
  Inactive = 'inactive',
  PullRequest = 'pull_request',
}

/** The inbox section a Session lists in. Archived Sessions list in none. */
export enum SessionSection {
  Pinned = 'pinned',
  Active = 'active',
  Working = 'working',
  Settled = 'settled',
}

export const MIN_AUTO_SETTLE_DAYS = 1;
export const MAX_AUTO_SETTLE_DAYS = 90;

/** `PATCH /settings` key `session_lifecycle`. */
export const sessionLifecycleSettingSchema = z.object({
  /** Days without activity before a Session settles; null is off. */
  auto_settle_after_days: z.number().int().min(MIN_AUTO_SETTLE_DAYS).max(MAX_AUTO_SETTLE_DAYS).nullable(),
  /** A merged pull request settles its Session; a closed one always does. */
  auto_settle_on_merge: z.boolean(),
  /** A Session with any pull request is never settled for inactivity. */
  auto_settle_keep_pull_requests: z.boolean(),
});

export type SessionLifecycleSetting = z.infer<typeof sessionLifecycleSettingSchema>;

export const SESSION_LIFECYCLE_DEFAULTS: SessionLifecycleSetting = {
  auto_settle_after_days: 7,
  auto_settle_on_merge: true,
  auto_settle_keep_pull_requests: false,
};

/** The lifecycle fields of a Session, and what the section needs besides. */
export type LifecycleFields = {
  state: string;
  pinned_at: string | null;
  pin_order: number | null;
  active_order: number | null;
  settled_at: string | null;
  archived_at: string | null;
  last_active_at: string;
};

/** The section a Session lists in; null for an archived one. With `workingSection` false, Working folds into Active. */
export function sessionSection(session: LifecycleFields, workingSection: boolean): SessionSection | null {
  if (session.archived_at !== null) return null;
  if (session.settled_at !== null) return SessionSection.Settled;
  if (session.pinned_at !== null) return SessionSection.Pinned;
  if (workingSection && session.state === 'working') return SessionSection.Working;
  return SessionSection.Active;
}

/** Where an Active Session sorts, highest first: its dragged place, or its last activity. */
export function activeSortKey(session: Pick<LifecycleFields, 'active_order' | 'last_active_at'>): number {
  return session.active_order ?? Date.parse(session.last_active_at);
}

/** Sorts one section's Sessions in that section's order. */
export function sortSection<T extends LifecycleFields>(section: SessionSection, sessions: T[]): T[] {
  const by = (key: (session: T) => number, direction: 1 | -1) =>
    [...sessions].sort((a, b) => direction * (key(a) - key(b)));
  switch (section) {
    case SessionSection.Pinned:
      return by((session) => session.pin_order ?? 0, 1);
    case SessionSection.Settled:
      return by((session) => Date.parse(session.settled_at ?? '') || 0, -1);
    case SessionSection.Active:
    case SessionSection.Working:
      return by(activeSortKey, -1);
  }
}

/**
 * The order value that puts a Session after `after` and before `before` in a list sorted by `direction` (1 lowest
 * first, -1 highest first). Either side may be missing: the top or the end of the list.
 */
export function orderBetween(after: number | null, before: number | null, direction: 1 | -1): number {
  const STEP = 1024;
  if (after === null && before === null) return 0;
  if (after === null) return (before as number) - direction * STEP;
  if (before === null) return after + direction * STEP;
  return (after + before) / 2;
}

/** One call Undo makes, in order. */
export type UndoStep =
  | { action: 'unsettle' }
  | { action: 'unarchive' }
  | { action: 'pin'; order: number | null }
  | { action: 'order'; order: number };

export type UndoableAction = 'settle' | 'unpin' | 'archive';

/** What Undo calls to put back what `action` changed, from the Session as it was before it. */
export function planUndo(
  action: UndoableAction,
  before: Pick<LifecycleFields, 'pinned_at' | 'pin_order' | 'active_order'>,
): UndoStep[] {
  const pin: UndoStep = { action: 'pin', order: before.pin_order };
  switch (action) {
    case 'archive':
      return [{ action: 'unarchive' }];
    case 'unpin':
      return [pin];
    case 'settle': {
      // The Active place goes first: the server refuses an Active reorder while the Session is pinned.
      const place: UndoStep[] = before.active_order === null ? [] : [{ action: 'order', order: before.active_order }];
      return [{ action: 'unsettle' }, ...place, ...(before.pinned_at !== null ? [pin] : [])];
    }
  }
}

/** `POST /sessions/:id/pin`: the pin place, for Undo; without it the Session goes to the top. */
export const pinBodySchema = z.object({ order: z.number().finite().nullable().optional() }).strict();

/** `POST /sessions/:id/order`: after another Session of its section (null is the top), or an exact place for Undo. */
export const orderBodySchema = z.union([
  z.object({ after_id: z.string().min(1).nullable() }).strict(),
  z.object({ order: z.number().finite() }).strict(),
]);
