import { isSnoozed, PrState, type SessionLifecycleSetting, SessionState, SettledBy } from '@ops-console/shared';
import type { SessionRow } from './sessions.service';

const DAY_MS = 86_400_000;

/** A Session's pull request as the Git host has it; null when the host did not answer. */
export type SettlingPullRequest = { state: PrState; finished_at: string | null } | null;

const latest = (...times: (string | null)[]): number =>
  Math.max(
    ...times.map((time) => (time === null ? Number.NEGATIVE_INFINITY : Date.parse(time))).filter(Number.isFinite),
  );

/** Whether auto-settle may look at the Session at all (Behavior 21). */
/** `queued` is how many Queued messages the Session holds; one blocks auto-settle as a running turn does. */
export function autoSettleCandidate(row: SessionRow, queued = 0): boolean {
  return (
    row.archivedAt === null &&
    row.settledAt === null &&
    row.pinnedAt === null &&
    row.autoSettle &&
    row.reopenedAt === null &&
    queued === 0 &&
    row.state !== SessionState.Working &&
    row.state !== SessionState.WaitingInput &&
    row.state !== SessionState.WaitingApproval
  );
}

/**
 * When and why auto-settle settles the Session, or null to leave it (T3 Code's `resolveAutoSettlementAt`). `pulls` are
 * its pull requests; the settle time is its last activity, so Settled keeps activity order.
 */
export function autoSettleDue(input: {
  row: SessionRow;
  pulls: SettlingPullRequest[];
  rules: SessionLifecycleSetting;
  now: number;
  queued?: number;
}): { at: string; by: SettledBy } | null {
  const { row, pulls, rules, now } = input;
  if (!autoSettleCandidate(row, input.queued ?? 0)) return null;
  const activity = latest(row.createdAt, row.lastActiveAt, row.runFinishedAt);
  const at = new Date(activity).toISOString();
  // An open pull request, or one the host did not answer for, may not have finished: only inactivity settles then.
  const finished = pulls.every((pull) => pull !== null && pull.state !== PrState.Open);
  if (pulls.length > 0 && finished) {
    const last = (pulls as NonNullable<SettlingPullRequest>[]).reduce((a, b) =>
      Date.parse(b.finished_at ?? '') > Date.parse(a.finished_at ?? '') ? b : a,
    );
    const settles = last.state === PrState.Closed || (last.state === PrState.Merged && rules.auto_settle_on_merge);
    // Finished after the Session's last message: a message sent after the merge keeps it open.
    const anchor = latest(row.createdAt, row.runStartedAt);
    const finishedAt = Date.parse(last.finished_at ?? '');
    if (settles && !Number.isNaN(finishedAt) && finishedAt >= anchor) return { at, by: SettledBy.PullRequest };
  }
  // Snooze defers inactivity only; a finished pull request still settles above.
  if (isSnoozed({ snoozed_until: row.snoozedUntil }, now)) return null;
  if (rules.auto_settle_keep_pull_requests && pulls.length > 0) return null;
  if (rules.auto_settle_after_days === null) return null;
  // A snooze that ran out counts its wake as activity.
  const woke = row.snoozedUntil !== null && Date.parse(row.snoozedUntil) <= now ? row.snoozedUntil : null;
  const inactiveSince = latest(row.createdAt, row.lastActiveAt, row.runFinishedAt, woke);
  return inactiveSince < now - rules.auto_settle_after_days * DAY_MS
    ? { at: new Date(inactiveSince).toISOString(), by: SettledBy.Inactive }
    : null;
}
