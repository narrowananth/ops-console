import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, type Page, test, type WebSocketRoute } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });

type Point = { status: string; at: string };
const points = (...statuses: string[]): Point[] =>
  statuses.map((status, index) => ({ status, at: ago((statuses.length - index) * 5) }));

const item = (area: string, target: string, id: string, name: string, change: Record<string, unknown> = {}) => ({
  area,
  target,
  id,
  name,
  kind: 'mcp',
  status: 'ok',
  detail: null,
  latency_ms: 12,
  last_checked_at: ago(2),
  failing_since: null,
  recovered_at: null,
  history: points('ok', 'ok', 'ok', 'ok'),
  ...change,
});

const area = (change: Record<string, unknown> = {}) => ({
  interval: '30m',
  last_checked_at: ago(2),
  next_check_at: inMinutes(13),
  checking: null,
  ...change,
});

const overview = (
  items: unknown[],
  connections: Record<string, unknown> = {},
  integrations: Record<string, unknown> = {},
) => ({
  areas: {
    connections: area(connections),
    integrations: area({ interval: '1h', ...integrations }),
    servers: area(),
  },
  items,
});

const FAILING = [
  item('integrations', 'mcp_server', 'sentry-tools', 'sentry-tools', {
    status: 'auth',
    detail: 'needs a sign-in',
    failing_since: ago(25),
    latency_ms: null,
    history: points('ok', 'auth', 'auth'),
  }),
  item('integrations', 'connector', 'github', 'GitHub', {
    kind: 'github',
    status: 'fail',
    detail: 'token expired',
    failing_since: ago(5),
    latency_ms: null,
    history: points('ok', 'ok', 'fail'),
  }),
  item('integrations', 'mcp_server', 'docs-search', 'docs-search'),
];

const server = (name: string, change: Record<string, unknown> = {}) => ({
  name,
  scope: 'user',
  repo_id: null,
  transport: 'http',
  target: 'https://mcp.example.com/mcp',
  config_file: '~/.claude.json',
  auth: 'oauth',
  status: 'ok',
  status_detail: null,
  tools: ['search'],
  tool_count: 1,
  env_keys: [],
  has_headers: false,
  enabled: true,
  registered: true,
  used_by: null,
  ...change,
});

const github = {
  id: 'github',
  name: 'GitHub',
  via: 'gh CLI + GitHub MCP',
  status: 'fail',
  status_detail: 'token expired',
  account_label: 'octo',
  login: 'octo',
  config: {},
  last_checked_at: ago(3),
  sign_in: null,
  pick: null,
};

/** Answers Integrations' lists and `/health-watch`; `state.overview` can change under the page, and every call is kept. */
async function mock(page: Page, first: unknown, extra: { fail?: boolean } = {}) {
  const state = { overview: first, calls: [] as string[], patches: [] as unknown[], reads: 0 };
  await page.route('**/api/connectors', (route) =>
    route.fulfill({ json: { data: [github], meta: { next_cursor: null } } }),
  );
  await page.route('**/api/mcp-servers', (route) =>
    route.fulfill({
      json: {
        data: [server('sentry-tools', { status: 'auth' }), server('docs-search')],
        meta: { next_cursor: null, connection_server_count: 0 },
      },
    }),
  );
  await page.route('**/api/mcp-servers/sentry-tools/auth', (route) => {
    state.calls.push('auth sentry-tools');
    return route.fulfill({ status: 204 });
  });
  await page.route('**/api/health-watch', (route) => {
    state.reads++;
    if (extra.fail) return route.fulfill({ status: 404, body: 'not found' });
    return route.fulfill({ json: { data: state.overview } });
  });
  await page.route('**/api/health-watch/*/checks', (route) => {
    state.calls.push(new URL(route.request().url()).pathname.replace('/api', ''));
    return route.fulfill({ status: 202, json: {} });
  });
  await page.route('**/api/settings', (route) => {
    const body = {
      session_defaults: { model: 'claude-sonnet-5-5', effort: 'high', access_mode: 'supervised' },
      agent_accounts: { active_account_id: null, auto_switch: true, threshold: 95, smart_usage: true },
      health_checks: {
        connections: (state.overview as ReturnType<typeof overview>).areas.connections.interval,
        integrations: (state.overview as ReturnType<typeof overview>).areas.integrations.interval,
        servers: (state.overview as ReturnType<typeof overview>).areas.servers.interval,
      },
    };
    if (route.request().method() === 'PATCH') {
      const patch = route.request().postDataJSON() as { health_checks: unknown };
      state.patches.push(patch);
      return route.fulfill({ json: { data: { ...body, ...patch } } });
    }
    return route.fulfill({ json: { data: body } });
  });
  return state;
}

const open = (page: Page, path = '/integrations') => page.goto(`${daemon.url}${path}#token=${daemon.token}`);

test('the strip shows when it last checked and when it checks next, and ticks', async ({ page }) => {
  await mock(page, overview(FAILING));
  await open(page);
  const strip = page.getByRole('group', { name: 'Auto-check' });
  await expect(strip.getByText('Auto-check', { exact: true })).toBeVisible();
  await expect(strip.getByRole('button', { name: 'Check every' })).toHaveText('1 hour');
  await expect(strip).toContainText(/Last checked 2 min ago · next in 1[23]m \d\dm?s?/);
  const before = await strip.getByRole('status').textContent();
  await expect.poll(() => strip.getByRole('status').textContent(), { timeout: 4000 }).not.toBe(before);
});

test('with Off the strip says auto-check is off, and while a run goes it counts the items done and polls', async ({
  page,
}) => {
  const state = await mock(page, overview(FAILING, {}, { interval: 'off', next_check_at: null }));
  await open(page);
  const strip = page.getByRole('group', { name: 'Auto-check' });
  await expect(strip.getByRole('button', { name: 'Check every' })).toHaveText('Off');
  await expect(strip).toContainText('Auto-check off · Last checked 2 min ago');
  await expect(strip).not.toContainText('next in');

  state.overview = overview(FAILING, {}, { checking: { done: 3, total: 8 } });
  await strip.getByRole('button', { name: 'Check now' }).click();
  await expect(strip).toContainText('Checking… 3 of 8 done');
  await expect(strip.getByRole('button', { name: 'Check now' })).toBeDisabled();
  const reads = state.reads;
  state.overview = overview(FAILING);
  await expect(strip).not.toContainText('Checking…', { timeout: 6000 });
  expect(state.reads).toBeGreaterThan(reads);
});

test('Check now starts the run, and an interval change saves the whole health_checks setting', async ({ page }) => {
  const state = await mock(page, overview(FAILING));
  await open(page);
  const strip = page.getByRole('group', { name: 'Auto-check' });
  await strip.getByRole('button', { name: 'Check now' }).click();
  await expect.poll(() => state.calls).toEqual(['/health-watch/integrations/checks']);

  const every = strip.getByRole('button', { name: 'Check every' });
  await expect(every).toHaveAttribute('aria-haspopup', 'listbox');
  await expect(every).toHaveAttribute('aria-expanded', 'false');
  await every.click();
  await expect(every).toHaveAttribute('aria-expanded', 'true');
  const list = page.getByRole('listbox', { name: 'Check every' });
  await expect(list.getByRole('option')).toContainText([
    '30 minutes',
    '1 hour',
    '2 hours',
    '6 hours',
    '12 hours',
    '24 hours',
    'Off',
  ]);
  await expect(list.getByRole('option', { name: '1 hour' })).toHaveAttribute('aria-selected', 'true');
  // The current option has the keyboard; the arrows move, Enter picks, Escape closes.
  await expect(list.getByRole('option', { name: '1 hour' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await every.click();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(list.getByRole('option', { name: '6 hours' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(list).toHaveCount(0);
  await expect(every).toBeFocused();
  await expect
    .poll(() => state.patches)
    .toEqual([{ health_checks: { connections: '30m', integrations: '6h', servers: '30m' } }]);
});

test('a check that could not run says so and offers Try again', async ({ page }) => {
  await mock(page, overview(FAILING));
  let fail = true;
  const calls: string[] = [];
  await page.route('**/api/health-watch/integrations/checks', (route) => {
    calls.push('check');
    return fail
      ? route.fulfill({ status: 500, json: { error: { code: 'internal', message: 'the daemon is busy' } } })
      : route.fulfill({ status: 202, json: {} });
  });
  await open(page);
  await page.getByRole('button', { name: 'Check now' }).click();
  const alert = page.getByRole('alert').filter({ hasText: 'The check could not run:' });
  await expect(alert).toContainText('the daemon is busy');
  fail = false;
  await alert.getByRole('button', { name: 'Try again' }).click();
  await expect(alert).toHaveCount(0);
  expect(calls).toHaveLength(2);
});

test('a daemon that does not answer /health-watch leaves the page without a bar or chip, and not broken', async ({
  page,
}) => {
  await mock(page, overview(FAILING), { fail: true });
  await open(page);
  await expect(page.getByRole('listitem', { name: 'GitHub' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Auto-check' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /need attention/ })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Needs attention' })).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('failing integrations show one chip that opens why and since when, each with its own Sign in or Reconnect, and each row its pill and history', async ({
  page,
}) => {
  const state = await mock(page, overview(FAILING));
  await open(page);

  // The list is behind the chip, closed until asked for.
  await expect(page.getByRole('region', { name: 'Needs attention' })).toHaveCount(0);
  const chip = page.getByRole('button', { name: '2 integrations need attention' });
  await expect(chip).toHaveAttribute('aria-expanded', 'false');
  await chip.click();
  await expect(chip).toHaveAttribute('aria-expanded', 'true');
  const popover = page.getByRole('region', { name: 'Needs attention' });
  const failing = popover.getByRole('list', { name: 'Failing items' }).getByRole('listitem');
  await expect(failing).toHaveCount(2);
  await expect(failing.filter({ hasText: 'sentry-tools' })).toContainText('needs a sign-in');
  await expect(failing.filter({ hasText: 'sentry-tools' })).toContainText(
    `since ${clock(FAILING[0]?.failing_since as unknown as string)}`,
  );
  await expect(failing.filter({ hasText: 'GitHub' })).toContainText('token expired');
  await page.mouse.click(5, 5);
  await expect(popover).toHaveCount(0);

  await chip.click();
  await popover.getByRole('button', { name: 'Sign in' }).click();
  await expect.poll(() => state.calls).toEqual(['auth sentry-tools']);
  await popover.getByRole('button', { name: 'Reconnect' }).click();
  await expect(page).toHaveURL(/open=connector%3Agithub/);

  const sentry = page.getByRole('listitem', { name: 'sentry-tools' });
  await expect(sentry).toContainText('FAILING 25 min');
  await expect(sentry.locator('i[data-status]')).toHaveCount(3);
  await expect(sentry.locator('i[data-status="auth"]')).toHaveCount(2);
  await expect(sentry.locator('i[data-status="ok"]').first()).toHaveAttribute('title', /\d\d:\d\d · ok/);
  await expect(sentry.locator('i[data-status="auth"]').first()).toHaveAttribute('title', /· needs sign-in/);
  await expect(sentry).toContainText('checked 2 min ago');
  await expect(sentry.getByRole('button', { name: 'Sign in' })).toBeVisible();
  const connector = page.getByRole('listitem', { name: 'GitHub' });
  await expect(connector).toContainText('FAILING 5 min');
  await expect(connector.getByRole('button', { name: 'Reconnect' })).toBeVisible();
  await expect(page.getByRole('listitem', { name: 'docs-search' })).not.toContainText('FAILING');
});

/** Fifteen MCP servers down for two reasons: ten timed out, five need a sign-in. */
const MANY = Array.from({ length: 15 }, (_, index) => {
  const timedOut = index < 10;
  const name = `tools-${String(index).padStart(2, '0')}`;
  return item('integrations', 'mcp_server', name, name, {
    status: timedOut ? 'fail' : 'auth',
    detail: timedOut ? 'connection timed out' : 'needs a sign-in',
    failing_since: ago(timedOut ? 60 - index : 20 - index),
    latency_ms: null,
    history: points('ok', timedOut ? 'fail' : 'auth', timedOut ? 'fail' : 'auth'),
  });
});

test('fifteen failing integrations read as one chip, and its list names every one and scrolls', async ({ page }) => {
  await mock(page, overview(MANY));
  await open(page);

  await expect(page.getByRole('region', { name: 'Needs attention' })).toHaveCount(0);
  await page.getByRole('button', { name: '15 integrations need attention' }).click();
  const popover = page.getByRole('region', { name: 'Needs attention' });
  const list = popover.getByRole('list', { name: 'Failing items' });
  const rows = list.getByRole('listitem');
  // No folding into reasons: every item is listed with its own reason and since.
  await expect(rows).toHaveCount(15);
  await expect(rows.first()).toContainText('tools-00');
  await expect(rows.first()).toContainText('connection timed out');
  await expect(rows.first()).toContainText(`since ${clock(MANY[0]?.failing_since as unknown as string)}`);
  await expect(rows.last()).toContainText('tools-14');
  await expect(rows.last()).toContainText('needs a sign-in');
  await expect(popover.getByRole('button', { name: /Show/ })).toHaveCount(0);
  await expect(popover).not.toContainText('more reasons');

  const box = await list.boundingBox();
  expect(box?.height).toBeLessThanOrEqual(385);
  expect(await list.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
  await rows.last().scrollIntoViewIfNeeded();
  await expect(rows.last()).toBeInViewport();
});

test('one failing integration is named on the chip', async ({ page }) => {
  await mock(page, overview([FAILING[1], FAILING[2]]));
  await open(page);
  const chip = page.getByRole('button', { name: 'GitHub needs attention' });
  await chip.click();
  await expect(
    page
      .getByRole('region', { name: 'Needs attention' })
      .getByRole('list', { name: 'Failing items' })
      .getByRole('listitem'),
  ).toHaveCount(1);
});

test('an integration that answers again shows RECOVERED and when it was down; all answering shows the quiet line', async ({
  page,
}) => {
  const downAt = ago(50);
  const recovered = item('integrations', 'mcp_server', 'sentry-tools', 'sentry-tools', {
    recovered_at: ago(10),
    history: [
      { status: 'ok', at: ago(60) },
      { status: 'fail', at: downAt },
      { status: 'fail', at: ago(30) },
      { status: 'ok', at: ago(10) },
    ],
  });
  await mock(page, overview([item('integrations', 'mcp_server', 'docs-search', 'docs-search'), recovered]));
  await open(page);

  const row = page.getByRole('listitem', { name: 'sentry-tools' });
  await expect(row).toContainText('RECOVERED');
  await expect(row).toContainText(`was down ${clock(downAt)}–${clock(recovered.recovered_at as unknown as string)}`);
  await expect(page.getByRole('listitem', { name: 'docs-search' })).not.toContainText('RECOVERED');
  const quiet = page.getByRole('status').filter({ hasText: 'Everything answers.' });
  await expect(quiet).toContainText('2 integrations checked.');
  await expect(page.getByRole('button', { name: /need attention/ })).toHaveCount(0);
});

test('items that never answered are off: no chip, no pill, no history line, no sidebar count', async ({ page }) => {
  const off = {
    ...github,
    status: 'off',
    status_detail: null,
    account_label: null,
    login: null,
    last_checked_at: null,
  };
  const items = [
    item('integrations', 'connector', 'github', 'GitHub', {
      status: 'off',
      detail: null,
      failing_since: null,
      last_checked_at: ago(3),
      history: points('off', 'off'),
    }),
    item('integrations', 'mcp_server', 'docs-search', 'docs-search', { status: 'off', failing_since: null }),
  ];
  await mock(page, overview(items));
  await page.route('**/api/connectors', (route) =>
    route.fulfill({ json: { data: [off], meta: { next_cursor: null } } }),
  );
  await open(page);

  const row = page.getByRole('listitem', { name: 'GitHub' });
  await expect(row).toContainText('○ not connected');
  await expect(row).not.toContainText('FAILING');
  await expect(row.locator('i[data-status]')).toHaveCount(0);
  await expect(row).not.toContainText('checked');
  await expect(page.getByRole('button', { name: /need attention/ })).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Everything answers.' })).toHaveCount(0);
  await expect(page.getByRole('navigation').getByTitle(/failing their automatic check/)).toHaveCount(0);
});

test('the sidebar counts failing integrations in red, leaves failing Connections out, and shows nothing at zero', async ({
  page,
}) => {
  const state = await mock(
    page,
    overview([
      item('connections', 'connection', 'c1', 'pg-tenant', { kind: 'postgres', status: 'fail', failing_since: ago(5) }),
      FAILING[1],
      FAILING[2],
    ]),
  );
  await open(page);
  const nav = page.getByRole('navigation');
  const integrationsBadge = nav.getByRole('link', { name: /Integrations/ }).getByTitle(/failing their automatic check/);
  await expect(integrationsBadge).toHaveText('1');
  await expect(integrationsBadge).toHaveClass(/bg-accent/);
  await expect(nav.getByTitle(/failing their automatic check/)).toHaveCount(1);

  state.overview = overview([FAILING[2]]);
  await page.getByRole('button', { name: 'Check now' }).click();
  await expect(nav.getByTitle(/failing their automatic check/)).toHaveCount(0);
});

type Shown = { title: string; body: string; tag: string };
type Stubbed = {
  shown: Shown[];
  made: { onclick: ((event: Event) => void) | null }[];
  focused: number;
  // Not `closed`: that is the window's own, read only.
  alertsClosed: number;
};

/** A browser that allows alerts and is not in front. It records each alert, and what a click on one does. */
const STUB_ALERTS = () => {
  const stub = window as unknown as Stubbed;
  stub.shown = [];
  stub.made = [];
  stub.focused = 0;
  stub.alertsClosed = 0;
  document.hasFocus = () => false;
  window.focus = () => {
    stub.focused++;
  };
  Object.defineProperty(window, 'Notification', {
    value: class {
      static permission = 'granted';
      static requestPermission = async () => 'granted';
      onclick: ((event: Event) => void) | null = null;
      constructor(title: string, options?: { body?: string; tag?: string }) {
        stub.shown.push({ title, body: options?.body ?? '', tag: options?.tag ?? '' });
        stub.made.push(this);
      }
      close() {
        stub.alertsClosed++;
      }
    },
  });
};

const changed = (data: Record<string, unknown>) =>
  JSON.stringify({
    event: 'health.changed',
    at: new Date().toISOString(),
    data: { area: 'connections', target: 'connection', id: 'c2', name: 'mongo-prod', ...data },
  });

/** An MCP server the operator added, as `/mcp-servers` lists it. */
const SENTRY = {
  name: 'sentry-tools',
  scope: 'user',
  repo_id: null,
  transport: 'http',
  target: 'https://mcp.example.com/mcp',
  config_file: '~/.claude.json',
  auth: 'oauth',
  status: 'auth',
  status_detail: 'sign in',
  tools: ['search'],
  tool_count: 1,
  env_keys: [],
  has_headers: false,
  enabled: true,
  registered: true,
  used_by: null,
};

test('a desktop alert shows when a connection starts failing and when it recovers, only with the switch on, and a click opens where it is fixed', async ({
  page,
}) => {
  await page.addInitScript(STUB_ALERTS);
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket('**/ws', (ws) => {
    socket = ws;
  });
  await mock(page, overview(FAILING));
  await page.route('**/api/mcp-servers', (route) =>
    route.fulfill({ json: { data: [SENTRY], meta: { next_cursor: null, connection_server_count: 0 } } }),
  );
  await open(page);
  await expect.poll(() => socket !== undefined).toBe(true);
  const shown = () => page.evaluate(() => (window as unknown as Stubbed).shown);
  const clicks = () =>
    page.evaluate(() => ({
      focused: (window as unknown as Stubbed).focused,
      closed: (window as unknown as Stubbed).alertsClosed,
    }));
  const click = (index: number) =>
    page.evaluate((at) => (window as unknown as Stubbed).made[at]?.onclick?.(new Event('click')), index);
  const failing = changed({
    status: 'fail',
    detail: 'connection timed out',
    since: '2026-11-06T14:05:00.000Z',
    recovered: false,
  });

  // Off by default: nothing shows.
  socket?.send(failing);
  await page.waitForTimeout(300);
  expect(await shown()).toEqual([]);

  await page.evaluate(() => localStorage.setItem('ops-console:notify.alert-health', 'true'));
  socket?.send(failing);
  await expect.poll(shown).toEqual([
    {
      title: 'Connection failing: mongo-prod',
      body: expect.stringMatching(/^connection timed out\. Failing since \d\d:\d\d$/),
      tag: expect.any(String),
    },
  ]);
  socket?.send(changed({ status: 'ok', detail: null, since: null, recovered: true }));
  await expect.poll(async () => (await shown()).length).toBe(2);
  const [down, back] = await shown();
  // Same tag: the recovery takes the failing alert's place.
  expect(back).toEqual({ title: 'Recovered: mongo-prod', body: 'Answers again.', tag: down?.tag });

  // A click brings the tab to the front, opens Sessions, where the agent fixes a Connection, and closes the alert.
  await click(1);
  await expect(page).toHaveURL(/\/sessions/);
  await expect(page.getByRole('heading', { name: 'Sessions' }).first()).toBeVisible();
  expect(await clicks()).toEqual({ focused: 1, closed: 1 });

  socket?.send(
    changed({
      area: 'integrations',
      target: 'mcp_server',
      id: 'sentry-tools',
      name: 'sentry-tools',
      status: 'auth',
      detail: 'sign in',
      since: '2026-11-06T14:05:00.000Z',
      recovered: false,
    }),
  );
  await expect.poll(async () => (await shown()).at(-1)?.title).toBe('Integration failing: sentry-tools');
  expect((await shown()).at(-1)?.tag).not.toBe(down?.tag);
  await click(2);
  await expect(page).toHaveURL(/\/integrations\?open=mcp%3Asentry-tools$/);
  await expect(page.getByRole('complementary', { name: 'Integration' })).toContainText('sentry-tools');

  socket?.send(
    changed({
      area: 'integrations',
      target: 'connector',
      id: 'github',
      name: 'GitHub',
      status: 'auth',
      detail: 'signed out',
      since: '2026-11-06T14:05:00.000Z',
      recovered: false,
    }),
  );
  await expect.poll(async () => (await shown()).at(-1)?.title).toBe('Integration failing: GitHub');
  await click(3);
  await expect(page).toHaveURL(/\/integrations\?open=connector%3Agithub$/);
  await expect(page.getByRole('complementary', { name: 'Integration' })).toContainText('GitHub');
  expect(await clicks()).toEqual({ focused: 3, closed: 3 });
});

test('a health.changed event refetches the overview', async ({ page }) => {
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket('**/ws', (ws) => {
    socket = ws;
  });
  const state = await mock(page, overview(FAILING));
  await open(page);
  await expect(page.getByRole('button', { name: '2 integrations need attention' })).toBeVisible();
  await expect.poll(() => socket !== undefined).toBe(true);
  state.overview = overview([FAILING[1], FAILING[2]]);
  socket?.send(changed({ status: 'ok', detail: null, since: null, recovered: true }));
  await expect(page.getByRole('button', { name: 'GitHub needs attention' })).toBeVisible();
  await expect(page.getByRole('button', { name: /2 integrations need attention/ })).toHaveCount(0);
});

test('screenshots: fifteen failing integrations, and the interval menu open', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mock(page, overview(MANY));
  await open(page);
  const chip = page.getByRole('button', { name: '15 integrations need attention' });
  await expect(chip).toBeVisible();
  await page.getByRole('button', { name: 'Check every' }).click();
  await expect(page.getByRole('listbox', { name: 'Check every' })).toBeVisible();
  await page.screenshot({ path: path.join(tmpdir(), 'health-many-menu-1440.png') });
  await page.keyboard.press('Escape');
  await chip.click();
  await expect(page.getByRole('region', { name: 'Needs attention' })).toBeVisible();
  await page.screenshot({ path: path.join(tmpdir(), 'health-many-open-1440.png') });
});

for (const width of [1440, 1024]) {
  test(`Integrations with failing items read whole at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await mock(page, overview(FAILING));
    await open(page);
    await page.getByRole('button', { name: '2 integrations need attention' }).click();
    const popover = page.getByRole('region', { name: 'Needs attention' });
    await expect(popover).toBeVisible();
    const box = await popover.boundingBox();
    expect(box?.x).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: path.join(tmpdir(), `health-integrations-${width}.png`) });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflow).toBe(false);
  });
}
