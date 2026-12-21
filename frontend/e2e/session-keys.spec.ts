import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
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
  session_count: 3,
};

const session = (id: string, title: string, order: number) => ({
  id,
  kind: 'repo',
  title,
  model: 'claude-opus-5-5',
  effort: 'medium',
  access_mode: 'full',
  interaction_mode: 'default',
  account_id: null,
  agent: 'claude',
  supports: { edit: true, warm: false, steer: 'native', plan: true },
  repo_id: 'r1',
  branch: 'main',
  pr_number: null,
  pr_action: null,
  pull_request: null,
  pull_requests: [],
  alert_id: null,
  extra_repo_ids: [],
  state: 'idle',
  last_message_preview: null,
  last_error: null,
  created_at: NOW,
  last_active_at: NOW,
  queued_messages: [],
  spawned_by: null,
  spawned: [],
  subagents: [],
  pinned_at: null,
  pin_order: null,
  active_order: order,
  settled_at: null,
  settled_by: null,
  reopened_at: null,
  snoozed_at: null,
  snoozed_until: null,
  archived_at: null,
  auto_settle: true,
});

// The Active section lists the highest order first.
const SESSIONS = [
  session('s1', 'Fix the checkout 500s', 3),
  session('s2', 'Add the tax line', 2),
  session('s3', 'Tidy logs', 1),
];

/** Three Sessions in one Repo, each with a short conversation; `extra` rules go after the operator's own. */
async function open(page: Page, extra: object[] = []) {
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [REPO], meta: { next_cursor: null } } }));
  // The console reads each kind of Session on its own; these are all Repo Sessions.
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => {
    const kind = new URL(route.request().url()).searchParams.get('kind');
    return route.fulfill({ json: { data: kind === null || kind === 'repo' ? SESSIONS : [] } });
  });
  await page.route(/\/api\/sessions\/s\d\/messages$/, (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'm1',
            role: 'user',
            status: 'done',
            parts: [{ kind: 'text', text: 'add a guard for the empty cart' }],
            created_at: NOW,
          },
          {
            id: 'm2',
            role: 'agent',
            status: 'done',
            parts: [{ kind: 'text', text: 'The guard returns 400 for an empty cart.' }],
            created_at: NOW,
          },
        ],
      },
    }),
  );
  await page.route(/\/api\/sessions\/s\d\/questions$/, (route) => route.fulfill({ json: { data: [] } }));
  await page.route(/\/api\/keybindings$/, async (route) => {
    const answer = await route.fetch();
    const body = await answer.json();
    body.data.rules.push(...extra);
    return route.fulfill({ json: body });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  await expect(page.getByRole('heading', { name: 'Fix the checkout 500s' })).toBeVisible();
}

const heading = (page: Page, name: string) => page.getByRole('heading', { name, level: 2 });

test('mod+Shift+] and mod+Shift+[ step through the inbox in its order, round the end', async ({ page }) => {
  await open(page);
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ControlOrMeta+Shift+BracketRight');
  await expect(heading(page, 'Add the tax line')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Shift+BracketRight');
  await expect(heading(page, 'Tidy logs')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Shift+BracketRight');
  await expect(heading(page, 'Fix the checkout 500s')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Shift+BracketLeft');
  await expect(heading(page, 'Tidy logs')).toBeVisible();
});

test('mod+N opens the New Session form from another page', async ({ page }) => {
  await open(page);
  await page.goto(`${daemon.url}/repos`);
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ControlOrMeta+n');
  await expect(page).toHaveURL(/\/sessions/);
  await expect(page.getByRole('button', { name: '+ New' })).toHaveAttribute('aria-expanded', 'true');
});

test('mod+F finds in the Session: a count, Enter steps, Escape closes', async ({ page }) => {
  await open(page);
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ControlOrMeta+f');
  const field = page.getByRole('searchbox', { name: 'Find in the Session' });
  await expect(field).toBeFocused();
  await field.fill('empty cart');
  await expect(page.getByRole('search', { name: 'Find in the Session' })).toContainText('1/2');
  await field.press('Enter');
  await expect(page.getByRole('search', { name: 'Find in the Session' })).toContainText('2/2');
  await field.press('Escape');
  await expect(field).toHaveCount(0);
});

test('the recent-Session switcher: hold the modifier to see the list, Tab moves, letting go opens', async ({
  page,
}) => {
  await open(page, [{ key: 'alt+r', command: 'session.recent.next' }]);
  await page
    .getByRole('button', { name: /Add the tax line/ })
    .first()
    .click();
  await expect(heading(page, 'Add the tax line')).toBeVisible();
  await page
    .getByRole('button', { name: /Tidy logs/ })
    .first()
    .click();
  await expect(heading(page, 'Tidy logs')).toBeVisible();

  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.down('Alt');
  await page.keyboard.press('KeyR');
  const list = page.getByRole('list', { name: 'Recent Sessions' });
  await expect(list.getByRole('listitem')).toHaveText([/Tidy logs/, 'Add the tax line', 'Fix the checkout 500s']);
  await expect(list.locator('[aria-current="true"]')).toHaveText('Add the tax line');
  await page.keyboard.press('Tab');
  await expect(list.locator('[aria-current="true"]')).toHaveText('Fix the checkout 500s');
  await page.keyboard.up('Alt');
  await expect(list).toHaveCount(0);
  await expect(heading(page, 'Fix the checkout 500s')).toBeVisible();
});

test('mod+Shift+B toggles the Session panel, and mod+Alt+B closes and opens the right panel', async ({ page }) => {
  await open(page);
  const toggle = page.getByRole('button', { name: 'Session', exact: true });
  const before = (await toggle.getAttribute('aria-pressed')) ?? 'false';
  const other = before === 'true' ? 'false' : 'true';
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ControlOrMeta+Shift+b');
  await expect(toggle).toHaveAttribute('aria-pressed', other);
  await page.keyboard.press('ControlOrMeta+Shift+b');
  await expect(toggle).toHaveAttribute('aria-pressed', before);
  await page.keyboard.press('ControlOrMeta+Alt+b');
  await expect(toggle).toHaveAttribute('aria-pressed', other);
});

test('Up and Down move between inbox rows without opening them; Enter opens the focused one', async ({ page }) => {
  await open(page);
  const first = page.getByRole('button', { name: /Fix the checkout 500s/ }).first();
  await first.focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('button', { name: /Add the tax line/ }).first()).toBeFocused();
  await expect(heading(page, 'Fix the checkout 500s')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(heading(page, 'Add the tax line')).toBeVisible();
});
