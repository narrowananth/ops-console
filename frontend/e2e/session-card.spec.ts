import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { fakeSession, type SessionChange } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-02T09:00:00.000Z';

const session = (extra: SessionChange = {}) =>
  fakeSession({
    title: 'Perf audit',
    access_mode: 'full',
    branch: 'perf/audit',
    state: 'working',
    created_at: NOW,
    last_active_at: NOW,
    ...extra,
  });

async function route(page: Page, sessions: unknown[]) {
  await page.route('**/api/repos', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'r1',
            name: 'orders-api',
            path: '/work/orders-api',
            host: 'github',
            remote_slug: 'example/orders-api',
            origin_slug: null,
            default_branch: 'main',
            created_at: NOW,
            branch: 'main',
            dirty: false,
            missing: false,
            session_count: 1,
          },
        ],
        meta: { next_cursor: null },
      },
    }),
  );
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => {
    const kind = new URL(route.request().url()).searchParams.get('kind');
    return route.fulfill({ json: { data: kind === 'anonymous' || kind === 'devtools' ? [] : sessions } });
  });
  await page.route(/\/api\/sessions\/s1\/messages$/, (route) => route.fulfill({ json: { data: [] } }));
}

const pull = (checks: string) => ({
  repo_id: 'r1',
  host: 'github',
  slug: 'example/orders-api',
  number: 106,
  url: 'https://github.com/example/orders-api/pull/106',
  title: 'Browser: send input in order',
  author: 'octo',
  branch: 'perf/audit',
  base_branch: 'main',
  head_sha: 'abc',
  state: 'open',
  review_state: 'none',
  approved_by: [],
  checks,
  additions: 3,
  deletions: 1,
  body: '',
  opened_at: NOW,
  merged_at: null,
  is_mine: true,
  by_agent: false,
  comment_count: 0,
  resolved_count: 0,
  agent_session_id: null,
  latest_agent_review: null,
  conflicts: null,
  mergeable: true,
});

async function open(page: Page, uncommitted: number, extra: Record<string, unknown> = {}) {
  const { status, ...change } = extra as { status?: Record<string, unknown> };
  await route(page, [session({ state: 'idle', ...change })]);
  await page.route(/\/api\/sessions\/s1\/diff(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        data: {
          branch: 'perf/audit',
          base: 'main',
          files: [
            {
              name: 'a.ts',
              old_name: null,
              status: 'modified',
              additions: 3,
              deletions: 1,
              binary: false,
              truncated: false,
              lines: [],
            },
            {
              name: 'b.ts',
              old_name: null,
              status: 'added',
              additions: 1,
              deletions: 0,
              binary: false,
              truncated: false,
              lines: [],
            },
          ],
          additions: 3,
          deletions: 1,
        },
      },
    }),
  );
  await page.route(/\/api\/sessions\/s1\/pull-request$/, (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    return route.fulfill({
      json: {
        data: {
          can_open: !extra.pull_request,
          pull_request: extra.pull_request ?? null,
          base_branch: 'main',
          uncommitted_files: uncommitted,
          ...status,
        },
      },
    });
  });
  await page.route(/\/api\/pull-requests(\?.*)?$/, (route) =>
    route.fulfill({ json: { data: [pull('passed')], meta: { synced_at: NOW, stale: false, next_cursor: null } } }),
  );
  await page.route(/\/api\/repos\/r1\/pull-requests(\?.*)?$/, (route) =>
    route.fulfill({ json: { data: [pull('passed')], meta: { synced_at: NOW, stale: false, next_cursor: null } } }),
  );
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
}

test('the card opens the folder in VS Code and the file manager', async ({ page }) => {
  const targets: unknown[] = [];
  await page.route(/\/api\/sessions\/s1\/open-folder$/, (route) => {
    targets.push(route.request().postDataJSON());
    return route.fulfill({ status: 204, body: '' });
  });
  await open(page, 0);
  const card = page.getByRole('complementary', { name: 'Session' });
  await card.getByRole('button', { name: 'Open in VS Code' }).click();
  await card.getByRole('button', { name: 'Show the folder' }).click();
  await expect.poll(() => targets).toEqual([{ target: 'editor' }, { target: 'folder' }]);
});

/** The Git actions the card sent, without the id each gets. */
async function gitActions(page: Page): Promise<Record<string, unknown>[]> {
  const sent: Record<string, unknown>[] = [];
  await page.route(/\/api\/sessions\/s1\/git-actions$/, (route) => {
    const { action_id: _id, ...body } = route.request().postDataJSON();
    sent.push(body);
    return route.fulfill({
      json: {
        data: {
          action: body.action,
          branch: 'perf/audit',
          commit: null,
          pushed: false,
          pull_request: null,
          pulled: null,
        },
      },
    });
  });
  return sent;
}

test('Commit lists the files ticked, may leave the message blank, and commits only the ticked ones on a new branch', async ({
  page,
}) => {
  const sent = await gitActions(page);
  await open(page, 2);
  const card = page.getByRole('complementary', { name: 'Session' });
  // Files are uncommitted and origin is on no Git host the console pushes to, so the row itself is Commit.
  await card.getByRole('button', { name: 'Commit', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Commit changes' });
  await expect(dialog).toContainText('2 of 2 files');
  await dialog.getByRole('button', { name: 'Commit', exact: true }).click();
  await expect(dialog).toHaveCount(0);

  await card.getByRole('button', { name: 'Git actions for orders-api' }).click();
  await card.getByRole('menuitem', { name: 'Commit', exact: true }).click();
  await dialog.getByRole('checkbox').nth(2).uncheck();
  await expect(dialog).toContainText('1 of 2 files');
  await page.getByRole('textbox', { name: /Commit message/ }).fill('Add a');
  await page.getByRole('button', { name: 'Commit on new branch' }).click();
  await expect
    .poll(() => sent)
    .toEqual([
      { action: 'commit', message: '', new_branch: false },
      { action: 'commit', message: 'Add a', new_branch: true, file_paths: ['a.ts'] },
    ]);
});

test('Push sends the branch, and Commit is off when nothing is uncommitted', async ({ page }) => {
  const sent = await gitActions(page);
  await open(page, 0, {
    pull_request: { number: 106, url: 'https://github.com/example/orders-api/pull/106' },
    status: { host_supported: true, has_upstream: true, ahead: 1, branch: 'perf/audit' },
  });
  const card = page.getByRole('complementary', { name: 'Session' });
  await expect(card.getByText('↑1 ahead,')).toBeVisible();
  await card.getByRole('button', { name: 'Git actions for orders-api' }).click();
  await expect(card.getByRole('menuitem', { name: 'Commit', exact: true })).toBeDisabled();
  await expect(card.getByRole('menuitem', { name: 'Create PR' })).toBeDisabled();
  await card.getByRole('menuitem', { name: 'Push', exact: true }).click();
  await expect.poll(() => sent).toEqual([{ action: 'push', new_branch: false, expected_branch: 'perf/audit' }]);
});

test('the card shows the pull request title with its CI state', async ({ page }) => {
  await open(page, 0, { pull_request: { number: 106, url: 'https://github.com/example/orders-api/pull/106' } });
  const card = page.getByRole('complementary', { name: 'Session' });
  await expect(card.getByText('Browser: send input in order')).toBeVisible();
  await expect(card.getByText('checks passed')).toBeVisible();
});

test('Delete asks first, and Cancel leaves the Session alone', async ({ page }) => {
  let deleted = 0;
  // The worktree question adds `?worktree=` to the delete.
  await page.route(/\/api\/sessions\/s1(\?.*)?$/, (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    deleted += 1;
    return route.fulfill({ status: 204, body: '' });
  });
  await open(page, 0);
  const card = page.getByRole('complementary', { name: 'Session' });
  await card.getByRole('button', { name: 'Delete' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Delete this Session?' });
  await expect(dialog).toContainText('Perf audit');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(deleted).toBe(0);
  await card.getByRole('button', { name: 'Delete' }).click();
  // A repo Session alone on its worktree asks about the worktree too.
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete worktree', exact: true }).click();
  await expect.poll(() => deleted).toBe(1);
});

test('the composer and the card have rounded corners, and a chip list opens inside the window', async ({ page }) => {
  await open(page, 0);
  const card = page.getByRole('complementary', { name: 'Session' }).locator('> div');
  expect(await card.evaluate((node) => getComputedStyle(node).borderTopLeftRadius)).not.toBe('0px');
  const box = page
    .getByRole('textbox', { name: 'Message' })
    .locator('xpath=ancestor::div[contains(@class,"rounded-3xl")][1]');
  expect(await box.evaluate((node) => getComputedStyle(node).borderTopLeftRadius)).not.toBe('0px');

  for (const width of [1100, 800]) {
    await page.setViewportSize({ width, height: 800 });
    // Below 1100 the Session panel floats over the page; the narrow composer is the one to check.
    if (width < 1100) await page.getByRole('button', { name: 'Close the Session panel' }).click();
    await page.getByRole('button', { name: 'Model, effort and access' }).click();
    const popover = page.getByRole('dialog', { name: 'Model, effort and access' });
    await expect(popover).toBeVisible();
    const edges = await popover.evaluate((node) => {
      const { left, right } = node.getBoundingClientRect();
      return { left, right, overflow: document.documentElement.scrollWidth - window.innerWidth };
    });
    expect(edges.left).toBeGreaterThanOrEqual(0);
    expect(edges.right).toBeLessThanOrEqual(width);
    expect(edges.overflow).toBeLessThanOrEqual(0);
    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);
  }
});
