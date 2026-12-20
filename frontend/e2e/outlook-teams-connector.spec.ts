import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test, type WebSocketRoute } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const CODE = 'FX7Q2M9KD';
const PAGE = 'https://microsoft.com/devicelogin';

const APPS = [
  {
    id: 'outlook',
    name: 'Outlook',
    via: 'Outlook MCP (Softeria)',
    other: 'Teams',
    note: "Uses Softeria's open-source server and its sign-in app, with Outlook's tools only. If your organization blocks apps users add themselves, ask your admin to grant consent first. Sessions can read and send mail, manage your calendar and read and change your contacts.",
  },
  {
    id: 'teams',
    name: 'Teams',
    via: 'Teams MCP (Softeria)',
    other: 'Outlook',
    note: "Uses Softeria's open-source server and its sign-in app, with Teams's tools only. Needs a work or school account: Microsoft's API has no Teams for personal accounts, and its sign-in page says the code expired if you use one. If your organization blocks apps users add themselves, ask your admin to grant consent first. Sessions can read and post in chats and channels, and manage meetings and your presence.",
  },
] as const;

type App = (typeof APPS)[number];

const connectorOf = (app: { id: string; name: string; via: string }, extra: Record<string, unknown> = {}) => ({
  id: app.id,
  name: app.name,
  via: app.via,
  status: 'off',
  status_detail: null as string | null,
  account_label: null as string | null,
  login: null as string | null,
  config: {} as Record<string, unknown>,
  last_checked_at: null,
  sign_in: null as { code: string | null; url: string | null } | null,
  pick: null,
  check: null,
  ...extra,
});

const slack = connectorOf(
  { id: 'slack', name: 'Slack', via: 'Slack MCP' },
  { config: { slack_app: 'claude', client_id: '' } },
);

const card = (main: Locator, name: string) =>
  main.getByRole('list', { name: 'Chat' }).getByRole('listitem', { name, exact: true });

async function openPane(page: Page, app: App, connector: ReturnType<typeof connectorOf>, action: string) {
  const sibling = connectorOf(APPS.find((one) => one.id !== app.id) as App);
  const data = app.id === 'outlook' ? [slack, sibling, connector] : [slack, connector, sibling];
  await page.route('**/api/connectors', (route) => route.fulfill({ json: { data, meta: { next_cursor: null } } }));
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Integrations' }).click();
  const main = page.getByRole('main');
  await card(main, app.name).getByRole('button', { name: action, exact: true }).click();
  return { main, pane: main.getByRole('complementary', { name: 'Integration' }) };
}

const connectButton = (pane: Locator) => pane.getByRole('button', { name: /^(Connect|Reconnect)$/ });

test('Teams and Outlook are listed under Chat beside Slack, each its own Connector', async ({ page }) => {
  const { main } = await openPane(page, APPS[1], connectorOf(APPS[1]), 'Connect');
  await expect(main.getByText('Where your team talks: chat and mail')).toBeVisible();
  await expect(main.getByRole('list', { name: 'Chat' }).getByRole('listitem')).toHaveCount(3);
  for (const name of ['Slack', 'Teams', 'Outlook']) await expect(card(main, name)).toBeVisible();
  await expect(main.getByText('Microsoft 365')).toHaveCount(0);
});

for (const app of APPS) {
  test.describe(app.name, () => {
    test('one sign-in step and the note', async ({ page }) => {
      const { main, pane } = await openPane(page, app, connectorOf(app), 'Connect');
      await expect(card(main, app.name)).toContainText('○ not connected');
      await expect(pane.getByText(`Connect ${app.name} to Ops Console`)).toBeVisible();
      await expect(pane.getByText(`Reached through ${app.via}.`)).toBeVisible();
      await expect(pane.getByRole('region', { name: 'Sign in' }).getByText(`Sign in to ${app.name}`)).toBeVisible();
      await expect(pane.getByText(app.note)).toBeVisible();
      await expect(connectButton(pane)).toBeEnabled();
    });

    test('Connect shows the code with Copy and Open Microsoft, and Cancel stops the wait', async ({ page }) => {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      const connector = connectorOf(app);
      await page.route(`**/api/connectors/${app.id}/connect`, (route) => {
        connector.sign_in = { code: CODE, url: PAGE };
        return route.fulfill({ status: 202 });
      });
      await page.route(`**/api/connectors/${app.id}/sign-in`, (route) => {
        connector.sign_in = null;
        return route.fulfill({ json: { data: connector } });
      });
      const { main, pane } = await openPane(page, app, connector, 'Connect');
      await connectButton(pane).click();
      await expect(pane.getByText(CODE, { exact: true })).toBeVisible();
      await expect(pane.getByText('Enter this code at Microsoft')).toBeVisible();
      await expect(pane.getByRole('link', { name: 'Open Microsoft ↗' })).toHaveAttribute('href', PAGE);
      await pane.getByRole('button', { name: 'Copy code' }).click();
      await expect(pane.getByRole('button', { name: 'Copied' })).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(CODE);
      // A device code sign-in opens no browser tab: the pane and the card say what to do instead.
      await expect(card(main, app.name).getByText('◌ signing in')).toHaveAttribute(
        'title',
        'Waiting for you to enter the code at Microsoft.',
      );
      await expect(pane.getByRole('button', { name: 'Waiting…' })).toHaveAttribute(
        'title',
        'Enter the code at Microsoft to finish signing in',
      );
      await expect(pane.getByText(/browser tab that opened/)).toHaveCount(0);

      await pane.getByRole('button', { name: 'Cancel' }).click();
      await expect(pane.getByText(CODE, { exact: true })).toHaveCount(0);
      await expect(card(main, app.name)).toContainText('○ not connected');
    });

    test('the code says how long it is valid; once it expires it goes and Connect asks for a new one', async ({
      page,
    }) => {
      let socket: WebSocketRoute | undefined;
      await page.routeWebSocket('**/ws', (ws) => {
        socket = ws;
      });
      const connector = connectorOf(app, { sign_in: { code: CODE, url: PAGE } });
      const { main, pane } = await openPane(page, app, connector, 'Connect');
      await expect(pane.getByText(CODE, { exact: true })).toBeVisible();
      await expect(pane.getByText('Code valid for about 15 minutes')).toBeVisible();
      await expect.poll(() => socket !== undefined).toBe(true);

      const expired = `${app.name} sign-in did not finish within 15 minutes. That code has expired. Press Connect for a new code.`;
      Object.assign(connector, { status: 'auth', status_detail: expired, sign_in: null });
      socket?.send(
        JSON.stringify({
          event: 'connection.checked',
          at: new Date().toISOString(),
          data: { target: 'connector', id: app.id, status: 'auth', detail: expired, latency_ms: null },
        }),
      );
      await expect(pane.getByText(CODE, { exact: true })).toHaveCount(0);
      await expect(pane.getByText('Code valid for about 15 minutes')).toHaveCount(0);
      await expect(pane.getByRole('alert')).toHaveText(expired);
      await expect(connectButton(pane)).toBeEnabled();
      await expect(card(main, app.name)).toContainText('◐ needs auth');
    });

    test(`connected shows the email, and Disconnect says ${app.other} stays signed in`, async ({ page }) => {
      const connector = connectorOf(app, {
        status: 'ok',
        account_label: 'operator@example.com',
        login: 'operator@example.com',
      });
      await page.route(`**/api/connectors/${app.id}/credentials`, (route) => {
        Object.assign(connector, { status: 'off', account_label: null, login: null });
        return route.fulfill({ json: { data: connector } });
      });
      const { main, pane } = await openPane(page, app, connector, 'Manage');
      await expect(pane.getByText('● connected')).toBeVisible();
      await expect(pane.getByText('Signed in as operator@example.com.')).toBeVisible();
      await expect(connectButton(pane)).toHaveText('Reconnect');
      await pane.getByRole('button', { name: 'Disconnect…' }).click();
      await expect(
        pane.getByText(
          `Signs the ${app.name} server out on this machine. ${app.other} stays signed in. Remove its access in My Apps to revoke it at Microsoft.`,
        ),
      ).toBeVisible();
      await pane.getByRole('button', { name: 'Disconnect', exact: true }).click();
      await expect(card(main, app.name)).toContainText('○ not connected');
    });

    test('a tenant that refuses consent reads needs auth with the reason', async ({ page }) => {
      const reason =
        "Microsoft refused the sign-in: AADSTS65001: The user or administrator has not consented to use the application. Your tenant's admin must grant consent to the app; Connect works once they have.";
      const { main, pane } = await openPane(
        page,
        app,
        connectorOf(app, { status: 'auth', status_detail: reason }),
        'Sign in',
      );
      await expect(pane.getByText('◐ needs auth')).toBeVisible();
      await expect(pane.getByRole('alert')).toHaveText(reason);
      await expect(card(main, app.name)).toContainText('Sign in');
      await expect(connectButton(pane)).toBeEnabled();
    });

    test('a server turned off reads failed with the reason', async ({ page }) => {
      const reason = `${app.id} is turned off in MCP servers`;
      const { pane } = await openPane(
        page,
        app,
        connectorOf(app, { status: 'fail', status_detail: reason, account_label: 'operator@example.com' }),
        'Reconnect',
      );
      await expect(pane.getByText('✕ failed')).toBeVisible();
      await expect(pane.getByRole('alert')).toHaveText(reason);
      await expect(connectButton(pane)).toBeEnabled();
    });
  });
}

test('Outlook asks for the kind of Microsoft account and sends it with Connect; Teams asks nothing', async ({
  page,
}) => {
  const connector = connectorOf(APPS[0], { config: { account: 'work' } });
  await page.route('**/api/connectors/outlook/connect', (route) => route.fulfill({ status: 202 }));
  const { pane } = await openPane(page, APPS[0], connector, 'Connect');
  const account = pane.getByRole('group', { name: 'Account' });
  await expect(account.getByRole('radio', { name: 'Work or school' })).toBeChecked();
  await account.getByText('Personal', { exact: true }).click();
  await expect(pane.getByText(/outlook\.com, hotmail\.com, live\.com/)).toBeVisible();
  const sent = page.waitForRequest((request) => request.url().endsWith('/api/connectors/outlook/connect'));
  await connectButton(pane).click();
  expect((await sent).postDataJSON()).toEqual({ microsoft_account: 'personal' });

  const teams = await openPane(page, APPS[1], connectorOf(APPS[1]), 'Connect');
  await expect(teams.pane.getByRole('group', { name: 'Account' })).toHaveCount(0);
});
