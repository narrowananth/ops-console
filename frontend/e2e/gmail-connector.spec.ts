import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const CLIENT_ID = '123456789012-abc123def456.apps.googleusercontent.com';
const SECRET = 'GOCSPX-example-secret';
const REDIRECT = 'http://localhost:3119/callback';
const PAGE = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=example';
const NOTE =
  'An External client in Testing signs you out after 7 days. Sessions can read your mail, send, reply and forward as you, write drafts, label, trash or mark spam, and create filters.';
const SEVEN_DAYS =
  'A client whose audience is External and in Testing ends its sign-in after 7 days. Set the audience to Internal (Google Workspace) or publish it, then Reconnect.';

const gmail = (extra: Record<string, unknown> = {}) => ({
  id: 'gmail',
  name: 'Gmail',
  via: 'Gmail MCP · your own Google client',
  status: 'off',
  status_detail: null as string | null,
  account_label: null,
  login: null,
  config: { client_id: '', secret_stored: false } as Record<string, unknown>,
  last_checked_at: null,
  sign_in: null as { code: string | null; url: string | null } | null,
  pick: null,
  check: null,
  ...extra,
});

const microsoft365 = {
  ...gmail(),
  id: 'microsoft_365',
  name: 'Microsoft 365',
  via: 'Microsoft 365 MCP (Softeria)',
  config: {},
};

const row = (main: Locator) => main.getByRole('list', { name: 'Chat' }).getByRole('listitem', { name: 'Gmail' });

async function openPane(page: Page, connector: ReturnType<typeof gmail>, action: string) {
  await page.route('**/api/connectors', (route) =>
    route.fulfill({ json: { data: [microsoft365, connector], meta: { next_cursor: null } } }),
  );
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Integrations' }).click();
  const main = page.getByRole('main');
  await row(main).getByRole('button', { name: action, exact: true }).click();
  return { main, pane: main.getByRole('complementary', { name: 'Integration' }) };
}

const card = (pane: Locator) => pane.getByRole('region', { name: 'Your Google client' });
const connectButton = (pane: Locator) => pane.getByRole('button', { name: /^(Connect|Reconnect)$/ });
const clientId = (pane: Locator) => pane.getByLabel('Client ID');
const clientSecret = (pane: Locator) => pane.getByLabel('Client secret');
const connectBody = (page: Page) =>
  page.waitForRequest((request) => request.url().endsWith('/api/connectors/gmail/connect'));

test('Gmail is listed under Chat beside Microsoft 365, A to Z, with the Google client step, the redirect URL and the note', async ({
  page,
}) => {
  const { main, pane } = await openPane(page, gmail(), 'Connect');
  await expect(main.getByRole('list', { name: 'Chat' }).getByRole('listitem')).toHaveText([/Gmail/, /Microsoft 365/]);
  await expect(row(main)).toContainText('Gmail MCP · your own Google client');
  await expect(card(pane)).toContainText('enable the Gmail API and the Gmail MCP API');
  await expect(card(pane)).toContainText('Internal for a Google Workspace');
  await expect(card(pane)).toContainText('Use this client for an AI-powered agent');
  await expect(card(pane).getByText(REDIRECT, { exact: true })).toBeVisible();
  await expect(card(pane).getByRole('button', { name: 'Copy' })).toBeVisible();
  await expect(clientSecret(pane)).toHaveAttribute('type', 'password');
  await expect(pane.getByRole('region', { name: 'Sign in' }).getByText('Sign in to Google')).toBeVisible();
  await expect(pane.getByText(NOTE)).toBeVisible();
  await expect(connectButton(pane)).toBeDisabled();
});

test('Connect waits for a Google client ID and a secret, sends both, and empties the secret field', async ({
  page,
}) => {
  await page.route('**/api/connectors/gmail/connect', (route) => route.fulfill({ status: 202 }));
  const { pane } = await openPane(page, gmail(), 'Connect');
  await clientId(pane).fill('1234567890.1234567890123');
  await clientSecret(pane).fill(SECRET);
  await expect(connectButton(pane)).toBeDisabled();
  await clientId(pane).fill(` ${CLIENT_ID} `);
  await clientSecret(pane).fill('');
  await expect(connectButton(pane)).toBeDisabled();
  await clientSecret(pane).fill('short7c');
  await expect(connectButton(pane)).toBeDisabled();
  await clientSecret(pane).fill(SECRET);
  await expect(connectButton(pane)).toBeEnabled();
  const sent = connectBody(page);
  await connectButton(pane).click();
  expect((await sent).postDataJSON()).toEqual({ client_id: CLIENT_ID, client_secret: SECRET });
  await expect(clientSecret(pane)).toHaveValue('');
});

test('connected shows the client ID, an empty secret field, Reconnect on the held secret, and what a changed client does', async ({
  page,
}) => {
  await page.route('**/api/connectors/gmail/connect', (route) => route.fulfill({ status: 202 }));
  const connected = gmail({ status: 'ok', config: { client_id: CLIENT_ID, secret_stored: true } });
  const { pane } = await openPane(page, connected, 'Manage');
  await expect(pane.getByText('Reached through Gmail MCP · your own Google client.')).toBeVisible();
  await expect(clientId(pane)).toHaveValue(CLIENT_ID);
  await expect(clientSecret(pane)).toHaveValue('');
  await expect(connectButton(pane)).toHaveText('Reconnect');
  await expect(pane.getByText(/adds Gmail again/)).toHaveCount(0);
  const sent = connectBody(page);
  await connectButton(pane).click();
  expect((await sent).postDataJSON()).toEqual({ client_id: CLIENT_ID });

  await clientSecret(pane).fill('GOCSPX-another-secret');
  await expect(
    pane.getByText(
      "Reconnect adds Gmail again in every Claude account with this client, which ends the old sign-in, and opens Google's sign-in.",
    ),
  ).toBeVisible();
});

test('while the sign-in waits, Open Google and Cancel show and the fields are disabled', async ({ page }) => {
  const waiting = gmail({
    sign_in: { code: null, url: PAGE },
    config: { client_id: CLIENT_ID, secret_stored: true },
  });
  const { pane } = await openPane(page, waiting, 'Connect');
  await expect(pane.getByRole('link', { name: 'Open Google ↗' })).toHaveAttribute('href', PAGE);
  await expect(pane.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await expect(clientId(pane)).toBeDisabled();
  await expect(clientSecret(pane)).toBeDisabled();
  await expect(pane.getByRole('button', { name: 'Waiting…' })).toBeDisabled();
});

test("a refused sign-in shows Claude Code's reason with no 7-day line", async ({ page }) => {
  const reason = 'Couldn\'t complete authentication for "gmail": redirect_uri_mismatch';
  const refused = gmail({
    status: 'auth',
    status_detail: reason,
    config: { client_id: CLIENT_ID, secret_stored: true },
  });
  const { pane } = await openPane(page, refused, 'Sign in');
  await expect(pane.getByText('◐ needs auth')).toBeVisible();
  await expect(pane.getByRole('alert')).toHaveText(reason);
  await expect(pane.getByText(SEVEN_DAYS)).toHaveCount(0);
  await expect(connectButton(pane)).toBeEnabled();
});

test('a sign-in that ended reads needs signing in again, with the 7-day line', async ({ page }) => {
  const ended = gmail({
    status: 'auth',
    status_detail: 'Gmail needs signing in again',
    config: { client_id: CLIENT_ID, secret_stored: true },
  });
  const { pane } = await openPane(page, ended, 'Sign in');
  await expect(pane.getByRole('alert')).toHaveText('Gmail needs signing in again');
  await expect(pane.getByText(SEVEN_DAYS)).toBeVisible();
});

test('a server turned off reads failed with the reason', async ({ page }) => {
  const reason = 'gmail is turned off in MCP servers';
  const off = gmail({ status: 'fail', status_detail: reason, config: { client_id: CLIENT_ID, secret_stored: true } });
  const { pane } = await openPane(page, off, 'Reconnect');
  await expect(pane.getByText('✕ failed')).toBeVisible();
  await expect(pane.getByRole('alert')).toHaveText(reason);
  await expect(pane.getByText(SEVEN_DAYS)).toHaveCount(0);
});

test('Disconnect says the client ID stays and where to remove the access at Google', async ({ page }) => {
  const { pane } = await openPane(
    page,
    gmail({ status: 'ok', config: { client_id: CLIENT_ID, secret_stored: true } }),
    'Manage',
  );
  await pane.getByRole('button', { name: 'Disconnect…' }).click();
  await expect(pane.getByText(/The client ID stays for the next Connect/)).toBeVisible();
  await expect(pane.getByText(/myaccount\.google\.com\/permissions/)).toBeVisible();
});
