import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test, type WebSocketRoute } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const NOTE =
  "Uses Softeria's open-source server and its sign-in app. If your organization blocks apps users add themselves, ask your admin to grant consent first. Sessions can read and send mail, read and post in Teams, manage your calendar, and read and change files in OneDrive and SharePoint.";
const CODE = 'FX7Q2M9KD';
const PAGE = 'https://microsoft.com/devicelogin';

const microsoft365 = (extra: Record<string, unknown> = {}) => ({
  id: 'microsoft_365',
  name: 'Microsoft 365',
  via: 'Microsoft 365 MCP (Softeria)',
  status: 'off',
  status_detail: null as string | null,
  account_label: null as string | null,
  login: null as string | null,
  config: {},
  last_checked_at: null,
  sign_in: null as { code: string | null; url: string | null } | null,
  pick: null,
  check: null,
  ...extra,
});

const slack = {
  ...microsoft365(),
  id: 'slack',
  name: 'Slack',
  via: 'Slack MCP',
  config: { slack_app: 'claude', client_id: '' },
};

const card = (main: Locator) =>
  main.getByRole('list', { name: 'Chat' }).getByRole('listitem', { name: 'Microsoft 365' });

async function openPane(page: Page, connector: ReturnType<typeof microsoft365>, action: string) {
  await page.route('**/api/connectors', (route) =>
    route.fulfill({ json: { data: [slack, connector], meta: { next_cursor: null } } }),
  );
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Integrations' }).click();
  const main = page.getByRole('main');
  await card(main).getByRole('button', { name: action, exact: true }).click();
  return { main, pane: main.getByRole('complementary', { name: 'Integration' }) };
}

const connectButton = (pane: Locator) => pane.getByRole('button', { name: /^(Connect|Reconnect)$/ });

test('Microsoft 365 is listed under Chat beside Slack, whose group now names mail, with one sign-in step and the note', async ({
  page,
}) => {
  const { main, pane } = await openPane(page, microsoft365(), 'Connect');
  await expect(main.getByText('Where your team talks: chat and mail')).toBeVisible();
  await expect(main.getByRole('list', { name: 'Chat' }).getByRole('listitem')).toHaveCount(2);
  await expect(card(main)).toContainText('○ not connected');
  await expect(pane.getByText('Connect Microsoft 365 to Ops Console')).toBeVisible();
  await expect(pane.getByText('Reached through Microsoft 365 MCP (Softeria).')).toBeVisible();
  await expect(pane.getByRole('region', { name: 'Sign in' }).getByText('Sign in to Microsoft 365')).toBeVisible();
  await expect(pane.getByText(NOTE)).toBeVisible();
  await expect(connectButton(pane)).toBeEnabled();
});

test('Connect shows the code in large type with Copy and Open Microsoft, and Cancel stops the wait', async ({
  page,
}) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const connector = microsoft365();
  await page.route('**/api/connectors/microsoft_365/connect', (route) => {
    connector.sign_in = { code: CODE, url: PAGE };
    return route.fulfill({ status: 202 });
  });
  await page.route('**/api/connectors/microsoft_365/sign-in', (route) => {
    connector.sign_in = null;
    return route.fulfill({ json: { data: connector } });
  });
  const { main, pane } = await openPane(page, connector, 'Connect');
  await connectButton(pane).click();
  await expect(pane.getByText(CODE, { exact: true })).toBeVisible();
  await expect(pane.getByText('Enter this code at Microsoft')).toBeVisible();
  await expect(pane.getByRole('link', { name: 'Open Microsoft ↗' })).toHaveAttribute('href', PAGE);
  await pane.getByRole('button', { name: 'Copy code' }).click();
  await expect(pane.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(CODE);
  await expect(card(main)).toContainText('◌ signing in');
  // A device code sign-in opens no browser tab: the pane and the card say what to do instead.
  const waitingTip = 'Waiting for you to enter the code at Microsoft.';
  await expect(card(main).getByText('◌ signing in')).toHaveAttribute('title', waitingTip);
  await expect(pane.getByRole('button', { name: 'Waiting…' })).toHaveAttribute(
    'title',
    'Enter the code at Microsoft to finish signing in',
  );
  await expect(pane.getByText(/browser tab that opened/)).toHaveCount(0);

  await pane.getByRole('button', { name: 'Cancel' }).click();
  await expect(pane.getByText(CODE, { exact: true })).toHaveCount(0);
  await expect(card(main)).toContainText('○ not connected');
});

test('while waiting the pane says how long the code stays valid; once it expires the code goes and Connect asks for a new one', async ({
  page,
}) => {
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket('**/ws', (ws) => {
    socket = ws;
  });
  const connector = microsoft365({ sign_in: { code: CODE, url: PAGE } });
  const { main, pane } = await openPane(page, connector, 'Connect');
  await expect(pane.getByText(CODE, { exact: true })).toBeVisible();
  await expect(pane.getByText('Code valid for about 15 minutes')).toBeVisible();
  await expect.poll(() => socket !== undefined).toBe(true);

  const expired =
    'Microsoft 365 sign-in did not finish within 15 minutes. That code has expired. Press Connect for a new code.';
  Object.assign(connector, { status: 'auth', status_detail: expired, sign_in: null });
  socket?.send(
    JSON.stringify({
      event: 'connection.checked',
      at: new Date().toISOString(),
      data: { target: 'connector', id: 'microsoft_365', status: 'auth', detail: expired, latency_ms: null },
    }),
  );
  await expect(pane.getByText(CODE, { exact: true })).toHaveCount(0);
  await expect(pane.getByText('Code valid for about 15 minutes')).toHaveCount(0);
  await expect(pane.getByRole('alert')).toHaveText(expired);
  await expect(connectButton(pane)).toBeEnabled();
  await expect(card(main)).toContainText('◐ needs auth');
});

test('connected shows the email, Reconnect, and a Disconnect that says where to remove the access', async ({
  page,
}) => {
  const connector = microsoft365({
    status: 'ok',
    account_label: 'operator@example.com',
    login: 'operator@example.com',
  });
  await page.route('**/api/connectors/microsoft_365/credentials', (route) => {
    Object.assign(connector, { status: 'off', account_label: null, login: null });
    return route.fulfill({ json: { data: connector } });
  });
  const { main, pane } = await openPane(page, connector, 'Manage');
  await expect(pane.getByText('● connected')).toBeVisible();
  await expect(pane.getByText('Signed in as operator@example.com.')).toBeVisible();
  await expect(connectButton(pane)).toHaveText('Reconnect');
  await pane.getByRole('button', { name: 'Disconnect…' }).click();
  await expect(
    pane.getByText('Signs the server out on this Mac. Remove its access in My Apps to revoke it at Microsoft.'),
  ).toBeVisible();
  await pane.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(card(main)).toContainText('○ not connected');
});

test('a tenant that refuses consent reads needs auth with the reason and what the admin must do', async ({ page }) => {
  const reason =
    "Microsoft refused the sign-in: AADSTS65001: The user or administrator has not consented to use the application. Your tenant's admin must grant consent to the app; Connect works once they have.";
  const { main, pane } = await openPane(page, microsoft365({ status: 'auth', status_detail: reason }), 'Sign in');
  await expect(pane.getByText('◐ needs auth')).toBeVisible();
  await expect(pane.getByRole('alert')).toHaveText(reason);
  await expect(card(main)).toContainText('Sign in');
  await expect(connectButton(pane)).toBeEnabled();
});

test('a missing npx or a server turned off reads failed with the reason', async ({ page }) => {
  const reason = 'ms365 is turned off in MCP servers';
  const { pane } = await openPane(
    page,
    microsoft365({ status: 'fail', status_detail: reason, account_label: 'operator@example.com' }),
    'Reconnect',
  );
  await expect(pane.getByText('✕ failed')).toBeVisible();
  await expect(pane.getByRole('alert')).toHaveText(reason);
  await expect(connectButton(pane)).toBeEnabled();
});
