import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { type FakeSession, fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-12-20T09:00:00.000Z';

const REPO = {
  id: 'r1',
  name: 'checkout-api',
  path: '/work/checkout-api',
  host: 'github',
  remote_slug: 'example/checkout-api',
  origin_slug: null,
  default_branch: 'main',
  created_at: NOW,
  branch: 'main',
  dirty: false,
  missing: false,
  session_count: 1,
};

const said = (id: string, role: 'user' | 'agent', text: string) => ({
  id,
  role,
  status: 'done',
  parts: [{ kind: 'text', text }],
  created_at: NOW,
});

const GOAL = {
  objective: 'all tests in packages/api pass',
  status: 'active',
  tokens_used: 12_000,
  token_budget: null,
  time_used_seconds: 300,
  checks: 2,
  last_check: null,
};

async function open(page: Page, session: FakeSession) {
  const state = { sent: [] as string[], calls: [] as string[] };
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [REPO], meta: { next_cursor: null } } }));
  await page.route(/\/api\/sessions\?kind=repo/, (route) => route.fulfill({ json: { data: [session] } }));
  await page.route(/\/api\/sessions\?kind=(anonymous|devtools)/, (route) => route.fulfill({ json: { data: [] } }));
  await page.route(/\/api\/sessions\/s1\/messages$/, (route) => {
    if (route.request().method() === 'POST') {
      state.sent.push(route.request().postDataJSON().text);
      return route.fulfill({ status: 202, json: { data: { message_id: 'm9' } } });
    }
    return route.fulfill({
      json: {
        data: [
          said('m1', 'user', 'read the handler'),
          said('m2', 'agent', 'Read it.'),
          {
            id: 'cleared-1',
            role: 'agent',
            status: 'done',
            parts: [{ kind: 'divider', text: 'New session' }],
            created_at: NOW,
          },
          said('m3', 'user', 'start over'),
          said('m4', 'agent', 'Fresh start.'),
        ],
      },
    });
  });
  await page.route(/\/api\/sessions\/s1\/questions$/, (route) => route.fulfill({ json: { data: [] } }));
  await page.route(/\/api\/sessions\/s1\/agent\/restart$/, (route) => {
    state.calls.push('restart');
    return route.fulfill({ status: 204 });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  return state;
}

const box = (page: Page) => page.getByRole('textbox', { name: 'Message' });

test('the goal shows above the composer, and Clear sends /goal clear', async ({ page }) => {
  const state = await open(page, fakeSession({ goal: GOAL as FakeSession['goal'] }));
  const row = page.getByRole('region', { name: 'Goal' });
  await expect(row).toContainText('Goal set');
  await expect(row).toContainText('12k tokens · 5m · 2 checks');
  await expect(row).toContainText('all tests in packages/api pass');
  // Claude Code keeps its goal: no Resume.
  await expect(row.getByRole('button', { name: 'Resume' })).toHaveCount(0);
  await row.getByRole('button', { name: 'Clear' }).click();
  await expect.poll(() => state.sent).toEqual(['/goal clear']);
});

test('a paused Codex goal offers Resume', async ({ page }) => {
  const state = await open(
    page,
    fakeSession({
      agent: 'codex',
      harness: 'codex',
      model: 'gpt-astra',
      supports: { edit: true, warm: false, steer: 'native', plan: true, goals: 'controls', compact: true },
      goal: { ...GOAL, status: 'paused' } as FakeSession['goal'],
    }),
  );
  const row = page.getByRole('region', { name: 'Goal' });
  await expect(row).toContainText('Goal paused');
  await row.getByRole('button', { name: 'Resume' }).click();
  await expect.poll(() => state.sent).toEqual(['/goal resume']);
});

test('/clear leaves a New session line; the / menu has goal, compact, clear and restart', async ({ page }) => {
  const state = await open(page, fakeSession({}));
  await expect(page.getByRole('separator', { name: 'New session' })).toBeVisible();
  await box(page).fill('/');
  const menu = page.getByRole('listbox', { name: 'Commands' });
  for (const name of ['/goal', '/compact', '/clear', '/restart']) await expect(menu).toContainText(name);
  await page.getByRole('option').filter({ hasText: '/restart' }).click();
  await expect.poll(() => state.calls).toEqual(['restart']);

  await box(page).fill('/clear');
  await box(page).press('Escape');
  await box(page).press('Enter');
  await expect.poll(() => state.sent).toEqual(['/clear']);
  // The command does not show as a message of its own.
  await expect(page.getByRole('listitem', { name: 'Your message' }).filter({ hasText: '/clear' })).toHaveCount(0);
});

test('Session actions › Restart agent session', async ({ page }) => {
  const state = await open(page, fakeSession({}));
  // The header has two menus of that name: Restart sits in the one titled so, not the lifecycle one beside it.
  await page.getByRole('button', { name: 'Session actions' }).and(page.getByTitle('Session actions')).click();
  await page.getByRole('menuitem', { name: /Restart agent session/ }).click();
  await expect.poll(() => state.calls).toEqual(['restart']);
});
