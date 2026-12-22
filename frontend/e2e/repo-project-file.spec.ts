import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { fakeSession } from './fixtures';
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
  worktree_submodules: null,
  sparse_patterns_path: null,
  ignore_repositories: [],
  layout: [],
};

const CREATE = 'git worktree add "$OPS_CONSOLE_WORKTREE_PROJECT_PATH" "$OPS_CONSOLE_WORKTREE_BRANCH"';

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
  worktree_cleanup: null,
  project_file: MISSING,
  actions: [],
  worktree_submodules: null,
  ...extra,
});

const withFile = repo('orders-api', {
  project_file: {
    ...MISSING,
    status: 'ok',
    script_count: 2,
    scripts: [
      { name: 'Install', command: 'pnpm install', runOnWorktreeCreate: true, icon: 'configure' },
      { name: 'Dev', command: 'pnpm dev', previewUrl: 'http://localhost:3000', stopOnSettle: true },
    ],
    unknown_keys: ['defaults'],
    layout: [{ kind: 'create', command: CREATE, approved: false }],
  },
});

async function reposPage(page: Page, repos: unknown[]) {
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: repos, meta: { next_cursor: null } } }));
  await page.route(/\/api\/repos\/[^/]+\/icon$/, (route) =>
    route.fulfill({ status: 404, json: { error: { code: 'not_found', message: 'the Repo has no icon' } } }),
  );
}

test('a Worktree layout waits for the operator to approve its exact text in Settings › Worktrees', async ({ page }) => {
  let approved = false;
  await reposPage(page, [withFile]);
  await page.unroute('**/api/repos');
  await page.route('**/api/repos', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            ...withFile,
            project_file: { ...withFile.project_file, layout: [{ kind: 'create', command: CREATE, approved }] },
          },
        ],
        meta: { next_cursor: null },
      },
    }),
  );
  const approvals: unknown[] = [];
  await page.route('**/api/repos/id-orders-api/layout-approvals', (route) => {
    approvals.push(route.request().postDataJSON());
    approved = true;
    return route.fulfill({ status: 204, body: '' });
  });
  await page.goto(`${daemon.url}/settings?tab=worktrees#token=${daemon.token}`);

  const row = page.getByRole('listitem', { name: 'Worktree layout of orders-api' });
  await expect(row).toContainText('1 command to approve.');
  await row.getByRole('button', { name: 'Review' }).click();
  const dialog = page.getByRole('dialog', { name: 'Worktree layout of orders-api' });
  await expect(dialog.getByRole('region', { name: 'worktreeLayout.create' })).toContainText(CREATE);
  await dialog.getByRole('button', { name: 'Approve this text' }).click();
  await expect.poll(() => approvals).toEqual([{ kind: 'create', command: CREATE }]);
  await expect(dialog.getByRole('button', { name: 'Revoke' })).toBeVisible();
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
