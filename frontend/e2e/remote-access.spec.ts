import { readFileSync } from 'node:fs';
import { readDesktopLink } from '@ops-console/shared';
import { expect, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const headers = { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' };

/** Turns Remote access off again, so the specs after this one see the console as it starts. */
test.afterEach(async () => {
  await fetch(`${daemon.url}/api/remote-access`, { method: 'PUT', headers, body: '{"mode":"off"}' });
});

test('Remote access: turn on This network, pair a device by typed code, it sees the console, Revoke sends it back to Pair', async ({
  page,
  browser,
}) => {
  await page.goto(`${daemon.url}/settings?tab=remote#token=${daemon.token}`);
  await expect(page.getByText('No devices paired.')).toBeVisible();
  await page.getByRole('radio', { name: 'This network' }).check({ force: true });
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
