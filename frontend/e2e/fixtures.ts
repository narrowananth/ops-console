import type { Session } from '@ops-console/shared';

/**
 * A type as it crosses the wire: each string enum as its values, so a spec writes `state: 'idle'` where the type says
 * `SessionState.Idle`.
 */
export type Wire<T> = T extends string
  ? `${T}`
  : T extends readonly (infer U)[]
    ? Wire<U>[]
    : T extends object
      ? { [K in keyof T]: Wire<T[K]> }
      : T;

export type FakeSession = Wire<Session>;

/** A subagent on a fake Session's `subagents`. */
export type FakeSubagent = FakeSession['subagents'][number];

/** A Session on a fake Session's `spawned`. */
export type FakeSpawnedSession = FakeSession['spawned'][number];

/** The fields a spec sets on a fake Session; the rest come from `fakeSession`. */
export type SessionChange = Partial<FakeSession>;

const AT = '2026-01-01T00:00:00.000Z';

/**
 * A Session as `GET /sessions` answers it: an idle `repo` Session in Repo `r1` on `main`, run by Claude, with nothing
 * pinned, settled, snoozed or archived. Typed against the shared Session, so a field the API gains fails here at
 * typecheck rather than in a page that reads it.
 */
export function fakeSession(change: SessionChange = {}): FakeSession {
  return {
    id: 's1',
    kind: 'repo',
    title: 'Session',
    model: 'claude-opus-5-5',
    effort: 'medium',
    access_mode: 'auto',
    interaction_mode: 'default',
    model_options: { fast: false, thinking: true, context_1m: false, ultracode: false },
    account_id: null,
    agent: 'claude',
    harness: 'claude',
    harnesses: ['claude', 'codex'],
    supports: { edit: true, warm: true, steer: 'native', plan: false, goals: 'native', compact: true },
    repo_id: 'r1',
    branch: 'main',
    pr_number: null,
    pr_action: null,
    pull_request: null,
    pull_requests: [],
    alert_id: null,
    extra_repo_ids: [],
    workspace_mode: 'worktree',
    folder: null,
    state: 'idle',
    last_message_preview: null,
    last_error: null,
    created_at: AT,
    last_active_at: AT,
    queued_messages: [],
    spawned_by: null,
    spawned: [],
    subagents: [],
    pinned_at: null,
    pin_order: null,
    active_order: null,
    settled_at: null,
    settled_by: null,
    reopened_at: null,
    snoozed_at: null,
    snoozed_until: null,
    archived_at: null,
    auto_settle: true,
    group_id: null,
    group_order: null,
    side_chat_of: null,
    side_chats: [],
    goal: null,
    ...change,
  };
}
