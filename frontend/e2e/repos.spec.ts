import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-01T09:00:00.000Z';

const repo = (name: string, extra: Record<string, unknown> = {}) => ({
  id: `id-${name}`,
  name,
  path: `/Users/operator/code/${name}`,
  host: 'github',
  remote_slug: `acme/${name}`,
  origin_slug: null,
  default_branch: 'main',
  created_at: NOW,
  branch: 'main',
  dirty: false,
  missing: false,
  session_count: 0,
  ...extra,
});

// The folder dialog, the import and the clone are fakes here, so the page answers with fixtures.

test('Local folder imports every folder picked in the dialog, and names the one the console refused', async ({
  page,
}) => {
  const imported: string[] = [];
  await page.route('**/api/repos/pick-folder', (route) =>
    route.fulfill({
      json: {
        data: {
          paths: ['/Users/operator/code/orders-api', '/Users/operator/code/notes', '/Users/operator/code/billing-api'],
        },
      },
    }),
  );
  await page.route('**/api/repos', (route) => {
    if (route.request().method() !== 'POST')
      return route.fulfill({ json: { data: imported.map((name) => repo(name)) } });
    const { path } = route.request().postDataJSON() as { path: string };
    const name = path.split('/').at(-1) ?? '';
    if (name === 'notes') {
      return route.fulfill({
        status: 422,
        json: { error: { code: 'validation_failed', message: 'not a git repository' } },
      });
    }
    imported.push(name);
    return route.fulfill({ status: 201, json: { data: repo(name) } });
  });
  await page.goto(`${daemon.url}/repos#token=${daemon.token}`);

  await page.getByRole('button', { name: 'Choose folder…' }).click();
  await expect(page.getByRole('status')).toHaveText('Imported orders-api · branch main, billing-api · branch main');
  await expect(page.getByRole('alert')).toHaveText('/Users/operator/code/notes: not a git repository');
  expect(imported).toEqual(['orders-api', 'billing-api']);
});

test('A Repo the host moved shows what the host calls it and what the folder origin still says', async ({ page }) => {
  await page.route('**/api/repos', (route) =>
    route.fulfill({
      json: {
        data: [
          { ...repo('orders-api'), remote_slug: 'newco/orders-api', origin_slug: 'acme/orders-api' },
          repo('notes'),
        ],
        meta: { next_cursor: null },
      },
    }),
  );
  await page.goto(`${daemon.url}/repos#token=${daemon.token}`);

  await expect(page.getByRole('listitem', { name: 'orders-api' })).toContainText(
    "The Git host now calls this newco/orders-api. The folder's origin still says acme/orders-api.",
  );
  await expect(page.getByRole('listitem', { name: 'notes' })).not.toContainText('origin still says');
});

/** The Repos page with its daemon calls faked: the saved clone folder, the dialog, the list and the clone. */
async function openRepos(
  page: Page,
  options: {
    folder?: string | null;
    repos?: unknown[];
    picked?: string[];
    clone?: (route: import('@playwright/test').Route) => unknown;
  } = {},
) {
  const state = {
    folder: options.folder === undefined ? null : options.folder,
    patches: [] as unknown[],
    picks: [] as unknown[],
    clones: [] as unknown[],
    cancels: [] as string[],
  };
  await page.route('**/api/settings', (route) => {
    if (route.request().method() === 'PATCH') {
      const patch = route.request().postDataJSON() as { repos: { clone_folder: string } };
      state.patches.push(patch);
      state.folder = patch.repos.clone_folder;
    }
    return route.fulfill({
      json: {
        data: {
          session_defaults: { model: 'claude-sonnet-5-5', effort: 'high', access_mode: 'supervised' },
          agent_accounts: { active_account_id: null, auto_switch: true, threshold: 95, smart_usage: true },
          repos: { clone_folder: state.folder },
        },
      },
    });
  });
  await page.route('**/api/repos/pick-folder', (route) => {
    state.picks.push(route.request().postDataJSON());
    return route.fulfill({ json: { data: { paths: options.picked ?? [] } } });
  });
  await page.route('**/api/repos/clones/*', (route) => {
    state.cancels.push(new URL(route.request().url()).pathname.split('/').pop() ?? '');
    return route.fulfill({ status: 204 });
  });
  await page.route('**/api/repos/clone', (route) => {
    // Each clone carries a fresh id the page follows progress by; the tests check the rest of the body.
    const { clone_id, ...body } = route.request().postDataJSON() as { clone_id: string };
    expect(clone_id).toMatch(/\S/);
    state.clones.push(body);
    return options.clone
      ? options.clone(route)
      : route.fulfill({
          status: 201,
          json: { data: repo('orders', { path: '/Users/operator/Code/orders', host: 'github' }) },
        });
  });
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: options.repos ?? [], meta: { next_cursor: null } } }),
  );
  await page.goto(`${daemon.url}/repos#token=${daemon.token}`);
  return state;
}

const urlField = (page: Page) => page.getByRole('textbox', { name: 'Repository URL' });
const cloneButton = (page: Page) => page.getByRole('button', { name: 'Clone & import' });

test('Git URL asks for a clone folder once, saves it, and then Clone & import is on', async ({ page }) => {
  const state = await openRepos(page, { folder: null, picked: ['/Users/operator/Code/'] });
  await urlField(page).fill('git@github.com:acme/orders.git');
  await expect(page.getByText('GitHub', { exact: true })).toBeVisible();
  await expect(page.getByText('ssh', { exact: true })).toBeVisible();
  await expect(cloneButton(page)).toBeDisabled();

  await page.getByRole('button', { name: 'Choose a clone folder…' }).click();
  await expect(page.getByRole('button', { name: /~\/Code/ })).toBeVisible();
  await expect(page.getByText('✓ Saved')).toBeVisible();
  await expect(cloneButton(page)).toBeEnabled();
  expect(state.picks).toEqual([{ multiple: false, prompt: 'Choose the folder to clone into' }]);
  expect(state.patches).toEqual([{ repos: { clone_folder: '/Users/operator/Code' } }]);
});

test('Git URL clones into the saved folder, with the folder name the address gives or one typed', async ({ page }) => {
  const state = await openRepos(page, { folder: '/Users/operator/Code' });
  await urlField(page).fill('github.com/acme/orders');
  await expect(page.getByText('https', { exact: true })).toBeVisible();
  await expect(page.getByText('https://github.com/acme/orders.git')).toBeVisible();
  const name = page.getByRole('textbox', { name: 'Folder name' });
  await expect(name).toHaveValue('orders');

  await name.fill('orders-copy');
  await cloneButton(page).click();
  await expect(page.getByRole('status').filter({ hasText: 'Cloned and imported' })).toContainText(
    'Cloned and imported orders · branch main · ~/Code/orders',
  );
  expect(state.clones).toEqual([{ url: 'github.com/acme/orders', name: 'orders-copy' }]);
  await expect(urlField(page)).toHaveValue('');
});

test('Git URL sends only the address when the folder name is left as it was', async ({ page }) => {
  const state = await openRepos(page, { folder: '/Users/operator/Code' });
  await urlField(page).fill('https://ananth@bitbucket.org/superfans/admin-panel.git');
  await expect(page.getByText('Bitbucket', { exact: true })).toBeVisible();
  await cloneButton(page).click();
  await expect(page.getByText('Cloned and imported')).toBeVisible();
  expect(state.clones).toEqual([{ url: 'https://ananth@bitbucket.org/superfans/admin-panel.git' }]);
});

test('Git URL refuses a password in the address and sends nothing', async ({ page }) => {
  const state = await openRepos(page, { folder: '/Users/operator/Code' });
  await urlField(page).fill('https://ananth:ghp_secret@github.com/acme/orders.git');
  await expect(page.getByText(/Take the password out of the address/)).toBeVisible();
  await expect(cloneButton(page)).toBeDisabled();
  expect(state.clones).toEqual([]);
});

test('Git URL shows git’s reason and what to do when a clone fails', async ({ page }) => {
  await openRepos(page, {
    folder: '/Users/operator/Code',
    clone: (route) =>
      route.fulfill({
        status: 502,
        json: {
          error: {
            code: 'upstream_failed',
            message: "Could not clone: could not read Username for 'https://github.com': terminal prompts disabled",
          },
        },
      }),
  });
  await urlField(page).fill('https://github.com/acme/orders');
  await cloneButton(page).click();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText("could not read Username for 'https://github.com': terminal prompts disabled");
  await expect(alert).toContainText('git credential helper');
  await expect(cloneButton(page)).toBeEnabled();
});

test('Git URL keeps a changed clone folder, and says repos already cloned stay where they are', async ({ page }) => {
  const state = await openRepos(page, { folder: '/Users/operator/Code', picked: ['/Users/operator/Work/'] });
  await page.getByRole('button', { name: /~\/Code/ }).click();
  await expect(page.getByRole('button', { name: /~\/Work/ })).toBeVisible();
  await expect(page.getByRole('status')).toHaveText(
    'Saved. New clones go to ~/Work; repos already cloned stay where they are.',
  );
  expect(state.patches).toEqual([{ repos: { clone_folder: '/Users/operator/Work' } }]);
});

test('Cancel ends a clone that is running and gives the button back', async ({ page }) => {
  const state = await openRepos(page, { folder: '/Users/operator/Code', clone: () => new Promise(() => {}) });
  await urlField(page).fill('git@github.com:acme/orders.git');
  await cloneButton(page).click();
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await expect(urlField(page)).toBeDisabled();
  const stopped = page.waitForEvent('requestfailed', (request) => request.url().endsWith('/api/repos/clone'));
  await page.getByRole('button', { name: 'Cancel' }).click();
  await stopped;
  await expect(cloneButton(page)).toBeEnabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect.poll(() => state.cancels.length).toBe(1);
  expect(state.clones).toHaveLength(1);
});

/** How many cards sit on the first row of the list, by where each one is on the page. */
async function cardsAcross(page: Page): Promise<number> {
  const boxes = await page
    .getByRole('list')
    .filter({ has: page.getByRole('listitem', { name: 'repo-1' }) })
    .getByRole('listitem')
    .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
  return boxes.filter((top) => Math.abs(top - (boxes[0] ?? 0)) < 2).length;
}

test('With the sidebar open the list is three cards across at most, then two and one as the window narrows', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1900, height: 1000 });
  await openRepos(page, {
    folder: '/Users/operator/Code',
    repos: [1, 2, 3, 4, 5, 6, 7].map((n) => repo(`repo-${n}`)),
  });
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
  await expect(page.getByRole('listitem', { name: 'repo-7' })).toBeVisible();
  expect(await cardsAcross(page)).toBe(3);
  await page.setViewportSize({ width: 1470, height: 1000 });
  await expect.poll(() => cardsAcross(page)).toBe(3);
  await page.setViewportSize({ width: 1100, height: 1000 });
  await expect.poll(() => cardsAcross(page)).toBe(2);
  await page.setViewportSize({ width: 900, height: 1000 });
  await expect.poll(() => cardsAcross(page)).toBe(1);
});

test('With the sidebar collapsed the list is four cards across when the window is wide, then three', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1470, height: 1000 });
  await openRepos(page, {
    folder: '/Users/operator/Code',
    repos: [1, 2, 3, 4, 5, 6, 7].map((n) => repo(`repo-${n}`)),
  });
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await expect.poll(() => cardsAcross(page)).toBe(4);
  await page.setViewportSize({ width: 1900, height: 1000 });
  await expect.poll(() => cardsAcross(page)).toBe(4);
  await page.setViewportSize({ width: 1300, height: 1000 });
  await expect.poll(() => cardsAcross(page)).toBe(3);
  // Opening the sidebar again takes the fourth card away.
  await page.setViewportSize({ width: 1470, height: 1000 });
  await expect.poll(() => cardsAcross(page)).toBe(4);
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect.poll(() => cardsAcross(page)).toBe(3);
});

test('The list filters by words, and Needs attention keeps what wants a look', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  await openRepos(page, {
    folder: '/Users/operator/Code',
    repos: [
      repo('admin-panel', { host: 'bitbucket', branch: 'fix/live-sale', session_count: 2 }),
      repo('billing-api', { dirty: true }),
      repo('checkout-api', { session_count: 1 }),
      repo('scratch', { host: 'local', branch: null, missing: true }),
    ],
  });
  await expect(page.getByRole('listitem', { name: 'billing-api' })).toContainText('uncommitted changes');
  await expect(page.getByRole('listitem', { name: 'scratch' })).toContainText('folder missing');
  await expect(page.getByRole('listitem', { name: 'admin-panel' })).toContainText('2 Sessions');
  await expect(page.getByRole('listitem', { name: 'checkout-api' })).toContainText('1 Session');

  await page.getByRole('searchbox', { name: 'Filter repos' }).fill('live sale');
  await expect(page.getByRole('listitem', { name: 'admin-panel' })).toBeVisible();
  await expect(page.getByRole('listitem', { name: 'billing-api' })).toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Filter repos' }).fill('');

  // The radio is visually hidden inside its label, so the label is what is clicked.
  await page
    .getByRole('group', { name: 'Show' })
    .locator('label')
    .filter({ hasText: /Needs attention/ })
    .check();
  await expect(page.getByRole('listitem', { name: 'billing-api' })).toBeVisible();
  await expect(page.getByRole('listitem', { name: 'scratch' })).toBeVisible();
  await expect(page.getByRole('listitem', { name: 'checkout-api' })).toHaveCount(0);
});

test('Remove asks first, with the Sessions the Repo has', async ({ page }) => {
  await openRepos(page, { folder: '/Users/operator/Code', repos: [repo('analytics', { session_count: 3 })] });
  await page.getByRole('listitem', { name: 'analytics' }).getByRole('button', { name: 'Remove' }).click();
  const card = page.getByRole('listitem', { name: 'analytics' });
  await expect(card).toContainText('Remove from the list? It has 3 Sessions.');
  await expect(card.getByRole('button', { name: 'Keep Sessions' })).toBeVisible();
  await card.getByRole('button', { name: 'Cancel' }).click();
  await expect(card).not.toContainText('Remove from the list?');
});
