import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const JENKINS_URL = 'https://ci.example.com/jenkins';
const TOKEN = 'jnk_example_token_123';
const NOTE =
  'Needs the MCP Server plugin on Jenkins 2.541.3 or later. Sessions can read your jobs, builds, logs and tests, and start, stop, rebuild and replay builds and create pipelines, as far as this user may.';
const IN_THE_CLEAR = 'This sends your token unencrypted.';
const NO_PLUGIN =
  'This Jenkins has no MCP Server plugin. Install it from Manage Jenkins › Plugins; it needs Jenkins 2.541.3 or later.';

const jenkins = (extra: Record<string, unknown> = {}) => ({
  id: 'jenkins',
  name: 'Jenkins',
  via: 'Jenkins MCP plugin',
  status: 'off',
  status_detail: null as string | null,
  account_label: null,
  login: null,
  config: { url: '', username: '' },
  last_checked_at: null,
  sign_in: null as { code: string | null; url: string | null } | null,
  pick: null,
  ...extra,
});

const error = (status: number, code: string, message: string) => ({ status, json: { error: { code, message } } });

const card = (main: Locator) =>
  main.getByRole('list', { name: 'Run & ship' }).getByRole('listitem', { name: 'Jenkins' });

async function openPane(page: Page, connector: ReturnType<typeof jenkins>, action: string) {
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
const urlField = (pane: Locator) => pane.getByLabel('Jenkins URL');
const userField = (pane: Locator) => pane.getByLabel('Username');
const tokenField = (pane: Locator) => pane.getByLabel('API token', { exact: true });

test('Jenkins is not connected at first: the URL, username and masked token, the notes, and Connect waits for all three', async ({
  page,
}) => {
  const { main, pane } = await openPane(page, jenkins(), 'Connect');
  await expect(pane.getByText('Connect Jenkins to Ops Console')).toBeVisible();
  await expect(pane.getByText('Reached through Jenkins MCP plugin.')).toBeVisible();
  await expect(card(main)).toContainText('○ not connected');
  await expect(urlField(pane)).toHaveAttribute('placeholder', 'https://ci.example.com');
  await expect(tokenField(pane)).toHaveAttribute('type', 'password');
  await expect(pane.getByText(/your user › Security › API Token/)).toBeVisible();
  await expect(pane.getByText(NOTE)).toBeVisible();

  await expect(connectButton(pane)).toBeDisabled();
  await urlField(pane).fill(JENKINS_URL);
  await userField(pane).fill('ops');
  await expect(connectButton(pane)).toBeDisabled();
  await tokenField(pane).fill('   ');
  await expect(connectButton(pane)).toBeDisabled();
  await tokenField(pane).fill(TOKEN);
  await expect(connectButton(pane)).toBeEnabled();
});

test('a plain http URL to another host says the token goes unencrypted, and Connect still sends it', async ({
  page,
}) => {
  const { pane } = await openPane(page, jenkins(), 'Connect');
  await expect(pane.getByText(IN_THE_CLEAR)).toHaveCount(0);
  for (const local of ['http://localhost:8080', 'http://127.0.0.1:8080/jenkins', 'https://ci.example.com']) {
    await urlField(pane).fill(local);
    await expect(pane.getByText(IN_THE_CLEAR), local).toHaveCount(0);
  }
  await urlField(pane).fill('http://ci.example.com:8080');
  await expect(pane.getByText(IN_THE_CLEAR)).toBeVisible();
  await userField(pane).fill('ops');
  await tokenField(pane).fill(TOKEN);
  await expect(connectButton(pane)).toBeEnabled();
});

test('Connect sends the URL, username and trimmed token, the token field empties, and Reconnect keeps the token held', async ({
  page,
}) => {
  const connector = jenkins();
  await page.route('**/api/connectors/jenkins/connect', (route) => {
    const body = route.request().postDataJSON() as { url: string; username: string };
    Object.assign(connector, { status: 'ok', config: { url: body.url, username: body.username } });
    return route.fulfill({ status: 202 });
  });
  const { main, pane } = await openPane(page, connector, 'Connect');
  await urlField(pane).fill(`  ${JENKINS_URL}  `);
  await userField(pane).fill(' ops ');
  await tokenField(pane).fill(`  ${TOKEN}  `);
  const sent = page.waitForRequest((request) => request.url().endsWith('/api/connectors/jenkins/connect'));
  await connectButton(pane).click();
  expect((await sent).postDataJSON()).toEqual({ url: JENKINS_URL, username: 'ops', api_key: TOKEN });

  await expect(tokenField(pane)).toHaveValue('');
  await expect(urlField(pane)).toHaveValue(JENKINS_URL);
  await expect(userField(pane)).toHaveValue('ops');
  await expect(pane.getByRole('button', { name: 'Reconnect' })).toBeEnabled();
  const again = page.waitForRequest((request) => request.url().endsWith('/api/connectors/jenkins/connect'));
  await pane.getByRole('button', { name: 'Reconnect' }).click();
  expect((await again).postDataJSON()).toEqual({ url: JENKINS_URL, username: 'ops' });

  // The held token names its user: another username needs its own token.
  await userField(pane).fill('release');
  await expect(pane.getByRole('button', { name: 'Reconnect' })).toBeDisabled();
  await tokenField(pane).fill('jnk_new_token_456');
  await expect(pane.getByRole('button', { name: 'Reconnect' })).toBeEnabled();
  await expect(pane.getByRole('button', { name: 'Disconnect…' })).toBeVisible();
  await expect(card(main)).toContainText('Manage');
});

test('while Connect reads Jenkins the fields and Connect are disabled, and Cancel stops it', async ({ page }) => {
  const connector = jenkins({ sign_in: { code: null, url: null } });
  await page.route('**/api/connectors/jenkins/sign-in', (route) => {
    connector.sign_in = null;
    return route.fulfill({ json: { data: connector } });
  });
  const { main, pane } = await openPane(page, connector, 'Connect');
  await expect(pane.getByText('◌ signing in')).toBeVisible();
  for (const field of [urlField(pane), userField(pane), tokenField(pane)]) await expect(field).toBeDisabled();
  await expect(pane.getByRole('button', { name: 'Waiting…' })).toBeDisabled();
  await pane.getByRole('button', { name: 'Cancel' }).click();
  await expect(pane.getByRole('button', { name: 'Waiting…' })).toHaveCount(0);
  await expect(card(main)).toContainText('○ not connected');
});

test("Disconnect says to revoke the token on the Jenkins user's Security page", async ({ page }) => {
  const connector = jenkins({ status: 'ok', config: { url: JENKINS_URL, username: 'ops' } });
  await page.route('**/api/connectors/jenkins/credentials', (route) => {
    Object.assign(connector, { status: 'off', config: { url: '', username: '' } });
    return route.fulfill({ json: { data: connector } });
  });
  const { main, pane } = await openPane(page, connector, 'Manage');
  await expect(pane.getByText('● connected')).toBeVisible();
  await pane.getByRole('button', { name: 'Disconnect…' }).click();
  await expect(pane.getByText(/revoke it on your Jenkins user's Security page/)).toBeVisible();
  await pane.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(card(main)).toContainText('○ not connected');
});

test('a token Jenkins refuses reads needs auth with its reason, and Reconnect takes a new token', async ({ page }) => {
  const reason = 'default: Error POSTing to endpoint (HTTP 401): Unauthorized';
  const { main, pane } = await openPane(
    page,
    jenkins({ status: 'auth', status_detail: reason, config: { url: JENKINS_URL, username: 'ops' } }),
    'Reconnect',
  );
  await expect(pane.getByText('◐ needs auth')).toBeVisible();
  await expect(pane.getByRole('alert')).toHaveText(reason);
  await expect(card(main)).toContainText('Reconnect');
  await tokenField(pane).fill(TOKEN);
  await expect(connectButton(pane)).toBeEnabled();
});

test('a Jenkins with no plugin, and a server turned off, read failed with the reason, and Reconnect is offered', async ({
  page,
}) => {
  for (const reason of [NO_PLUGIN, 'jenkins is turned off in MCP servers']) {
    const { pane } = await openPane(
      page,
      jenkins({ status: 'fail', status_detail: reason, config: { url: JENKINS_URL, username: 'ops' } }),
      'Reconnect',
    );
    await expect(pane.getByText('✕ failed')).toBeVisible();
    await expect(pane.getByRole('alert')).toHaveText(reason);
    await expect(connectButton(pane)).toBeEnabled();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
});

test('a refused Connect shows the daemon’s message and keeps no token in the field', async ({ page }) => {
  await page.route('**/api/connectors/jenkins/connect', (route) =>
    route.fulfill(error(400, 'validation_failed', 'the Jenkins URL must start with http:// or https://')),
  );
  const { pane } = await openPane(page, jenkins(), 'Connect');
  await urlField(pane).fill('ci.example.com');
  await userField(pane).fill('ops');
  await tokenField(pane).fill(TOKEN);
  await connectButton(pane).click();
  await expect(pane.getByRole('alert')).toHaveText('the Jenkins URL must start with http:// or https://');
  await expect(tokenField(pane)).toHaveValue('');
  await expect(urlField(pane)).toHaveValue('ci.example.com');
});
