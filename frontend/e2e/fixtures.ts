import type { Session } from '@ops-console/shared';
import { expect, type Page, type Request } from '@playwright/test';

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
 * pinned, settled or archived. Typed against the shared Session, so a field the API gains fails here at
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
    archived_at: null,
    unread: false,
    can_mark_unread: false,
    auto_settle: true,
    side_chat_of: null,
    side_chats: [],
    goal: null,
    ...change,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * A request's JSON body without its `command_id`: a fresh id each command carries so the daemon runs a retried send
 * once. The id must be there and well formed; the rest is what a spec compares.
 */
// biome-ignore lint/suspicious/noExplicitAny: typed like postDataJSON, which it stands in for.
export function commandBody(request: Request): any {
  const body = request.postDataJSON() as unknown;
  if (body === null || typeof body !== 'object' || !('command_id' in body)) return body;
  const { command_id, ...rest } = body as Record<string, unknown>;
  expect(command_id).toMatch(UUID);
  return rest;
}

/** A file's script that says what it could read, to any page of the console's own address. */
export const TOKEN_READER =
  "new BroadcastChannel('opened').postMessage(localStorage.getItem('ops-console.token') ? 'the token' : 'the page');";

/** What `TOKEN_READER` read from `address`, opened in a tab of its own as the browser's menu opens an image. */
export async function readFromItsOwnTab(page: Page, address: string | null): Promise<string> {
  const heard = page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        new BroadcastChannel('opened').onmessage = (event) => resolve(event.data);
        setTimeout(() => resolve('nothing'), 1500);
      }),
  );
  const tab = await page.context().newPage();
  // A file the browser saves instead of showing ends the navigation with an error.
  await tab.goto(address ?? '').catch(() => undefined);
  const read = await heard;
  await tab.close();
  return read;
}
