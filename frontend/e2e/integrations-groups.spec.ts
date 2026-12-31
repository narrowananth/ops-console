import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const connector = (id: string, name: string, via: string, status: string) => ({
  id,
  name,
  via,
  status,
  status_detail: null,
  account_label: null,
  login: null,
  config: {},
  last_checked_at: null,
  sign_in: null,
  pick: null,
});

const CONNECTORS = [
  connector('github', 'GitHub', 'gh CLI + GitHub MCP', 'ok'),
  connector('gitlab', 'GitLab', 'GitLab CLI', 'fail'),
  connector('datadog', 'Datadog', 'Datadog CLI', 'off'),
  connector('sentry', 'Sentry', 'Sentry MCP', 'auth'),
  connector('slack', 'Slack', 'Slack MCP', 'ok'),
];

const server = (name: string, usedBy: string | null) => ({
  name,
  scope: 'user',
  repo_id: null,
  transport: 'stdio',
  target: 'uvx mcp-server-fetch',
  config_file: '~/.claude.json',
  auth: 'none',
  status: 'ok',
  status_detail: null,
  tools: ['fetch'],
  tool_count: 1,
  env_keys: [],
  has_headers: false,
  enabled: true,
  on_demand: true,
  start_with_session: false,
  registered: true,
  used_by: usedBy,
});

const tool = (id: string, change: Record<string, unknown> = {}) => ({
  id,
  name: id,
  found: true,
  version: '1.0.0',
  detail: null,
  installing: false,
  items: [],
  ...change,
});

const found = (key: string, name: string, change: Record<string, unknown> = {}) => ({
  key,
  type: 'postgres',
  name,
  host: 'localhost',
  port: 5432,
  source: 'docker',
  detail: 'postgres:16',
  runtime: 'orbstack',
  ignored: false,
  ...change,
});

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const failingItem = (id: string, name: string, status: string, detail: string, minutes: number) => ({
  area: 'integrations',
  target: 'connector',
  id,
  name,
  kind: id,
  status,
  detail,
  latency_ms: null,
  last_checked_at: ago(1),
  failing_since: ago(minutes),
  recovered_at: null,
  history: [{ status, at: ago(1) }],
});

const HEALTH = {
  areas: {
    connections: { interval: '30m', last_checked_at: ago(2), next_check_at: null, checking: null },
    integrations: { interval: '1h', last_checked_at: ago(2), next_check_at: null, checking: null },
    servers: { interval: '30m', last_checked_at: ago(2), next_check_at: null, checking: null },
  },
  items: [
    failingItem('gitlab', 'GitLab', 'fail', 'token expired', 25),
    failingItem('sentry', 'Sentry', 'auth', 'needs a sign-in', 5),
  ],
};

async function openIntegrations(
  page: Page,
  docker: Record<string, unknown>,
  databases: unknown[],
  { health, connectors = CONNECTORS }: { health?: unknown; connectors?: unknown[] } = {},
) {
  if (health) await page.route('**/api/health-watch', (route) => route.fulfill({ json: { data: health } }));
  await page.route('**/api/connectors', (route) =>
    route.fulfill({ json: { data: connectors, meta: { next_cursor: null } } }),
  );
  await page.route('**/api/mcp-servers', (route) =>
    route.fulfill({
      json: {
        data: [server('atlassian', 'jira'), server('fetch', null)],
        meta: { next_cursor: null, connection_server_count: 0 },
      },
    }),
  );
  await page.route('**/api/machine/local-tools', (route) =>
    route.fulfill({ json: { data: [tool('docker', docker), tool('kubectl')] } }),
  );
  await page.route('**/api/machine/local-databases', (route) =>
    route.fulfill({ json: { data: databases, meta: { scanned_at: '2026-11-28T10:00:00.000Z' } } }),
  );
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Integrations' }).click();
  return { main: page.getByRole('main'), categories: page.getByRole('navigation', { name: 'Categories' }) };
}

test('groups show their Connectors, the Mac and the added servers, each category with its count', async ({ page }) => {
  const { main, categories } = await openIntegrations(page, {}, []);

  for (const [label, count] of [
    ['Needs attention', 2],
    ['Code & tickets', 2],
    ['Logs & monitoring', 2],
    ['Chat', 1],
    ['On this machine', 2],
    ['Other MCP servers', 1],
  ] as const) {
    await expect(categories.getByRole('button', { name: `${label} ${count}`, exact: true })).toBeVisible();
  }
  // A group with no Connector is not listed.
  await expect(categories.getByRole('button', { name: /^Docs & design/ })).toHaveCount(0);
  await expect(main.getByRole('list', { name: 'Docs & design' })).toHaveCount(0);

  await expect(main.getByRole('list', { name: 'Code & tickets' }).getByRole('listitem')).toHaveCount(2);
  await expect(main.getByRole('list', { name: 'Logs & monitoring' }).getByRole('listitem')).toHaveCount(2);
  await expect(main.getByRole('list', { name: 'Chat' }).getByRole('listitem', { name: 'Slack' })).toBeVisible();
  await expect(main.getByRole('list', { name: 'On this machine' }).getByRole('listitem')).toHaveCount(2);
  // A Connector's server is its card, not a card of its own.
  await expect(main.getByRole('list', { name: 'Other MCP servers' }).getByRole('listitem')).toHaveText([/fetch/]);
});

test('picking a category shows only its group, and All shows every group again', async ({ page }) => {
  const { main, categories } = await openIntegrations(page, {}, []);

  await categories.getByRole('button', { name: /^Logs & monitoring/ }).click();
  await expect(page).toHaveURL(/group=logs/);
  await expect(main.getByRole('list', { name: 'Logs & monitoring' })).toBeVisible();
  await expect(main.getByRole('list', { name: 'Code & tickets' })).toHaveCount(0);
  await expect(main.getByRole('list', { name: 'On this machine' })).toHaveCount(0);

  await categories.getByRole('button', { name: /^On this machine/ }).click();
  await expect(main.getByRole('list', { name: 'On this machine' })).toBeVisible();
  await expect(main.getByRole('list', { name: 'Logs & monitoring' })).toHaveCount(0);

  await categories.getByRole('button', { name: 'All', exact: true }).click();
  await expect(main.getByRole('list', { name: 'Logs & monitoring' })).toBeVisible();
  await expect(main.getByRole('list', { name: 'Code & tickets' })).toBeVisible();
  await expect(main.getByRole('list', { name: 'Other MCP servers' })).toBeVisible();
});

test('Needs attention lists only the Connectors that are signed out or failing', async ({ page }) => {
  const { main, categories } = await openIntegrations(page, {}, []);

  await categories.getByRole('button', { name: /^Needs attention/ }).click();
  const cards = main.getByRole('list', { name: 'Needs attention' }).getByRole('listitem');
  await expect(cards).toHaveCount(2);
  await expect(cards.filter({ hasText: 'GitLab' })).toContainText('failed');
  await expect(cards.filter({ hasText: 'Sentry' })).toContainText('needs auth');
});

test('a Connector card shows how it connects, its status and one action, and opens its panel', async ({ page }) => {
  const { main } = await openIntegrations(page, {}, []);

  const github = main.getByRole('listitem', { name: 'GitHub' });
  await expect(github).toContainText('gh CLI + GitHub MCP');
  await expect(github).toContainText('● connected');
  await expect(github.getByRole('button', { name: 'Manage', exact: true })).toBeVisible();

  const datadog = main.getByRole('listitem', { name: 'Datadog' });
  await expect(datadog).toContainText('○ not connected');
  await expect(datadog.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();

  const sentry = main.getByRole('listitem', { name: 'Sentry' });
  await expect(sentry).toContainText('◐ needs auth');
  await expect(sentry.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();

  await datadog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page).toHaveURL(/open=connector%3Adatadog/);
  await expect(main.getByText('Connect Datadog to Ops Console')).toBeVisible();
});

test('a running Docker with databases in its containers says so and that the agent sets them up', async ({ page }) => {
  const { main } = await openIntegrations(page, {}, [
    found('docker:postgres:5432:shop-db', 'shop-db'),
    found('docker:redis:6379:cache', 'cache', { type: 'redis', port: 6379 }),
    found('docker:postgres:5433:old', 'old', { port: 5433, ignored: true }),
    found('installed:redis:6380:redis-server', 'redis', { source: 'installed', runtime: null }),
  ]);

  const callout = main.getByText(/Docker is running and/);
  await expect(callout).toHaveText(
    'Docker is running and 2 databases were found in its containers. Ask the agent in any Session to set them up as Connections.',
  );
});

test('no callout when Docker is not running or nothing was found in it', async ({ page }) => {
  const stopped = await openIntegrations(page, { detail: 'installed, not running' }, [found('k', 'shop-db')]);
  await expect(stopped.main.getByRole('listitem', { name: 'docker' })).toContainText('installed, not running');
  await expect(stopped.main.getByText(/Docker is running and/)).toHaveCount(0);

  await page.unroute('**/api/machine/local-tools');
  await page.route('**/api/machine/local-tools', (route) => route.fulfill({ json: { data: [tool('docker')] } }));
  await page.route('**/api/machine/local-databases', (route) =>
    route.fulfill({ json: { data: [], meta: { scanned_at: '2026-11-28T10:00:00.000Z' } } }),
  );
  await page.reload();
  await expect(stopped.main.getByRole('listitem', { name: 'docker' })).toContainText('1.0.0');
  await expect(stopped.main.getByText(/Docker is running and/)).toHaveCount(0);
});

test('failing Integrations show as one chip that opens the list with each reason and action', async ({ page }) => {
  const { main } = await openIntegrations(page, {}, [], { health: HEALTH });

  // No banner on the page: the list lives behind the chip.
  await expect(page.getByRole('region', { name: 'Needs attention' })).toHaveCount(0);
  const chip = main.getByRole('button', { name: '2 integrations need attention' });
  await expect(chip).toHaveCount(1);
  await expect(chip).toHaveAttribute('aria-expanded', 'false');

  await chip.click();
  const list = page.getByRole('region', { name: 'Needs attention' }).getByRole('list', { name: 'Failing items' });
  const gitlab = list.getByRole('listitem').filter({ hasText: 'GitLab' });
  await expect(gitlab).toContainText('token expired');
  await expect(gitlab).toContainText('since');
  await expect(list.getByRole('listitem').filter({ hasText: 'Sentry' })).toContainText('needs a sign-in');
  await expect(gitlab.getByRole('button', { name: 'Reconnect' })).toBeVisible();
  await expect(
    list.getByRole('listitem').filter({ hasText: 'Sentry' }).getByRole('button', { name: 'Sign in' }),
  ).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);

  await chip.click();
  await expect(list).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(list).toHaveCount(0);

  await chip.click();
  await gitlab.getByRole('button', { name: 'Reconnect' }).click();
  await expect(page).toHaveURL(/open=connector%3Agitlab/);
});

test('on a wide screen the cards fill the width in three or more columns', async ({ page }) => {
  await page.setViewportSize({ width: 1900, height: 1000 });
  const code = [
    connector('github', 'GitHub', 'gh CLI + GitHub MCP', 'ok'),
    connector('gitlab', 'GitLab', 'GitLab CLI', 'ok'),
    connector('bitbucket', 'Bitbucket', 'Bitbucket CLI', 'ok'),
    connector('jira', 'Jira', 'Atlassian MCP', 'ok'),
    connector('shortcut', 'Shortcut', 'Shortcut MCP', 'ok'),
  ];
  const { main } = await openIntegrations(page, {}, [], { connectors: code });

  const cards = main.getByRole('list', { name: 'Code & tickets' }).getByRole('listitem');
  await expect(cards).toHaveCount(5);
  const tops = (await cards.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().top))).map(
    Math.round,
  );
  expect(tops.filter((top) => top === tops[0]).length).toBeGreaterThanOrEqual(3);
});

test('a server the console starts waits for its first call until Start with every Session is on', async ({ page }) => {
  const sent: unknown[] = [];
  await page.route('**/api/mcp-servers/fetch', (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { data: { ...server('fetch', null), start_with_session: true } } });
  });
  const { main } = await openIntegrations(page, {}, []);
  await main.getByRole('listitem', { name: 'fetch' }).getByRole('button', { name: 'Manage', exact: true }).click();

  const always = page.getByRole('switch', { name: 'Start with every Session' });
  await expect(always).toHaveAttribute('aria-checked', 'false');
  await always.click();
  await expect.poll(() => sent).toEqual([{ start_with_session: true }]);
});
