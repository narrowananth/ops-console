import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const OWN_ID = '1234567890.1234567890123';
const REDIRECT = 'http://localhost:3118/callback';

const slack = (extra: Record<string, unknown> = {}) => ({
  id: 'slack',
  name: 'Slack',
  via: 'Slack MCP',
  status: 'off',
  status_detail: null as string | null,
  account_label: null,
  login: null,
  config: { workspace: '', alert_channel: '', review_dm_to: '', slack_app: 'claude', client_id: '' },
  last_checked_at: null,
  sign_in: null as { code: string | null; url: string | null } | null,
  pick: null,
  ...extra,
});

async function openPane(page: Page, connector: ReturnType<typeof slack>, action: string) {
  await page.route('**/api/connectors', (route) =>
    route.fulfill({ json: { data: [connector], meta: { next_cursor: null } } }),
  );
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Integrations' }).click();
  const main = page.getByRole('main');
  await main.getByRole('listitem', { name: 'Slack' }).getByRole('button', { name: action, exact: true }).click();
  return { main, pane: main.getByRole('complementary', { name: 'Integration' }) };
}

const card = (pane: Locator) => pane.getByRole('region', { name: 'Slack app' });
const connectButton = (pane: Locator) => pane.getByRole('button', { name: /^(Connect|Reconnect)$/ });
const clientId = (pane: Locator) => pane.getByLabel('Client ID');
const connectBody = (page: Page) =>
  page.waitForRequest((request) => request.url().endsWith('/api/connectors/slack/connect'));

test("Slack starts on Claude's app, with nothing to set up, and Connect sends that choice", async ({ page }) => {
  await page.route('**/api/connectors/slack/connect', (route) => route.fulfill({ status: 202 }));
  const { pane } = await openPane(page, slack(), 'Connect');
  await expect(card(pane).getByRole('radio', { name: "Claude's app" })).toBeChecked();
  await expect(card(pane)).toContainText("the Slack app Claude Code's Slack plugin uses");
  await expect(clientId(pane)).toHaveCount(0);
  const sent = connectBody(page);
  await connectButton(pane).click();
  expect((await sent).postDataJSON()).toEqual({ slack_app: 'claude' });
});

test('Your own app shows the client ID, the Slack setup and the redirect URL, and Connect waits for a client ID', async ({
  page,
}) => {
  await page.route('**/api/connectors/slack/connect', (route) => route.fulfill({ status: 202 }));
  const { pane } = await openPane(page, slack(), 'Connect');
  await card(pane).getByText('Your own app').click();
  await expect(clientId(pane)).toBeVisible();
  await expect(card(pane)).toContainText('turn on the Slack MCP Server');
  await expect(card(pane)).toContainText('turn on PKCE');
  await expect(card(pane).getByText(REDIRECT, { exact: true })).toBeVisible();
  await expect(card(pane).getByRole('button', { name: 'Copy' })).toBeVisible();

  await expect(connectButton(pane)).toBeDisabled();
  await clientId(pane).fill('xoxb-123');
  await expect(connectButton(pane)).toBeDisabled();
  await clientId(pane).fill(`  ${OWN_ID}  `);
  await expect(connectButton(pane)).toBeEnabled();
  const sent = connectBody(page);
  await connectButton(pane).click();
  expect((await sent).postDataJSON()).toEqual({ slack_app: 'own', client_id: OWN_ID });
});

test('connected through your own app, the pane says so, and a changed choice says what Reconnect does', async ({
  page,
}) => {
  const own = slack({
    status: 'ok',
    via: 'Slack MCP · your own Slack app',
    config: { ...slack().config, slack_app: 'own', client_id: OWN_ID },
  });
  const { main, pane } = await openPane(page, own, 'Manage');
  await expect(pane.getByText('Reached through Slack MCP · your own Slack app.')).toBeVisible();
  await expect(main.getByRole('listitem', { name: 'Slack' })).toContainText('Slack MCP · your own Slack app');
  await expect(card(pane).getByRole('radio', { name: 'Your own app' })).toBeChecked();
  await expect(clientId(pane)).toHaveValue(OWN_ID);
  await expect(card(pane)).toContainText('every 30 days');
  await expect(pane.getByText(/Reconnect moves Slack/)).toHaveCount(0);

  await card(pane).getByText("Claude's app").click();
  await expect(
    pane.getByText("Reconnect moves Slack to Claude's Slack app in every Claude account and opens Slack's sign-in."),
  ).toBeVisible();
  // The typed client ID comes back with Your own app.
  await card(pane).getByText('Your own app').click();
  await expect(clientId(pane)).toHaveValue(OWN_ID);
  await expect(pane.getByText(/Reconnect moves Slack/)).toHaveCount(0);
  // Another client ID is another app: Reconnect registers it.
  await clientId(pane).fill('9999999999.1111111111111');
  await expect(pane.getByText(/Reconnect moves Slack to your own Slack app/)).toBeVisible();
});

test('signed out through your own app, the line names the button the pane shows: Connect', async ({ page }) => {
  const refused = slack({
    status: 'auth',
    status_detail: 'Incompatible auth server',
    via: 'Slack MCP · your own Slack app',
    config: { ...slack().config, slack_app: 'own', client_id: OWN_ID },
  });
  const { pane } = await openPane(page, refused, 'Sign in');
  await expect(pane.getByRole('alert')).toHaveText('Incompatible auth server');
  await card(pane).getByText("Claude's app").click();
  await expect(
    pane.getByText("Connect moves Slack to Claude's Slack app in every Claude account and opens Slack's sign-in."),
  ).toBeVisible();
  await expect(connectButton(pane)).toHaveText('Connect');
});

test('while a sign-in waits the choice and the client ID are disabled', async ({ page }) => {
  const waiting = slack({
    sign_in: { code: null, url: null },
    config: { ...slack().config, slack_app: 'own', client_id: OWN_ID },
  });
  const { pane } = await openPane(page, waiting, 'Connect');
  await expect(pane.getByText('◌ signing in')).toBeVisible();
  await expect(card(pane).getByRole('radio', { name: "Claude's app" })).toBeDisabled();
  await expect(card(pane).getByRole('radio', { name: 'Your own app' })).toBeDisabled();
  await expect(clientId(pane)).toBeDisabled();
  await expect(pane.getByRole('button', { name: 'Waiting…' })).toBeDisabled();
});

test('Disconnect says the Slack app you picked stays for the next Connect', async ({ page }) => {
  const { pane } = await openPane(page, slack({ status: 'ok' }), 'Manage');
  await pane.getByRole('button', { name: 'Disconnect…' }).click();
  await expect(pane.getByText(/The Slack app you picked stays for the next Connect/)).toBeVisible();
});
