import { readFileSync } from 'node:fs';
import { expect, type Page, test, type WebSocketRoute } from '@playwright/test';
import { fakeSession, type SessionChange } from './fixtures';
import { DAEMON_FILE } from './global-setup';

// docs/specs/git-actions.md, Browser seam: 2, 3, 7, 8, 12, 17, 21, 22, 26, 29, and Settings › Worktrees (14, 15).
const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-12-01T09:00:00.000Z';

const repo = (change: Record<string, unknown> = {}) => ({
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
  ...change,
});

type Status = Record<string, unknown>;

const status = (change: Status = {}): Status => ({
  can_open: false,
  pull_request: null,
  base_branch: 'main',
  uncommitted_files: 0,
  branch: 'fix/total',
  ahead: 0,
  behind: 0,
  has_upstream: true,
  on_default_branch: false,
  host_supported: true,
  ...change,
});

const diffFile = (name: string) => ({
  name,
  old_name: null,
  status: 'modified',
  additions: 2,
  deletions: 1,
  binary: false,
  truncated: false,
  lines: [],
});

type Sent = Record<string, unknown>;

/**
 * A Session `s1` on `fix/total` in Repo `orders-api`, its checkout's status as given, and every Git action it sends
 * recorded without its id. `answer` scripts the daemon's reply to each action in turn.
 */
async function session(
  page: Page,
  options: {
    session?: SessionChange;
    status?: Status;
    repos?: unknown[];
    opened?: Record<string, Status>;
    answer?: (body: Sent, index: number) => { status: number; json: unknown };
  } = {},
) {
  const sent: Sent[] = [];
  const state = { status: status(options.status) };
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: options.repos ?? [repo()], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => {
    const kind = new URL(route.request().url()).searchParams.get('kind');
    const one = fakeSession({ title: 'Fix the total', branch: 'fix/total', ...options.session });
    return route.fulfill({ json: { data: kind === 'anonymous' || kind === 'devtools' ? [] : [one] } });
  });
  await page.route(/\/api\/sessions\/s1\/messages$/, (route) => route.fulfill({ json: { data: [] } }));
  await page.route(/\/api\/pull-requests(\?.*)?$/, (route) =>
    route.fulfill({ json: { data: [], meta: { synced_at: NOW, stale: false, next_cursor: null } } }),
  );
  await page.route(/\/api\/repos\/r1\/pull-requests(\?.*)?$/, (route) =>
    route.fulfill({ json: { data: [], meta: { synced_at: NOW, stale: false, next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions\/s1\/diff(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        data: {
          branch: 'fix/total',
          base: 'main',
          files: [diffFile('src/total.ts'), diffFile('README.md')],
          additions: 4,
          deletions: 2,
        },
      },
    }),
  );
  await page.route(/\/api\/sessions\/s1\/pull-request(\?.*)?$/, (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const repoId = new URL(route.request().url()).searchParams.get('repo_id');
    const data = repoId ? status(options.opened?.[repoId]) : state.status;
    return route.fulfill({ json: { data } });
  });
  await page.route(/\/api\/sessions\/s1\/git-actions$/, (route) => {
    const { action_id: _id, ...body } = route.request().postDataJSON() as Sent;
    sent.push(body);
    const reply = options.answer?.(body, sent.length - 1) ?? {
      status: 200,
      json: {
        data: {
          action: body.action,
          branch: 'fix/total',
          commit: null,
          pushed: false,
          pull_request: null,
          pulled: null,
        },
      },
    };
    return route.fulfill(reply);
  });
  return { sent, state };
}

const open = (page: Page, at = '/sessions?session=s1') => page.goto(`${daemon.url}${at}#token=${daemon.token}`);

const card = (page: Page) => page.getByRole('complementary', { name: 'Session' });

/** A `git_action.progressed` event for Session `s1`'s own checkout. */
function progress(socket: WebSocketRoute | undefined, actionId: string, fields: Record<string, unknown>) {
  socket?.send(
    JSON.stringify({
      event: 'git_action.progressed',
      at: new Date().toISOString(),
      data: {
        session_id: 's1',
        action_id: actionId,
        repo_id: null,
        action: 'commit_push_pr',
        kind: 'phase',
        phase: null,
        label: null,
        stream: null,
        text: null,
        result: null,
        ...fields,
      },
    }),
  );
}

test('the row picks Commit, push & PR, and the progress card streams the hooks and ends with the pull request (2, 3, 12)', async ({
  page,
}) => {
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket('**/ws', (ws) => {
    socket = ws;
  });
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { sent } = await session(page, { status: { uncommitted_files: 2 } });
  await page.unroute(/\/api\/sessions\/s1\/git-actions$/);
  let actionId = '';
  await page.route(/\/api\/sessions\/s1\/git-actions$/, async (route) => {
    const { action_id, ...body } = route.request().postDataJSON() as Sent;
    actionId = String(action_id);
    sent.push(body);
    await held;
    return route.fulfill({
      json: {
        data: {
          action: 'commit_push_pr',
          branch: 'fix/total',
          commit: { sha: 'abc1234def', message: 'Fix the total', files: 1 },
          pushed: true,
          pull_request: { number: 42, url: 'https://github.com/example/orders-api/pull/42', created: true },
          pulled: null,
        },
      },
    });
  });
  await open(page);

  await card(page).getByRole('button', { name: 'Commit, push & PR', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Commit changes' });
  await expect(dialog).toContainText('2 of 2 files');
  await dialog.getByRole('checkbox').nth(2).uncheck();
  await dialog.getByRole('button', { name: 'Commit, push & PR', exact: true }).click();
  await expect.poll(() => actionId).not.toBe('');

  progress(socket, actionId, { kind: 'started' });
  progress(socket, actionId, { kind: 'phase', phase: 'commit', label: 'Committing, running pre-commit' });
  progress(socket, actionId, { kind: 'output', stream: 'stdout', text: 'lint: 3 files clean' });
  const shown = card(page).getByRole('region', { name: 'Git action progress' });
  await expect(shown).toContainText('Committing, running pre-commit');
  await expect(shown).toContainText('lint: 3 files clean');

  progress(socket, actionId, {
    kind: 'finished',
    result: {
      action: 'commit_push_pr',
      branch: 'fix/total',
      commit: { sha: 'abc1234def', message: 'Fix the total', files: 1 },
      pushed: true,
      pull_request: { number: 42, url: 'https://github.com/example/orders-api/pull/42', created: true },
      pulled: null,
    },
  });
  release();
  await expect(shown).toContainText('Commit, push & PR done');
  await expect(shown).toContainText('Committed abc1234');
  await expect(shown.getByRole('link', { name: 'Open PR #42' })).toHaveAttribute(
    'href',
    'https://github.com/example/orders-api/pull/42',
  );
  expect(sent).toEqual([
    {
      action: 'commit_push_pr',
      message: '',
      new_branch: false,
      file_paths: ['src/total.ts'],
      expected_branch: 'fix/total',
    },
  ]);
  await shown.getByRole('button', { name: 'Close the progress card' }).click();
  await expect(shown).toHaveCount(0);
});

test('on the default branch, Commit & push moves the work to a new branch first (8)', async ({ page }) => {
  const { sent } = await session(page, {
    session: { branch: 'main' },
    status: { branch: 'main', on_default_branch: true, uncommitted_files: 1 },
  });
  await open(page);
  await card(page).getByRole('button', { name: 'Commit & push', exact: true }).click();
  const ask = page.getByRole('alertdialog', { name: 'main is the default branch' });
  await expect(ask).toContainText('moves the work to a new branch first');
  await ask.getByRole('button', { name: 'Move to a new branch' }).click();
  const dialog = page.getByRole('dialog', { name: 'Commit changes' });
  await expect(dialog.getByRole('button', { name: 'Commit & push', exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Commit & push on new branch' }).click();
  await expect
    .poll(() => sent)
    .toEqual([{ action: 'commit_push', message: '', new_branch: true, expected_branch: 'main' }]);
});

test('a push that would run an unapproved pre-push hook shows the hook, and Approve and push runs it (7)', async ({
  page,
}) => {
  const digest = 'b'.repeat(64);
  const { sent } = await session(page, {
    status: { ahead: 2, pull_request: { number: 9, url: 'https://github.com/example/orders-api/pull/9' } },
    answer: (body, index) =>
      index === 0
        ? {
            status: 409,
            json: { error: { code: 'push_hooks_unapproved', message: 'The pre-push hook has not been approved' } },
          }
        : {
            status: 200,
            json: {
              data: {
                action: body.action,
                branch: 'fix/total',
                commit: null,
                pushed: true,
                pull_request: null,
                pulled: null,
              },
            },
          },
  });
  await page.route(/\/api\/sessions\/s1\/push-hooks(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        data: {
          repo_id: 'r1',
          digest,
          approved: false,
          files: [{ path: '$GIT_DIR/hooks/pre-push', text: '#!/bin/sh\npnpm test' }],
        },
      },
    }),
  );
  const approved: unknown[] = [];
  await page.route('**/api/repos/r1/push-hook-approvals', (route) => {
    approved.push(route.request().postDataJSON());
    return route.fulfill({ status: 204, body: '' });
  });
  await open(page);

  await card(page).getByRole('button', { name: 'Push', exact: true }).click();
  const hook = page.getByRole('dialog', { name: "Approve orders-api's pre-push hook" });
  await expect(hook).toContainText('$GIT_DIR/hooks/pre-push');
  await expect(hook).toContainText('pnpm test');
  await hook.getByRole('button', { name: 'Approve and push' }).click();
  await expect(hook).toHaveCount(0);
  await expect.poll(() => sent.length).toBe(2);
  expect(approved).toEqual([{ digest }]);
  expect(sent[1]).toEqual({ action: 'push', new_branch: false, expected_branch: 'fix/total' });
});

test('the counts show against origin, and Pull is the next step when the branch is behind (13)', async ({ page }) => {
  const { sent } = await session(page, { status: { ahead: 0, behind: 3 } });
  await open(page);
  await expect(card(page).getByText('3 behind')).toBeAttached();
  await card(page).getByRole('button', { name: 'Pull', exact: true }).click();
  await expect.poll(() => sent).toEqual([{ action: 'pull', new_branch: false, expected_branch: 'fix/total' }]);
});

test('the Session moves to the Repo folder, and says why when it cannot (17)', async ({ page }) => {
  await session(page);
  const moved: unknown[] = [];
  await page.route('**/api/sessions/s1/workspace', (route) => {
    moved.push(route.request().postDataJSON());
    return route.fulfill({
      status: 409,
      json: { error: { code: 'invalid_state', message: 'The Repo folder has changes: commit or stash them first' } },
    });
  });
  await open(page);
  const workspace = card(page).getByRole('group', { name: /Workspace/ });
  await workspace.getByText('Repo folder').click();
  await expect(card(page).getByRole('alert')).toContainText('The Repo folder has changes');
  expect(moved).toEqual([{ mode: 'folder' }]);
});

test('an Opened Repo has its own Git section, and its actions name it (19)', async ({ page }) => {
  const { sent } = await session(page, {
    session: { extra_repo_ids: ['r2'] },
    repos: [repo(), repo({ id: 'r2', name: 'admin-panel', path: '/work/admin-panel' })],
    opened: { r2: { branch: 'main', on_default_branch: true, behind: 1 } },
  });
  await open(page);
  const section = card(page).getByRole('listitem', { name: 'Git for admin-panel' });
  await expect(section).toContainText('main');
  await section.getByRole('button', { name: 'Pull', exact: true }).click();
  await expect
    .poll(() => sent)
    .toEqual([{ action: 'pull', new_branch: false, repo_id: 'r2', expected_branch: 'main' }]);
});

test('the Setup card shows the Setup script and Cancel stops it (29)', async ({ page }) => {
  await session(page);
  const card = {
    session_id: 's1',
    state: 'setup',
    started_at: NOW,
    script: { process_id: 'p1', name: 'Install', command: 'pnpm install', exit_code: null },
    lines: ['Packages: +412', 'Progress: resolved 412'],
    error: null,
  };
  await page.route('**/api/sessions/s1/worktree-setup', (route) => route.fulfill({ json: { data: card } }));
  let cancelled = 0;
  await page.route('**/api/sessions/s1/worktree-setup/cancel', (route) => {
    cancelled += 1;
    return route.fulfill({ json: { data: { ...card, state: 'cancelled' } } });
  });
  await open(page);
  const setup = page.getByRole('region', { name: 'Worktree setup' });
  await expect(setup).toContainText('Running the Setup script');
  await expect(setup).toContainText('Progress: resolved 412');
  await setup.getByRole('button', { name: 'Cancel' }).click();
  await expect(setup).toContainText('Setup cancelled');
  expect(cancelled).toBe(1);
});

test('New Session starts in the Repo’s default workspace and leaves hidden Repos out (15, 22)', async ({ page }) => {
  await session(page, {
    repos: [
      repo({ default_workspace_mode: 'folder', pinned_at: NOW }),
      repo({ id: 'r3', name: 'legacy-billing', path: '/work/legacy-billing', hidden_at: NOW }),
    ],
  });
  await page.route('**/api/repos/r1/branches', (route) =>
    route.fulfill({ json: { data: [{ name: 'main', current: true, remote: false, has_open_pr: false }] } }),
  );
  const created: Sent[] = [];
  await page.route(/\/api\/sessions$/, (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    created.push(route.request().postDataJSON() as Sent);
    return route.fulfill({ status: 201, json: { data: fakeSession({ id: 's9', workspace_mode: 'folder' }) } });
  });
  await open(page, '/sessions');
  await page.getByRole('button', { name: '+ New' }).click();
  await page.getByRole('button', { name: 'Repo for a new Session' }).click();
  await expect(page.getByRole('option', { name: /orders-api/ })).toBeVisible();
  await expect(page.getByRole('option', { name: /legacy-billing/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Workspace for a new Session in orders-api' })).toContainText(
    'Repo folder',
  );
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect.poll(() => created).toEqual([{ repo_id: 'r1', branch: 'main', workspace_mode: 'folder' }]);
});

test('a Repo’s settings pin, colour and group it, and the Repos page lists the group as a heading (21, 22)', async ({
  page,
}) => {
  let repos = [repo(), repo({ id: 'r2', name: 'admin-panel', path: '/work/admin-panel', group_name: 'Back office' })];
  const patches: unknown[] = [];
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: repos, meta: { next_cursor: null } } }));
  await page.route(/\/api\/repos\/r[12]$/, (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    const id = route.request().url().split('/').at(-1);
    const body = route.request().postDataJSON() as Record<string, unknown>;
    patches.push(body);
    const change = {
      ...('pinned' in body ? { pinned_at: body.pinned ? NOW : null } : {}),
      ...('color' in body ? { color: body.color } : {}),
      ...('group_name' in body ? { group_name: body.group_name } : {}),
    };
    repos = repos.map((one) => (one.id === id ? { ...one, ...change } : one));
    return route.fulfill({ json: { data: repos.find((one) => one.id === id) } });
  });
  await open(page, '/repos');
  await expect(page.getByRole('region', { name: 'Repo group Back office' })).toContainText('admin-panel');

  await page.getByRole('button', { name: 'orders-api settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'orders-api settings' });
  await dialog.getByRole('switch', { name: 'Pin' }).click();
  await dialog.getByRole('button', { name: '#30a46c' }).click();
  await dialog.getByRole('button', { name: 'Repo group' }).click();
  await page.getByRole('option', { name: 'Back office' }).click();
  await dialog.getByRole('button', { name: 'Done' }).click();
  expect(patches).toEqual([{ pinned: true }, { color: '#30a46c' }, { group_name: 'Back office' }]);
  const group = page.getByRole('region', { name: 'Repo group Back office' });
  await expect(group.getByRole('listitem')).toHaveText([/orders-api/, /admin-panel/]);
});

test('a clone shows git’s progress, Cancel stops it, and Retry clones again (26)', async ({ page }) => {
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket('**/ws', (ws) => {
    socket = ws;
  });
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [], meta: { next_cursor: null } } }));
  await page.route('**/api/settings', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const real = await route.fetch();
    const body = (await real.json()) as { data: Record<string, unknown> };
    return route.fulfill({ json: { data: { ...body.data, repos: { clone_folder: '/work/clones' } } } });
  });
  const clones: Sent[] = [];
  await page.route('**/api/repos/clone', (route) => {
    clones.push(route.request().postDataJSON() as Sent);
    // Never answers: the clone runs until Cancel.
  });
  const cancelled: string[] = [];
  await page.route(/\/api\/repos\/clones\/[^/]+$/, (route) => {
    cancelled.push(route.request().url().split('/').at(-1) ?? '');
    return route.fulfill({ status: 204, body: '' });
  });
  await open(page, '/repos');
  await page.getByRole('textbox', { name: 'Repository URL' }).fill('https://github.com/example/ledger');
  await page.getByRole('button', { name: 'Clone & import' }).click();
  await expect.poll(() => clones.length).toBe(1);
  const cloneId = String(clones[0]?.clone_id);
  socket?.send(
    JSON.stringify({
      event: 'repo.clone_progressed',
      at: new Date().toISOString(),
      data: { clone_id: cloneId, phase: 'Receiving objects', percent: 42 },
    }),
  );
  await expect(page.getByRole('status').filter({ hasText: 'Receiving objects 42%' })).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Clone progress' })).toHaveAttribute('aria-valuenow', '42');

  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('Clone cancelled. Nothing was imported.')).toBeVisible();
  expect(cancelled).toEqual([cloneId]);
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect.poll(() => clones.length).toBe(2);
  expect(clones[1]).toMatchObject({ url: 'https://github.com/example/ledger' });
  expect(clones[1]?.clone_id).not.toBe(cloneId);
});

test('Settings › Worktrees sets the default workspace and Branch naming (14, 15)', async ({ page }) => {
  const patches: Record<string, unknown>[] = [];
  let saved: Record<string, unknown> = {};
  await page.route('**/api/settings', async (route) => {
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      patches.push(body);
      saved = { ...saved, ...body };
      return route.fulfill({ json: { data: saved } });
    }
    const real = await route.fetch();
    const body = (await real.json()) as { data: Record<string, unknown> };
    return route.fulfill({ json: { data: { ...body.data, ...saved } } });
  });
  await open(page, '/settings?tab=worktrees');
  await page.getByRole('button', { name: 'Default workspace' }).click();
  await page.getByRole('option', { name: /Repo folder/ }).click();
  // Prefix is already the naming, so picking it again saves nothing.
  await page.getByRole('button', { name: 'Branch naming' }).click();
  await page.getByRole('option', { name: /Prefix/ }).click();
  const prefix = page.getByRole('textbox', { name: 'Branch prefix' });
  await prefix.fill('team');
  await expect(page.getByRole('alert')).toContainText('ending in / or -');
  await prefix.fill('team/');
  await prefix.press('Enter');
  await page.getByRole('button', { name: 'Branch naming' }).click();
  await page.getByRole('option', { name: /Semantic/ }).click();
  await expect
    .poll(() => patches)
    .toEqual([
      { default_workspace_mode: 'folder' },
      { branch_naming: { mode: 'prefix', prefix: 'team/' } },
      { branch_naming: { mode: 'semantic', prefix: 'team/' } },
    ]);
});
