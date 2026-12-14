import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const PAGE = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=example';
const NOTE =
  'Read only. Sessions can search and read your mail and threads and list your labels. They cannot send, draft, label, archive or delete.';

const gmail = (extra: Record<string, unknown> = {}) => ({
  id: 'gmail',
  name: 'Gmail',
  via: 'Gmail API · read only',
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

async function openPane(page: Page, connector: ReturnType<typeof gmail>, action: string) {
  await page.route('**/api/connectors', (route) =>
    route.fulfill({ json: { data: [connector], meta: { next_cursor: null } } }),
  );
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Integrations' }).click();
  const main = page.getByRole('main');
  const card = main.getByRole('list', { name: 'Chat' }).getByRole('listitem', { name: 'Gmail' });
  await card.getByRole('button', { name: action, exact: true }).click();
  return { main, card, pane: main.getByRole('complementary', { name: 'Integration' }) };
}

test("Gmail is listed under Chat, says it is read only, and Connect opens Google's sign-in with nothing to fill in", async ({
  page,
}) => {
  const connector = gmail();
  await page.route('**/api/connectors/gmail/connect', (route) => {
    connector.sign_in = { code: null, url: PAGE };
    return route.fulfill({ status: 202 });
  });
  await page.route('**/api/connectors/gmail/sign-in', (route) => {
    connector.sign_in = null;
    return route.fulfill({ json: { data: connector } });
  });
  const { card, pane } = await openPane(page, connector, 'Connect');
  await expect(card).toContainText('○ not connected');
  await expect(pane.getByText('Connect Gmail to Ops Console')).toBeVisible();
  await expect(pane.getByText('Reached through Gmail API · read only.')).toBeVisible();
  await expect(pane.getByText(NOTE)).toBeVisible();
  await expect(pane.getByRole('textbox')).toHaveCount(0);
  const step = pane.getByRole('region', { name: 'Sign in' });
  await expect(step).toContainText(
    'Opens Google in your browser. Pick the Google account to use; every Claude account uses it.',
  );
  await step.getByRole('button', { name: 'Connect', exact: true }).click();

  await expect(step).toContainText('Finish in the browser tab that opened.');
  await expect(step.getByRole('link', { name: 'Open Google ↗' })).toHaveAttribute('href', PAGE);
  await step.getByRole('button', { name: 'Cancel' }).click();
  await expect(step.getByRole('button', { name: 'Connect', exact: true })).toBeEnabled();
});

test('connected shows the Google account, and Disconnect takes the access back at Google', async ({ page }) => {
  const connector = gmail({ status: 'ok', account_label: 'ops@example.com', login: 'ops@example.com' });
  await page.route('**/api/connectors/gmail/credentials', (route) => {
    Object.assign(connector, { status: 'off', account_label: null, login: null });
    return route.fulfill({ json: { data: connector } });
  });
  const { card, pane } = await openPane(page, connector, 'Manage');
  await expect(pane.getByRole('region', { name: 'Sign in' })).toContainText('Signed in as ops@example.com');
  await pane.getByRole('button', { name: 'Disconnect…' }).click();
  await expect(
    pane.getByText('Stops the console using it and takes its access back at Google. Every Claude account loses it.'),
  ).toBeVisible();
  await pane.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(card).toContainText('○ not connected');
});

test('a Gmail sign-in Google no longer takes reads needs auth, and Sign in starts again', async ({ page }) => {
  const { pane } = await openPane(
    page,
    gmail({ status: 'auth', status_detail: 'Gmail needs signing in again' }),
    'Sign in',
  );
  await expect(pane.getByRole('region', { name: 'Sign in' }).getByRole('alert')).toHaveText(
    'Gmail needs signing in again',
  );
  await expect(pane.getByRole('button', { name: 'Connect', exact: true })).toBeEnabled();
});
