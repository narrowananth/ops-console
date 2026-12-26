import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { pick } from './dropdown';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-12-20T09:00:00.000Z';

test.use({ storageState: { cookies: [], origins: [] } });

const repo = (id: string, name: string) => ({
  id,
  name,
  path: `/work/${name}`,
  host: 'github',
  remote_slug: `example/${name}`,
  origin_slug: null,
  default_branch: 'main',
  created_at: NOW,
  branch: 'main',
  dirty: false,
  missing: false,
  session_count: 0,
});

type Override = { repo_id: string; setting_id: string; value: unknown; updated_at: string };

/** Two Repos whose overrides live in the test: PUT and DELETE change what the page reads next. */
async function fakeOverrides(page: Page, start: Override[] = []) {
  const state = { overrides: [...start], calls: [] as string[] };
  await page.route('**/api/repos', (route) =>
    route.fulfill({
      json: { data: [repo('r1', 'orders-api'), repo('r2', 'billing')], meta: { next_cursor: null } },
    }),
  );
  await page.route('**/api/settings/repo-overrides', (route) =>
    route.fulfill({ json: { data: state.overrides, meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/settings\/repo-overrides\/[^/]+$/, (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-1) ?? '');
    state.calls.push(`DELETE all ${id}`);
    state.overrides = state.overrides.filter((one) => one.setting_id !== id);
    return route.fulfill({ status: 204 });
  });
  await page.route(/\/api\/repos\/[^/]+\/settings(\/[^/]+)?$/, (route) => {
    const parts = new URL(route.request().url()).pathname.split('/');
    const repoId = parts[3] ?? '';
    const id = parts[5] ? decodeURIComponent(parts[5]) : null;
    const method = route.request().method();
    state.calls.push(`${method} ${repoId} ${id ?? '*'}`);
    if (method === 'PUT' && id) {
      const one = { repo_id: repoId, setting_id: id, value: route.request().postDataJSON().value, updated_at: NOW };
      state.overrides = [...state.overrides.filter((o) => !(o.repo_id === repoId && o.setting_id === id)), one];
      return route.fulfill({ json: { data: one } });
    }
    state.overrides = state.overrides.filter((o) => !(o.repo_id === repoId && (id === null || o.setting_id === id)));
    return route.fulfill({ status: 204 });
  });
  return state;
}

const MERGE = 'session_lifecycle.auto_settle_on_merge';

test('picking a Repo shows its own values, marked Overridden or Inherited, each with Reset', async ({ page }) => {
  const state = await fakeOverrides(page);
  await page.goto(`${daemon.url}/settings?tab=sessions#token=${daemon.token}`);
  await expect(page.getByRole('region', { name: 'Usage limits' })).toBeVisible();
  await pick(page.getByRole('button', { name: 'Settings for' }), /^orders-api/);
  await expect(page).toHaveURL(/repo=r1/);
  await expect(page.getByRole('note', { name: 'Repo settings' })).toContainText("These are orders-api's settings.");
  // Only what a Repo can set shows for it.
  await expect(page.getByRole('region', { name: 'Usage limits' })).toHaveCount(0);
  const merge = page.locator('#setting-settle-on-merge');
  await expect(merge.getByText('Inherited')).toBeVisible();
  // The mark says where the value comes from, nearest first.
  await expect(merge.getByText('Inherited')).toHaveAttribute(
    'title',
    /orders-api: Inherits · Console: (Inherits|On|Off) · Default: (On|Off)$/,
  );

  const toggle = page.getByRole('switch', { name: 'Settle when the pull request merges' });
  const was = await toggle.isChecked();
  await toggle.click();
  await expect
    .poll(() => state.overrides)
    .toEqual([{ repo_id: 'r1', setting_id: MERGE, value: !was, updated_at: NOW }]);
  await expect(merge.getByText('Overridden')).toBeVisible();
  await expect(merge.getByText('Overridden')).toHaveAttribute(
    'title',
    new RegExp(`orders-api: ${was ? 'Off' : 'On'} · `),
  );
  await expect(toggle).toBeChecked({ checked: !was });

  await page.getByRole('button', { name: 'Reset Settle when the pull request merges for orders-api' }).click();
  await expect.poll(() => state.calls).toContain(`DELETE r1 ${MERGE}`);
  await expect(merge.getByText('Inherited')).toBeVisible();
  await expect(toggle).toBeChecked({ checked: was });

  // The pick holds from tab to tab, and Reset all for the Repo clears what it set.
  await page.getByRole('switch', { name: 'Keep Sessions with a pull request' }).click();
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'General' }).click();
  await expect(page).toHaveURL(/repo=r1/);
  await expect(page.locator('#setting-continue-after-restart').getByText('Inherited')).toBeVisible();
  await page.getByRole('button', { name: 'Reset all for orders-api' }).click();
  await expect.poll(() => state.calls).toContain('DELETE r1 *');

  await pick(page.getByRole('button', { name: 'Settings for' }), /^Every Repo/);
  await expect(page.getByRole('note', { name: 'Repo settings' })).toHaveCount(0);
  await expect(page.locator('#language')).toBeVisible();
});

test('on Every Repo, a row some Repos set says how many, and can make them inherit it again', async ({ page }) => {
  const state = await fakeOverrides(page, [
    { repo_id: 'r1', setting_id: MERGE, value: false, updated_at: NOW },
    { repo_id: 'r2', setting_id: MERGE, value: false, updated_at: NOW },
  ]);
  await page.goto(`${daemon.url}/settings?tab=sessions#token=${daemon.token}`);
  const differ = page.locator('#setting-settle-on-merge').getByRole('button', { name: '2 Repos set their own' });
  await expect(differ).toHaveAttribute('title', /billing, orders-api/);
  await differ.click();
  const dialog = page.getByRole('alertdialog', { name: 'Reset Settle when the pull request merges in every Repo?' });
  await dialog.getByRole('button', { name: 'Reset Repos' }).click();
  await expect.poll(() => state.calls).toEqual([`DELETE all ${MERGE}`]);
  await expect(differ).toHaveCount(0);

  // The picker says which Repos set anything.
  await page.getByRole('button', { name: 'Settings for' }).click();
  await expect(page.getByRole('option', { name: /^orders-api/ })).toContainText('Inherits every setting');
});

test("a setting the policy locks takes no change on a Repo's row, and its earlier value can be reset", async ({
  page,
}) => {
  await page.route(/\/api\/policy$/, async (route) => {
    const { data } = await (await route.fetch()).json();
    const locked = { managed: true, organization: 'Example Corp', locked_settings: [MERGE, 'session_defaults.effort'] };
    await route.fulfill({ json: { data: { ...data, ...locked } } });
  });
  const headers = { Authorization: `Bearer ${daemon.token}` };
  const settings = (await (await page.request.get(`${daemon.url}/api/settings`, { headers })).json()).data;
  const managed: boolean = settings.session_lifecycle.auto_settle_on_merge;
  const state = await fakeOverrides(page, [{ repo_id: 'r1', setting_id: MERGE, value: !managed, updated_at: NOW }]);
  await page.goto(`${daemon.url}/settings?tab=sessions&repo=r1#token=${daemon.token}`);

  const merge = page.locator('#setting-settle-on-merge');
  await expect(merge.getByText('Managed by Example Corp')).toBeVisible();
  const toggle = merge.getByRole('switch', { name: 'Settle when the pull request merges' });
  await expect(toggle).toBeDisabled();
  await expect(toggle).toBeChecked({ checked: managed });
  await expect(page.getByRole('switch', { name: 'Keep Sessions with a pull request' })).toBeEnabled();
  await merge.getByRole('button', { name: 'Reset Settle when the pull request merges for orders-api' }).click();
  await expect.poll(() => state.calls).toEqual([`DELETE r1 ${MERGE}`]);

  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Accounts' }).click();
  await expect(page.locator('#setting-default-effort').getByText('Managed by Example Corp')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Default effort' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Default model' })).toBeEnabled();
});
