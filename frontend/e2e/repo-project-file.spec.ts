import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { fakeSession, readFromItsOwnTab, TOKEN_READER } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-02T09:00:00.000Z';

const MISSING = {
  status: 'missing',
  error: null,
  unknown_keys: [],
  script_count: 0,
  scripts: [],
  icon_path: null,
  sparse_patterns_path: null,
  ignore_repositories: [],
};

const repo = (name: string, extra: Record<string, unknown> = {}) => ({
  id: `id-${name}`,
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
  project_file: MISSING,
  actions: [],
  ...extra,
});

test("the Session panel lists the Repo's Actions and runs one", async ({ page }) => {
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('orders-api', { id: 'r1' })], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions(\?.*)?$/, (route) =>
    route.fulfill({ json: { data: [fakeSession({ state: 'idle', created_at: NOW, last_active_at: NOW })] } }),
  );
  await page.route(/\/api\/sessions\/s1\/messages$/, (route) => route.fulfill({ json: { data: [] } }));
  await page.route(/\/api\/sessions\/s1\/actions$/, (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'dev',
            source: 'ops-console.json',
            name: 'Dev',
            command: 'pnpm dev',
            icon: 'play',
            run_on_worktree_create: false,
            async: true,
            run_on_settle: false,
            stop_on_settle: true,
            preview_url: null,
            auto_open_preview: false,
          },
        ],
        meta: { error: null },
      },
    }),
  );
  const runs: string[] = [];
  await page.route(/\/api\/sessions\/s1\/actions\/[^/]+\/runs$/, (route) => {
    runs.push(route.request().url().split('/').at(-2) ?? '');
    return route.fulfill({
      status: 201,
      json: {
        data: {
          id: 'p1',
          session_id: 's1',
          name: 'Dev',
          command: 'pnpm dev',
          folder: '/work/orders-api',
          state: 'running',
          exit_code: null,
          started_at: NOW,
          started_by: 'operator',
          action_id: 'dev',
          role: null,
          preview_url: null,
          stop_on_settle: true,
        },
      },
    });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const panel = page.getByRole('complementary', { name: 'Session' });
  await panel.getByRole('button', { name: 'Run Dev' }).click();
  await expect.poll(() => runs).toEqual(['dev']);
});

test('a Repo’s SVG icon draws on its card, and opened by itself it reads nothing of the console', async ({ page }) => {
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('orders-api', { id: 'r1' })], meta: { next_cursor: null } } }),
  );
  await page.route('**/api/repos/r1/icon', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#38c"/><script>${TOKEN_READER}</script></svg>`,
    }),
  );
  await page.goto(`${daemon.url}/repos#token=${daemon.token}`);

  const icon = page.locator('img').first();
  await expect.poll(() => icon.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(40);
  expect(await readFromItsOwnTab(page, await icon.getAttribute('src'))).toBe('nothing');
});
