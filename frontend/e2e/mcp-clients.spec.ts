import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const auth = { authorization: `Bearer ${daemon.token}` };

/** Where the fake client waits for the browser; nothing listens there, so the page routes it. */
const CALLBACK = 'http://127.0.0.1:53682/callback';

const tab = (page: Page) => page.getByRole('region', { name: 'MCP clients' });

/** Revokes every client the specs made, so each starts with none. */
async function revokeAll() {
  const listed = (await (await fetch(`${daemon.url}/api/mcp-clients`, { headers: auth })).json()) as {
    data: { id: string }[];
  };
  for (const one of listed.data) {
    await fetch(`${daemon.url}/api/mcp-clients/${one.id}`, { method: 'DELETE', headers: auth });
  }
}

test.beforeEach(revokeAll);
test.afterAll(revokeAll);

/** The first half of a client's OAuth sign-in: register, then the authorization endpoint's redirect to the page. */
async function startSignIn(name: string): Promise<{ location: string; clientId: string; verifier: string }> {
  const registered = (await (
    await fetch(`${daemon.url}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: name, redirect_uris: [CALLBACK] }),
    })
  ).json()) as { client_id: string };
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: registered.client_id,
    redirect_uri: CALLBACK,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    state: 'e2e-state',
  });
  const authorized = await fetch(`${daemon.url}/oauth/authorize?${query}`, { redirect: 'manual' });
  expect(authorized.status).toBe(302);
  return { location: authorized.headers.get('location') ?? '', clientId: registered.client_id, verifier };
}

test('Settings › MCP clients shows the MCP URL, makes a Client token once, and revokes it', async ({ page }) => {
  await page.goto(`${daemon.url}/settings?tab=mcp#token=${daemon.token}`);
  const pane = tab(page);
  await expect(pane.getByText('No MCP client has signed in.')).toBeVisible();
  await expect(pane.locator('[data-mcp-url]')).toHaveText(`${daemon.url}/mcp`);
  await expect(pane).toContainText('?tools=deferred');

  await pane.getByRole('button', { name: 'New Client token' }).click();
  await pane.getByLabel('Name').fill('CI script');
  await pane.getByRole('button', { name: 'Make token' }).click();
  const shown = pane.locator('[data-client-token]');
  await expect(shown).toContainText(/ocm_[A-Za-z0-9_-]{20,}/);
  await expect(shown).toContainText('cannot show it again');
  await shown.getByRole('button', { name: 'Done' }).click();
  await expect(shown).toHaveCount(0);

  const row = pane.getByRole('listitem').filter({ hasText: 'CI script' });
  await expect(row).toContainText('Client token');
  await expect(row).toContainText('never used');
  await row.getByRole('button', { name: 'Revoke CI script' }).click();
  await expect(pane.getByText('No MCP client has signed in.')).toBeVisible();
});

test('the approval page allows a client and sends the browser back with a code; the client is listed', async ({
  page,
}) => {
  const { location, clientId, verifier } = await startSignIn('Claude Desktop');
  expect(location).toMatch(/^\/mcp-authorize\//);
  let back: URL | null = null;
  await page.route(`${CALLBACK}**`, (route) => {
    back = new URL(route.request().url());
    return route.fulfill({ body: 'signed in' });
  });
  await page.goto(`${daemon.url}${location}#token=${daemon.token}`);
  const card = page.locator('[data-mcp-authorize]');
  await expect(card.getByRole('heading', { name: 'Allow Claude Desktop to use Ops Console?' })).toBeVisible();
  await expect(card.locator('[data-redirect]')).toHaveText(CALLBACK);
  await card.getByRole('button', { name: 'Allow' }).click();
  await expect(page).toHaveURL(/127\.0\.0\.1:53682\/callback\?/);
  expect(back).not.toBeNull();
  const answered = back as unknown as URL;
  expect(answered.searchParams.get('code')).toMatch(/.{20,}/);
  expect(answered.searchParams.get('state')).toBe('e2e-state');

  // An answered request is gone.
  await page.goto(`${daemon.url}${location}`);
  await expect(page.getByRole('heading', { name: 'This sign-in timed out' })).toBeVisible();

  // The client swaps the code for tokens, and Settings lists it.
  const tokens = await fetch(`${daemon.url}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: answered.searchParams.get('code') ?? '',
      client_id: clientId,
      redirect_uri: CALLBACK,
      code_verifier: verifier,
    }),
  });
  expect(tokens.status).toBe(200);
  await page.goto(`${daemon.url}/settings?tab=mcp`);
  const row = tab(page).getByRole('listitem').filter({ hasText: 'Claude Desktop' });
  await expect(row).toContainText('sends back to 127.0.0.1:53682');
});

test('Deny sends the browser back with access_denied', async ({ page }) => {
  const { location } = await startSignIn('Cursor');
  await page.route(`${CALLBACK}**`, (route) => route.fulfill({ body: 'denied' }));
  await page.goto(`${daemon.url}${location}#token=${daemon.token}`);
  await page.locator('[data-mcp-authorize]').getByRole('button', { name: 'Deny' }).click();
  await expect(page).toHaveURL(/error=access_denied/);
  await expect(page).toHaveURL(/state=e2e-state/);
});

test('a request that is gone says so', async ({ page }) => {
  await page.goto(`${daemon.url}/mcp-authorize/not-a-request#token=${daemon.token}`);
  await expect(page.getByRole('heading', { name: 'This sign-in timed out' })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('Sign in again from the client');
});

test('with the policy off, the tab shows Managed by and offers no Client token', async ({ page }) => {
  const message = "Example Corp's policy does not allow outside MCP clients.";
  await page.route(/\/api\/mcp-clients$/, (route) =>
    route.fulfill({ json: { data: [], meta: { url: `${daemon.url}/mcp`, allowed: false, message } } }),
  );
  await page.route(/\/api\/policy$/, async (route) => {
    const real = (await (await route.fetch()).json()) as { data: Record<string, unknown> };
    await route.fulfill({
      json: {
        data: {
          ...real.data,
          managed: true,
          organization: 'Example Corp',
          limits: { ...(real.data.limits as object), mcp_clients: false },
        },
      },
    });
  });
  await page.goto(`${daemon.url}/settings?tab=mcp#token=${daemon.token}`);
  const pane = tab(page);
  await expect(pane.locator('[data-mcp-denied]')).toContainText('Managed by Example Corp');
  await expect(pane.locator('[data-mcp-denied]')).toContainText(message);
  await expect(pane.getByRole('button', { name: 'New Client token' })).toHaveCount(0);
  await expect(pane.locator('[data-mcp-url]')).toHaveCount(0);
});
