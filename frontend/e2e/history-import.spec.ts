import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const open = (page: Page, address: string) => page.goto(`${daemon.url}${address}#token=${daemon.token}`);

const RECENT = new Date().toISOString();
const conversation = (agent: string, id: string, title: string, session_id: string | null = null) => ({
  agent,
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
    { agent: 'codex', folder: '/home/example/.codex', found: true },
  ],
  projects: [
    {
      path: '/work/checkout-api',
      name: 'checkout-api',
      exists: true,
      git: true,
      repo_id: null,
      conversations: [
        conversation('claude', 'c1', 'Fix the cart'),
        conversation('codex', 'x1', 'Add tests'),
        conversation('claude', 'c2', 'Already here', 'session-imported'),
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
      conversations: [conversation('claude', 'c4', 'Notes')],
      last_active_at: RECENT,
      recent: false,
    },
    {
      path: '/work/billing',
      name: 'billing',
      exists: true,
      git: true,
      repo_id: 'repo-billing',
      conversations: [conversation('claude', 'c5', 'Refund flow')],
      last_active_at: RECENT,
      recent: false,
    },
  ],
};

test.describe('Import history', () => {
  test('picks past conversations one by one, filters them, and imports the picked ones', async ({ page }) => {
    await page.route('**/api/welcome/past-work', (route) => route.fulfill({ json: { data: pastWork } }));
    const bodies: unknown[] = [];
    await page.route('**/api/welcome/import-conversations', (route) => {
      bodies.push(route.request().postDataJSON());
      return route.fulfill({ json: { data: { repos: 1, sessions: 2, skipped: [] } } });
    });
    await open(page, '/import-history');
    const list = page.getByRole('list', { name: 'Past conversations' });
    await expect(list.getByText('notes')).toHaveCount(0);
    await expect(list.getByRole('checkbox', { name: 'Import Already here' })).toBeDisabled();
    await expect(list.getByRole('link', { name: 'Open Session' })).toHaveAttribute('href', /session-imported/);

    await list.getByRole('checkbox', { name: 'Import every conversation in checkout-api' }).check();
    await expect(list.getByRole('checkbox', { name: 'Import Fix the cart' })).toBeChecked();
    await expect(list.getByRole('checkbox', { name: 'Import Add tests' })).toBeChecked();

    await page.getByRole('radio', { name: 'Codex' }).check({ force: true });
    await expect(list.getByText('Fix the cart')).toHaveCount(0);
    await page.getByRole('radio', { name: 'All' }).check({ force: true });

    await page.getByRole('searchbox', { name: 'Search past conversations' }).fill('refund');
    await expect(list.getByText('checkout-api')).toHaveCount(0);
    await list.getByRole('checkbox', { name: 'Import Refund flow' }).check();
    await page.getByRole('searchbox', { name: 'Search past conversations' }).fill('');

    await page.getByRole('button', { name: 'Import 3 conversations' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Imported 1 Repo and 2 Sessions.' })).toBeVisible();
    expect(bodies).toEqual([
      {
        conversations: [
          { agent: 'claude', id: 'c1' },
          { agent: 'codex', id: 'x1' },
          { agent: 'claude', id: 'c5' },
        ],
      },
    ]);
  });

  test('the command palette opens it', async ({ page }) => {
    await page.route('**/api/welcome/past-work', (route) => route.fulfill({ json: { data: pastWork } }));
    await open(page, '/repos');
    // The keys work once the page has drawn.
    await expect(page.getByRole('heading', { name: 'Repos', exact: true })).toBeVisible();
    await page.keyboard.press('ControlOrMeta+k');
    await page.getByRole('combobox').fill('import history');
    await page.getByRole('option', { name: /Import Claude Code and Codex history/ }).click();
    await expect(page).toHaveURL(/\/import-history/);
  });
});
