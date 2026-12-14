import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const TOKEN = 'adopat_example_token_1234567';
const MICROSOFT =
  "The first time a Session calls Azure DevOps, Microsoft's sign-in opens in your browser. Sign in with an account that can open this organization.";
const FOR_TOKEN =
  'For organizations backed by Microsoft accounts, or to skip the browser. Give it the scopes Sessions need: Code, Work Items, Build, Wiki, Test Management; read or read and write.';
const NOTE =
  'Sessions can read and change your repositories, pull requests, work items, pipelines, wiki and test plans, as far as the sign-in allows.';

const azureDevOps = (extra: Record<string, unknown> = {}) => ({
  id: 'azure_devops',
  name: 'Azure DevOps',
  via: 'Azure DevOps MCP',
  status: 'off',
  status_detail: null as string | null,
  account_label: null,
  login: null,
  config: { organization: '', auth: 'interactive' },
  last_checked_at: null,
  sign_in: null as { code: string | null; url: string | null } | null,
  pick: null,
  ...extra,
});

const error = (status: number, code: string, message: string) => ({ status, json: { error: { code, message } } });

const card = (main: Locator) =>
  main.getByRole('list', { name: 'Code & tickets' }).getByRole('listitem', { name: 'Azure DevOps' });

async function openPane(page: Page, connector: ReturnType<typeof azureDevOps>, action: string) {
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
const orgField = (pane: Locator) => pane.getByLabel('Organization');
const choice = (pane: Locator, name: 'Microsoft sign-in' | 'Personal access token') =>
  pane.getByRole('radio', { name });
const tokenField = (pane: Locator) =>
  pane.getByLabel('Personal access token', { exact: true }).and(pane.locator('input[type="password"]'));

test('Azure DevOps is not connected at first: the organization, the Microsoft sign-in chosen, its line and the note', async ({
  page,
}) => {
  const { main, pane } = await openPane(page, azureDevOps(), 'Connect');
  await expect(pane.getByText('Connect Azure DevOps to Ops Console')).toBeVisible();
  await expect(pane.getByText('Reached through Azure DevOps MCP.')).toBeVisible();
  await expect(card(main)).toContainText('○ not connected');
  await expect(orgField(pane)).toHaveAttribute('placeholder', 'example-org');
  await expect(choice(pane, 'Microsoft sign-in')).toBeChecked();
  await expect(pane.getByText(MICROSOFT)).toBeVisible();
  await expect(tokenField(pane)).toHaveCount(0);
  await expect(pane.getByText(NOTE)).toBeVisible();

  await expect(connectButton(pane)).toBeDisabled();
  await orgField(pane).fill('   ');
  await expect(connectButton(pane)).toBeDisabled();
  await orgField(pane).fill('example-org');
  await expect(connectButton(pane)).toBeEnabled();
});

test('Connect on the Microsoft sign-in sends the organization cut from a pasted URL, and the field shows the name', async ({
  page,
}) => {
  const connector = azureDevOps();
  await page.route('**/api/connectors/azure_devops/connect', (route) => {
    const body = route.request().postDataJSON() as { organization: string; auth: string };
    Object.assign(connector, { status: 'ok', config: { organization: body.organization, auth: body.auth } });
    return route.fulfill({ status: 202 });
  });
  const { main, pane } = await openPane(page, connector, 'Connect');
  await orgField(pane).fill('  https://dev.azure.com/example-org/Shop/_git/api  ');
  const sent = page.waitForRequest((request) => request.url().endsWith('/api/connectors/azure_devops/connect'));
  await connectButton(pane).click();
  expect((await sent).postDataJSON()).toEqual({ organization: 'example-org', auth: 'interactive' });
  await expect(orgField(pane)).toHaveValue('example-org');
  await expect(pane.getByRole('button', { name: 'Reconnect' })).toBeEnabled();
  // Connected, the pane still says the sign-in comes with the first call.
  await expect(pane.getByText(MICROSOFT)).toBeVisible();
  await expect(card(main)).toContainText('Manage');
});

test('the token route shows a masked field with where to create it, sends the trimmed token, empties the field, and Reconnect keeps the token held', async ({
  page,
}) => {
  const connector = azureDevOps();
  await page.route('**/api/connectors/azure_devops/connect', (route) => {
    const body = route.request().postDataJSON() as { organization: string; auth: string };
    Object.assign(connector, {
      status: 'ok',
      via: 'Azure DevOps MCP · token',
      config: { organization: body.organization, auth: body.auth },
    });
    return route.fulfill({ status: 202 });
  });
  const { pane } = await openPane(page, connector, 'Connect');
  await orgField(pane).fill('example-org');
  await choice(pane, 'Personal access token').check({ force: true });
  await expect(pane.getByText(MICROSOFT)).toHaveCount(0);
  await expect(pane.getByText(FOR_TOKEN)).toBeVisible();
  await expect(tokenField(pane)).toBeVisible();
  await expect(pane.getByRole('link', { name: /Personal access tokens/ })).toHaveAttribute('href', /^https:\/\//);
  await expect(connectButton(pane)).toBeDisabled();
  await tokenField(pane).fill('   ');
  await expect(connectButton(pane)).toBeDisabled();
  await tokenField(pane).fill(`  ${TOKEN}  `);
  const sent = page.waitForRequest((request) => request.url().endsWith('/api/connectors/azure_devops/connect'));
  await connectButton(pane).click();
  expect((await sent).postDataJSON()).toEqual({ organization: 'example-org', auth: 'pat', pat: TOKEN });

  await expect(tokenField(pane)).toHaveValue('');
  await expect(orgField(pane)).toHaveValue('example-org');
  await expect(pane.getByText('Reached through Azure DevOps MCP · token.')).toBeVisible();
  const again = page.waitForRequest((request) => request.url().endsWith('/api/connectors/azure_devops/connect'));
  await pane.getByRole('button', { name: 'Reconnect' }).click();
  expect((await again).postDataJSON()).toEqual({ organization: 'example-org', auth: 'pat' });
});

test('a switch of sign-in on Reconnect: to Microsoft sign-in needs nothing, to a token needs one typed', async ({
  page,
}) => {
  const onToken = azureDevOps({ status: 'ok', config: { organization: 'example-org', auth: 'pat' } });
  await page.route('**/api/connectors/azure_devops/connect', (route) => route.fulfill({ status: 202 }));
  const { pane } = await openPane(page, onToken, 'Manage');
  await expect(choice(pane, 'Personal access token')).toBeChecked();
  await choice(pane, 'Microsoft sign-in').check({ force: true });
  await expect(pane.getByText(/Reconnect deletes the token the console holds/)).toBeVisible();
  const sent = page.waitForRequest((request) => request.url().endsWith('/api/connectors/azure_devops/connect'));
  await pane.getByRole('button', { name: 'Reconnect' }).click();
  expect((await sent).postDataJSON()).toEqual({ organization: 'example-org', auth: 'interactive' });
  await page.unrouteAll({ behavior: 'ignoreErrors' });

  const onMicrosoft = azureDevOps({ status: 'ok', config: { organization: 'example-org', auth: 'interactive' } });
  const { pane: again } = await openPane(page, onMicrosoft, 'Manage');
  await choice(again, 'Personal access token').check({ force: true });
  await expect(again.getByRole('button', { name: 'Reconnect' })).toBeDisabled();
  await tokenField(again).fill(TOKEN);
  await expect(again.getByRole('button', { name: 'Reconnect' })).toBeEnabled();
});

test('a token Azure DevOps refuses reads needs auth with its reason, and Reconnect is offered', async ({ page }) => {
  const reason = 'TF400813: 401 Unauthorized';
  const { main, pane } = await openPane(
    page,
    azureDevOps({ status: 'auth', status_detail: reason, config: { organization: 'example-org', auth: 'pat' } }),
    'Reconnect',
  );
  await expect(pane.getByText('◐ needs auth')).toBeVisible();
  await expect(pane.getByRole('alert')).toHaveText(reason);
  await expect(card(main)).toContainText('Reconnect');
  await tokenField(pane).fill(TOKEN);
  await expect(connectButton(pane)).toBeEnabled();
});

test('a server turned off reads failed with the reason, and Reconnect is offered', async ({ page }) => {
  const reason = 'azure-devops is turned off in MCP servers';
  const { pane } = await openPane(
    page,
    azureDevOps({
      status: 'fail',
      status_detail: reason,
      config: { organization: 'example-org', auth: 'interactive' },
    }),
    'Reconnect',
  );
  await expect(pane.getByText('✕ failed')).toBeVisible();
  await expect(pane.getByRole('alert')).toHaveText(reason);
  await expect(connectButton(pane)).toBeEnabled();
});

test('while Connect starts the server the fields and Connect are disabled, and Cancel stops it', async ({ page }) => {
  const connector = azureDevOps({ sign_in: { code: null, url: null } });
  await page.route('**/api/connectors/azure_devops/sign-in', (route) => {
    connector.sign_in = null;
    return route.fulfill({ json: { data: connector } });
  });
  const { main, pane } = await openPane(page, connector, 'Connect');
  await expect(orgField(pane)).toBeDisabled();
  await expect(pane.getByRole('button', { name: 'Waiting…' })).toBeDisabled();
  await pane.getByRole('button', { name: 'Cancel' }).click();
  await expect(pane.getByRole('button', { name: 'Waiting…' })).toHaveCount(0);
  await expect(card(main)).toContainText('○ not connected');
});

test('Disconnect says to revoke the token in User settings › Personal access tokens', async ({ page }) => {
  const connector = azureDevOps({ status: 'ok', config: { organization: 'example-org', auth: 'pat' } });
  await page.route('**/api/connectors/azure_devops/credentials', (route) => {
    Object.assign(connector, { status: 'off', config: { organization: '', auth: 'interactive' } });
    return route.fulfill({ json: { data: connector } });
  });
  const { main, pane } = await openPane(page, connector, 'Manage');
  await expect(pane.getByText('● connected')).toBeVisible();
  await pane.getByRole('button', { name: 'Disconnect…' }).click();
  await expect(pane.getByText(/revoke it in User settings › Personal access tokens/)).toBeVisible();
  await pane.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(card(main)).toContainText('○ not connected');
});

test('a refused Connect shows the daemon’s message and keeps no token in the field', async ({ page }) => {
  await page.route('**/api/connectors/azure_devops/connect', (route) =>
    route.fulfill(error(400, 'validation_failed', 'that is not an Azure DevOps organization name')),
  );
  const { pane } = await openPane(page, azureDevOps(), 'Connect');
  await orgField(pane).fill('example_org');
  await choice(pane, 'Personal access token').check({ force: true });
  await tokenField(pane).fill(TOKEN);
  await connectButton(pane).click();
  await expect(pane.getByRole('alert')).toHaveText('that is not an Azure DevOps organization name');
  await expect(tokenField(pane)).toHaveValue('');
  await expect(orgField(pane)).toHaveValue('example_org');
});
