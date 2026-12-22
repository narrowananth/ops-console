import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const headers = { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' };

/** Leaves Remote access off and no Script token or Sign-in active, so later specs see the console as it starts. */
test.afterEach(async () => {
  await fetch(`${daemon.url}/api/remote-access`, { method: 'PUT', headers, body: '{"mode":"off"}' });
  await fetch(`${daemon.url}/api/sign-outs`, { method: 'POST', headers });
  const tokens = (await (await fetch(`${daemon.url}/api/script-tokens`, { headers })).json()) as {
    data: { id: string; state: string }[];
  };
  for (const token of tokens.data.filter((one) => one.state === 'active')) {
    await fetch(`${daemon.url}/api/script-tokens/${token.id}`, { method: 'DELETE', headers });
  }
});

const openRemoteAccess = (page: Page) => page.goto(`${daemon.url}/settings?tab=remote#token=${daemon.token}`);

test('a Script token is made with a Scope bundle, shown once, holds only its Scopes, and Revoke ends it', async ({
  page,
}) => {
  await openRemoteAccess(page);
  const section = page.getByRole('region', { name: 'Script tokens' });
  await expect(section.getByText('No Script tokens.')).toBeVisible();
  await section.getByRole('button', { name: 'New token' }).click();
  await section.getByRole('textbox', { name: 'Name' }).fill('nightly report');
  // Standard fills Sessions, Terminal and Browser; a box changed by hand makes the bundle Custom.
  await section.getByText('Standard', { exact: true }).click();
  await expect(section.getByRole('checkbox', { name: /^Sessions/ })).toBeChecked();
  await expect(section.getByRole('checkbox', { name: /^Browser/ })).toBeChecked();
  await expect(section.getByRole('checkbox', { name: /^Settings/ })).not.toBeChecked();
  await section.getByRole('checkbox', { name: /^Browser/ }).uncheck();
  await expect(section.getByRole('radio', { name: 'Custom' })).toBeChecked();
  await section.getByRole('textbox', { name: /Lifetime in days/ }).fill('400');
  await expect(section.getByRole('button', { name: 'Issue token' })).toBeDisabled();
  await section.getByRole('textbox', { name: /Lifetime in days/ }).fill('7');
  await section.getByRole('button', { name: 'Issue token' }).click();

  const token = (await section.getByTestId('script-token').textContent()) ?? '';
  expect(token.length).toBeGreaterThan(20);
  const bearer = { authorization: `Bearer ${token}` };
  // It reads, and is refused what only someone at the machine does.
  expect((await fetch(`${daemon.url}/api/remote-access`, { headers: bearer })).status).toBe(200);
  expect((await fetch(`${daemon.url}/api/script-tokens`, { headers: bearer })).status).toBe(403);

  await section.getByRole('button', { name: 'Done' }).click();
  await expect(section.getByTestId('script-token')).toHaveCount(0);
  const row = section.getByRole('listitem').filter({ hasText: 'nightly report' });
  await expect(row).toContainText('Active');
  await expect(row).toContainText('read, sessions, terminal');
  await row.getByRole('button', { name: 'Revoke' }).click();
  await expect(row).toContainText('Revoked');
  expect((await fetch(`${daemon.url}/api/remote-access`, { headers: bearer })).status).toBe(401);
});

test('ops-console open signs a browser in with a one-use code; it is listed as This browser, and Sign out ends it', async ({
  page,
  browser,
}) => {
  const made = (await (await fetch(`${daemon.url}/api/sign-in-codes`, { method: 'POST', headers })).json()) as {
    data: { code: string };
  };
  // A browser with nothing stored, as the one `ops-console open` launches.
  const other = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const signedIn = await other.newPage();
  await signedIn.goto(`${daemon.url}/settings?tab=remote#signin=${made.data.code}`);
  // The code leaves the address bar, and the tab is in.
  await expect(signedIn).not.toHaveURL(/signin=/);
  const own = signedIn.getByRole('region', { name: 'Browsers on this machine' });
  await expect(own.getByText('This browser')).toBeVisible();
  // The Device key holds it: the token alone, copied out of the page, gets 401.
  const copied = await signedIn.evaluate(() => localStorage.getItem('ops-console.sign-in-token'));
  expect(
    (await fetch(`${daemon.url}/api/remote-access`, { headers: { authorization: `Bearer ${copied}` } })).status,
  ).toBe(401);
  await expect(own).toContainText('held by its Device key');

  // The code worked once.
  const again = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const reused = await again.newPage();
  await reused.goto(`${daemon.url}/#signin=${made.data.code}`);
  await expect(reused.getByText('ops-console open', { exact: true })).toBeVisible();
  await again.close();

  // From the session token's tab the Sign-in is listed, not as this browser, and Sign out ends it.
  await openRemoteAccess(page);
  const list = page.getByRole('region', { name: 'Browsers on this machine' });
  const row = list.getByRole('listitem');
  await expect(row).toHaveCount(1);
  await expect(row).not.toContainText('This browser');
  await row.getByRole('button', { name: 'Sign out' }).click();
  await expect(list.getByText('No browser signed in with ops-console open.')).toBeVisible();
  await signedIn.reload();
  await expect(signedIn.getByText('ops-console open', { exact: true })).toBeVisible();
  await other.close();
});

test('an unused Pairing code is listed with Cancel, and Sign out all other devices asks first, then ends every Sign-in', async ({
  page,
  browser,
}) => {
  await openRemoteAccess(page);
  const lan = page.getByRole('radio', { name: 'This network' });
  await lan.click({ force: true });
  await expect(lan).toBeChecked();
  const access = (await (await fetch(`${daemon.url}/api/remote-access`, { headers })).json()) as {
    data: { addresses: string[] };
  };
  test.skip(access.data.addresses[0] === undefined, 'no network address to pair over');

  await page.getByRole('button', { name: 'Pair a device' }).click();
  await page.getByText('Read only', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pairing address' })).toContainText(access.data.addresses[0] ?? '');
  await page.getByRole('textbox', { name: /^Name/ }).fill('Spare phone');
  await page.getByRole('button', { name: 'Make code' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  const unused = page.getByRole('region', { name: 'Unused codes' });
  const code = unused.getByRole('listitem').filter({ hasText: 'Spare phone' });
  await expect(code).toContainText(access.data.addresses[0] ?? '');
  await expect(code).toContainText(/\d+:\d{2} left/);
  // A reload reads it back from its row.
  await page.reload();
  await expect(code).toBeVisible();
  await code.getByRole('button', { name: 'Cancel' }).click();
  await expect(unused).toHaveCount(0);

  // A Sign-in to end.
  const made = (await (await fetch(`${daemon.url}/api/sign-in-codes`, { method: 'POST', headers })).json()) as {
    data: { code: string };
  };
  const other = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const signedIn = await other.newPage();
  await signedIn.goto(`${daemon.url}/settings?tab=remote#signin=${made.data.code}`);
  await expect(signedIn.getByText('This browser')).toBeVisible();

  await page.getByRole('button', { name: 'Sign out all other devices' }).click();
  const ask = page.getByRole('alertdialog', { name: 'Sign out all other devices?' });
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toHaveCount(0);
  await page.getByRole('button', { name: 'Sign out all other devices' }).click();
  await ask.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Signed out' })).toContainText('1 other browser');
  await signedIn.reload();
  await expect(signedIn.getByText('ops-console open', { exact: true })).toBeVisible();
  await other.close();
});
