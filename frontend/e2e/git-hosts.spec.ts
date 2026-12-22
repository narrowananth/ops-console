import { expect, type Page, test } from '@playwright/test';
import { dropdown, pick } from './dropdown';
import { REPO } from './inbox-fixture';
import { daemon, NOW } from './pr-host-fixture';

type Account = {
  id: string;
  host: string;
  server: string;
  login: string | null;
  auth: 'token' | 'cli';
  status: 'ok' | 'signing_in' | 'failed';
  error: string | null;
  repo_count: number;
  created_at: string;
};

const account = (extra: Partial<Account>): Account => ({
  id: 'a1',
  host: 'github',
  server: 'github.com',
  login: 'octo',
  auth: 'token',
  status: 'ok',
  error: null,
  repo_count: 0,
  created_at: NOW,
  ...extra,
});

/** Settings › Git hosts with the accounts and Repos kept here; `sent` holds every write the page made. */
async function routeHosts(page: Page, start: Account[] = []) {
  const state = { accounts: [...start], repo: { ...REPO, host_server: null, host_account_id: null as string | null } };
  const sent: { method: string; path: string; body: unknown }[] = [];
  await page.route(/\/api\/repos(\/[\w-]+)?$/, (route) => {
    const request = route.request();
    if (request.method() === 'PATCH') {
      const body = request.postDataJSON() as { host_account_id: string | null };
      sent.push({ method: 'PATCH', path: '/repos/r1', body });
      state.repo = { ...state.repo, host_account_id: body.host_account_id };
      return route.fulfill({ json: { data: state.repo } });
    }
    return route.fulfill({ json: { data: [state.repo], meta: { next_cursor: null } } });
  });
  await page.route(/\/api\/git-host-accounts(\/.*)?$/, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api/, '');
    if (request.method() === 'GET')
      return route.fulfill({ json: { data: state.accounts, meta: { next_cursor: null } } });
    const body = request.postDataJSON() as Record<string, unknown> | null;
    sent.push({ method: request.method(), path, body });
    if (request.method() === 'POST' && path === '/git-host-accounts') {
      if (body?.auth === 'cli') {
        const made = account({ id: 'a2', auth: 'cli', login: null, status: 'signing_in' });
        state.accounts.push(made);
        return route.fulfill({
          status: 201,
          json: { data: { account: made, code: 'ABCD-1234', url: 'https://github.com/login/device' } },
        });
      }
      const made = account({ id: 'a1', server: String(body?.server), login: 'octo' });
      state.accounts.push(made);
      return route.fulfill({ status: 201, json: { data: { account: made, code: null, url: null } } });
    }
    if (request.method() === 'PUT') return route.fulfill({ json: { data: state.accounts[0] } });
    if (request.method() === 'DELETE') {
      state.accounts = state.accounts.filter((one) => !path.endsWith(one.id));
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ json: { data: state.accounts[0] } });
  });
  return sent;
}

const open = (page: Page) => page.goto(`${daemon.url}/settings?tab=git-hosts#token=${daemon.token}`);

test('A pasted token adds an account, and a Repo picks it over the CLI sign-in', async ({ page }) => {
  const sent = await routeHosts(page);
  await open(page);
  await expect(page.getByText("No accounts yet. Every Repo uses its host CLI's sign-in.")).toBeVisible();
  const repoAccount = dropdown(page, 'Account for checkout-api');
  await expect(repoAccount).toHaveText(/gh sign-in/);

  await page.getByRole('button', { name: 'Add account' }).click();
  const form = page.getByRole('form', { name: 'Add a Git host account' });
  await expect(form.getByLabel('Server')).toHaveValue('github.com');
  await form.getByLabel('Personal access token').fill('ghp_example_token_value');
  await form.getByRole('button', { name: 'Add' }).click();

  const row = page.getByRole('listitem', { name: 'GitHub github.com account' });
  await expect(row).toContainText('octo');
  await expect(row).toContainText('Ready');
  await expect(page.getByText('ghp_example_token_value')).toHaveCount(0);

  await pick(repoAccount, /^octo/);
  await expect(repoAccount).toHaveText(/octo/);
  expect(sent).toEqual([
    {
      method: 'POST',
      path: '/git-host-accounts',
      body: { host: 'github', server: 'github.com', auth: 'token', token: 'ghp_example_token_value' },
    },
    { method: 'PATCH', path: '/repos/r1', body: { host_account_id: 'a1' } },
  ]);
});

test('A CLI sign-in shows the page and code to finish in the browser; Forgejo takes a token only', async ({ page }) => {
  const sent = await routeHosts(page);
  await open(page);
  await page.getByRole('button', { name: 'Add account' }).click();
  const form = page.getByRole('form', { name: 'Add a Git host account' });

  await pick(dropdown(form, 'Host'), 'Forgejo');
  await expect(form.getByLabel('Server')).toHaveValue('codeberg.org');
  await expect(form.getByRole('radio', { name: 'CLI sign-in' })).toBeDisabled();

  await pick(dropdown(form, 'Host'), 'GitHub');
  await form.getByText('gh sign-in').click();
  await expect(form.getByLabel('Personal access token')).toHaveCount(0);
  await form.getByRole('button', { name: 'Add' }).click();

  const status = page.getByRole('status');
  await expect(status).toContainText('https://github.com/login/device');
  await expect(status).toContainText('ABCD-1234');
  await status.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('listitem', { name: 'GitHub github.com account' })).toContainText('Signing in…');
  expect(sent).toEqual([
    { method: 'POST', path: '/git-host-accounts', body: { host: 'github', server: 'github.com', auth: 'cli' } },
  ]);
});

test('An account is checked, gets a new token, and is removed after asking', async ({ page }) => {
  const sent = await routeHosts(page, [account({ repo_count: 1 })]);
  await open(page);
  const row = page.getByRole('listitem', { name: 'GitHub github.com account' });
  await expect(row).toContainText('used by 1 Repo');

  await row.getByRole('button', { name: 'Check' }).click();
  await row.getByRole('button', { name: 'Replace token' }).click();
  await row.getByLabel('New token for GitHub github.com').fill('ghp_another_token');
  await row.getByRole('button', { name: 'Save token' }).click();
  await expect(row.getByLabel('New token for GitHub github.com')).toHaveCount(0);

  await row.getByRole('button', { name: 'Remove' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Remove GitHub github.com?' });
  await expect(dialog).toContainText("The Repos that use it go back to the host CLI's sign-in.");
  await dialog.getByRole('button', { name: 'Remove' }).click();
  await expect(row).toHaveCount(0);
  expect(sent.map((one) => `${one.method} ${one.path}`)).toEqual([
    'POST /git-host-accounts/a1/check',
    'PUT /git-host-accounts/a1/token',
    'DELETE /git-host-accounts/a1',
  ]);
  expect(sent[1]?.body).toEqual({ token: 'ghp_another_token' });
});
