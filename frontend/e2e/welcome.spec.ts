import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const open = (page: Page, address: string) => page.goto(`${daemon.url}${address}#token=${daemon.token}`);

const RECENT = new Date().toISOString();
const conversation = (id: string, title: string, session_id: string | null = null) => ({
  agent: 'claude',
  id,
  title,
  branch: 'main',
  started_at: RECENT,
  last_active_at: RECENT,
  session_id,
});

const pastWork = {
  agents: [
    { agent: 'claude', folder: '/home/example/.claude', found: true },
    { agent: 'codex', folder: '/home/example/.codex', found: false },
  ],
  projects: [
    {
      path: '/work/checkout-api',
      name: 'checkout-api',
      exists: true,
      git: true,
      repo_id: null,
      conversations: [
        conversation('c1', 'Fix the cart'),
        conversation('c2', 'Add tests'),
        conversation('c3', 'Refactor'),
      ],
      last_active_at: RECENT,
      recent: true,
    },
    {
      path: '/work/notes',
      name: 'notes',
      exists: true,
      git: false,
      repo_id: null,
      conversations: [conversation('c4', 'Notes')],
      last_active_at: RECENT,
      recent: false,
    },
    {
      path: '/work/billing',
      name: 'billing',
      exists: true,
      git: true,
      repo_id: null,
      conversations: [conversation('c5', 'Old work')],
      last_active_at: RECENT,
      recent: false,
    },
  ],
};

test.describe('Welcome', () => {
  test('a fresh console opens on Welcome; Skip for now finishes it', async ({ page }) => {
    let completed = false;
    await page.route('**/api/welcome', (route) =>
      route.fulfill({ json: { data: { completed_at: completed ? RECENT : null, fresh: true } } }),
    );
    await page.route('**/api/welcome/past-work', (route) => route.fulfill({ json: { data: pastWork } }));
    await page.route('**/api/welcome/complete', (route) => {
      completed = true;
      return route.fulfill({ json: { data: { completed_at: RECENT, fresh: true } } });
    });
    await open(page, '/sessions');
    await expect(page).toHaveURL(/\/welcome/);
    await expect(page.getByRole('heading', { name: 'Welcome to Ops Console' })).toBeVisible();
    await page.getByRole('button', { name: 'Skip for now' }).click();
    await expect(page).toHaveURL(/\/sessions/);
    expect(completed).toBe(true);
  });

  test('a console in use is not sent to Welcome', async ({ page }) => {
    await page.route('**/api/welcome', (route) =>
      route.fulfill({ json: { data: { completed_at: null, fresh: false } } }),
    );
    await open(page, '/repos');
    await expect(page.getByRole('heading', { name: 'Repos', level: 1 })).toBeAttached();
    await expect(page).toHaveURL(/\/repos/);
  });

  test('ticks recent git folders, keeps the pick, and imports the ticked ones with their conversations', async ({
    page,
  }) => {
    await page.route('**/api/welcome', (route) =>
      route.fulfill({ json: { data: { completed_at: RECENT, fresh: false } } }),
    );
    await page.route('**/api/welcome/past-work', (route) => route.fulfill({ json: { data: pastWork } }));
    const bodies: unknown[] = [];
    await page.route('**/api/welcome/import', (route) => {
      bodies.push(route.request().postDataJSON());
      return route.fulfill({
        json: { data: { repos: 2, sessions: 4, skipped: [{ path: '/work/billing', reason: 'Example reason' }] } },
      });
    });
    await open(page, '/welcome');
    const list = page.getByRole('list', { name: 'Past projects' });
    await expect(list.getByRole('checkbox', { name: 'Import checkout-api' })).toBeChecked();
    await expect(list.getByRole('checkbox', { name: 'Import billing' })).not.toBeChecked();
    await expect(list.getByRole('checkbox', { name: 'Import notes' })).toBeDisabled();
    await expect(list.getByText('Not a git repository')).toBeVisible();

    await list.getByRole('checkbox', { name: 'Import billing' }).check();
    await page.reload();
    await expect(list.getByRole('checkbox', { name: 'Import billing' })).toBeChecked();

    await page.getByRole('button', { name: 'Import 2 folders' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Imported 2 Repos and 4 Sessions.' })).toBeVisible();
    await expect(page.getByText('Example reason')).toBeVisible();
    expect(bodies).toEqual([{ paths: ['/work/checkout-api', '/work/billing'], conversations: true }]);
  });

  test('Settings › About reopens Welcome', async ({ page }) => {
    await page.route('**/api/welcome/past-work', (route) => route.fulfill({ json: { data: pastWork } }));
    await open(page, '/settings?tab=about');
    await page.getByRole('link', { name: 'Reopen Welcome' }).click();
    await expect(page).toHaveURL(/\/welcome/);
  });
});
