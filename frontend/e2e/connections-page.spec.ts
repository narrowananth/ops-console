import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-28T10:00:00.000Z';

const connection = (id: string, name: string, type: string, env: string, config: Record<string, unknown>) => ({
  id,
  name,
  type,
  env,
  access: 'read',
  config,
  status: 'ok',
  status_detail: null,
  latency_ms: 4,
  last_checked_at: NOW,
  created_at: NOW,
  is_prod: env === 'prod',
  secret_stored: true,
});

const CONNECTIONS = [
  connection('c1', 'artemis-local', 'postgres', 'local', { host: 'localhost', port: 5432 }),
  connection('c2', 'shop-pg', 'postgres', 'local', { host: '127.0.0.1', port: 55432 }),
  connection('c3', 'broker-local', 'kafka', 'dev', { bootstrap_servers: 'broker.local:9092' }),
  connection('c4', 'orders-staging', 'postgres', 'staging', { host: 'db.staging.example.com', port: 5432 }),
  connection('c5', 'cache-prod', 'redis', 'prod', { host: 'cache.example.com', port: 6379 }),
  connection('c6', 'events-mongo', 'mongodb', 'dev', {}),
];

const found = (key: string, type: string, name: string, port: number, source: string, change = {}) => ({
  key,
  type,
  name,
  host: 'localhost',
  port,
  source,
  detail: source === 'docker' ? `${type}:16` : `${type} server`,
  runtime: source === 'docker' ? 'orbstack' : null,
  ignored: false,
  ...change,
});

const SHOP_DB = found('docker:postgres:55432:shop-db', 'postgres', 'shop-db', 55432, 'docker');
const REDIS = found('installed:redis:6379:redis-server', 'redis', 'redis-6379', 6379, 'installed');
const MONGO = found('docker:mongodb:27017:mongo', 'mongodb', 'mongo', 27017, 'docker', { ignored: true });
const KAFKA = found('installed:kafka:9092:kafka', 'kafka', 'kafka-9092', 9092, 'installed');

/** The daemon's Connections and found databases; every write the page makes is kept. */
async function mock(page: Page, start = [SHOP_DB, REDIS, MONGO], afterScan: unknown[] = []) {
  const state = {
    connections: [...CONNECTIONS] as unknown[],
    found: start as ReturnType<typeof found>[],
    created: [] as unknown[],
    ignored: [] as string[],
    unignored: [] as string[],
    scans: 0,
  };
  const answer = (scannedAt: string) => ({ data: state.found, meta: { scanned_at: scannedAt } });
  await page.route('**/api/connections', (route) => {
    if (route.request().method() !== 'POST')
      return route.fulfill({ json: { data: state.connections, meta: { next_cursor: null } } });
    const body = route.request().postDataJSON() as { name: string; type: string; env: string; config: object };
    state.created.push(body);
    const made = connection('c9', body.name, body.type, body.env, body.config as Record<string, unknown>);
    state.connections.push(made);
    state.found = state.found.filter((item) => item.name !== body.name);
    return route.fulfill({ json: { data: made } });
  });
  await page.route('**/api/machine/local-databases**', (route) => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    if (pathname.endsWith('/scan')) {
      state.scans++;
      state.found = [...state.found, ...(afterScan as typeof state.found)];
    } else if (pathname.endsWith('/ignore')) {
      const { key } = route.request().postDataJSON() as { key: string };
      state.ignored.push(key);
      state.found = state.found.map((item) => (item.key === key ? { ...item, ignored: true } : item));
      return route.fulfill({ status: 204 });
    } else if (method === 'DELETE') {
      const key = decodeURIComponent(pathname.split('/ignore/')[1] ?? '');
      state.unignored.push(key);
      state.found = state.found.map((item) => (item.key === key ? { ...item, ignored: false } : item));
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ json: answer(new Date().toISOString()) });
  });
  return state;
}

const open = (page: Page, path = '/connections') => page.goto(`${daemon.url}${path}#token=${daemon.token}`);

test('Add connection is in the page header, External comes first, and no dashed add row is left', async ({ page }) => {
  await mock(page);
  await open(page);

  await expect(page.locator('main header').getByRole('button', { name: '+ Add connection' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Add external connection/ })).toHaveCount(0);
  await expect(page.getByText('Found, not added yet')).toHaveCount(0);
  await expect(page.locator('main section h2')).toHaveText(['External', 'On this Mac']);

  await page.locator('main header').getByRole('button', { name: '+ Add connection' }).click();
  await expect(page).toHaveURL(/connection=new/);
  await expect(page.getByRole('list', { name: 'Connection types' })).toBeVisible();
  await expect(page.locator('main header').getByRole('button', { name: '+ Add connection' })).toHaveCount(0);
});

test('the filter counts what each section shows, and each filter shows only its section', async ({ page }) => {
  await mock(page);
  await open(page);

  // The Connections plus the found databases not added or ignored (shop-db, redis-6379).
  const filter = page.getByRole('group', { name: 'Show' });
  await expect(filter.getByRole('button', { name: 'All 8' })).toBeVisible();
  await expect(filter.getByRole('button', { name: 'External 3' })).toBeVisible();
  await expect(filter.getByRole('button', { name: 'On this Mac 5' })).toBeVisible();

  // localhost, 127.0.0.1 and *.local are On this Mac; another host, or none (MongoDB keeps its address in the secret), is External.
  const mac = page.getByRole('region', { name: 'On this Mac' });
  await expect(mac.getByRole('listitem')).toHaveText([
    /artemis-local/,
    /broker-local/,
    /shop-pg/,
    /redis-6379/,
    /shop-db/,
  ]);
  const external = page.getByRole('region', { name: 'External' });
  await expect(external.getByRole('listitem')).toHaveCount(3);
  await expect(external.getByRole('listitem', { name: 'cache-prod' })).toContainText('PROD');
  await expect(external.getByRole('listitem', { name: 'orders-staging' })).toContainText('STAGING');
  await expect(external.getByRole('listitem', { name: 'events-mongo' })).toContainText('DEV');

  await filter.getByRole('button', { name: /^External/ }).click();
  await expect(mac).toHaveCount(0);
  await expect(external).toBeVisible();
  await filter.getByRole('button', { name: /^On this Mac/ }).click();
  await expect(external).toHaveCount(0);
  await expect(mac).toBeVisible();

  await filter.getByRole('button', { name: /^All/ }).click();
  await page.getByRole('searchbox', { name: 'Search connections' }).fill('staging');
  await expect(filter.getByRole('button', { name: 'All 1' })).toBeVisible();
  await expect(filter.getByRole('button', { name: 'On this Mac 0' })).toBeVisible();
  await expect(external.getByRole('listitem')).toHaveCount(1);
});

test('on a wide screen the cards fill the page: at least three in a row', async ({ page }) => {
  await page.setViewportSize({ width: 1900, height: 1000 });
  await mock(page);
  await open(page);

  const external = page.getByRole('region', { name: 'External' }).getByRole('listitem');
  await expect(external).toHaveCount(3);
  const tops = await external.evaluateAll((cards) => cards.map((card) => card.getBoundingClientRect().top));
  expect(new Set(tops).size).toBe(1);
  const mac = page.getByRole('region', { name: 'On this Mac' }).getByRole('listitem');
  const macTops = await mac.evaluateAll((cards) => cards.map((card) => card.getBoundingClientRect().top));
  expect(macTops.filter((top) => top === macTops[0]).length).toBeGreaterThanOrEqual(3);
});

/** How many cards of a group sit on its first row. */
async function across(page: Page, group: string): Promise<number> {
  const tops = await page
    .getByRole('region', { name: group })
    .getByRole('listitem')
    .evaluateAll((cards) => cards.map((card) => card.getBoundingClientRect().top));
  return tops.filter((top) => Math.abs(top - (tops[0] ?? 0)) < 2).length;
}

test('the cards go four across with the sidebar collapsed and three with it open, then fewer as the window narrows', async ({
  page,
}) => {
  const many = [1, 2, 3, 4, 5, 6].map((n) =>
    found(`docker:postgres:${5440 + n}:db-${n}`, 'postgres', `db-${n}`, 5440 + n, 'docker'),
  );
  await page.setViewportSize({ width: 1470, height: 1000 });
  await mock(page, many);
  await open(page);
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
  await expect.poll(() => across(page, 'On this Mac')).toBe(3);
  await page.setViewportSize({ width: 1900, height: 1000 });
  await expect.poll(() => across(page, 'On this Mac')).toBe(3);
  await page.setViewportSize({ width: 1100, height: 1000 });
  await expect.poll(() => across(page, 'On this Mac')).toBe(2);
  await page.setViewportSize({ width: 900, height: 1000 });
  await expect.poll(() => across(page, 'On this Mac')).toBe(1);

  await page.setViewportSize({ width: 1470, height: 1000 });
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect.poll(() => across(page, 'On this Mac')).toBe(4);
  await page.setViewportSize({ width: 1300, height: 1000 });
  await expect.poll(() => across(page, 'On this Mac')).toBe(3);
});

test('a Connection whose port a found Docker database has says where it runs; the others say nothing', async ({
  page,
}) => {
  await mock(page);
  await open(page);
  const mac = page.getByRole('region', { name: 'On this Mac' });
  await expect(mac.getByRole('listitem', { name: 'shop-pg' })).toContainText('Docker · orbstack');
  await expect(mac.getByRole('listitem', { name: 'artemis-local' })).not.toContainText(/Docker|Installed/);
});

test('a found database sits among the Connections; Set up opens the form with host and port read only, and the card goes once saved', async ({
  page,
}) => {
  const state = await mock(page);
  await open(page);

  const mac = page.getByRole('region', { name: 'On this Mac' });
  const card = mac.getByRole('listitem', { name: 'shop-db' });
  await expect(card).toContainText('Postgres · localhost:55432');
  await expect(card).toContainText('Docker');
  await expect(card).toContainText('Found · needs a login');
  await expect(mac.getByRole('listitem', { name: 'redis-6379' })).toContainText('Installed');
  await expect(mac.getByRole('button', { name: 'Set up' })).toHaveCount(2);

  await card.getByRole('button', { name: 'Set up' }).click();
  await expect(page).toHaveURL(/connection=new%3Apostgres&found=/);
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('shop-db');
  const host = page.getByRole('textbox', { name: /^Host/ });
  await expect(host).toHaveValue('localhost');
  await expect(host).toHaveAttribute('readonly', '');
  await expect(page.getByRole('spinbutton', { name: /^Port/ })).toHaveValue('55432');
  await expect(page.getByRole('spinbutton', { name: /^Port/ })).toHaveAttribute('readonly', '');
  await expect(page.getByText('found', { exact: true })).toHaveCount(2);

  // The address carries the found database, so a reload keeps it.
  await page.reload();
  await expect(page.getByRole('textbox', { name: /^Host/ })).toHaveValue('localhost');

  await page.getByLabel('Database', { exact: true }).fill('shop');
  await page.getByLabel('User', { exact: true }).fill('app');
  await page.getByLabel('Password').fill('s3cret');
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  await expect
    .poll(() => state.created)
    .toEqual([
      expect.objectContaining({
        name: 'shop-db',
        type: 'postgres',
        config: { host: 'localhost', port: 55432, database: 'shop', user: 'app' },
      }),
    ]);
  await expect(mac.getByRole('listitem', { name: 'shop-db' })).toHaveCount(1);
  await expect(mac.getByRole('button', { name: 'Set up' })).toHaveCount(1);
});

test('✕ ignores a found database; Show ignored lists it dimmed, and Stop ignoring brings it back', async ({ page }) => {
  const state = await mock(page);
  await open(page);

  const mac = page.getByRole('region', { name: 'On this Mac' });
  await page.getByRole('button', { name: 'Show 1 ignored' }).waitFor();
  await mac.getByRole('button', { name: 'Ignore redis-6379' }).click();
  await expect.poll(() => state.ignored).toEqual([REDIS.key]);
  await expect(mac.getByRole('listitem', { name: 'redis-6379' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Show 2 ignored' }).click();
  const ignored = page.getByRole('list', { name: 'Ignored databases' });
  await expect(ignored.getByRole('listitem')).toHaveText([/mongo/, /redis-6379/]);
  await expect(ignored.getByRole('listitem', { name: 'mongo' })).toHaveClass(/opacity-60/);

  await ignored.getByRole('listitem', { name: 'mongo' }).getByRole('button', { name: 'Stop ignoring' }).click();
  await expect.poll(() => state.unignored).toEqual([MONGO.key]);
  await expect(mac.getByRole('listitem', { name: 'mongo' }).getByRole('button', { name: 'Set up' })).toBeVisible();
});

test('Rescan asks the daemon again and shows what it found', async ({ page }) => {
  const state = await mock(page, [SHOP_DB], [KAFKA]);
  await open(page);

  const mac = page.getByRole('region', { name: 'On this Mac' });
  await expect(mac.getByRole('listitem', { name: 'shop-db' })).toBeVisible();
  await expect(mac.getByRole('listitem', { name: 'kafka-9092' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Rescan this Mac' }).click();
  await expect(mac.getByRole('listitem', { name: 'kafka-9092' })).toBeVisible();
  expect(state.scans).toBe(1);
  await expect(page.getByText('Scanned just now')).toBeVisible();
});

test('with no Connections and nothing found, External invites adding one and On this Mac says so quietly', async ({
  page,
}) => {
  const state = await mock(page, []);
  state.connections = [];
  await open(page);

  await expect(page.getByText('No external connections yet')).toBeVisible();
  await expect(page.getByText('Nothing new found on this Mac')).toBeVisible();
  await expect(page.getByRole('button', { name: /Show \d+ ignored/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Rescan this Mac' })).toBeVisible();

  await page.getByRole('button', { name: 'Add one' }).click();
  await expect(page).toHaveURL(/connection=new/);
});
