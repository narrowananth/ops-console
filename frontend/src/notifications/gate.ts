import { RunOutcome } from '@ops-console/shared';

/** t3code's two kinds: a turn that completed, and a Session that needs the operator. */
export type NotificationKind = 'completion' | 'input';

/** What needs the operator: an Approval, a question or a Masked field, a usage limit, a failed run. */
export type AttentionStatus = 'approval' | 'input' | 'limited' | 'failed';

/** What a notification says, by what happened. */
export const NOTIFICATION_TITLES: Record<AttentionStatus | 'completed', string> = {
  completed: 'Session completed',
  approval: 'Approval needed',
  input: 'Input needed',
  limited: 'Usage limit reached',
  failed: 'Session failed',
};

/**
 * What a run's end asks of the operator: nothing for a stopped or paused run, a usage limit, a failure, or a completed
 * turn. A run from before the outcome was sent tells done from failed by its status.
 */
export function endingOf(outcome: RunOutcome | null, status: 'done' | 'failed'): AttentionStatus | 'completed' | null {
  switch (outcome) {
    case RunOutcome.Done:
      return 'completed';
    case RunOutcome.Stopped:
    case RunOutcome.Paused:
      return null;
    case RunOutcome.RateLimited:
      return 'limited';
    case RunOutcome.Failed:
    case RunOutcome.SignedOut:
    case RunOutcome.Interrupted:
      return 'failed';
    case null:
      return status === 'done' ? 'completed' : 'failed';
  }
}

export type GateOptions = {
  /** Archived: nothing notifies. */
  archived: boolean;
  /** Snoozed, or a run a job started: a completed turn stays quiet. */
  silenced: boolean;
};

/**
 * Decides which events notify, as t3code's notification gate: a request notifies once by its id until the Session
 * stops needing the operator, a run's end once by its message, a completed turn never while the Session is snoozed or
 * the run was a job's, and nothing for an archived Session.
 */
export function createNotificationGate() {
  /** Request keys seen since the Session last stopped needing the operator. */
  const attended = new Map<string, Set<string>>();
  /** The run endings already handled, by their message. */
  const ended = new Set<string>();
  return {
    /** A request or a failure: true the first time its key is seen. */
    attention(sessionId: string, key: string, options: GateOptions): boolean {
      if (options.archived) return false;
      const seen = attended.get(sessionId) ?? new Set<string>();
      if (seen.has(key)) return false;
      seen.add(key);
      attended.set(sessionId, seen);
      return true;
    },
    /** A completed turn: true once per run, unless the Session is archived or silenced. */
    completion(sessionId: string, messageId: string, options: GateOptions): boolean {
      const key = `${sessionId}:${messageId}`;
      if (ended.has(key)) return false;
      ended.add(key);
      return !options.archived && !options.silenced;
    },
    /** The Session works again or sits idle: a request seen before can notify again once it comes back. */
    settle(sessionId: string): void {
      attended.delete(sessionId);
    },
  };
}

/** FNV-1a over the Session id, 16 hex digits: Windows drops a toast whose tag is long. */
export function notificationTag(sessionId: string): string {
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < sessionId.length; index++) {
    hash ^= BigInt(sessionId.charCodeAt(index));
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
}
