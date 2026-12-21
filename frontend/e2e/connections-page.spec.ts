import { readFileSync } from 'node:fs';
import { expect, type Page, test, type WebSocketRoute } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-12-21T09:00:00.000Z';

const connection = (id: string, name: string, type: string, change: Record<string, unknown> = {}) => ({
  id,
  name,
  type,
  access: 'read',
  config: { host: 'db.example.com', port: 5432, database: 'orders', user: 'reader' },
  status: 'ok',
  status_detail: null,
  latency_ms: 4,
  last_checked_at: NOW,
  created_at: NOW,
  secret_stored: true,
  ...change,
});

type State = { id: string; install: string; detail: string | null; output: string[] };

const state = (id: string, install: string, change: Partial<State> = {}) => ({
  id,
  server: install === 'none' ? null : { runner: 'npx', package: `${id}-server` },
  install,
  detail: null,
  output: [],
  ...change,
});

const TYPES = [
  state('postgres', 'installed'),
  state('mongodb', 'missing'),
  state('redis', 'installed'),
  state('clickhouse', 'installed'),
  state('firebase', 'installed'),
  state('kafka', 'missing'),
  ...['mysql', 'mariadb', 'sqlserver', 'sqlite', 'cockroachdb', 'tidb', 'oceanbase', 'pglite'].map((id) =>
    state(id, 'installed'),
  ),
  ...['starrocks', 'redshift', 'databend'].map((id) => state(id, 'missing')),
  ...['bigquery', 'spanner', 'snowflake', 'duckdb', 'motherduck', 'influxdb', 'turso', 'libsql', 'dynamodb', 'd1'].map(
    (id) => state(id, 'missing'),
  ),
  ...['trino', 'hana', 'teradata', 'dameng'].map((id) => state(id, 'missing')),
  ...['oracle', 'kingbase'].map((id) => state(id, 'installed')),
  ...['r2sql', 'presto'].map((id) => state(id, 'none')),
];

const event = (data: unknown) => JSON.stringify({ event: 'connection_type.install', at: NOW, data });

/** The daemon with these Connections; the posted bodies are kept. */
async function route(page: Page, connections: () => unknown[]) {
  const posted: { path: string; body: unknown }[] = [];
  await page.route('**/api/connections', (call) => {
    if (call.request().method() === 'POST') {
      posted.push({ path: '/connections', body: call.request().postDataJSON() });
      return call.fulfill({ status: 201, json: { data: connection('c9', 'new', 'postgres') } });
    }
    return call.fulfill({ json: { data: connections(), meta: { next_cursor: null } } });
  });
  await page.route('**/api/connection-types', (call) => call.fulfill({ json: { data: TYPES } }));
  await page.route(/\/api\/connection-types\/\w+\/install$/, (call) => {
    posted.push({ path: new URL(call.request().url()).pathname, body: null });
    const id = /connection-types\/(\w+)\//.exec(call.request().url())?.[1] ?? '';
    return call.fulfill({ status: 202, json: { data: state(id, 'installing') } });
  });
  return posted;
}

test('the Connections page lists every Connection, follows the agent’s changes, and is in the sidebar', async ({
  page,
}) => {
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket('**/ws', (ws) => {
    socket = ws;
  });
  let connections: unknown[] = [];
  await route(page, () => connections);
  await page.goto(`${daemon.url}/connections#token=${daemon.token}`);
  await expect(page.getByRole('heading', { name: 'Connections', exact: true })).toBeVisible();
  await expect(page.getByText('No Connections yet.')).toBeVisible();

  connections = [
    connection('c1', 'pg-orders', 'postgres'),
    connection('c2', 'redis-cache', 'redis', {
      access: 'write',
      config: { host: 'cache.example.com', port: 6379, db_index: 0 },
      status: 'fail',
      status_detail: 'connection refused',
    }),
  ];
  await expect.poll(() => socket !== undefined).toBe(true);
  socket?.send(JSON.stringify({ event: 'connection.removed', at: NOW, data: { id: 'gone' } }));
  const list = page.getByRole('list', { name: 'Connections' });
  await expect(list.getByRole('listitem')).toHaveCount(2);
  const redis = list.getByRole('listitem', { name: 'redis-cache' });
  await expect(redis).toContainText('cache.example.com:6379');
  await expect(redis).toContainText('Read / write');
  await expect(redis.getByRole('alert')).toHaveText('connection refused');
  await expect(page.getByRole('navigation').getByRole('link', { name: /^Connections/ })).toBeVisible();
});

test('New Connection picks by Category and search, installs a missing server, and imports a URL', async ({ page }) => {
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket('**/ws', (ws) => {
    socket = ws;
  });
  const posted = await route(page, () => []);
  await page.goto(`${daemon.url}/connections#token=${daemon.token}`);
  await page.getByRole('button', { name: 'New Connection' }).click();
  const dialog = page.getByRole('dialog', { name: 'New Connection' });
  const types = dialog.getByRole('list', { name: 'Connection types' });
  await expect(types.getByRole('listitem')).toHaveCount(35);

  await dialog.getByRole('button', { name: /^Key-Value and Document/ }).click();
  await expect(types.getByRole('listitem')).toHaveText([/MongoDB.*Install/, /Redis.*Installed/, /DynamoDB.*Install/]);
  await dialog.getByRole('button', { name: /^Files/ }).click();
  await expect(types.getByRole('listitem')).toHaveText([/SQLite.*Installed/, /DuckDB.*Install/]);
  await dialog.getByRole('button', { name: /^All/ }).click();
  await dialog.getByRole('searchbox', { name: 'Search types' }).fill('analytics');
  await expect(types.getByRole('listitem')).toHaveText([
    /ClickHouse/,
    /StarRocks/,
    /Redshift/,
    /Databend/,
    /BigQuery/,
    /Snowflake/,
    /DuckDB/,
    /InfluxDB 3/,
    /R2 SQL/,
    /Trino/,
    /Presto/,
    /Teradata/,
  ]);
  await dialog.getByRole('searchbox', { name: 'Search types' }).fill('');

  // A missing server installs when its type is picked; Save waits for it, and a failure offers Install again.
  await types.getByRole('button', { name: /MongoDB/ }).click();
  await expect.poll(() => posted.map((one) => one.path)).toEqual(['/api/connection-types/mongodb/install']);
  await expect.poll(() => socket !== undefined).toBe(true);
  socket?.send(event(state('mongodb', 'installing', { output: ['added 120 packages'] })));
  const install = dialog.getByRole('region', { name: 'Server install' });
  await expect(install).toContainText('Installing mongodb-server');
  await expect(install).toContainText('added 120 packages');
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
  socket?.send(event(state('mongodb', 'failed', { detail: 'npm error 404 Not Found' })));
  await expect(dialog.getByRole('alert')).toContainText('npm error 404 Not Found');
  await dialog.getByRole('button', { name: 'Install again' }).click();
  await expect.poll(() => posted.length).toBe(2);
  socket?.send(event(state('mongodb', 'installed')));
  await expect(install).toHaveCount(0);

  // Redis has no read-only server: the level is off, with its reason.
  await dialog.getByRole('button', { name: '← Back' }).click();
  await types.getByRole('button', { name: /Redis/ }).click();
  await expect(dialog.getByRole('radio', { name: 'Read-only' })).toBeDisabled();
  await expect(dialog.getByText('redis-mcp-server has no read-only mode', { exact: false })).toBeVisible();

  // Import from URL fills the form, password included, and Save sends it.
  await dialog.getByRole('button', { name: '← Back' }).click();
  await dialog.getByLabel('Import from URL').fill('db2://admin@localhost/SAMPLE');
  await dialog.getByRole('button', { name: 'Import' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('No Connection type reads db2:// yet.');
  // A SQLite file takes no secret, so the form has no secret field.
  await dialog.getByLabel('Import from URL').fill('sqlite:///Users/me/app.db');
  await dialog.getByRole('button', { name: 'Import' }).click();
  await expect(dialog.getByRole('heading', { name: 'New SQLite Connection' })).toBeVisible();
  await expect(dialog.getByLabel('File')).toHaveValue('/Users/me/app.db');
  await expect(dialog.locator('#connection-secret')).toHaveCount(0);
  await dialog.getByRole('button', { name: '← Back' }).click();
  await dialog.getByLabel('Import from URL').fill('postgres://reader:p%40ss@db.example.com/orders');
  await dialog.getByRole('button', { name: 'Import' }).click();
  await expect(dialog.getByRole('heading', { name: 'New Postgres Connection' })).toBeVisible();
  await expect(dialog.getByLabel('Host')).toHaveValue('db.example.com');
  await expect(dialog.getByLabel('Port')).toHaveValue('5432');
  await dialog.getByLabel('Name').fill('pg-orders');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  expect(posted.at(-1)).toEqual({
    path: '/connections',
    body: {
      name: 'pg-orders',
      type: 'postgres',
      access: 'read',
      config: { host: 'db.example.com', port: 5432, database: 'orders', user: 'reader' },
      secret: 'p@ss',
    },
  });
});
