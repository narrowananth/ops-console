import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const NOTE =
  "Sessions can read and change your AWS account through AWS's MCP server, as far as this profile's IAM rights allow. Turn the switch off to hide the server's write tools.";
const SEPARATE = 'CloudWatch logs is a separate Connector, with its own profile and region.';
const SERVER_REGIONS = [
  'ap-northeast-1',
  'ap-southeast-1',
  'ap-southeast-2',
  'eu-central-1',
  'eu-west-1',
  'eu-west-2',
  'us-east-1',
  'us-west-2',
];

const PROFILES = [
  { name: 'work', region: null },
  { name: 'shop-ro', region: 'eu-north-1' },
  { name: 'default', region: 'us-west-2' },
];

const aws = (extra: Record<string, unknown> = {}) => ({
  id: 'aws',
  name: 'AWS',
  via: 'aws CLI + AWS MCP',
  status: 'off',
  status_detail: null as string | null,
  account_label: null as string | null,
  login: null as string | null,
  config: { profile: '', server_region: '', region: '', allow_writes: true } as Record<string, unknown>,
  last_checked_at: null,
  sign_in: null as { code: string | null; url: string | null } | null,
  pick: null,
  ...extra,
});

const signedIn = (extra: Record<string, unknown> = {}) =>
  aws({
    status: 'ok',
    account_label: '123456789012',
    login: 'role ShopReadOnly',
    config: { profile: 'shop-ro', server_region: 'us-east-1', region: 'eu-north-1', allow_writes: false },
    ...extra,
  });

const error = (status: number, code: string, message: string) => ({ status, json: { error: { code, message } } });

const card = (main: Locator) => main.getByRole('list', { name: 'Run & ship' }).getByRole('listitem', { name: 'AWS' });

async function openPane(page: Page, connector: ReturnType<typeof aws>, action: string, profiles: unknown[] = PROFILES) {
  await page.route('**/api/connectors/cloudwatch_logs/profiles', (route) =>
    route.fulfill({ json: { data: profiles, meta: { next_cursor: null } } }),
  );
  await page.route('**/api/connectors', (route) =>
    route.fulfill({ json: { data: [connector], meta: { next_cursor: null } } }),
  );
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Integrations' }).click();
  const main = page.getByRole('main');
  await card(main).getByRole('button', { name: action, exact: true }).click();
  return { main, pane: main.getByRole('complementary', { name: 'Integration' }) };
}

/** A Dropdown shows its current value on its button, and its options in a list that floats over the page. */
async function choose(page: Page, pane: Locator, picker: string, option: string | RegExp) {
  await pane.getByRole('button', { name: picker, exact: true }).click();
  await page.getByRole('option', { name: option }).click();
}

const picker = (pane: Locator, name: string) => pane.getByRole('button', { name, exact: true });
const connectButton = (pane: Locator) => pane.getByRole('button', { name: /^(Connect|Reconnect)$/ });
const writes = (pane: Locator) => pane.getByRole('switch', { name: 'Let Sessions change AWS' });
const sentConnect = (page: Page) =>
  page.waitForRequest((request) => request.url().endsWith('/api/connectors/aws/connect'));

test('AWS is not connected at first: the profile, both regions, the switch off, the notes, and Connect sends all four', async ({
  page,
}) => {
  const connector = aws();
  await page.route('**/api/connectors/aws/connect', (route) => {
    connector.sign_in = { code: null, url: 'https://signin.aws.amazon.com/oauth' };
    return route.fulfill({ status: 202 });
  });
  const { main, pane } = await openPane(page, connector, 'Connect');
  await expect(pane.getByText('Connect AWS to Ops Console')).toBeVisible();
  await expect(pane.getByText('Reached through aws CLI + AWS MCP.')).toBeVisible();
  await expect(card(main)).toContainText('○ not connected');
  await expect(pane.getByText(NOTE)).toBeVisible();
  await expect(pane.getByText(SEPARATE)).toBeVisible();
  await expect(pane.getByRole('textbox')).toHaveCount(0);

  await expect(picker(pane, 'AWS profile')).toHaveText('default');
  await expect(picker(pane, 'Default region for AWS calls')).toHaveText('us-west-2');
  await expect(picker(pane, 'AWS MCP Server region')).toHaveText('us-west-2');
  await expect(writes(pane)).toHaveAttribute('aria-checked', 'true');
  await picker(pane, 'AWS profile').click();
  await expect(page.getByRole('option')).toHaveText([/^default/, /^shop-ro/, /^work/]);
  await page.keyboard.press('Escape');
  await picker(pane, 'AWS MCP Server region').click();
  await expect(page.getByRole('option')).toHaveText(SERVER_REGIONS.map((name) => new RegExp(`^${name}`)));
  await page.keyboard.press('Escape');

  const sent = sentConnect(page);
  await connectButton(pane).click();
  expect((await sent).postDataJSON()).toEqual({
    profile: 'default',
    server_region: 'us-west-2',
    region: 'us-west-2',
    allow_writes: true,
  });
  await expect(pane.getByText('◌ signing in')).toBeVisible();
  await expect(pane.getByRole('button', { name: 'Cancel' })).toBeVisible();
});

test('a profile brings its own region, the server region follows it when it is one of the eight and us-east-1 otherwise, and the switch sends read-only', async ({
  page,
}) => {
  const { pane } = await openPane(page, aws(), 'Connect');
  await choose(page, pane, 'AWS profile', /^shop-ro/);
  await expect(picker(pane, 'Default region for AWS calls')).toHaveText('eu-north-1');
  await expect(picker(pane, 'AWS MCP Server region')).toHaveText('us-east-1');

  await choose(page, pane, 'AWS profile', /^work/);
  await expect(picker(pane, 'Default region for AWS calls')).toHaveText('Choose a region');
  await expect(connectButton(pane)).toBeDisabled();
  await choose(page, pane, 'Default region for AWS calls', 'eu-west-1');
  await expect(picker(pane, 'AWS MCP Server region')).toHaveText('eu-west-1');
  await choose(page, pane, 'AWS MCP Server region', 'eu-central-1');

  await writes(pane).click();
  await expect(writes(pane)).toHaveAttribute('aria-checked', 'false');
  await page.route('**/api/connectors/aws/connect', (route) => route.fulfill({ status: 202 }));
  const sent = sentConnect(page);
  await connectButton(pane).click();
  expect((await sent).postDataJSON()).toEqual({
    profile: 'work',
    server_region: 'eu-central-1',
    region: 'eu-west-1',
    allow_writes: false,
  });
});

test('with no AWS profile on this Mac the pane says so and Connect waits', async ({ page }) => {
  const { pane } = await openPane(page, aws(), 'Connect', []);
  await expect(pane.getByText(/No AWS profile on this machine\./)).toBeVisible();
  await expect(connectButton(pane)).toBeDisabled();
});

test('a missing aws or uvx stops Connect and the pane names the tool and its install command', async ({ page }) => {
  await page.route('**/api/connectors/aws/connect', (route) =>
    route.fulfill(
      error(422, 'tool_missing', 'uvx is not installed: install uv with `brew install uv`, then Connect again'),
    ),
  );
  const { pane } = await openPane(page, aws(), 'Connect');
  await connectButton(pane).click();
  await expect(pane.getByRole('alert')).toContainText('brew install uv');
});

test('connected, the pane shows the account and the role, keeps the choices and the switch, with Reconnect and Disconnect', async ({
  page,
}) => {
  const connector = signedIn({
    config: { profile: 'shop-ro', server_region: 'eu-west-1', region: 'eu-north-1', allow_writes: true },
    via: 'aws CLI + AWS MCP',
  });
  const { main, pane } = await openPane(page, connector, 'Manage');
  await expect(pane.getByText('Signed in as role ShopReadOnly.')).toBeVisible();
  await expect(pane.getByText('Account 123456789012')).toBeVisible();
  await expect(picker(pane, 'AWS profile')).toHaveText('shop-ro');
  await expect(picker(pane, 'AWS MCP Server region')).toHaveText('eu-west-1');
  await expect(picker(pane, 'Default region for AWS calls')).toHaveText('eu-north-1');
  await expect(writes(pane)).toHaveAttribute('aria-checked', 'true');
  await expect(card(main)).toContainText('aws CLI + AWS MCP · 123456789012');

  await page.route('**/api/connectors/aws/connect', (route) => route.fulfill({ status: 202 }));
  await writes(pane).click();
  const sent = sentConnect(page);
  await pane.getByRole('button', { name: 'Reconnect' }).click();
  expect((await sent).postDataJSON()).toEqual({
    profile: 'shop-ro',
    server_region: 'eu-west-1',
    region: 'eu-north-1',
    allow_writes: false,
  });
  await expect(pane.getByRole('button', { name: 'Disconnect…' })).toBeVisible();
});

test('a signed-out profile reads needs auth with Reconnect, and a failure shows its reason', async ({ page }) => {
  const { main, pane } = await openPane(
    page,
    signedIn({
      status: 'auth',
      status_detail: 'The AWS profile shop-ro is signed out.',
      account_label: null,
      login: null,
    }),
    'Reconnect',
  );
  await expect(pane.getByRole('alert')).toContainText('The AWS profile shop-ro is signed out.');
  await expect(pane.getByRole('button', { name: 'Reconnect' })).toBeEnabled();
  await expect(card(main).getByRole('button', { name: 'Reconnect' })).toBeVisible();

  await page.unroute('**/api/connectors');
  await page.route('**/api/connectors', (route) =>
    route.fulfill({
      json: {
        data: [signedIn({ status: 'fail', status_detail: 'aws is turned off in MCP servers' })],
        meta: { next_cursor: null },
      },
    }),
  );
  await page.reload();
  await page.getByRole('navigation').getByRole('link', { name: 'Integrations' }).click();
  await card(page.getByRole('main')).getByRole('button', { name: 'Reconnect', exact: true }).click();
  await expect(
    page.getByRole('main').getByRole('complementary', { name: 'Integration' }).getByRole('alert'),
  ).toContainText('aws is turned off in MCP servers');
});

test('adds an IAM Identity Center profile from the portal fields, and picks it for Connect', async ({ page }) => {
  const profiles: { name: string; region: string | null }[] = [...PROFILES];
  let added: unknown = null;
  await page.route('**/api/connectors/cloudwatch_logs/profiles', (route) => {
    if (route.request().method() === 'POST') {
      added = route.request().postDataJSON();
      profiles.push({ name: 'portal', region: 'eu-north-1' });
      return route.fulfill({ status: 201, json: { data: { name: 'portal', region: 'eu-north-1' } } });
    }
    return route.fulfill({ json: { data: profiles, meta: { next_cursor: null } } });
  });
  await page.route('**/api/connectors', (route) =>
    route.fulfill({ json: { data: [aws()], meta: { next_cursor: null } } }),
  );
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Integrations' }).click();
  const main = page.getByRole('main');
  await card(main).getByRole('button', { name: 'Connect', exact: true }).click();
  const pane = main.getByRole('complementary', { name: 'Integration' });

  await expect(pane.getByText(/answers that sign-in with Bad Request/)).toBeVisible();
  await pane.getByRole('button', { name: 'Add an IAM Identity Center profile…' }).click();
  const form = pane.getByRole('region', { name: 'IAM Identity Center profile' });
  await expect(form.getByRole('button', { name: 'Add profile' })).toBeDisabled();
  await form.getByLabel('Access portal URL').fill('https://d-0123456789.awsapps.com/start');
  await form.getByLabel('Profile name').fill('portal');
  await form.getByLabel('Account ID').fill('123456789012');
  await form.getByLabel('Role').fill('AdministratorAccess');
  await choose(page, form, "Profile's default region", 'eu-north-1');
  await form.getByRole('button', { name: 'Add profile' }).click();
  await expect(form).toHaveCount(0);
  expect(added).toEqual({
    profile: 'portal',
    start_url: 'https://d-0123456789.awsapps.com/start',
    sso_region: 'us-east-1',
    account_id: '123456789012',
    role_name: 'AdministratorAccess',
    region: 'eu-north-1',
  });
  await expect(picker(pane, 'AWS profile')).toContainText('portal');
  const sent = sentConnect(page);
  await connectButton(pane).click();
  expect((await sent).postDataJSON()).toMatchObject({ profile: 'portal', region: 'eu-north-1' });
});
