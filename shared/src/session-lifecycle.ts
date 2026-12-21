import { z } from 'zod';

/** A wake so far out it never comes: the Session stays snoozed until woken by hand or early. */
export const INDEFINITE_SNOOZE_UNTIL = '9999-12-31T23:59:59.000Z';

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
  Snoozed = 'snoozed',
  Settled = 'settled',
}

export const MAX_SNOOZE_PRESETS = 8;
export const MIN_AUTO_SETTLE_DAYS = 1;
export const MAX_AUTO_SETTLE_DAYS = 90;

const snoozeDaySchema = z.enum([
  'today',
  'tomorrow',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
]);

/** A snooze menu choice: a duration from the moment it is picked, or a time of day on a day. */
export const snoozePresetSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('after'),
    minutes: z
      .number()
      .int()
      .min(1)
      .max(60 * 24 * 365),
  }),
  z.object({
    kind: z.literal('at'),
    day: snoozeDaySchema,
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  }),
]);

export type SnoozePreset = z.infer<typeof snoozePresetSchema>;

export const DEFAULT_SNOOZE_PRESETS: SnoozePreset[] = [
  { kind: 'after', minutes: 60 },
  { kind: 'after', minutes: 180 },
  { kind: 'at', day: 'today', time: '18:00' },
  { kind: 'at', day: 'tomorrow', time: '09:00' },
  { kind: 'at', day: 'monday', time: '09:00' },
];

/** `PATCH /settings` key `session_lifecycle`. */
export const sessionLifecycleSettingSchema = z.object({
  /** Days without activity before a Session settles; null is off. */
  auto_settle_after_days: z.number().int().min(MIN_AUTO_SETTLE_DAYS).max(MAX_AUTO_SETTLE_DAYS).nullable(),
  /** A merged pull request settles its Session; a closed one always does. */
  auto_settle_on_merge: z.boolean(),
  /** A Session with any pull request is never settled for inactivity. */
  auto_settle_keep_pull_requests: z.boolean(),
  snooze_presets: z.array(snoozePresetSchema).max(MAX_SNOOZE_PRESETS),
});

export type SessionLifecycleSetting = z.infer<typeof sessionLifecycleSettingSchema>;

export const SESSION_LIFECYCLE_DEFAULTS: SessionLifecycleSetting = {
  auto_settle_after_days: 7,
  auto_settle_on_merge: true,
  auto_settle_keep_pull_requests: false,
  snooze_presets: DEFAULT_SNOOZE_PRESETS,
};

/** The lifecycle fields of a Session, and what the section needs besides. */
export type LifecycleFields = {
  state: string;
  pinned_at: string | null;
  pin_order: number | null;
  active_order: number | null;
  settled_at: string | null;
  snoozed_until: string | null;
  archived_at: string | null;
  last_active_at: string;
};

/** Snoozed now: a wake time still ahead. An early wake clears the column, so it needs no check here. */
export function isSnoozed(session: Pick<LifecycleFields, 'snoozed_until'>, now: number): boolean {
  if (session.snoozed_until === null) return false;
  const wake = Date.parse(session.snoozed_until);
  return !Number.isNaN(wake) && wake > now;
}

export function isIndefiniteSnooze(snoozedUntil: string): boolean {
  return Date.parse(snoozedUntil) >= Date.parse(INDEFINITE_SNOOZE_UNTIL);
}

/** The section a Session lists in; null for an archived one. Working only while the Working section is on. */
export function sessionSection(session: LifecycleFields, now: number, workingSection: boolean): SessionSection | null {
  if (session.archived_at !== null) return null;
  if (isSnoozed(session, now)) return SessionSection.Snoozed;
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
    case SessionSection.Snoozed:
      return by((session) => Date.parse(session.snoozed_until ?? '') || 0, 1);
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

const WEEKDAY: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

/** One row of the snooze menu, as the clock stands. */
export type SnoozeChoice = { id: string; label: string; until: string };

export function snoozePresetId(preset: SnoozePreset): string {
  return preset.kind === 'after' ? `after:${preset.minutes}` : `at:${preset.day}:${preset.time}`;
}

function durationLabel(minutes: number): string {
  const plural = (count: number, unit: string) => `In ${count} ${unit}${count === 1 ? '' : 's'}`;
  if (minutes % (24 * 60) === 0) return plural(minutes / (24 * 60), 'day');
  if (minutes % 60 === 0) return plural(minutes / 60, 'hour');
  return plural(minutes, 'minute');
}

function daysAhead(day: SnoozePreset & { kind: 'at' }, now: Date): number {
  if (day.day === 'today') return 0;
  if (day.day === 'tomorrow') return 1;
  return ((WEEKDAY[day.day] ?? 0) - now.getDay() + 7) % 7 || 7;
}

/** A repeated local hour at a DST change: once the first passed, the second occurrence. */
function nextOccurrence(wake: Date, now: Date): Date {
  if (wake > now) return wake;
  const laterOffset = new Date(wake.getTime() + 24 * 3_600_000).getTimezoneOffset();
  const shift = laterOffset - wake.getTimezoneOffset();
  if (shift <= 0) return wake;
  const later = new Date(wake.getTime() + shift * 60_000);
  return later.getTimezoneOffset() === laterOffset ? later : wake;
}

/** A preset's wake time and label from `now`; null for a time today that has passed. */
export function resolveSnoozePreset(preset: SnoozePreset, now: Date): SnoozeChoice | null {
  const id = snoozePresetId(preset);
  if (preset.kind === 'after') {
    return {
      id,
      label: durationLabel(preset.minutes),
      until: new Date(now.getTime() + preset.minutes * 60_000).toISOString(),
    };
  }
  const ahead = daysAhead(preset, now);
  const [hour = 0, minute = 0] = preset.time.split(':').map(Number);
  // One constructor call: advancing a date in a DST gap can carry the skipped hour into the next day.
  const wake = nextOccurrence(new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead, hour, minute), now);
  if (wake.getTime() <= now.getTime()) return null;
  const name =
    ahead === 0
      ? hour < 12
        ? 'This morning'
        : hour < 17
          ? 'This afternoon'
          : 'This evening'
      : ahead === 1
        ? 'Tomorrow'
        : preset.day === 'monday'
          ? 'Next week'
          : preset.day.charAt(0).toUpperCase() + preset.day.slice(1);
  return { id, label: `${name} at ${preset.time}`, until: wake.toISOString() };
}

/** The snooze menu: soonest first, one row per wake minute, then Indefinitely. */
export function resolveSnoozeChoices(presets: SnoozePreset[], now: Date): SnoozeChoice[] {
  const minute = (choice: SnoozeChoice) => Math.floor(Date.parse(choice.until) / 60_000);
  const seen = new Set<number>();
  return presets
    .flatMap((preset) => resolveSnoozePreset(preset, now) ?? [])
    .sort((a, b) => minute(a) - minute(b))
    .filter((choice) => {
      if (seen.has(minute(choice))) return false;
      seen.add(minute(choice));
      return true;
    })
    .concat({ id: 'indefinite', label: 'Indefinitely', until: INDEFINITE_SNOOZE_UNTIL });
}

export type CustomSnooze =
  | { mode: 'date'; date: string; time: string }
  | { mode: 'duration'; amount: string; unit: 'minutes' | 'hours' | 'days' };

const pad = (value: number, width = 2) => String(value).padStart(width, '0');
const localDate = (date: Date) => `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const localTime = (date: Date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;

/** Custom…: the wake time, or null when it is not a real local time or not in the future. */
export function resolveCustomSnooze(input: CustomSnooze, now: Date): string | null {
  let wake: Date;
  if (input.mode === 'duration') {
    const amount = Number(input.amount);
    if (input.amount.trim() === '' || !Number.isFinite(amount) || amount <= 0) return null;
    const unit = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 }[input.unit];
    wake = new Date(now.getTime() + amount * unit);
  } else {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || !/^\d{2}:\d{2}$/.test(input.time)) return null;
    wake = new Date(`${input.date}T${input.time}:00`);
    // A rolled-over date or a local time a DST change skips.
    if (localDate(wake) !== input.date || localTime(wake) !== input.time) return null;
    wake = nextOccurrence(wake, now);
  }
  return Number.isFinite(wake.getTime()) && wake.getTime() > now.getTime() ? wake.toISOString() : null;
}

/** A snoozed row's wake: `∞`, `now`, `45m`, `3h`, `2d`. */
export function snoozeWakeLabel(snoozedUntil: string, now: number): string {
  if (isIndefiniteSnooze(snoozedUntil)) return '∞';
  const wake = Date.parse(snoozedUntil);
  if (Number.isNaN(wake) || wake <= now) return 'now';
  const minutes = Math.max(1, Math.floor(wake / 60_000) - Math.floor(now / 60_000));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.ceil(minutes / 60)}h`;
  return `${Math.ceil(minutes / (24 * 60))}d`;
}

/** One call Undo makes, in order. */
export type UndoStep =
  | { action: 'unsettle' }
  | { action: 'unsnooze' }
  | { action: 'unarchive' }
  | { action: 'pin'; order: number | null }
  | { action: 'order'; order: number }
  | { action: 'snooze'; until: string };

export type UndoableAction = 'settle' | 'snooze' | 'unpin' | 'archive';

/** What Undo calls to put back what `action` changed, from the Session as it was before it. */
export function planUndo(
  action: UndoableAction,
  before: Pick<LifecycleFields, 'pinned_at' | 'pin_order' | 'active_order' | 'snoozed_until'>,
  now: number,
): UndoStep[] {
  const snoozedUntil = before.snoozed_until !== null && isSnoozed(before, now) ? before.snoozed_until : null;
  const snooze: UndoStep[] = snoozedUntil === null ? [] : [{ action: 'snooze', until: snoozedUntil }];
  const pin: UndoStep = { action: 'pin', order: before.pin_order };
  switch (action) {
    case 'archive':
      return [{ action: 'unarchive' }];
    case 'snooze':
      return snoozedUntil === null ? [{ action: 'unsnooze' }] : snooze;
    case 'unpin':
      // Pinning clears a snooze, so the snooze goes back after the pin.
      return [pin, ...snooze];
    case 'settle': {
      // The Active place goes first: the server refuses an Active reorder while the Session is pinned.
      const place: UndoStep[] = before.active_order === null ? [] : [{ action: 'order', order: before.active_order }];
      return [{ action: 'unsettle' }, ...place, ...(before.pinned_at !== null ? [pin] : []), ...snooze];
    }
  }
}

/** Whether an Undo step still applies: a snooze whose wake time passed is not put back. */
export function undoStepApplies(step: UndoStep, now: number): boolean {
  return step.action !== 'snooze' || Date.parse(step.until) > now;
}

/** `POST /sessions/:id/pin`: the pin place, for Undo; without it the Session goes to the top. */
export const pinBodySchema = z.object({ order: z.number().finite().nullable().optional() }).strict();

/** `POST /sessions/:id/order`: after another Session of its section (null is the top), or an exact place for Undo. */
export const orderBodySchema = z.union([
  z.object({ after_id: z.string().min(1).nullable() }).strict(),
  z.object({ order: z.number().finite() }).strict(),
]);

/** `POST /sessions/:id/snooze`. */
export const snoozeBodySchema = z.object({ until: z.iso.datetime({ offset: true }) }).strict();
