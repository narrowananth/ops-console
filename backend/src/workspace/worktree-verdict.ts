import type { WorktreeKeepReason, WorktreeRemoveReason } from '@ops-console/shared';

/** A worktree changed this recently stays: its subagent may not have committed yet. */
const SETTLE_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** What the console read about one Session or Subagent worktree. */
export type WorktreeFacts = {
  /** A Session worktree whose Session is still there. */
  sessionExists: boolean;
  /** Its Session, or the Session it sits in, has a run going. */
  runGoing: boolean;
  /** Uncommitted changes, tracked or untracked. */
  dirty: boolean;
  /** Processes whose working folder is inside it. */
  processes: number;
  /** A detached HEAD no branch holds. */
  uniqueCommits: boolean;
  /** `origin/<default branch>` holds its HEAD. */
  inProduction: boolean;
  /** A merged pull request names its branch and HEAD; null when the host did not answer. */
  merged: boolean | null;
  /** The newest of its HEAD commit time and its index file's change, in ms. */
  changedAt: number;
};

/** The rules that are on. */
export type WorktreeRules = { unchanged: boolean; merged: boolean; afterDays: number | null };

export type WorktreeVerdict =
  | { action: 'remove'; reason: WorktreeRemoveReason }
  | { action: 'keep'; reason: WorktreeKeepReason };

/** Keep what something still needs; otherwise remove by the first rule that is on and met. */
export function worktreeVerdict(facts: WorktreeFacts, rules: WorktreeRules, now: number): WorktreeVerdict {
  const keep = (reason: WorktreeKeepReason): WorktreeVerdict => ({ action: 'keep', reason });
  if (facts.sessionExists) return keep('session_exists');
  if (facts.runGoing) return keep('run_going');
  if (facts.dirty) return keep('uncommitted_changes');
  if (facts.processes > 0) return keep('in_use');
  if (facts.uniqueCommits) return keep('unique_commits');
  if (now - facts.changedAt < SETTLE_MS) return keep('recently_changed');
  if (rules.unchanged && facts.inProduction) return { action: 'remove', reason: 'unchanged' };
  if (rules.merged && facts.merged === true) return { action: 'remove', reason: 'merged' };
  if (rules.afterDays !== null && now - facts.changedAt > rules.afterDays * DAY_MS) {
    return { action: 'remove', reason: 'idle' };
  }
  return keep('rule_unmet');
}
