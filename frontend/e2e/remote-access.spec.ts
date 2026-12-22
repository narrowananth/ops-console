import { readFileSync } from 'node:fs';
import { readDesktopLink } from '@ops-console/shared';
import { expect, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const headers = { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' };

/** Turns Remote access off again, so the specs after this one see the console as it starts. */
test.afterEach(async () => {
  await fetch(`${daemon.url}/api/remote-access`, { method: 'PUT', headers, body: '{"mode":"off"}' });
  await fetch(`${daemon.url}/api/remote-access`, { method: 'PATCH', headers, body: '{"require_approval":false}' });
});

test('Remote access: turn on This network, pair a device by typed code, it sees the console, Revoke sends it back to Pair', async ({
  page,
  browser,
}) => {
  await page.goto(`${daemon.url}/settings?tab=remote#token=${daemon.token}`);
  await expect(page.getByText('No devices paired.')).toBeVisible();
  // The radio reads the mode back from the request it starts, a render later than check() looks: click, then wait.
  const lan = page.getByRole('radio', { name: 'This network' });
  await lan.click({ force: true });
  await expect(lan).toBeChecked();
  await expect(page.getByText('cross the network unencrypted')).toBeVisible();

  const access = (await (await fetch(`${daemon.url}/api/remote-access`, { headers })).json()) as {
    data: { addresses: string[] };
  };
  // The Remote port answers on this machine's network addresses; a runner with none has nothing to pair over.
  const address = access.data.addresses[0];
  test.skip(address === undefined, 'no network address to reach the Remote port on');

  await page.getByRole('button', { name: 'Pair a device' }).click();
  await page.getByRole('checkbox', { name: /Sessions/ }).check();
  await expect(page.getByText(/The agent can run commands on .+ for this device\./)).toBeVisible();
  await page.getByRole('button', { name: 'Make code' }).click();
  await expect(page.getByRole('img', { name: 'QR code of the pairing link' })).toBeVisible();
  const code = (await page.locator('code', { hasText: /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{2}$/ }).textContent()) ?? '';
  // The desktop app's link carries the same pairing link.
  const link = (await page.locator('code', { hasText: '/pair#code=' }).textContent()) ?? '';
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByRole('button', { name: 'Copy desktop link' }).click();
  const desktopLink = await page.evaluate(() => navigator.clipboard.readText());
  expect(desktopLink).toMatch(/^ops-console:\/\/pair\?url=/);
  expect(readDesktopLink(desktopLink)).toEqual({ kind: 'pair', url: link });

  // Another device: its own browser context, on the Remote port's address, with nothing stored.
  const other = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const remote = await other.newPage();
  await remote.goto(`${address}/`);
  await expect(remote.getByRole('form', { name: 'Pair this device' })).toBeVisible();
  await expect(remote.getByText("This connection isn't encrypted")).toBeVisible();
  await remote.getByRole('textbox', { name: 'Pairing code' }).fill('WRONG-CODE-00');
  await remote.getByRole('button', { name: 'Pair' }).click();
  await expect(remote.getByRole('alert')).toContainText('wrong, used or expired');
  await remote.getByRole('textbox', { name: 'Pairing code' }).fill(code);
  await remote.getByRole('textbox', { name: 'Device name' }).fill('E2E laptop');
  await remote.getByRole('button', { name: 'Pair' }).click();
  await expect(remote.getByRole('link', { name: /, remote$/ })).toBeVisible();

  // Back on this machine the device is listed; Revoke ends it, and its page shows Pair again.
  const row = page.getByRole('listitem').filter({ hasText: 'E2E laptop' });
  await expect(row).toContainText('Active');
  await expect(row).toContainText('read, sessions');
  await row.getByRole('button', { name: 'Revoke' }).click();
  await expect(row).toContainText('Revoked');
  await remote.reload();
  await expect(remote.getByRole('form', { name: 'Pair this device' })).toBeVisible();
  await other.close();
});

/** Makes a Pairing code on this machine through the API, for the approval spec. */
async function makeCode(): Promise<string> {
  const made = (await (
    await fetch(`${daemon.url}/api/pairing-codes`, { method: 'POST', headers, body: '{"scopes":[]}' })
  ).json()) as { data: { code: string } };
  return made.data.code;
}

test('Require approval: a new device waits showing a code, the console approves it from a card, then it is in; a denied one is back at Pair', async ({
  page,
  browser,
}) => {
  await fetch(`${daemon.url}/api/remote-access`, { method: 'PUT', headers, body: '{"mode":"lan"}' });
  const access = (await (await fetch(`${daemon.url}/api/remote-access`, { headers })).json()) as {
    data: { addresses: string[] };
  };
  const address = access.data.addresses[0];
  test.skip(address === undefined, 'no network address to reach the Remote port on');

  await page.goto(`${daemon.url}/settings?tab=remote#token=${daemon.token}`);
  await page.getByRole('switch', { name: 'Require approval for new devices' }).click();
  await expect(page.getByText(/waits up to 10 minutes until you approve it/)).toBeVisible();

  const other = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const remote = await other.newPage();
  await remote.goto(`${address}/pair`);
  await remote.getByRole('textbox', { name: 'Pairing code' }).fill(await makeCode());
  await remote.getByRole('textbox', { name: 'Device name' }).fill('Waiting laptop');
  await remote.getByRole('button', { name: 'Pair' }).click();
  const waiting = remote.getByRole('region', { name: 'Waiting for approval' });
  await expect(waiting).toBeVisible();
  const code = (await waiting.locator('code', { hasText: /^[0-9A-Z]{4}-[0-9A-Z]{4}$/ }).textContent()) ?? '';
  expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);

  // Elsewhere on this machine, a card asks; it shows the same code.
  await page.goto(`${daemon.url}/sessions`);
  const card = page.getByRole('alertdialog', { name: 'Waiting laptop wants to connect' });
  await expect(card).toContainText(code);
  await card.getByRole('button', { name: 'Approve' }).click();
  await expect(card).toHaveCount(0);
  await expect(remote.getByRole('link', { name: /, remote$/ })).toBeVisible();

  // A second device is denied from the Remote access tab: its page goes back to Pair and says why.
  const second = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const denied = await second.newPage();
  await denied.goto(`${address}/pair`);
  await denied.getByRole('textbox', { name: 'Pairing code' }).fill(await makeCode());
  await denied.getByRole('textbox', { name: 'Device name' }).fill('Unknown tablet');
  await denied.getByRole('button', { name: 'Pair' }).click();
  await expect(denied.getByRole('region', { name: 'Waiting for approval' })).toBeVisible();
  await page.goto(`${daemon.url}/settings?tab=remote`);
  const row = page.getByRole('listitem', { name: 'Unknown tablet waits for approval' });
  await row.getByRole('button', { name: 'Deny' }).click();
  await expect(row).toHaveCount(0);
  await expect(denied.getByRole('form', { name: 'Pair this device' })).toBeVisible();
  await expect(denied.getByRole('status').filter({ hasText: 'did not let this device in' })).toBeVisible();

  await fetch(`${daemon.url}/api/remote-access`, { method: 'PATCH', headers, body: '{"require_approval":false}' });
  await other.close();
  await second.close();
});
