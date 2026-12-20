import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const TOKEN = 'glsa_this-token-must-not-come-back';
const SCAN = {
  environments: ['prod'],
  daily_scan_time: '09:00',
  default_interval: '24h',
  rapid_errors_per_10m: 100,
  failing_errors_per_hour: 5,
  ignore: [],
  reports_folder: 'reports',
};
const OFF = { status: 'off', status_detail: null, checked_at: null };
const OK = { status: 'ok', status_detail: null, checked_at: null };
const LOKI_LOCAL_DEFAULT = { route: 'direct', datasource_uid: '', url: 'http://localhost:3100', org_id: '', ...OFF };

type Fake = {
  id: string;
  name: string;
  via: string;
  status: string;
  status_detail: string | null;
  account_label: string | null;
  login: null;
  last_checked_at: null;
  sign_in: { code: null; url: string } | null;
  pick: null;
  config: Record<string, unknown>;
};

const fake = (id: string, name: string, via: string, status: string, config: Record<string, unknown>): Fake => ({
  id,
  name,
  via,
  status,
  status_detail: null,
  account_label: null,
  login: null,
  last_checked_at: null,
  sign_in: null,
  pick: null,
  config: { ...SCAN, ...config },
});

const otel = (config: Record<string, unknown>, status = 'ok') =>
  fake('otel_logs', 'OpenTelemetry logs', 'a local folder', status, config);

const loki = (config: Record<string, unknown>, status = 'ok') =>
  fake('loki_logs', 'Loki logs', 'Grafana Cloud MCP', status, config);

/**
 * The daemon's switch as the pane sees it: the active fields, status and reason trade places with `parked`, and
 * `active_setup` changes.
 */
function swapSetup(connector: Fake, setup: string) {
  const { active_setup: current = 'prod', parked, ...rest } = connector.config;
  if (current === setup) return;
  const own = ['folder', 'route', 'datasource_uid', 'url', 'org_id'];
  const active = Object.fromEntries(own.filter((key) => key in rest).map((key) => [key, rest[key]]));
  const kept = Object.fromEntries(Object.entries(rest).filter(([key]) => !own.includes(key)));
  const { status, status_detail, ...fields } = parked as Record<string, unknown>;
  connector.config = {
    ...kept,
    ...fields,
    active_setup: setup,
    parked: { ...active, status: connector.status, status_detail: connector.status_detail, checked_at: null },
  };
  connector.status = status as string;
  connector.status_detail = status_detail as string | null;
}

async function openPane(page: Page, connector: Fake, action = 'Manage') {
  const switches: unknown[] = [];
  await page.route('**/api/connectors', (route) =>
    route.fulfill({ json: { data: [connector], meta: { next_cursor: null } } }),
  );
  await page.route(`**/api/connectors/${connector.id}/setup`, (route) => {
    const body = route.request().postDataJSON();
    switches.push(body);
    swapSetup(connector, body.setup);
    return route.fulfill({ json: { data: connector } });
  });
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Integrations' }).click();
  const main = page.getByRole('main');
  const card = main.getByRole('listitem', { name: connector.name });
  await card.getByRole('button', { name: action, exact: true }).click();
  const pane = main.getByRole('complementary', { name: 'Integration' });
  const setups = pane.getByRole('group', { name: 'Setup' });
  return {
    card,
    pane,
    switches,
    // The label holds the status and the Active tag; Playwright follows it to its radio to check it.
    local: setups.locator('label').filter({ hasText: /^Local/ }),
    prod: setups.locator('label').filter({ hasText: /^Prod/ }),
    use: pane.getByRole('switch', { name: 'The Monitor reads this setup' }),
  };
}

const connectRequest = (page: Page, id: string) =>
  page.waitForRequest((request) => request.url().endsWith(`/api/connectors/${id}/connect`));

test('a Connector saved before setups shows Prod active and connected, and Local not set up', async ({ page }) => {
  const connector = otel({ folder: '/Volumes/prod-otel', parked: { folder: '', ...OFF } });
  const { card, pane, local, prod, use } = await openPane(page, connector);
  await expect(prod).toContainText('Active');
  await expect(prod).toContainText('connected');
  await expect(prod).toBeChecked();
  await expect(local).toContainText('not set up');
  await expect(local).not.toContainText('Active');
  await expect(card).toContainText('Prod · /Volumes/prod-otel');
  await expect(pane.getByRole('region', { name: 'Log folder' })).toContainText('/Volumes/prod-otel');
  await expect(use).toBeChecked();
  await expect(use).toBeDisabled();
  await expect(pane).toContainText("Prod reads the folder your production Collector's files reach");
});

test('picking the other tab shows its folder and status and does not switch the active setup', async ({ page }) => {
  const connector = otel({
    active_setup: 'local',
    folder: '/Users/me/otel',
    parked: { folder: '/Volumes/prod-otel', status: 'fail', status_detail: 'Folder not found', checked_at: null },
  });
  const { card, pane, local, prod, use, switches } = await openPane(page, connector);
  await expect(local).toContainText('Active');
  await expect(prod).toContainText('failing');
  await expect(card).toContainText('Local · /Users/me/otel');

  await prod.check();
  await expect(prod).toBeChecked();
  await expect(pane.getByRole('region', { name: 'Log folder' })).toContainText('/Volumes/prod-otel');
  await expect(pane.getByRole('alert')).toHaveText('Folder not found');
  await expect(use).not.toBeChecked();
  await expect(use).toBeEnabled();
  await expect(local).toContainText('Active');
  await expect(prod).not.toContainText('Active');
  await expect(card).toContainText('Local · /Users/me/otel');
  expect(switches).toEqual([]);
});

test('choosing the folder of the tab that is not active sends its setup and leaves the active one', async ({
  page,
}) => {
  const connector = otel({ folder: '/Volumes/prod-otel', parked: { folder: '', ...OFF } });
  await page.route('**/api/connectors/otel_logs/pick-folder', (route) =>
    route.fulfill({ json: { data: { path: '/Users/me/otel' } } }),
  );
  await page.route('**/api/connectors/otel_logs/connect', (route) => {
    connector.config = { ...connector.config, parked: { folder: '/Users/me/otel', ...OK } };
    return route.fulfill({ status: 202 });
  });
  const { card, pane, local, prod, switches } = await openPane(page, connector);
  await local.check();
  await expect(pane.getByText('No folder chosen')).toBeVisible();
  await expect(pane).toContainText('Local reads a folder on this machine your Collector writes to.');
  await pane.getByRole('button', { name: 'Choose folder…' }).click();

  const sent = connectRequest(page, 'otel_logs');
  await pane.getByRole('button', { name: 'Connect', exact: true }).click();
  expect((await sent).postDataJSON()).toEqual({ folder: '/Users/me/otel', setup: 'local' });

  await expect(local).toContainText('connected');
  await expect(prod).toContainText('Active');
  await expect(local).not.toContainText('Active');
  await expect(card).toContainText('Prod · /Volumes/prod-otel');
  expect(switches).toEqual([]);
});

test('Use this setup sends the switch and the tab becomes the active one with its own status', async ({ page }) => {
  const connector = otel({
    folder: '/Volumes/prod-otel',
    parked: { folder: '/Users/me/otel', ...OK },
  });
  const { card, pane, local, prod, use, switches } = await openPane(page, connector);
  await local.check();
  const sent = page.waitForRequest((request) => request.url().endsWith('/api/connectors/otel_logs/setup'));
  await use.click();
  expect((await sent).postDataJSON()).toEqual({ setup: 'local' });
  expect(switches).toEqual([{ setup: 'local' }]);

  await expect(local).toContainText('Active');
  await expect(prod).not.toContainText('Active');
  await expect(use).toBeChecked();
  await expect(use).toBeDisabled();
  await expect(card).toContainText('Local · /Users/me/otel');
  await expect(pane.getByRole('region', { name: 'Log folder' })).toContainText('/Users/me/otel');
});

test('a switch the daemon refuses shows its reason and keeps the active setup', async ({ page }) => {
  const connector = otel({ folder: '/Volumes/prod-otel', parked: { folder: '/Users/me/otel', ...OFF } });
  const { pane, local, prod, use } = await openPane(page, connector);
  await page.route('**/api/connectors/otel_logs/setup', (route) =>
    route.fulfill({
      status: 409,
      json: { error: { code: 'invalid_state', message: 'A Scan of OpenTelemetry logs is running' } },
    }),
  );
  await local.check();
  await use.click();
  await expect(pane.getByRole('alert')).toHaveText('A Scan of OpenTelemetry logs is running');
  await expect(prod).toContainText('Active');
  await expect(local).not.toContainText('Active');
});

test('Use this setup waits while a Grafana Cloud sign-in is open', async ({ page }) => {
  const connector = loki({ datasource_uid: 'uid-prod', parked: LOKI_LOCAL_DEFAULT });
  connector.sign_in = { code: null, url: 'https://grafana.example.com/oauth/authorize' };
  const { local, use } = await openPane(page, connector);
  await local.check();
  await expect(use).toBeDisabled();
});

test('Loki saved before setups shows Prod on Grafana Cloud, and Local is not set up with the Docker address', async ({
  page,
}) => {
  const connector = loki({ datasource_uid: 'uid-prod', parked: LOKI_LOCAL_DEFAULT });
  connector.account_label = 'Prod Loki';
  const { card, pane, local, prod } = await openPane(page, connector);
  await expect(prod).toContainText('Active');
  await expect(local).toContainText('not set up');
  await expect(card).toContainText('Prod · Grafana Cloud');
  await expect(pane.getByRole('radio', { name: 'Grafana Cloud' })).toBeChecked();
  await expect(pane.getByRole('radio', { name: 'Self-hosted Grafana' })).not.toBeChecked();
  await expect(pane.getByRole('radio', { name: 'Direct Loki' })).not.toBeChecked();
  await expect(pane).toContainText('Prod reads production');

  await local.check();
  await expect(pane.getByRole('radio', { name: 'Direct Loki' })).toBeChecked();
  await expect(pane.getByLabel('Loki URL')).toHaveValue('http://localhost:3100');
  await expect(pane).toContainText('Local reads a Loki or Grafana on this machine');
  await expect(card).toContainText('Prod · Grafana Cloud');
});

test('Loki direct Connect on the Local tab sends the setup, route, URL, tenant and token and never shows the token back', async ({
  page,
}) => {
  const connector = loki({ datasource_uid: 'uid-prod', parked: LOKI_LOCAL_DEFAULT });
  await page.route('**/api/connectors/loki_logs/connect', (route) => {
    const { token: _token, setup: _setup, ...saved } = route.request().postDataJSON();
    connector.config = { ...connector.config, parked: { datasource_uid: '', ...saved, ...OK } };
    return route.fulfill({ status: 202 });
  });
  const { card, pane, local, prod, switches } = await openPane(page, connector);
  await local.check();
  const url = pane.getByLabel('Loki URL');
  const connect = pane.getByRole('button', { name: 'Connect', exact: true });
  await url.fill('');
  await expect(connect).toBeDisabled();
  await url.fill('http://loki.example.com:3100');
  await pane.getByLabel('Tenant (optional)').fill('team-a');
  const token = pane.getByLabel('Token (optional)');
  await expect(token).toHaveAttribute('type', 'password');
  await token.fill(TOKEN);

  const sent = connectRequest(page, 'loki_logs');
  await connect.click();
  expect((await sent).postDataJSON()).toEqual({
    route: 'direct',
    setup: 'local',
    url: 'http://loki.example.com:3100',
    org_id: 'team-a',
    token: TOKEN,
  });

  await expect(local).toContainText('connected');
  await expect(token).toHaveValue('');
  await expect(page.locator('body')).not.toContainText(TOKEN);
  await expect(pane.getByRole('button', { name: 'Reconnect' })).toBeVisible();
  await expect(prod).toContainText('Active');
  await expect(card).toContainText('Prod · Grafana Cloud');
  expect(switches).toEqual([]);
});

test('a Loki that refuses the token shows its reason under the fields', async ({ page }) => {
  const connector = loki(
    {
      active_setup: 'local',
      route: 'direct',
      datasource_uid: '',
      url: 'http://localhost:3100',
      org_id: '',
      parked: { route: 'grafana_cloud', datasource_uid: '', url: '', org_id: '', ...OFF },
    },
    'off',
  );
  await page.route('**/api/connectors/loki_logs/connect', (route) => {
    Object.assign(connector, { status: 'fail', status_detail: 'Loki refused the token' });
    return route.fulfill({ status: 202 });
  });
  const { pane, local, card } = await openPane(page, connector, 'Connect');
  await expect(local).toContainText('not set up');
  await pane.getByLabel('Token (optional)').fill(TOKEN);
  await pane.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(pane.getByRole('region', { name: 'Loki', exact: true }).getByRole('alert')).toHaveText(
    'Loki refused the token',
  );
  await expect(local).toContainText('failing');
  await expect(card).toContainText('Local · http://localhost:3100');
  await expect(page.locator('body')).not.toContainText(TOKEN);
});

test('Self-hosted Grafana needs a URL and token, sends them with the route and setup, then lists its Loki data sources', async ({
  page,
}) => {
  const connector = loki({ datasource_uid: 'uid-prod', parked: LOKI_LOCAL_DEFAULT });
  const lists: string[] = [];
  await page.route('**/api/connectors/loki_logs/datasources*', (route) => {
    lists.push(new URL(route.request().url()).searchParams.get('setup') ?? '');
    return route.fulfill({
      json: {
        data: [
          { id: 'uid-b', name: 'Staging Loki' },
          { id: 'uid-a', name: 'Main Loki' },
        ],
        meta: { next_cursor: null },
      },
    });
  });
  await page.route('**/api/connectors/loki_logs/connect', (route) => {
    const body = route.request().postDataJSON();
    connector.config = {
      ...connector.config,
      parked: { route: 'grafana_url', url: body.url, org_id: '', datasource_uid: body.datasource_uid ?? '', ...OK },
    };
    return route.fulfill({ status: 202 });
  });
  const { pane, local, prod } = await openPane(page, connector);
  await local.check();
  await pane.getByRole('radio', { name: 'Self-hosted Grafana' }).check({ force: true });
  const connect = pane.getByRole('button', { name: 'Connect', exact: true });
  await expect(connect).toBeDisabled();
  await pane.getByLabel('Grafana URL').fill('https://grafana.example.com');
  await expect(connect).toBeDisabled();
  const token = pane.getByLabel('Service account token');
  await expect(token).toHaveAttribute('type', 'password');
  await token.fill(TOKEN);

  const sent = connectRequest(page, 'loki_logs');
  await connect.click();
  expect((await sent).postDataJSON()).toEqual({
    route: 'grafana_url',
    setup: 'local',
    url: 'https://grafana.example.com',
    token: TOKEN,
  });
  await expect(token).toHaveValue('');
  await expect(page.locator('body')).not.toContainText(TOKEN);

  await pane.getByRole('button', { name: 'Loki data source' }).click();
  await expect(page.getByRole('option')).toHaveText([/^Choose a data source…/, /^Main Loki/, /^Staging Loki/]);
  expect(lists).toContain('local');
  await page.getByRole('option', { name: 'Main Loki' }).click();
  const picked = connectRequest(page, 'loki_logs');
  await pane.getByRole('button', { name: 'Reconnect' }).click();
  expect((await picked).postDataJSON()).toEqual({
    route: 'grafana_url',
    setup: 'local',
    url: 'https://grafana.example.com',
    datasource_uid: 'uid-a',
  });
  await expect(prod).toContainText('Active');
});

test('a Grafana with no Loki data source shows the reason from its check', async ({ page }) => {
  const reason = 'that Grafana has no Loki data source';
  const connector = loki(
    { route: 'grafana_url', url: 'https://grafana.example.com', datasource_uid: '', parked: LOKI_LOCAL_DEFAULT },
    'fail',
  );
  connector.status_detail = reason;
  await page.route('**/api/connectors/loki_logs/datasources*', (route) =>
    route.fulfill({ json: { data: [], meta: { next_cursor: null } } }),
  );
  const { card, pane, prod } = await openPane(page, connector, 'Reconnect');
  await expect(prod).toContainText('failing');
  await expect(pane.getByRole('radio', { name: 'Self-hosted Grafana' })).toBeChecked();
  await expect(pane.getByLabel('Grafana URL')).toHaveValue('https://grafana.example.com');
  await expect(pane.getByRole('region', { name: 'Grafana', exact: true }).getByRole('alert')).toHaveText(reason);
  await expect(card).toContainText('Prod · https://grafana.example.com');
});
