import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

test('Secrets shows whether 1Password can be read on this machine', async ({ page }) => {
  await page.goto(`${daemon.url}/settings?tab=secrets#token=${daemon.token}`);
  const status = page.getByTestId('onepassword-status');
  // The test machine may or may not have op; either way the pane says which. Finding it reads the login shell's PATH,
  // which can take seconds on a first read.
  await expect(status.getByText(/^(Not installed|Not signed in|Signed in as .+)$/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('heading', { name: 'Where references are used' })).toBeVisible();
});

test('Secrets saves the 1Password account, checks a reference and lists where references are used', async ({
  page,
}) => {
  let account = '';
  await page.route('**/api/secrets**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET' && path === '/api/secrets') {
      return route.fulfill({
        json: {
          data: {
            providers: [
              {
                id: 'onepassword',
                label: '1Password',
                prefix: 'op://',
                version: '2.30.0',
                signed_in_as: 'ops@example.com on team.example.com',
                account,
                problem: null,
              },
            ],
            uses: [{ key: 'mcp:postgres', references: ['op://Dev/db/password'] }],
          },
        },
      });
    }
    if (request.method() === 'PUT' && path === '/api/secrets/onepassword-account') {
      account = (request.postDataJSON() as { account: string }).account;
      return route.fulfill({ json: { data: { account } } });
    }
    if (request.method() === 'POST' && path === '/api/secrets/checks') {
      const { reference } = request.postDataJSON() as { reference: string };
      return route.fulfill({
        json: {
          data:
            reference === 'op://Dev/db/password'
              ? { ok: true, message: 'It resolved to a secret of 13 characters.' }
              : { ok: false, message: `1Password could not read ${reference}: isn't an item in any vault` },
        },
      });
    }
    return route.continue();
  });
  await page.goto(`${daemon.url}/settings?tab=secrets#token=${daemon.token}`);
  await expect(page.getByText('Signed in as ops@example.com on team.example.com')).toBeVisible();

  const provider = page.getByRole('region', { name: '1Password' });
  await provider.getByLabel('Account').fill('team.example.com');
  await provider.getByRole('button', { name: 'Save' }).click();
  await expect(provider.getByRole('button', { name: 'Save' })).toBeDisabled();
  expect(account).toBe('team.example.com');

  const check = page.getByRole('region', { name: 'Check a reference' });
  const reference = check.getByLabel('Reference');
  await reference.fill('not a reference');
  await expect(check.getByRole('button', { name: 'Check' })).toBeDisabled();
  await expect(check.getByText(/A reference reads op:\/\/vault\/item\/field/)).toBeVisible();
  await reference.fill('op://Dev/db/password');
  await check.getByRole('button', { name: 'Check' }).click();
  await expect(check.getByRole('status')).toHaveText('Resolved. It resolved to a secret of 13 characters.');
  await reference.fill('op://Dev/gone/password');
  await reference.press('Enter');
  await expect(check.getByRole('status')).toContainText('Did not resolve.');

  const uses = page.getByRole('region', { name: 'Where references are used' });
  await expect(uses.getByText('MCP server postgres')).toBeVisible();
  await expect(uses.getByText('op://Dev/db/password')).toBeVisible();
});
