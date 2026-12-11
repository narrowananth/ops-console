import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const HOSTED = [
  {
    id: 'vercel',
    name: 'Vercel',
    signIn: 'https://vercel.com/oauth/authorize',
    note: "Sessions can read your teams, projects, deployments and their logs, and search Vercel's docs.",
    stays: /Your Vercel projects and deployments stay as they are/,
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare',
    signIn: 'https://dash.cloudflare.com/oauth2/auth',
    note: "Sessions can search Cloudflare's API and call it with the permissions you grant at sign-in. Some features need a paid Workers plan.",
    stays: /Your Cloudflare account and its settings stay as they are/,
  },
  {
    id: 'stripe',
    name: 'Stripe',
    signIn: 'https://marketplace.stripe.com/oauth/v2/authorize',
    note: "Sessions can read your Stripe account and change it through Stripe's API. Stripe asks you to confirm refunds and money moves in its Dashboard. The sign-in lasts 14 days; Reconnect after that.",
    stays: /revoke the session under OAuth sessions in your Stripe user settings/,
  },
];

const row = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  via: `${name} MCP`,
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

async function openPane(page: Page, connector: ReturnType<typeof row>, action: string) {
  await page.route('**/api/connectors', (route) =>
    route.fulfill({ json: { data: [connector], meta: { next_cursor: null } } }),
  );
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Integrations' }).click();
  const main = page.getByRole('main');
  await main.getByRole('listitem', { name: connector.name }).getByRole('button', { name: action, exact: true }).click();
  return { main, pane: main.getByRole('complementary', { name: 'Integration' }) };
}

const connectButton = (pane: Locator) => pane.getByRole('button', { name: /^(Connect|Reconnect)$/ });

for (const { id, name, signIn, note, stays } of HOSTED) {
  test(`${name} is listed under Run & ship, not connected, with one sign-in step and nothing to fill in`, async ({
    page,
  }) => {
    const { main, pane } = await openPane(page, row(id, name), 'Connect');
    await expect(main.getByText('Hosting, deploys, payments and storefronts')).toBeVisible();
    await expect(pane.getByText(`Connect ${name} to Ops Console`)).toBeVisible();
    await expect(pane.getByText(`Reached through ${name} MCP.`)).toBeVisible();
    await expect(main.getByRole('listitem', { name })).toContainText('○ not connected');
    await expect(pane.getByRole('textbox')).toHaveCount(0);
    await expect(pane.getByRole('region', { name: 'Sign in' })).toContainText(`Sign in to ${name}`);
    await expect(pane.getByText(note)).toBeVisible();
    await expect(connectButton(pane)).toBeEnabled();
  });

  test(`${name}: Connect sends no body, the pane waits with the link, and Cancel stops it`, async ({ page }) => {
    const connector = row(id, name);
    await page.route(`**/api/connectors/${id}/connect`, (route) => {
      connector.sign_in = { code: null, url: signIn };
      return route.fulfill({ status: 202 });
    });
    await page.route(`**/api/connectors/${id}/sign-in`, (route) => {
      connector.sign_in = null;
      return route.fulfill({ json: { data: connector } });
    });
    const { main, pane } = await openPane(page, connector, 'Connect');
    const sent = page.waitForRequest((request) => request.url().endsWith(`/api/connectors/${id}/connect`));
    await connectButton(pane).click();
    expect((await sent).postDataJSON()).toEqual({});

    await expect(pane.getByText('◌ signing in')).toBeVisible();
    await expect(pane.getByRole('link', { name: new RegExp(`Open ${name}`) })).toHaveAttribute('href', signIn);
    await pane.getByRole('button', { name: 'Cancel' }).click();
    await expect(main.getByRole('listitem', { name })).toContainText('○ not connected');
  });

  test(`${name}: connected shows the status, and Disconnect says what stays`, async ({ page }) => {
    const connector = row(id, name, { status: 'ok' });
    await page.route(`**/api/connectors/${id}/credentials`, (route) => {
      Object.assign(connector, { status: 'off' });
      return route.fulfill({ json: { data: connector } });
    });
    const { main, pane } = await openPane(page, connector, 'Manage');
    await expect(pane.getByText('● connected')).toBeVisible();
    await expect(pane.getByText(note)).toBeVisible();
    await pane.getByRole('button', { name: 'Disconnect…' }).click();
    await expect(pane.getByText(stays)).toBeVisible();
    await pane.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await expect(main.getByRole('listitem', { name })).toContainText('○ not connected');
  });
}

test('an ended Stripe sign-in reads needs auth with the reason, and Reconnect is offered', async ({ page }) => {
  const reason = 'stripe needs a new sign-in';
  const { pane } = await openPane(page, row('stripe', 'Stripe', { status: 'auth', status_detail: reason }), 'Sign in');
  await expect(pane.getByText('◐ needs auth')).toBeVisible();
  await expect(pane.getByRole('alert')).toHaveText(reason);
  await expect(connectButton(pane)).toBeEnabled();
});

test('a Cloudflare server turned off in MCP servers reads failed with the reason', async ({ page }) => {
  const reason = 'cloudflare is turned off in MCP servers';
  const { pane } = await openPane(
    page,
    row('cloudflare', 'Cloudflare', { status: 'fail', status_detail: reason }),
    'Reconnect',
  );
  await expect(pane.getByText('✕ failed')).toBeVisible();
  await expect(pane.getByRole('alert')).toHaveText(reason);
  await expect(connectButton(pane)).toBeEnabled();
});
