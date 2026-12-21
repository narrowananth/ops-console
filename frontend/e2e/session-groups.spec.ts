import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { type FakeSession, fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = new Date().toISOString();
const IN_TWO_HOURS = new Date(Date.now() + 2 * 3_600_000).toISOString();

const REPO = {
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

type Group = { id: string; name: string; icon: string | null; position: number; created_at: string };

/**
 * A daemon for the inbox kept in the test: the Sessions, the groups and every call the page makes. Lifecycle calls
 * change the Sessions as the daemon does; group calls move them in and out of groups.
 */
async function routeInbox(page: Page, sessions: FakeSession[], groups: Group[] = [], runs: unknown[] = []) {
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
            : state.sessions.filter((one) => (kind === 'anonymous') === (one.kind === 'anonymous')),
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
  await page.route(/\/api\/sessions\/[\w-]+\/(settle|unsettle|wake|snooze|pin|unpin)$/, (route) => {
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

const open = (page: Page) => page.goto(`${daemon.url}/sessions#token=${daemon.token}`);
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const rowOf = (page: Page, title: string) => page.locator('li[data-row-id]').filter({ hasText: title });

test('a group lists its Sessions across Repos under one heading; a running one stays there, a folded one names what waits, and the fold survives a reload', async ({
  page,
}) => {
  await routeInbox(
    page,
    [
      fakeSession({ id: 's1', title: 'Fix the cart', group_id: 'g1', group_order: 1, state: 'working' }),
      fakeSession({
        id: 's2',
        kind: 'anonymous',
        repo_id: null,
        branch: null,
        title: 'Draft the plan',
        group_id: 'g1',
        group_order: 2,
        state: 'waiting_input',
      }),
      fakeSession({ id: 's3', title: 'Loose one' }),
    ],
    [{ id: 'g1', name: 'Checkout', icon: '🛒', position: 0, created_at: NOW }],
  );
  await open(page);
  const active = section(page, 'Active');
  const group = active.getByRole('listitem', { name: 'Group Checkout' });
  await expect(group.getByRole('list', { name: 'Checkout Sessions' }).locator('li[data-row-id]')).toHaveText([
    /Fix the cart/,
    /Draft the plan/,
  ]);
  // The running Session stays with its group, not in Working.
  await expect(section(page, 'Working')).toHaveCount(0);
  await group.getByRole('button', { name: 'Fold group Checkout' }).click();
  await expect(group.getByRole('button', { name: 'Fold group Checkout' })).toContainText('needs you');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Fold group Checkout' })).toHaveAttribute('aria-expanded', 'false');
});

test('Add to group makes a group by name, Remove from group takes it out, and Ungroup leaves the Sessions on their own', async ({
  page,
}) => {
  const state = await routeInbox(page, [
    fakeSession({ id: 's1', title: 'Fix the cart' }),
    fakeSession({ id: 's2', title: 'Round the tax' }),
  ]);
  await open(page);
  await rowOf(page, 'Fix the cart').hover();
  await page.getByRole('button', { name: 'Actions for Fix the cart' }).click();
  await page.getByRole('menuitem', { name: 'Add to group…' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Add to group' });
  await dialog.getByRole('textbox').fill('Pricing');
  await dialog.getByRole('button', { name: 'Create group' }).click();
  await expect(page.getByRole('listitem', { name: 'Group Pricing' })).toContainText('Fix the cart');
  expect(state.calls.at(-1)).toEqual({ method: 'PUT', path: '/sessions/s1/group', body: { name: 'Pricing' } });

  // A listed group is offered by name in the dialog.
  await rowOf(page, 'Round the tax').hover();
  await page.getByRole('button', { name: 'Actions for Round the tax' }).click();
  await page.getByRole('menuitem', { name: 'Add to group…' }).click();
  await page
    .getByRole('alertdialog', { name: 'Add to group' })
    .getByRole('button', { name: /Pricing/ })
    .click();
  await expect(page.getByRole('listitem', { name: 'Group Pricing' }).locator('li[data-row-id]')).toHaveCount(2);

  await rowOf(page, 'Round the tax').hover();
  await page.getByRole('button', { name: 'Actions for Round the tax' }).click();
  await page.getByRole('menuitem', { name: 'Remove from group' }).click();
  await expect(page.getByRole('listitem', { name: 'Group Pricing' }).locator('li[data-row-id]')).toHaveCount(1);

  await page
    .getByRole('listitem', { name: 'Group Pricing' })
    .getByRole('button', { name: 'Fold group Pricing' })
    .hover();
  await page.getByRole('button', { name: 'Actions for group Pricing' }).click();
  await page.getByRole('menuitem', { name: 'Ungroup' }).click();
  await expect(page.getByRole('listitem', { name: 'Group Pricing' })).toHaveCount(0);
  await expect(rowOf(page, 'Fix the cart')).toBeVisible();
});

test('New Session in group starts the Session in that group', async ({ page }) => {
  const state = await routeInbox(
    page,
    [fakeSession({ id: 's1', title: 'Fix the cart', group_id: 'g1', group_order: 1 })],
    [{ id: 'g1', name: 'Checkout', icon: null, position: 0, created_at: NOW }],
  );
  await open(page);
  await page.getByRole('button', { name: 'Fold group Checkout' }).hover();
  await page.getByRole('button', { name: 'Actions for group Checkout' }).click();
  await page.getByRole('menuitem', { name: 'New Session in group' }).click();
  await expect(page.getByText('Joins the group Checkout when it starts.')).toBeVisible();
  await page.getByRole('button', { name: 'Repo for a new Session' }).click();
  await page.getByRole('option', { name: /No Repo/ }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect
    .poll(() => state.calls.find((call) => call.path === '/sessions')?.body)
    .toEqual({ kind: 'anonymous', group_id: 'g1' });
});

test('Settled lists 10 at a time with Show more', async ({ page }) => {
  const settled = Array.from({ length: 25 }, (_, index) =>
    fakeSession({
      id: `s${index + 1}`,
      title: `Done ${index + 1}`,
      settled_at: new Date(Date.now() - index * 60_000).toISOString(),
      settled_by: 'operator',
    }),
  );
  await routeInbox(page, settled);
  await open(page);
  const done = section(page, 'Settled');
  await done.getByRole('button', { name: 'Fold Settled' }).click();
  await expect(done.locator('li[data-row-id]')).toHaveCount(10);
  await done.getByRole('button', { name: 'Show more (15)' }).click();
  await expect(done.locator('li[data-row-id]')).toHaveCount(20);
  await done.getByRole('button', { name: 'Show more (5)' }).click();
  await expect(done.locator('li[data-row-id]')).toHaveCount(25);
  await expect(done.getByRole('button', { name: /Show more/ })).toHaveCount(0);
});

test('dragging down from a row’s Settle button settles the run of rows it passes, with one Undo; Escape cancels', async ({
  page,
}) => {
  const state = await routeInbox(
    page,
    ['One', 'Two', 'Three', 'Four'].map((title, index) =>
      fakeSession({ id: `s${index + 1}`, title, last_active_at: new Date(Date.now() - index * 60_000).toISOString() }),
    ),
  );
  await open(page);
  const settle = async (title: string) => {
    await rowOf(page, title).hover();
    return page.getByRole('button', { name: `Settle ${title}` }).boundingBox();
  };
  const from = await settle('One');
  const to = (await rowOf(page, 'Three').boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
  if (!from) throw new Error('no Settle button');
  // Escape cancels a drag: nothing settles.
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, to.y + to.height / 2, { steps: 6 });
  await expect(page.locator('li[data-row-id].ring-1')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(state.calls.filter((call) => call.path.endsWith('/settle'))).toEqual([]);

  const again = await settle('One');
  if (!again) throw new Error('no Settle button');
  await page.mouse.move(again.x + again.width / 2, again.y + again.height / 2);
  await page.mouse.down();
  await page.mouse.move(again.x + again.width / 2, to.y + to.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect
    .poll(() => state.calls.filter((call) => call.path.endsWith('/settle')).map((call) => call.path))
    .toEqual(['/sessions/s1/settle', '/sessions/s2/settle', '/sessions/s3/settle']);
  const toast = page.getByRole('status').filter({ hasText: 'Settled: 3 Sessions' });
  await expect(toast).toBeVisible();
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => state.calls.filter((call) => call.path.endsWith('/unsettle')).length).toBe(3);
});

test('the Session menu regenerates the title, copies its link, and after a usage limit offers Resume and Snooze until reset', async ({
  page,
}) => {
  const run = {
    session: fakeSession({ id: 's1', title: 'Fix the cart' }),
    running: false,
    outcome: 'rate_limited',
    started_at: NOW,
    finished_at: NOW,
    can_resume: true,
    can_retry: true,
    subagents: [],
    health: 'failed',
    health_reason: 'Usage limit',
    activity: null,
    cost_usd: null,
    tokens: null,
    usage: null,
    limit: { since: NOW, resets_at: IN_TWO_HOURS },
    resume: null,
    split: [],
  };
  const state = await routeInbox(page, [fakeSession({ id: 's1', title: 'Fix the cart' })], [], [run]);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page);
  const menu = async () => {
    await rowOf(page, 'Fix the cart').hover();
    await page.getByRole('button', { name: 'Actions for Fix the cart' }).click();
  };
  await menu();
  await page.getByRole('menuitem', { name: 'Regenerate title' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Renamed “Coupon rounding”' })).toBeVisible();

  await rowOf(page, 'Coupon rounding').hover();
  await page.getByRole('button', { name: 'Actions for Coupon rounding' }).click();
  await page.getByRole('menuitem', { name: 'Copy link' }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(`${daemon.url}/sessions?session=s1`);

  await rowOf(page, 'Coupon rounding').hover();
  await page.getByRole('button', { name: 'Actions for Coupon rounding' }).click();
  await expect(page.getByRole('menuitem', { name: 'Resume' })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Snooze until reset' }).click();
  await expect
    .poll(() => state.calls.find((call) => call.path === '/sessions/s1/snooze')?.body)
    .toEqual({ until: IN_TWO_HOURS });
});
