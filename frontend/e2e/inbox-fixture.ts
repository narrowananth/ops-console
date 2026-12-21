import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { type FakeSession, fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = new Date().toISOString();

/** The fake inbox the Sessions specs share: Sessions, Session groups and every call the page makes. */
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

export type Group = { id: string; name: string; icon: string | null; position: number; created_at: string };

/**
 * A daemon for the inbox kept in the test: the Sessions, the groups and every call the page makes. Lifecycle calls
 * change the Sessions as the daemon does; group calls move them in and out of groups.
 */
export async function routeInbox(page: Page, sessions: FakeSession[], groups: Group[] = [], runs: unknown[] = []) {
  const state = { sessions, groups, calls: [] as { method: string; path: string; body: unknown }[] };
  const view = (group: Group) => {
    const mine = state.sessions.filter((one) => one.group_id === group.id);
    return { ...group, sessions: mine.length, open: mine.filter((one) => one.settled_at === null).length };
  };
  const answer = (id: string) => ({ json: { data: state.sessions.find((one) => one.id === id) } });
  const change = (id: string, values: Partial<FakeSession>) => {
    state.sessions = state.sessions.map((one) => (one.id === id ? { ...one, ...values } : one));
  };
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [REPO], meta: { next_cursor: null } } }));
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      const body = request.postDataJSON() as { group_id?: string };
      state.calls.push({ method: 'POST', path: '/sessions', body });
      const made = fakeSession({
        id: 'new1',
        kind: 'anonymous',
        repo_id: null,
        branch: null,
        title: 'New Session',
        group_id: body.group_id ?? null,
        group_order: 99,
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
  await page.route('**/api/session-groups', (route) => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as { name: string };
      const group = {
        id: `g${state.groups.length + 1}`,
        name: body.name,
        icon: null,
        position: state.groups.length,
        created_at: NOW,
      };
      state.groups = [...state.groups, group];
      return route.fulfill({ status: 201, json: { data: view(group) } });
    }
    return route.fulfill({
      json: {
        data: state.groups.filter((group) => state.sessions.some((one) => one.group_id === group.id)).map(view),
        meta: { next_cursor: null, enabled: true },
      },
    });
  });
  await page.route(/\/api\/session-groups\/[\w-]+$/, (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1) ?? '';
    state.calls.push({
      method: route.request().method(),
      path: `/session-groups/${id}`,
      body: route.request().postDataJSON(),
    });
    if (route.request().method() === 'DELETE') {
      for (const one of state.sessions) if (one.group_id === id) change(one.id, { group_id: null, group_order: null });
      state.groups = state.groups.filter((group) => group.id !== id);
      return route.fulfill({ status: 204 });
    }
    const body = route.request().postDataJSON() as Partial<Group>;
    state.groups = state.groups.map((group) => (group.id === id ? { ...group, ...body } : group));
    const group = state.groups.find((one) => one.id === id);
    return route.fulfill({ json: { data: group ? view(group) : null } });
  });
  await page.route(/\/api\/sessions\/[\w-]+\/group$/, (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2) ?? '';
    const body = route.request().postDataJSON() as { group_id?: string; name?: string } | null;
    state.calls.push({ method: route.request().method(), path: `/sessions/${id}/group`, body });
    if (route.request().method() === 'DELETE') {
      change(id, { group_id: null, group_order: null });
      return route.fulfill(answer(id));
    }
    let groupId = body?.group_id;
    if (groupId === undefined) {
      const named = state.groups.find((group) => group.name === body?.name);
      groupId = named?.id ?? `g${state.groups.length + 1}`;
      if (!named)
        state.groups = [
          ...state.groups,
          { id: groupId, name: body?.name ?? '', icon: null, position: state.groups.length, created_at: NOW },
        ];
    }
    change(id, { group_id: groupId, group_order: state.sessions.length });
    return route.fulfill(answer(id));
  });
  await page.route(/\/api\/sessions\/[\w-]+\/(settle|unsettle|wake|snooze|pin|unpin|archive|unarchive)$/, (route) => {
    const parts = new URL(route.request().url()).pathname.split('/');
    const id = parts.at(-2) ?? '';
    const action = parts.at(-1) ?? '';
    const body = route.request().postDataJSON() as { until?: string } | null;
    state.calls.push({ method: 'POST', path: `/sessions/${id}/${action}`, body });
    if (action === 'settle') change(id, { settled_at: new Date().toISOString(), settled_by: 'operator' });
    if (action === 'unsettle') change(id, { settled_at: null, settled_by: null });
    if (action === 'wake') change(id, { snoozed_until: null, snoozed_at: null });
    if (action === 'snooze') change(id, { snoozed_until: body?.until ?? null, snoozed_at: NOW });
    if (action === 'pin') change(id, { pinned_at: NOW, pin_order: 0 });
    if (action === 'unpin') change(id, { pinned_at: null, pin_order: null });
    if (action === 'archive') change(id, { archived_at: new Date().toISOString() });
    if (action === 'unarchive') change(id, { archived_at: null });
    return route.fulfill(answer(id));
  });
  await page.route(/\/api\/sessions\/[\w-]+\/title\/regenerate$/, (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-3) ?? '';
    state.calls.push({ method: 'POST', path: `/sessions/${id}/title/regenerate`, body: null });
    change(id, { title: 'Coupon rounding' });
    return route.fulfill({ json: { data: { outcome: 'renamed', title: 'Coupon rounding' } } });
  });
  return state;
}

export const open = (page: Page) => page.goto(`${daemon.url}/sessions#token=${daemon.token}`);
export const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
export const rowOf = (page: Page, title: string) => page.locator('li[data-row-id]').filter({ hasText: title });
