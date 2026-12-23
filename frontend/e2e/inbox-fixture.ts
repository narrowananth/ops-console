import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { type FakeSession, fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = new Date().toISOString();

/** The fake inbox the Sessions specs share: Sessions and every call the page makes. */
export const REPO = {
  id: 'r1',
  name: 'checkout-api',
  path: '/work/checkout-api',
  host: 'github',
  remote_slug: 'example/checkout-api',
  origin_slug: null,
  default_branch: 'main',
  created_at: NOW,
  branch: 'main',
  dirty: false,
  missing: false,
  session_count: 1,
};

/**
 * A daemon for the inbox kept in the test: the Sessions and every call the page makes. Lifecycle calls change the
 * Sessions as the daemon does.
 */
export async function routeInbox(page: Page, sessions: FakeSession[], runs: unknown[] = []) {
  const state = { sessions, calls: [] as { method: string; path: string; body: unknown }[] };
  const answer = (id: string) => ({ json: { data: state.sessions.find((one) => one.id === id) } });
  const change = (id: string, values: Partial<FakeSession>) => {
    state.sessions = state.sessions.map((one) => (one.id === id ? { ...one, ...values } : one));
  };
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [REPO], meta: { next_cursor: null } } }));
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      const body: unknown = request.postDataJSON();
      state.calls.push({ method: 'POST', path: '/sessions', body });
      const made = fakeSession({
        id: 'new1',
        kind: 'anonymous',
        repo_id: null,
        branch: null,
        title: 'New Session',
      });
      state.sessions = [...state.sessions, made];
      return route.fulfill({ status: 201, json: { data: made } });
    }
    const kind = new URL(request.url()).searchParams.get('kind');
    return route.fulfill({
      json: {
        data:
          kind === 'devtools'
            ? []
            : state.sessions.filter(
                (one) => one.archived_at === null && (kind === 'anonymous') === (one.kind === 'anonymous'),
              ),
      },
    });
  });
  await page.route(/\/api\/sessions\/[\w-]+\/messages$/, (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/agent-runs', (route) => route.fulfill({ json: { data: runs } }));
  await page.route(/\/api\/sessions\/[\w-]+\/(settle|unsettle|pin|unpin|archive|unarchive|read|unread)$/, (route) => {
    const parts = new URL(route.request().url()).pathname.split('/');
    const id = parts.at(-2) ?? '';
    const action = parts.at(-1) ?? '';
    state.calls.push({ method: 'POST', path: `/sessions/${id}/${action}`, body: route.request().postDataJSON() });
    if (action === 'settle') change(id, { settled_at: new Date().toISOString(), settled_by: 'operator' });
    if (action === 'unsettle') change(id, { settled_at: null, settled_by: null });
    if (action === 'pin') change(id, { pinned_at: NOW, pin_order: 0 });
    if (action === 'unpin') change(id, { pinned_at: null, pin_order: null });
    if (action === 'archive') change(id, { archived_at: new Date().toISOString() });
    if (action === 'unarchive') change(id, { archived_at: null });
    if (action === 'read') change(id, { unread: false });
    if (action === 'unread') change(id, { unread: true });
    return route.fulfill(answer(id));
  });
  return state;
}

export const open = (page: Page) => page.goto(`${daemon.url}/sessions#token=${daemon.token}`);
export const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
export const rowOf = (page: Page, title: string) => page.locator('li[data-row-id]').filter({ hasText: title });
