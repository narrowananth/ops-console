import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const KEY = 'tfe_example_token_123';
const KEY_PAGE = 'https://app.terraform.io/app/settings/tokens';
const NOTE =
  'HCP Terraform, US only; use a user or team token; an organization token cannot start runs. Sessions can read your workspaces, runs, state and the registry. A change asks you first, a run always asks because an apply changes real infrastructure, and Full access skips the first.';

const terraform = (extra: Record<string, unknown> = {}) => ({
  id: 'terraform',
  name: 'Terraform',
  via: 'Terraform MCP',
  status: 'off',
  status_detail: null as string | null,
  account_label: null,
  login: null,
  config: {},
  last_checked_at: null,
  sign_in: null as { code: string | null; url: string | null } | null,
  pick: null,
  ...extra,
});

const error = (status: number, code: string, message: string) => ({ status, json: { error: { code, message } } });

// The Connector's card sits in the Run & ship group; "On this Mac" lists the terraform command as a second item of that name.
const card = (main: Locator) =>
  main.getByRole('list', { name: 'Run & ship' }).getByRole('listitem', { name: 'Terraform' });

async function openPane(page: Page, connector: ReturnType<typeof terraform>, action: string) {
  await page.route('**/api/connectors', (route) =>
    route.fulfill({ json: { data: [connector], meta: { next_cursor: null } } }),
  );
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Integrations' }).click();
  const main = page.getByRole('main');
  await card(main).getByRole('button', { name: action, exact: true }).click();
  return { main, pane: main.getByRole('complementary', { name: 'Integration' }) };
}

const connectButton = (pane: Locator) => pane.getByRole('button', { name: /^(Connect|Reconnect)$/ });
const keyField = (pane: Locator) => pane.getByLabel('Terraform API token');

test('Terraform is not connected at first: a masked key field, the token link, the note, and Connect waits for a key', async ({
  page,
}) => {
  const { main, pane } = await openPane(page, terraform(), 'Connect');
  await expect(pane.getByText('Connect Terraform to Ops Console')).toBeVisible();
  await expect(pane.getByText('Reached through Terraform MCP.')).toBeVisible();
  await expect(card(main)).toContainText('○ not connected');
  await expect(keyField(pane)).toHaveAttribute('type', 'password');
  await expect(pane.getByRole('link', { name: /Create a user or team API token in HCP Terraform/ })).toHaveAttribute(
    'href',
    KEY_PAGE,
  );
  await expect(pane.getByText(NOTE)).toBeVisible();
  await expect(connectButton(pane)).toBeDisabled();
  await keyField(pane).fill('   ');
  await expect(connectButton(pane)).toBeDisabled();
  await keyField(pane).fill(KEY);
  await expect(connectButton(pane)).toBeEnabled();
});

test('Connect sends the trimmed token, the field empties, and the pane shows Reconnect and Disconnect once it is connected', async ({
  page,
}) => {
  const connector = terraform();
  await page.route('**/api/connectors/terraform/connect', (route) => {
    Object.assign(connector, { status: 'ok' });
    return route.fulfill({ status: 202 });
  });
  const { main, pane } = await openPane(page, connector, 'Connect');
  await keyField(pane).fill(`  ${KEY}  `);
  const sent = page.waitForRequest((request) => request.url().endsWith('/api/connectors/terraform/connect'));
  await connectButton(pane).click();
  expect((await sent).postDataJSON()).toEqual({ api_key: KEY });

  await expect(keyField(pane)).toHaveValue('');
  // Reconnect with the field empty keeps the one the Keychain holds; a new one typed replaces it.
  await expect(pane.getByRole('button', { name: 'Reconnect' })).toBeEnabled();
  const again = page.waitForRequest((request) => request.url().endsWith('/api/connectors/terraform/connect'));
  await pane.getByRole('button', { name: 'Reconnect' }).click();
  expect((await again).postDataJSON()).toEqual({});
  await keyField(pane).fill('tfe_new_token_456');
  await expect(pane.getByRole('button', { name: 'Reconnect' })).toBeEnabled();
  await expect(pane.getByRole('button', { name: 'Disconnect…' })).toBeVisible();
  await expect(card(main)).toContainText('Manage');
});

test('while the connection waits the field and Connect are disabled and Cancel stops it', async ({ page }) => {
  const connector = terraform({ sign_in: { code: null, url: null } });
  await page.route('**/api/connectors/terraform/sign-in', (route) => {
    connector.sign_in = null;
    return route.fulfill({ json: { data: connector } });
  });
  const { main, pane } = await openPane(page, connector, 'Connect');
  await expect(pane.getByText('◌ signing in')).toBeVisible();
  await expect(keyField(pane)).toBeDisabled();
  await expect(pane.getByRole('button', { name: 'Waiting…' })).toBeDisabled();
  await pane.getByRole('button', { name: 'Cancel' }).click();
  await expect(pane.getByRole('button', { name: 'Waiting…' })).toHaveCount(0);
  await expect(card(main)).toContainText('○ not connected');
});

test('Disconnect says to delete the token in HCP Terraform', async ({ page }) => {
  const connector = terraform({ status: 'ok' });
  await page.route('**/api/connectors/terraform/credentials', (route) => {
    Object.assign(connector, { status: 'off' });
    return route.fulfill({ json: { data: connector } });
  });
  const { main, pane } = await openPane(page, connector, 'Manage');
  await expect(pane.getByText('● connected')).toBeVisible();
  await pane.getByRole('button', { name: 'Disconnect…' }).click();
  await expect(pane.getByText(/delete it in your HCP Terraform settings/)).toBeVisible();
  await expect(pane.getByText(/Your workspaces, runs and state stay as they are/)).toBeVisible();
  await pane.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(card(main)).toContainText('○ not connected');
});

test('a token HCP Terraform refuses reads needs auth with its reason, and Reconnect takes a new token', async ({
  page,
}) => {
  const reason = 'default: Unauthorized: invalid API token';
  const { main, pane } = await openPane(page, terraform({ status: 'auth', status_detail: reason }), 'Reconnect');
  await expect(pane.getByText('◐ needs auth')).toBeVisible();
  await expect(pane.getByRole('alert')).toHaveText(reason);
  await expect(card(main)).toContainText('Reconnect');
  await expect(connectButton(pane)).toBeEnabled();
  await keyField(pane).fill(KEY);
  await expect(connectButton(pane)).toBeEnabled();
});

test('a server turned off in MCP servers reads failed with the reason, and Connect is offered', async ({ page }) => {
  const { pane } = await openPane(
    page,
    terraform({ status: 'fail', status_detail: 'terraform is turned off in MCP servers' }),
    'Reconnect',
  );
  await expect(pane.getByText('✕ failed')).toBeVisible();
  await expect(pane.getByRole('alert')).toHaveText('terraform is turned off in MCP servers');
  await keyField(pane).fill(KEY);
  await expect(connectButton(pane)).toBeEnabled();
});

test('a refused Connect shows the daemon’s message and keeps nothing typed in the field', async ({ page }) => {
  await page.route('**/api/connectors/terraform/connect', (route) =>
    route.fulfill(error(400, 'validation_failed', 'invalid body: api_key')),
  );
  const { pane } = await openPane(page, terraform(), 'Connect');
  await keyField(pane).fill(KEY);
  await connectButton(pane).click();
  await expect(pane.getByRole('alert')).toHaveText('invalid body: api_key');
  await expect(keyField(pane)).toHaveValue('');
});
