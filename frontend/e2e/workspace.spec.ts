import { readFileSync } from 'node:fs';
import { expect, type Page, test, type WebSocketRoute } from '@playwright/test';
import { type FakeSession, fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-10-31T10:00:00.000Z';

const repo = (id: string, name: string, sessionCount = 0) => ({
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
  session_count: sessionCount,
});

const session = (id: string, repoId: string, title: string, state: FakeSession['state'] = 'idle', branch = 'main') =>
  fakeSession({
    id,
    title,
    repo_id: repoId,
    branch,
    pull_requests: [] as { number: number; url: string; branch: string }[],
    state,
    created_at: NOW,
    last_active_at: NOW,
  });

const repoRoutes = async (page: Page, repos: ReturnType<typeof repo>[], sessions: ReturnType<typeof session>[]) => {
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: repos, meta: { next_cursor: null } } }));
  await page.route(/\/api\/sessions\?kind=repo/, (route) => route.fulfill({ json: { data: sessions } }));
};

test('Sessions list by what needs you, then running, then idle; a long idle list shortens and a group folds', async ({
  page,
}) => {
  const idle = Array.from({ length: 9 }, (_, n) => session(`i${n}`, 'r1', `idle job ${n}`));
  await repoRoutes(
    page,
    [repo('r1', 'analytics'), repo('r2', 'apis'), repo('r3', 'artifacts')],
    [
      session('w1', 'r1', 'approve the push', 'waiting_approval'),
      session('s5', 'r1', 'long job', 'working', 'feature/jobs'),
      ...idle,
      session('s7', 'r2', 'check domain'),
    ],
  );
  await page.goto(`${daemon.url}/sessions#token=${daemon.token}`);

  const needs = page.getByRole('region', { name: 'Needs you' });
  const running = page.getByRole('region', { name: 'Running' });
  const idleGroup = page.getByRole('region', { name: 'Idle' });
  await expect(needs.getByRole('listitem')).toHaveText([/analytics.*approval.*approve the push/]);
  await expect(running.getByRole('listitem')).toHaveText([/analytics.*Working.*long job.*feature\/jobs/]);
  // Eight idle Sessions show; the other two wait behind "Show 2 more". Artifacts has none and does not appear.
  await expect(idleGroup.getByRole('listitem')).toHaveCount(9);
  await expect(page.getByText('artifacts')).toHaveCount(0);
  await idleGroup.getByRole('button', { name: 'Show 2 more' }).click();
  await expect(idleGroup.getByRole('listitem')).toHaveCount(11);
  await idleGroup.getByRole('button', { name: 'Show fewer' }).click();
  await expect(idleGroup.getByRole('listitem')).toHaveCount(9);

  // A folded group keeps its header and count, and stays folded through a reload.
  await page.getByRole('button', { name: 'Fold Idle' }).click();
  await expect(idleGroup.getByRole('listitem')).toHaveCount(0);
  await expect(idleGroup).toContainText('10');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Fold Idle' })).toHaveAttribute('aria-expanded', 'false');
  await expect(running.getByRole('listitem')).toHaveCount(1);
  await page.getByRole('button', { name: 'Fold Idle' }).click();
  await expect(idleGroup.getByRole('listitem')).toHaveCount(9);
});

test("a Session row shows its pull requests and, on hover, a card with each one's title and state", async ({
  page,
}) => {
  const opened = [
    { number: 138, url: 'https://example.com/pull/138', branch: 'feature/sandbox' },
    { number: 136, url: 'https://example.com/pull/136', branch: 'feature/header' },
  ];
  await repoRoutes(
    page,
    [repo('r1', 'ops-console')],
    [{ ...session('s1', 'r1', 'Spec: privacy docs', 'idle', 'feature/sandbox'), pull_requests: opened }],
  );
  const listed = (state: string, numbers: [number, string][]) => ({
    data: numbers.map(([number, title]) => ({
      repo_id: 'r1',
      host: 'github',
      slug: 'example/ops-console',
      number,
      url: `https://example.com/pull/${number}`,
      title,
      author: 'ananth',
      branch: `b${number}`,
      base_branch: 'main',
      head_sha: 'abc',
      state,
      review_state: 'none',
      approved_by: [],
      checks: 'none',
      additions: 1,
      deletions: 1,
      opened_at: NOW,
      merged_at: null,
      is_mine: true,
      by_agent: false,
      comment_count: 0,
      resolved_count: 0,
      agent_session_id: null,
      latest_agent_review: null,
    })),
    meta: { synced_at: NOW, stale: false, next_cursor: null },
  });
  await page.route(/\/api\/pull-requests\?repo_id=r1&state=open/, (route) =>
    route.fulfill({ json: listed('open', [[138, 'Run sandbox: a Loopback switch']]) }),
  );
  await page.route(/\/api\/pull-requests\?repo_id=r1&state=merged/, (route) =>
    route.fulfill({ json: listed('merged', [[136, 'Monitor header on one line']]) }),
  );
  await page.route(/\/api\/pull-requests\?repo_id=r1&state=closed/, (route) =>
    route.fulfill({ json: listed('closed', []) }),
  );
  await page.goto(`${daemon.url}/sessions#token=${daemon.token}`);

  const row = page.getByRole('listitem').filter({ hasText: 'Spec: privacy docs' });
  await expect(row).toContainText('+2');
  await expect(row).toContainText('Opus');
  await expect(row).toContainText('feature/sandbox');
  await row.getByRole('button').hover();
  const card = page.getByRole('tooltip').filter({ hasText: 'Spec: privacy docs' });
  await expect(card).toContainText('#138');
  await expect(card).toContainText('Run sandbox: a Loopback switch');
  await expect(card).toContainText('#136');
  await expect(card).toContainText('Monitor header on one line');
});

test('+ New picks a Repo and a branch, or no Repo, and starts a Session there', async ({ page }) => {
  await repoRoutes(page, [repo('r1', 'analytics'), repo('r2', 'apis')], [session('s1', 'r2', 'check domain')]);
  await page.route('**/api/repos/*/branches', (route) =>
    route.fulfill({
      json: {
        data: [
          { name: 'main', current: true, remote: false, has_open_pr: false },
          { name: 'release', current: false, remote: false, has_open_pr: true },
        ],
      },
    }),
  );
  const started: unknown[] = [];
  await page.route('**/api/sessions', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    started.push(route.request().postDataJSON());
    return route.fulfill({ json: { data: session('s9', 'r1', 'new one', 'idle', 'release') } });
  });
  await page.goto(`${daemon.url}/sessions#token=${daemon.token}`);

  const branch = page.getByRole('button', { name: 'Branch for a new Session in analytics' });
  await expect(branch).toHaveCount(0);
  await page.getByRole('button', { name: '+ New' }).click();
  await branch.click();
  await expect(page.getByRole('option', { name: /^main/ })).toContainText('checked out');
  // The search narrows the branches as it is typed.
  await page.getByRole('searchbox', { name: /Search Branch for a new Session/ }).fill('rel');
  // The one branch that matches, and the offer to make a branch of that name.
  await expect(page.getByRole('option')).toHaveCount(2);
  await expect(page.getByRole('option', { name: /^Create rel/ })).toBeVisible();
  await page.getByRole('option', { name: /^release/ }).click();
  await expect(branch).toContainText('release');
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect.poll(() => started).toEqual([{ repo_id: 'r1', branch: 'release' }]);

  // With no Repo there is no branch to pick.
  await page.getByRole('button', { name: '+ New' }).click();
  await page.getByRole('button', { name: 'Repo for a new Session' }).click();
  await page.getByRole('option', { name: /^No Repo/ }).click();
  await expect(page.getByRole('button', { name: /^Branch for a new Session/ })).toHaveCount(0);
});

test('+ New starts on a branch only origin has, or on a new branch typed into the list', async ({ page }) => {
  await repoRoutes(page, [repo('r1', 'analytics')], []);
  await page.route('**/api/repos/*/branches', (route) =>
    route.fulfill({
      json: {
        data: [
          { name: 'main', current: true, remote: false, has_open_pr: false },
          { name: 'teammate-fix', current: false, remote: true, has_open_pr: false },
        ],
      },
    }),
  );
  const started: unknown[] = [];
  await page.route('**/api/sessions', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    started.push(route.request().postDataJSON());
    return route.fulfill({ json: { data: session('s9', 'r1', 'new one', 'idle', 'main') } });
  });
  await page.goto(`${daemon.url}/sessions#token=${daemon.token}`);

  const branch = page.getByRole('button', { name: 'Branch for a new Session in analytics' });
  await page.getByRole('button', { name: '+ New' }).click();
  await branch.click();
  await expect(page.getByRole('option', { name: /^teammate-fix/ })).toContainText('on origin');
  await page.getByRole('option', { name: /^teammate-fix/ }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect.poll(() => started).toEqual([{ repo_id: 'r1', branch: 'teammate-fix', from_origin: true }]);

  await page.getByRole('button', { name: '+ New' }).click();
  await branch.click();
  await page.getByRole('searchbox', { name: /Search Branch for a new Session/ }).fill('brand-new');
  await page.getByRole('option', { name: /Create brand-new/ }).click();
  await expect(branch).toContainText('brand-new');
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect.poll(() => started.at(-1)).toEqual({ repo_id: 'r1', branch: 'brand-new', new_branch: true });
});

test('the state chips, the Repo filter and a search narrow the list; a search matches Repo, branch and title', async ({
  page,
}) => {
  await repoRoutes(
    page,
    [repo('r1', 'analytics'), repo('r2', 'apis')],
    [
      session('s1', 'r1', 'fix login'),
      session('s2', 'r1', 'audit queries', 'waiting_input'),
      session('s3', 'r1', 'long job', 'working'),
      session('s7', 'r2', 'check domain', 'idle', 'feature/dns'),
    ],
  );
  await page.goto(`${daemon.url}/sessions#token=${daemon.token}`);
  const list = page.locator('aside').filter({ has: page.getByRole('heading', { name: 'Sessions', level: 2 }) });

  const states = list.getByRole('group', { name: 'Session state' });
  await expect(states.getByRole('button', { name: 'All', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await states.getByRole('button', { name: 'Needs you 1' }).click();
  await expect(list.getByRole('listitem')).toHaveText([/audit queries/]);
  await states.getByRole('button', { name: 'Running 1' }).click();
  await expect(list.getByRole('listitem')).toHaveText([/long job/]);
  await states.getByRole('button', { name: 'All', exact: true }).click();

  await list.getByRole('button', { name: /Filter by Repo/ }).click();
  await page.getByRole('option', { name: /^apis/ }).click();
  await expect(list.getByRole('listitem')).toHaveText([/check domain/]);
  await list.getByRole('button', { name: /Filter by Repo/ }).click();
  await page.getByRole('option', { name: /^All Repos/ }).click();
  await expect(list.getByRole('listitem')).toHaveCount(4);

  const search = page.getByRole('searchbox', { name: 'Search Sessions' });
  await search.fill('dns');
  await expect(list.getByRole('listitem')).toHaveText([/check domain/]);
  await search.fill('Analytics');
  await expect(list.getByRole('listitem')).toHaveCount(3);
  await search.fill('nothing like it');
  await expect(page.getByText('No Session matches “nothing like it”.')).toBeVisible();
  await search.fill('');
  await expect(list.getByRole('listitem')).toHaveCount(4);
});

test('the heading and search stay in view while the Sessions list scrolls', async ({ page }) => {
  const sessions = Array.from({ length: 30 }, (_, n) => session(`s${n}`, 'r1', `job ${n}`));
  await page.setViewportSize({ width: 1280, height: 600 });
  await repoRoutes(page, [repo('r1', 'analytics')], sessions);
  await page.goto(`${daemon.url}/sessions#token=${daemon.token}`);
  const search = page.getByRole('searchbox', { name: 'Search Sessions' });
  const heading = page.getByRole('heading', { name: 'Sessions', level: 2 });
  await page.getByRole('button', { name: 'Show 22 more' }).click();
  await expect(page.getByText('job 29', { exact: true })).toHaveCount(1);

  await page.getByText('job 29', { exact: true }).scrollIntoViewIfNeeded();
  await expect(heading).toBeInViewport();
  await expect(search).toBeInViewport();
});

test('removing a Repo with Sessions asks whether to keep or delete them', async ({ page }) => {
  const removed: string[] = [];
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'analytics', 2), repo('r2', 'apis')], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/repos\/r\d/, (route) => {
    removed.push(new URL(route.request().url()).pathname + new URL(route.request().url()).search);
    return route.fulfill({ status: 204 });
  });
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Repos' }).click();
  const drawer = page.getByRole('main');

  const analytics = drawer.getByRole('listitem', { name: 'analytics' });
  await analytics.getByRole('button', { name: 'Remove' }).click();
  await expect(analytics).toContainText('It has 2 Sessions');
  await analytics.getByRole('button', { name: 'Keep Sessions' }).click();
  await expect.poll(() => removed).toEqual(['/api/repos/r1?sessions=keep']);

  const apis = drawer.getByRole('listitem', { name: 'apis' });
  await apis.getByRole('button', { name: 'Remove' }).click();
  await expect(apis.getByRole('button', { name: 'Keep Sessions' })).toHaveCount(0);
  await apis.getByRole('button', { name: 'Remove' }).click();
  await expect.poll(() => removed).toEqual(['/api/repos/r1?sessions=keep', '/api/repos/r2']);
});

test('Stop ends a run waiting on the operator, and Delete waits until it has', async ({ page }) => {
  let state: FakeSession['state'] = 'waiting_input';
  const stops: string[] = [];
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'apis', 1)], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({ json: { data: [session('s1', 'r1', 'GET /v3/products failing', state)] } }),
  );
  await page.route('**/api/sessions/s1/messages', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/sessions/s1/stop', (route) => {
    stops.push(route.request().method());
    state = 'idle';
    return route.fulfill({ status: 204 });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const card = page.getByRole('complementary', { name: 'Session' });
  await expect(card.getByRole('button', { name: 'Delete' })).toBeDisabled();
  // The Session's row in the list stops it too, from its hover.
  await expect(page.getByRole('button', { name: 'Stop GET /v3/products failing' })).toBeAttached();
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect.poll(() => stops).toEqual(['POST']);
  await expect(page.getByRole('button', { name: /^Stop/ })).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Delete' })).toBeEnabled();
});

test('deleting a Session forgets its Draft, files, picks and edits in this browser, and leaves other Sessions’', async ({
  page,
}) => {
  await repoRoutes(
    page,
    [repo('r1', 'apis', 2)],
    [session('s1', 'r1', 'engage platform'), session('s2', 'r1', 'other')],
  );
  await page.route('**/api/sessions/s1/messages', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/sessions/s1', (route) =>
    route.request().method() === 'DELETE' ? route.fulfill({ status: 204 }) : route.fallback(),
  );
  const file = [{ name: 'shot.png', path: '/data/attachments/s1/a.png', size: 3, type: 'image/png' }];
  const kept: Record<string, unknown> = {
    'workspace.draft.session.s1': 'half a thought',
    'workspace.attachments.s1': file,
    'workspace.element-picks.s1': [],
    'browser.element-picks.s1': [],
    'workspace.edit.s1.u1': { text: 'edited', skills: [], carried: [], error: null },
    'workspace.edit-attachments.s1.u1': file,
    'workspace.edit-picks.s1.u1': [],
    'workspace.draft.session.s2': 'keep me',
  };
  await page.addInitScript((values) => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    for (const [key, value] of Object.entries(values))
      localStorage.setItem(`ops-console:${key}`, JSON.stringify(value));
  }, kept);
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const card = page.getByRole('complementary', { name: 'Session' });
  await card.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog', { name: 'Delete this Session?' }).getByRole('button', { name: 'Delete' }).click();
  await expect
    .poll(() =>
      page.evaluate(() => Object.keys(localStorage).filter((key) => /^ops-console:.*\.s[12](\.|$)/.test(key))),
    )
    .toEqual(['ops-console:workspace.draft.session.s2']);
});

test('every message the operator sent copies; the last one edits, reverts the files and runs again', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const said = (id: string, role: string, text: string) => ({
    id,
    role,
    status: 'done',
    parts: [{ kind: 'text', text }],
    created_at: NOW,
  });
  const edits: { url: string; body: unknown }[] = [];
  let answer = () => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'apis', 1)], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({ json: { data: [session('s1', 'r1', 'engage platform')] } }),
  );
  await page.route('**/api/sessions/s1/messages', (route) =>
    route.fulfill({
      json: {
        data: [
          said('u1', 'user', 'hello'),
          said('a1', 'agent', 'Hello again!'),
          said('u2', 'user', 'explain the engage platform integration'),
          said('a2', 'agent', 'It posts orders to Engage.'),
        ],
      },
    }),
  );
  await page.route('**/api/sessions/s1/messages/*/edit', async (route) => {
    edits.push({ url: route.request().url(), body: route.request().postDataJSON() });
    await answered;
    return route.fulfill({
      status: 202,
      json: {
        data: {
          message_id: 'm3',
          reverted: { files: ['src/engage.ts'], insertions: 4, deletions: 2 },
          revert_error: null,
        },
      },
    });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const mine = page.getByRole('listitem', { name: 'Your message' });
  await expect(mine).toHaveCount(2);
  await expect(mine.first().getByRole('button', { name: 'Edit' })).toHaveCount(0);
  await mine.first().hover();
  await mine.first().getByRole('button', { name: 'Copy message' }).click();
  await expect(mine.first().getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('hello');

  await mine.last().hover();
  await mine.last().getByRole('button', { name: 'Edit' }).click();
  const box = mine.last().getByRole('textbox', { name: 'Edit message' });
  await expect(box).toHaveText('explain the engage platform integration');
  await box.fill('explain the engage webhook only');
  await mine.last().getByRole('button', { name: 'Revert and rerun' }).click();

  // The box closes at the click and the edited prompt takes the old one's place, before the daemon answers.
  await expect(box).toHaveCount(0);
  await expect(mine.last()).toContainText('explain the engage webhook only');
  await expect(page.getByText('It posts orders to Engage.')).toHaveCount(0);
  await expect.poll(() => edits.length).toBe(1);
  answer();
  expect(edits).toEqual([
    {
      url: expect.stringMatching(/\/api\/sessions\/s1\/messages\/u2\/edit$/),
      body: { text: 'explain the engage webhook only' },
    },
  ]);
  await expect(page.getByRole('status')).toHaveText(/Put back 1 file \(\+4 −2\): src\/engage\.ts/);
  await expect(box).toHaveCount(0);
});

test('the edit box is the message box: the prompt’s files as chips, the $ menu, and a draft that outlives a page switch', async ({
  page,
}) => {
  const edits: { text: string; skill?: unknown }[] = [];
  await repoRoutes(page, [repo('r1', 'apis', 1)], [session('s1', 'r1', 'engage platform')]);
  await page.route(/\/api\/skill-menu\?.*/, (route) =>
    route.fulfill({
      json: {
        data: { items: [{ kind: 'builtin', name: 'pr', description: 'Use when writing a PR body.', pack: null }] },
      },
    }),
  );
  await page.route('**/api/sessions/s1/messages', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'u1',
            role: 'user',
            status: 'done',
            created_at: NOW,
            parts: [
              {
                kind: 'text',
                text: '[📎 shot.png] why is this red?\n\nAttached files (open each with the Read tool):\n- shot.png: /data/attachments/s1/a.png (image/png, 3 KB)',
              },
            ],
          },
          { id: 'a1', role: 'agent', status: 'done', created_at: NOW, parts: [{ kind: 'text', text: 'A bad token.' }] },
        ],
      },
    }),
  );
  await page.route('**/api/sessions/s1/messages/u1/edit', (route) => {
    edits.push(route.request().postDataJSON());
    return route.fulfill({
      status: 202,
      json: { data: { message_id: 'u2', reverted: { files: [], insertions: 0, deletions: 0 }, revert_error: null } },
    });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const mine = page.getByRole('listitem', { name: 'Your message' });
  await mine.hover();
  await mine.getByRole('button', { name: 'Edit from here' }).click();
  const box = mine.getByRole('textbox', { name: 'Edit message' });
  // The file sits in the words as a chip; the list of paths the agent read is not text to edit.
  await expect(box.locator('[data-mention="[📎 shot.png]"]')).toBeVisible();
  await expect(box).not.toContainText('Attached files');
  await box.press('End');
  await box.pressSequentially(' $p');
  await expect(page.getByRole('listbox')).toContainText('pr');
  // The edit box sits near the top of the conversation: the menu opens where it has room and shows whole.
  await expect(page.getByRole('listbox')).toBeInViewport({ ratio: 1 });
  await box.press('Escape');
  for (let n = 0; n < 3; n++) await box.press('Backspace');
  await box.pressSequentially(' in dark mode');

  // Away to another page and back: the edit is open with what was typed.
  await page.getByRole('navigation', { name: 'Ops Console' }).getByRole('link', { name: 'Pull requests' }).click();
  await page.goBack();
  await expect(box).toBeVisible();
  await expect(box).toContainText('why is this red? in dark mode');
  await expect(box.locator('[data-mention="[📎 shot.png]"]')).toBeVisible();

  await mine.getByRole('button', { name: 'Revert and rerun' }).click();
  await expect
    .poll(() => edits)
    .toEqual([
      {
        text: '[📎 shot.png] why is this red? in dark mode\n\nAttached files (open each with the Read tool):\n- shot.png: /data/attachments/s1/a.png (image/png, 3 KB)',
      },
    ]);
  // A rerun forgets the edit: a reload shows the prompt, not the box.
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Edit message' })).toHaveCount(0);
});

test('Delete takes the stopped last prompt and its reply away after asking, and says what was put back', async ({
  page,
}) => {
  let deleted: string | null = null;
  const said = (id: string, role: string, text: string) => ({
    id,
    role,
    status: 'done',
    parts: [{ kind: 'text', text }],
    created_at: NOW,
  });
  await repoRoutes(page, [repo('r1', 'apis', 1)], [session('s1', 'r1', 'engage platform')]);
  await page.route('**/api/sessions/s1/messages', (route) =>
    route.fulfill({
      json: {
        data: [
          said('u1', 'user', 'hello'),
          said('a1', 'agent', 'Hello again!'),
          ...(deleted ? [] : [said('u2', 'user', 'rewrite the engage client'), said('a2', 'agent', 'Stopped.')]),
        ],
      },
    }),
  );
  // The prompt's run was stopped: the tray lists it with Play until the prompt is deleted.
  await page.route('**/api/agent-runs', (route) =>
    route.fulfill({
      json: {
        data: deleted
          ? []
          : [
              {
                session: session('s1', 'r1', 'engage platform'),
                running: false,
                outcome: 'stopped',
                started_at: NOW,
                finished_at: NOW,
                can_resume: true,
                can_retry: true,
                subagents: [],
                health: 'stopped',
                health_reason: 'Stopped',
                activity: null,
                cost_usd: null,
                tokens: null,
                usage: null,
                limit: null,
                split: [],
              },
            ],
      },
    }),
  );
  await page.route('**/api/sessions/s1/messages/u2', (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    deleted = 'u2';
    return route.fulfill({
      json: { data: { reverted: { files: ['src/engage.ts'], insertions: 3, deletions: 9 }, revert_error: null } },
    });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const mine = page.getByRole('listitem', { name: 'Your message' });
  await expect(mine).toHaveCount(2);
  const play = page.getByRole('button', { name: 'Play' });
  await expect(play).toBeVisible();
  await expect(mine.first().getByRole('button', { name: 'Delete prompt' })).toHaveCount(0);
  await mine.last().hover();
  await mine.last().getByRole('button', { name: 'Delete prompt' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Delete this prompt?' });
  await expect(dialog).toContainText(
    "Deletes this prompt and the agent's reply after it. Files the agent edited since are put back.",
  );
  await dialog.getByRole('button', { name: 'Delete' }).click();

  await expect(mine).toHaveCount(1);
  await expect(page.getByText('Stopped.')).toHaveCount(0);
  // The stopped run went with its prompt: nothing to play.
  await expect(play).toHaveCount(0);
  expect(deleted).toBe('u2');
  const note = page.getByRole('status').filter({ hasText: 'Put back 1 file' });
  await expect(note).toHaveText(/Put back 1 file \(\+3 −9\): src\/engage\.ts/);
  // The note hides on its own after three seconds.
  await expect(note).toHaveCount(0, { timeout: 6000 });
});

test('files picked, pasted or dropped on the message box upload, sit in the text as chips and go with the message', async ({
  page,
}) => {
  const uploads: string[] = [];
  let sent: { text: string } | null = null;
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'apis', 1)], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({ json: { data: [session('s1', 'r1', 'engage platform')] } }),
  );
  await page.route(/\/api\/sessions\/s1\/attachments/, (route) => {
    const name = new URL(route.request().url()).searchParams.get('name') ?? '';
    uploads.push(name);
    return route.fulfill({
      status: 201,
      json: {
        data: {
          name,
          path: `/data/attachments/s1/${uploads.length}.bin`,
          size: 2048,
          type: TYPE_OF[name] ?? 'text/plain',
        },
      },
    });
  });
  await page.route('**/api/sessions/s1/messages', (route) => {
    if (route.request().method() === 'POST') {
      sent = route.request().postDataJSON();
      return route.fulfill({ status: 202, json: { data: { message_id: 'm1' } } });
    }
    return route.fulfill({ json: { data: [] } });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const box = page.getByRole('textbox', { name: 'Message' });
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'app.log', mimeType: 'text/plain', buffer: Buffer.from('boom') });
  await box.evaluate((element) => {
    const data = new DataTransfer();
    data.items.add(new File(['png'], 'shot.png', { type: 'image/png' }));
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await box.evaluate((element) => {
    const data = new DataTransfer();
    data.items.add(new File(['{}'], 'order.json', { type: 'application/json' }));
    element.dispatchEvent(new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true }));
    element.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
  });
  // Each file is a chip in the text, where the cursor was, in the order it was added; no row above the box.
  const row = page.getByRole('list', { name: 'Files to send' });
  const chip = (name: string) => box.locator(`[data-mention="[📎 ${name}]"]`);
  await expect(chip('app.log')).toBeVisible();
  await expect(chip('shot.png')).toBeVisible();
  await expect(chip('order.json')).toBeVisible();
  await expect(row).toHaveCount(0);
  expect(uploads).toEqual(['app.log', 'shot.png', 'order.json']);

  // Files and their chips stay with the Session through a reload.
  await page.reload();
  await expect(chip('app.log')).toBeVisible();

  // Backspace takes the chip out of the text; its file stays in the message, in the row above the box, until its ×.
  await box.click();
  await box.press('End');
  await box.press('Backspace');
  await box.press('Backspace');
  await expect(chip('order.json')).toHaveCount(0);
  await expect(row.locator('[data-file="order.json"]')).toBeVisible();
  await page.reload();
  await expect(row.locator('[data-file="order.json"]')).toBeVisible();
  await row.getByRole('button', { name: 'Remove order.json' }).click();
  await expect(row).toHaveCount(0);
  // The × on a chip in the text takes that one file out, and leaves the others.
  await box.getByRole('button', { name: 'Remove shot.png' }).click();
  await expect(chip('shot.png')).toHaveCount(0);
  await expect(row).toHaveCount(0);
  await expect(chip('app.log')).toBeVisible();
  await box.click();
  await box.press('End');
  await box.pressSequentially('why does this fail?');
  await box.press('Enter');
  await expect
    .poll(() => sent?.text)
    .toBe(
      '[📎 app.log] why does this fail?\n\nAttached files (open each with the Read tool):\n- app.log: /data/attachments/s1/1.bin (text/plain, 2 KB)',
    );
  await expect(row).toHaveCount(0);
});

test('a file still uploading when the operator leaves the page is in the message on return', async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let sent: { text: string } | null = null;
  await repoRoutes(page, [repo('r1', 'apis', 1)], [session('s1', 'r1', 'engage platform')]);
  await page.route(/\/api\/sessions\/s1\/attachments/, async (route) => {
    await held;
    return route.fulfill({
      status: 201,
      json: { data: { name: 'shot.png', path: '/data/attachments/s1/1.png', size: 2048, type: 'image/png' } },
    });
  });
  await page.route('**/api/sessions/s1/messages', (route) => {
    if (route.request().method() === 'POST') {
      sent = route.request().postDataJSON();
      return route.fulfill({ status: 202, json: { data: { message_id: 'm1' } } });
    }
    return route.fulfill({ json: { data: [] } });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await box.evaluate((element) => {
    const data = new DataTransfer();
    data.items.add(new File(['png'], 'shot.png', { type: 'image/png' }));
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(box.locator('[data-mention="[📎 shot.png]"]')).toBeVisible();

  // The upload ends while another page is open.
  await page.getByRole('navigation', { name: 'Ops Console' }).getByRole('link', { name: 'Pull requests' }).click();
  const uploaded = page.waitForResponse(/\/api\/sessions\/s1\/attachments/);
  release();
  await uploaded;
  await page.goBack();
  await expect(box.locator('[data-mention="[📎 shot.png]"]')).toBeVisible();
  // And it is kept: a reload still has it.
  await page.reload();
  await expect(box.locator('[data-mention="[📎 shot.png]"]')).toBeVisible();
  await box.click();
  await box.press('End');
  await box.pressSequentially('see');
  await box.press('Enter');
  await expect
    .poll(() => sent?.text)
    .toBe(
      '[📎 shot.png] see\n\nAttached files (open each with the Read tool):\n- shot.png: /data/attachments/s1/1.png (image/png, 2 KB)',
    );
});

const TYPE_OF: Record<string, string> = {
  'shot.png': 'image/png',
  'clip.mp4': 'video/mp4',
  'voice.mp3': 'audio/mpeg',
  'report.pdf': 'application/pdf',
  'plan.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'data.csv': 'text/csv',
  'bundle.zip': 'application/zip',
  'blob.xyz': 'application/octet-stream',
};

test('every kind of file attaches as its own chip in the text; a file that fails or is empty leaves the others alone', async ({
  page,
}) => {
  const uploads: string[] = [];
  let sent: { text: string } | null = null;
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'apis', 1)], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({ json: { data: [session('s1', 'r1', 'engage platform')] } }),
  );
  await page.route(/\/api\/sessions\/s1\/attachments\?/, (route) => {
    const name = new URL(route.request().url()).searchParams.get('name') ?? '';
    uploads.push(name);
    if (name === 'bad.log') {
      return route.fulfill({
        status: 500,
        json: { error: { code: 'internal', message: 'The data folder is full' } },
      });
    }
    return route.fulfill({
      status: 201,
      json: { data: { name, path: `/data/attachments/s1/${uploads.length}.bin`, size: 3000, type: TYPE_OF[name] } },
    });
  });
  await page.route('**/api/sessions/s1/messages', (route) => {
    if (route.request().method() === 'POST') {
      sent = route.request().postDataJSON();
      return route.fulfill({ status: 202, json: { data: { message_id: 'm1' } } });
    }
    return route.fulfill({ json: { data: [] } });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const kinds: [string, string][] = [
    ['shot.png', 'image'],
    ['clip.mp4', 'video'],
    ['voice.mp3', 'audio'],
    ['report.pdf', 'document'],
    ['plan.docx', 'document'],
    ['data.csv', 'text'],
    ['bundle.zip', 'archive'],
    ['blob.xyz', 'file'],
  ];
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  );
  await page.locator('input[type=file]').setInputFiles([
    ...kinds.map(([name]) => ({
      name,
      mimeType: TYPE_OF[name] ?? 'application/octet-stream',
      buffer: name === 'shot.png' ? png : Buffer.from('bytes'),
    })),
    { name: 'bad.log', mimeType: 'text/plain', buffer: Buffer.from('boom') },
    { name: 'empty.txt', mimeType: 'text/plain', buffer: Buffer.alloc(0) },
  ]);

  const box = page.getByRole('textbox', { name: 'Message' });
  const row = page.getByRole('list', { name: 'Files to send' });
  for (const [name] of kinds) await expect(box.locator(`[data-mention="[📎 ${name}]"]`)).toBeVisible();
  // Only a file that failed stays in the row above the box, so its reason shows.
  await expect(row.getByRole('listitem')).toHaveCount(2);
  // A failed upload says why in its chip, an empty file is refused without going to the daemon.
  await expect(row.locator('[data-file="bad.log"]')).toContainText('The data folder is full');
  await expect(row.locator('[data-file="empty.txt"]')).toContainText('empty');
  expect(uploads).not.toContain('empty.txt');

  await row.locator('[data-file="bad.log"]').getByRole('button', { name: 'Remove bad.log' }).click();
  await row.locator('[data-file="empty.txt"]').getByRole('button', { name: 'Remove empty.txt' }).click();
  await expect(box.locator('[data-mention="[📎 bad.log]"]')).toHaveCount(0);
  await box.evaluate((element) => {
    element.focus();
    const end = document.createRange();
    end.selectNodeContents(element);
    end.collapse(false);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(end);
  });
  await page.keyboard.type('read these');
  await page.keyboard.press('Enter');
  await expect
    .poll(() => sent?.text)
    .toBe(
      [
        `${kinds.map(([name]) => `[📎 ${name}]`).join(' ')} read these`,
        '',
        'Attached files (open each with the Read tool):',
        '- shot.png: /data/attachments/s1/1.bin (image/png, 3 KB)',
        '- clip.mp4: /data/attachments/s1/2.bin (video/mp4, 3 KB)',
        '- voice.mp3: /data/attachments/s1/3.bin (audio/mpeg, 3 KB)',
        '- report.pdf: /data/attachments/s1/4.bin (application/pdf, 3 KB)',
        '- plan.docx: /data/attachments/s1/5.bin (application/vnd.openxmlformats-officedocument.wordprocessingml.document, 3 KB)',
        '- data.csv: /data/attachments/s1/6.bin (text/csv, 3 KB)',
        '- bundle.zip: /data/attachments/s1/7.bin (application/zip, 3 KB)',
        '- blob.xyz: /data/attachments/s1/8.bin (application/octet-stream, 3 KB)',
      ].join('\n'),
    );
});

test('a sent message shows its attached files as chips with their size', async ({ page }) => {
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'apis', 1)], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({ json: { data: [session('s1', 'r1', 'engage platform')] } }),
  );
  await page.route('**/api/sessions/s1/messages', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'm1',
            role: 'user',
            status: 'done',
            created_at: NOW,
            parts: [
              {
                kind: 'text',
                text: 'read these\n\nAttached files (open each with the Read tool):\n- clip.mp4: /data/attachments/s1/a.mp4 (video/mp4, 3 KB)\n- report.pdf: /data/attachments/s1/b.pdf (application/pdf, 1.2 MB)',
              },
            ],
          },
        ],
      },
    }),
  );
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  const files = page.getByRole('listitem', { name: 'Your message' }).getByRole('list', { name: 'Attached files' });
  await expect(files.getByRole('listitem')).toHaveCount(2);
  await expect(files.locator('[data-file="clip.mp4"]')).toContainText('3 KB');
  await expect(files.locator('[data-file="clip.mp4"]')).toHaveAttribute('data-kind', 'video');
  await expect(files.locator('[data-file="report.pdf"]')).toContainText('1.2 MB');
});

test('a long paste attaches as a .txt file, typing goes on, and a paste scrolls to its end', async ({ page }) => {
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'apis', 1)], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({ json: { data: [session('s1', 'r1', 'engage platform')] } }),
  );
  await page.route(/\/api\/sessions\/s1\/attachments\?/, (route) => {
    const name = new URL(route.request().url()).searchParams.get('name') ?? '';
    return route.fulfill({ status: 201, json: { data: { name, path: '/data/attachments/s1/1.txt', size: 60000 } } });
  });
  await page.route('**/api/sessions/s1/messages', (route) => route.fulfill({ json: { data: [] } }));
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const box = page.getByRole('textbox', { name: 'Message' });
  const paste = (text: string) =>
    box.evaluate((element, value) => {
      element.focus();
      const data = new DataTransfer();
      data.setData('text/plain', value);
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, text);

  // Past the limit the text is not drawn: it is a file, shown as a chip the operator can open.
  await paste('line of log\n'.repeat(5000));
  await expect(page.locator('[data-file="pasted-text.txt"]')).toBeVisible();
  // Only the card's first lines are in the box, not the 60,000 characters.
  expect(await box.evaluate((element) => element.textContent?.length ?? 0)).toBeLessThan(300);
  // The card shows the first lines, a PASTED badge and the size.
  await expect(page.locator('[data-file="pasted-text.txt"]')).toContainText('line of log line of log');
  await expect(page.locator('[data-file="pasted-text.txt"]')).toContainText('Pasted');
  await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled();

  // Within the limit it is text, and the box scrolls to the cursor after it.
  await box.evaluate((element) => element.replaceChildren());
  await box.evaluate((element) => element.dispatchEvent(new Event('input', { bubbles: true })));
  await paste(
    Array.from({ length: 800 }, (_, n) => `row ${n}`)
      .join('\n')
      .slice(0, 2900),
  );
  await expect.poll(() => box.evaluate((element) => element.scrollTop > 0)).toBe(true);
  expect(await box.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeLessThan(
    24,
  );

  // Typing goes on after a paste: more text, and a second long paste, never block the Send.
  await paste('x'.repeat(2900));
  await paste('y'.repeat(3100));
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled();
});

test('a pasted text card edits in a dialog, saves under the same name, and clears', async ({ page }) => {
  const uploads: string[] = [];
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'apis', 1)], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({ json: { data: [session('s1', 'r1', 'engage platform')] } }),
  );
  await page.route(/\/api\/sessions\/s1\/attachments\?/, (route) => {
    uploads.push(new URL(route.request().url()).searchParams.get('name') ?? '');
    return route.fulfill({
      status: 201,
      json: { data: { name: 'x', path: '/data/attachments/s1/1.txt', size: 4000 } },
    });
  });
  await page.route('**/api/sessions/s1/messages', (route) => route.fulfill({ json: { data: [] } }));
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const box = page.getByRole('textbox', { name: 'Message' });
  await box.evaluate((element) => {
    element.focus();
    const data = new DataTransfer();
    data.setData('text/plain', 'old text '.repeat(500));
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  const card = page.locator('[data-file="pasted-text.txt"]');
  await expect(card).toContainText('Pasted');
  await card.getByRole('button', { name: 'Edit pasted-text.txt' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit pasted-text.txt' });
  await dialog.getByRole('textbox').fill('new text');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(card).toContainText('new text');
  expect(uploads).toEqual(['pasted-text.txt', 'pasted-text.txt']);

  await card.getByRole('button', { name: 'Edit pasted-text.txt' }).click();
  await dialog.getByRole('button', { name: 'Clear' }).click();
  await expect(card).toHaveCount(0);
  // The corner × clears it too.
  await box.evaluate((element) => {
    const data = new DataTransfer();
    data.setData('text/plain', 'again '.repeat(700));
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await card.getByRole('button', { name: 'Remove pasted-text.txt' }).click();
  await expect(card).toHaveCount(0);
});

test('a file chip opens the file over the page, in the message box and in the conversation', async ({ page }) => {
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'apis', 1)], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({ json: { data: [session('s1', 'r1', 'engage platform')] } }),
  );
  await page.route('**/api/sessions/s1/messages', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'm1',
            role: 'user',
            status: 'done',
            created_at: NOW,
            parts: [
              {
                kind: 'text',
                text: 'see [📎 trace.log] here\n\nAttached files (open each with the Read tool):\n- trace.log: /data/attachments/s1/abc.log',
              },
            ],
          },
        ],
      },
    }),
  );
  await page.route('**/api/sessions/s1/diff', (route) =>
    route.fulfill({ json: { data: { branch: 'main', base: 'origin/main', additions: 0, deletions: 0, files: [] } } }),
  );
  await page.route('**/api/sessions/s1/attachments/abc.log', (route) =>
    route.fulfill({ status: 200, contentType: 'text/plain', body: 'TypeError: boom' }),
  );
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const message = page.getByRole('listitem', { name: 'Your message' });
  await expect(message).toContainText('see');
  // A branch that changes nothing has no Diff button.
  await expect(page.getByRole('button', { name: /^Diff/ })).toHaveCount(0);
  await message.getByRole('button', { name: 'trace.log' }).click();
  const viewer = page.getByRole('dialog', { name: 'trace.log' });
  await expect(viewer).toContainText('TypeError: boom');
  await viewer.getByRole('button', { name: 'Close' }).click();
  await expect(viewer).toHaveCount(0);

  const box = page.getByRole('textbox', { name: 'Message' });
  await box.evaluate((element) => {
    const data = new DataTransfer();
    data.items.add(new File(['hello there'], 'note.txt', { type: 'text/plain' }));
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  // A file in the box is a chip in the text; one click opens it.
  await box.locator('[data-mention="[📎 note.txt]"]').click();
  await expect(page.getByRole('dialog', { name: 'note.txt' })).toContainText('hello there');
});

test('the composer has no Repos icon; & lists the other Repos A to Z without its own and puts a chip in the message', async ({
  page,
}) => {
  await repoRoutes(
    page,
    [repo('r1', 'apis', 1), repo('r2', 'admin-panel'), repo('r3', 'artemis')],
    [session('s1', 'r1', 'engage platform')],
  );
  const sent: unknown[] = [];
  await page.route('**/api/sessions/s1/messages', (route) => {
    if (route.request().method() === 'POST') {
      sent.push(route.request().postDataJSON());
      return route.fulfill({ status: 202, json: { data: { message_id: 'm9' } } });
    }
    return route.fulfill({ json: { data: [] } });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  await expect(page.getByRole('button', { name: /^Repos:/ })).toHaveCount(0);
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.click();
  await page.keyboard.type('compare with &');
  const menu = page.getByRole('listbox', { name: 'Repos' });
  await expect(menu.getByRole('option')).toHaveText([/admin-panel/, /artemis/]);
  await page.keyboard.type('art');
  await page.keyboard.press('Enter');
  await expect(box.getByRole('img', { name: 'Repo artemis' })).toBeVisible();
  await page.keyboard.type('and &admin-panel ');
  await expect(box.getByRole('img', { name: 'Repo admin-panel' })).toBeVisible();
  // A word that is no other Repo, and a shell chain, stay text.
  await page.keyboard.type('&nope && x');
  await expect(box.getByRole('img', { name: /Repo nope/ })).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect.poll(() => sent).toEqual([{ text: 'compare with &artemis and &admin-panel &nope && x' }]);
});

test('a Repo opened with &name shows in the Session panel and closes from its chip there', async ({ page }) => {
  await repoRoutes(
    page,
    [repo('r1', 'apis', 1), repo('r2', 'admin-panel')],
    [{ ...session('s1', 'r1', 'engage platform'), extra_repo_ids: ['r2'] } as ReturnType<typeof session>],
  );
  await page.route('**/api/sessions/s1/messages', (route) => route.fulfill({ json: { data: [] } }));
  const patches: unknown[] = [];
  await page.route('**/api/sessions/s1', (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    const body = route.request().postDataJSON();
    patches.push(body);
    return route.fulfill({ json: { data: { ...session('s1', 'r1', 'engage platform'), ...body } } });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  const list = page
    .getByRole('complementary', { name: 'Session' })
    .getByRole('list', { name: 'Repos open to this Session' });
  await expect(list.getByRole('listitem')).toHaveText([/admin-panel/]);
  await list.getByRole('button', { name: 'Close admin-panel to this Session' }).click();
  await expect.poll(() => patches).toEqual([{ extra_repo_ids: [] }]);
});

/** A Session whose PATCHes the test reads; the reply is the Session with the change applied. */
async function routePatches(page: Page): Promise<unknown[]> {
  await repoRoutes(page, [repo('r1', 'apis', 1), repo('r2', 'admin-panel')], [session('s1', 'r1', 'engage platform')]);
  await page.route('**/api/sessions/s1/messages', (route) => route.fulfill({ json: { data: [] } }));
  const patches: unknown[] = [];
  let current = session('s1', 'r1', 'engage platform');
  await page.route('**/api/sessions/s1', (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    const body = route.request().postDataJSON();
    patches.push(body);
    current = { ...current, ...body };
    return route.fulfill({ json: { data: current } });
  });
  return patches;
}

test('one pill holds Model, Effort and Access, and no row under the message box is left', async ({ page }) => {
  const patches = await routePatches(page);
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const pill = page.getByRole('button', { name: 'Model, effort and access' });
  await expect(pill).toHaveText('Opus 5.5 Medium');
  // The toolbar's controls are 36 to 40 px, and the pill's text 14 px.
  const side = async (name: string | RegExp) => (await page.getByRole('button', { name }).boundingBox())?.width ?? 0;
  expect(await side('Attach files')).toBeGreaterThanOrEqual(36);
  expect(await pill.boundingBox().then((box) => box?.height ?? 0)).toBeGreaterThanOrEqual(36);
  expect(await pill.evaluate((node) => getComputedStyle(node).fontSize)).toBe('14px');
  await page.getByRole('textbox', { name: 'Message' }).fill('hi');
  expect(await side('Send')).toBeGreaterThanOrEqual(40);
  await expect(page.getByRole('button', { name: /^Access/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Effort', exact: true })).toHaveCount(0);

  await pill.click();
  const popover = page.getByRole('dialog', { name: 'Model, effort and access' });
  const search = popover.getByRole('searchbox', { name: 'Search models' });
  await expect(search).toBeFocused();
  await search.fill('son');
  await expect(popover.getByRole('option')).toHaveText([/Sonnet 5\.5/]);
  await search.press('Enter');
  await expect.poll(() => patches).toEqual([{ model: 'claude-sonnet-5-5' }]);
  await expect(pill).toHaveText('Sonnet 5.5 Medium');

  await search.fill('');
  await expect(popover.getByRole('option')).toHaveText([/Opus/, /Sonnet/, /Haiku/, /Fable/]);
  await popover.getByRole('radiogroup', { name: 'Reasoning' }).getByRole('radio', { name: 'Low' }).click();
  await expect.poll(() => patches.at(-1)).toEqual({ effort: 'low' });
  await expect(pill).toHaveText('Sonnet 5.5 Low');

  // Access: the footer chip names the mode and opens four icon buttons, least trust first, with the mode's words.
  const chip = popover.getByRole('button', { name: /^Access/ });
  await expect(chip).toContainText('Auto');
  await chip.click();
  const modes = popover.getByRole('radiogroup', { name: 'Access' });
  const radios = modes.getByRole('radio');
  await expect(radios).toHaveCount(4);
  for (const [at, name] of ['Supervised', 'Auto-accept edits', 'Auto', 'Full access'].entries()) {
    await expect(radios.nth(at)).toHaveAccessibleName(name);
  }
  await expect(popover).toContainText('Runs edits and safe commands; asks for risky ones');
  await radios.nth(3).click();
  await expect.poll(() => patches.at(-1)).toEqual({ access_mode: 'full' });
  await expect(popover).toContainText('Nothing asks: edits, commands and tools all run');
  await expect(chip).toContainText('Full access');
});

test('the Model popover works from the keyboard and gives the focus back', async ({ page }) => {
  const patches = await routePatches(page);
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const pill = page.getByRole('button', { name: 'Model, effort and access' });
  await pill.focus();
  await page.keyboard.press('Enter');
  const popover = page.getByRole('dialog', { name: 'Model, effort and access' });
  await expect(popover).toBeVisible();
  // Typing narrows the models, Enter picks the first match.
  await page.keyboard.type('fab');
  await expect(popover.getByRole('option')).toHaveText([/^Fable 5\.1/]);
  await page.keyboard.press('Enter');
  await expect.poll(() => patches).toEqual([{ model: 'claude-fable-5-1' }]);
  // Down arrows leave the search box and walk the list.
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect.poll(() => patches.at(-1)).toEqual({ model: 'claude-haiku-5-5' });
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);
  await expect(pill).toBeFocused();
});

test('a Session opens at its newest message', async ({ page }) => {
  const said = (n: number) => ({
    id: `m${n}`,
    role: n % 2 === 0 ? 'user' : 'agent',
    status: 'done',
    parts: [{ kind: 'text', text: `message ${n}` }],
    created_at: NOW,
  });
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'apis', 1)], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({ json: { data: [session('s1', 'r1', 'engage platform')] } }),
  );
  await page.route('**/api/sessions/s1/messages', (route) =>
    route.fulfill({ json: { data: Array.from({ length: 40 }, (_, n) => said(n)) } }),
  );
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  await expect(page.getByText('message 39', { exact: true })).toBeInViewport();
  await expect(page.getByText('message 0', { exact: true })).not.toBeInViewport();

  // The map has a mark per message, the ones in view current; a mark scrolls to its message.
  const marks = page.getByRole('navigation', { name: 'Conversation map' }).getByRole('button');
  await expect(marks).toHaveCount(40);
  await expect(marks.nth(39)).toHaveAttribute('aria-current', 'location');
  await expect(marks.nth(0)).toHaveAccessibleName('You: message 0');
  await marks.nth(0).click();
  await expect(page.getByText('message 0', { exact: true })).toBeInViewport();
  await expect(marks.nth(0)).toHaveAttribute('aria-current', 'location');
  await expect(marks.nth(39)).not.toHaveAttribute('aria-current', 'location');
});

/**
 * A daemon that keeps the Queued messages as the real one does: Queue adds one at the end, Stop holds them, Send now on
 * one sends it (starting a run), Take back and Delete remove one. `queued` is the texts in order.
 */
async function routeQueue(page: Page) {
  const daemonState: {
    state: FakeSession['state'];
    queue: { id: string; text: string; created_at: string }[];
    readonly queued: string | null;
    sent: string[];
    stops: number;
  } = {
    state: 'working',
    queue: [],
    get queued() {
      return this.queue[0]?.text ?? null;
    },
    sent: [],
    stops: 0,
  };
  let next = 0;
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'apis', 1)], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({
      json: {
        data: [{ ...session('s1', 'r1', 'engage platform', daemonState.state), queued_messages: daemonState.queue }],
      },
    }),
  );
  await page.route('**/api/sessions/s1/messages', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/sessions/s1/queue', (route) => {
    const text = (route.request().postDataJSON() as { text: string }).text;
    const id = `q${++next}`;
    daemonState.queue.push({ id, text, created_at: NOW });
    return route.fulfill({ json: { data: { steered: false, queued: true, id, note: null } } });
  });
  await page.route(/\/api\/sessions\/s1\/queue\/q\d+$/, (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1);
    daemonState.queue = daemonState.queue.filter((one) => one.id !== id);
    return route.fulfill({ status: 204 });
  });
  await page.route('**/api/sessions/s1/stop', (route) => {
    daemonState.state = 'idle';
    daemonState.stops++;
    return route.fulfill({ status: 204 });
  });
  await page.route(/\/api\/sessions\/s1\/queue\/q\d+\/send$/, (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2);
    const sent = daemonState.queue.find((one) => one.id === id);
    if (sent) daemonState.sent.push(sent.text);
    daemonState.queue = daemonState.queue.filter((one) => one.id !== id);
    daemonState.state = 'working';
    return route.fulfill({ json: { data: { steered: false, queued: false, id: null, note: null } } });
  });
  return daemonState;
}

/** Queue: mod+Enter does the other of the browser's Follow-up behaviour, which is Steer by default. */
async function queueTyped(page: Page) {
  await page.getByRole('textbox', { name: 'Message' }).press('ControlOrMeta+Enter');
}

test('a queued message waits through Stop, and Send now sends it', async ({ page }) => {
  const daemonState = await routeQueue(page);
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const box = page.getByRole('textbox', { name: 'Message' });
  await expect(box).toBeEnabled();
  await box.fill('also add a test');
  await queueTyped(page);
  await expect(page.getByRole('status').filter({ hasText: 'Queued' })).toContainText('also add a test');
  await expect(box).toHaveText('');
  expect(daemonState.sent).toEqual([]);

  // Stop ends the run and holds the message: stopping must not start the next run by itself.
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'On hold' })).toContainText('also add a test');
  await page.waitForTimeout(500);
  expect(daemonState.sent).toEqual([]);

  await page.getByRole('button', { name: 'Send now' }).click();
  await expect.poll(() => daemonState.sent).toEqual(['also add a test']);
  await expect(page.getByRole('status').filter({ hasText: 'On hold' })).toHaveCount(0);
});

test('Send now sends the queued message of a run that is going, and Take back puts it in the box', async ({ page }) => {
  const daemonState = await routeQueue(page);
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const box = page.getByRole('textbox', { name: 'Message' });
  await box.fill('do it now');
  await queueTyped(page);
  await page.getByRole('button', { name: 'Send now' }).click();
  await expect.poll(() => daemonState.sent).toEqual(['do it now']);

  daemonState.state = 'working';
  await box.fill('never mind this');
  await queueTyped(page);
  await expect(page.getByRole('status').filter({ hasText: 'Queued' })).toContainText('never mind this');
  await page.getByRole('button', { name: 'Take back' }).click();
  await expect(box).toHaveText('never mind this');
  await expect(page.getByRole('status').filter({ hasText: 'Queued' })).toHaveCount(0);
});

test('a queued message is a card on the composer: two lines with More, its skill as a chip, and icon buttons', async ({
  page,
}) => {
  const daemonState = await routeQueue(page);
  daemonState.queue.push({
    id: 'q0',
    text: `$pr ${'also check the guest cart total when shipping is missing. '.repeat(8)}`,
    created_at: NOW,
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const note = page.getByRole('status').filter({ hasText: 'Queued' });
  await expect(note).toContainText('Sends when the run ends');
  await expect(note.getByTitle('$pr')).toBeVisible();
  // Icon-only buttons, named for screen readers and tests, with the action in the tip.
  for (const name of ['Send now', 'Take back', 'Delete']) {
    await expect(note.getByRole('button', { name, exact: true })).toHaveText('');
  }
  await expect(note.getByRole('button', { name: 'Take back' })).toHaveAttribute('title', /^Take back to edit/);
  const more = note.getByRole('button', { name: 'More' });
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await more.click();
  await expect(note.getByRole('button', { name: 'Less' })).toHaveAttribute('aria-expanded', 'true');
});

test('a queued message shows the operator’s words and file chips, and Take back brings it back without the file list', async ({
  page,
}) => {
  const NAME = 'Screenshot 2026-11-28 at 9.44.33 PM.png';
  const PATH = '/Users/example/Library/Application Support/ops-console/attachments/s1/0f0b64c6.png';
  const stored = `[📎 ${NAME}] also need to add this\n\nAttached files (open each with the Read tool):\n- ${NAME}: ${PATH} (image/png, 20 KB)`;
  const daemonState = await routeQueue(page);
  daemonState.queue.push({ id: 'q0', text: stored, created_at: NOW });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const note = page.getByRole('status').filter({ hasText: 'Queued' });
  await expect(note).toContainText('also need to add this');
  await expect(note.getByTitle(NAME)).toBeVisible();
  // The list of paths the console appended is not shown.
  await expect(note).not.toContainText('Attached files');
  await expect(note).not.toContainText('/Users/example');

  await page.getByRole('button', { name: 'Take back' }).click();
  const box = page.getByRole('textbox', { name: 'Message' });
  await expect(box.getByRole('group', { name: `Attached file ${NAME}` })).toBeVisible();
  await expect(box).toContainText('also need to add this');
  await expect(box).not.toContainText('Attached files');
  await expect(box).not.toContainText('/Users/example');

  // Sent again, the file goes with it exactly as it did.
  await queueTyped(page);
  await expect.poll(() => daemonState.queued).toBe(stored);
});

test('Scroll to end shows when scrolled up and jumps to the newest message', async ({ page }) => {
  const said = (n: number) => ({
    id: `m${n}`,
    role: n % 2 === 0 ? 'user' : 'agent',
    status: 'done',
    parts: [{ kind: 'text', text: `message ${n}` }],
    created_at: NOW,
  });
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'apis', 1)], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({ json: { data: [session('s1', 'r1', 'engage platform')] } }),
  );
  await page.route('**/api/sessions/s1/messages', (route) =>
    route.fulfill({ json: { data: Array.from({ length: 40 }, (_, n) => said(n)) } }),
  );
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const button = page.getByRole('button', { name: 'Scroll to end' });
  await expect(page.getByText('message 39', { exact: true })).toBeInViewport();
  await expect(button).toHaveCount(0);
  await page.getByRole('region', { name: 'Conversation' }).evaluate((node) => node.scrollTo({ top: 0 }));
  await expect(button).toBeVisible();
  await button.click();
  await expect(page.getByText('message 39', { exact: true })).toBeInViewport();
  await expect(button).toHaveCount(0);
});

test("the Diff panel shows the Session's branch and its files, folds them and resizes", async ({ page }) => {
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'apis', 1)], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({ json: { data: [session('s1', 'r1', 'engage platform', 'idle', 'fix/login')] } }),
  );
  await page.route('**/api/sessions/s1/messages', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/sessions/s1/diff', (route) =>
    route.fulfill({
      json: {
        data: {
          branch: 'fix/login',
          base: 'origin/main',
          additions: 3,
          deletions: 1,
          files: [
            {
              name: 'src/auth/login.ts',
              old_name: null,
              status: 'modified',
              additions: 2,
              deletions: 1,
              binary: false,
              truncated: false,
              lines: [
                { sign: ' ', text: '@@ -1,2 +1,3 @@' },
                { sign: '-', text: 'const retries = 1;' },
                { sign: '+', text: 'const retries = 3;' },
                { sign: '+', text: 'const backoff = 200;' },
              ],
            },
            {
              name: 'notes.md',
              old_name: null,
              status: 'added',
              additions: 1,
              deletions: 0,
              binary: false,
              truncated: false,
              lines: [
                { sign: ' ', text: '@@ -0,0 +1 @@' },
                { sign: '+', text: 'why' },
              ],
            },
          ],
        },
      },
    }),
  );
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  // The Session card follows the branch checked out now, not the one the Session started on.
  await expect(page.getByRole('complementary', { name: 'Session' })).toContainText('fix/login');
  const toggle = page.getByRole('complementary', { name: 'Session' }).getByRole('button', { name: /^Changes/ });
  await expect(toggle).toContainText('+3 −1');
  await toggle.click();

  const panel = page.getByRole('complementary', { name: 'Diff' });
  await expect(panel).toContainText('fix/login → origin/main');
  await expect(panel.getByRole('button', { name: /, (modified|added)$/ })).toHaveCount(2);
  await expect(panel.getByText('const backoff = 200;')).toBeVisible();
  await panel.getByRole('button', { name: 'src/auth/login.ts, modified' }).click();
  await expect(panel.getByText('const backoff = 200;')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Split' }).click();
  await expect(panel.getByRole('button', { name: 'Unified' })).toBeVisible();

  const handle = page.getByRole('separator', { name: 'Resize the diff panel' });
  const before = Number(await handle.getAttribute('aria-valuenow'));
  await handle.focus();
  await page.keyboard.press('ArrowRight');
  await expect(handle).toHaveAttribute('aria-valuenow', String(before - 32));

  // Open and width stay through a reload.
  await page.reload();
  await expect(page.getByRole('complementary', { name: 'Diff' })).toBeVisible();
  await expect(page.getByRole('separator', { name: 'Resize the diff panel' })).toHaveAttribute(
    'aria-valuenow',
    String(before - 32),
  );
  await page.getByRole('button', { name: 'Close the diff' }).click();
  await expect(page.getByRole('complementary', { name: 'Diff' })).toHaveCount(0);
});

test("a Session links the pull request it opened, and shows none that another Session's conversation names", async ({
  page,
}) => {
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'apis', 1)], meta: { next_cursor: null } } }),
  );
  const opened = {
    ...session('s1', 'r1', 'engage platform', 'idle', 'fix/engage'),
    pull_request: { number: 42, url: 'https://github.com/example/apis/pull/42' },
  };
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({ json: { data: [opened, session('s2', 'r1', 'fresh start', 'idle', 'main')] } }),
  );
  const naming = (text: string) => ({
    json: {
      data: [{ id: 'm1', role: 'agent', status: 'done', parts: [{ kind: 'text', text }], created_at: NOW }],
    },
  });
  await page.route('**/api/sessions/s1/messages', (route) =>
    route.fulfill(naming('Also see https://github.com/example/apis/pull/99 for the earlier attempt.')),
  );
  await page.route('**/api/sessions/s2/messages', (route) =>
    route.fulfill(naming('Opened https://github.com/example/apis/pull/42 for review.')),
  );
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const header = page.getByRole('complementary', { name: 'Session' });
  // One link opens the pull request on the Pull requests page, the other on the Git host: the Session's own, not #99.
  await expect(header.getByRole('link', { name: /^PR #42/ })).toHaveAttribute('href', /\/pull-requests\?pr=r1%2F42$/);
  await expect(header.getByRole('link', { name: /#42 on host/ })).toHaveAttribute(
    'href',
    'https://github.com/example/apis/pull/42',
  );
  await expect(header.getByRole('link', { name: /#99/ })).toHaveCount(0);

  // A new Session on the default branch shows no pull request, whatever its conversation names.
  await page.goto(`${daemon.url}/sessions?session=s2#token=${daemon.token}`);
  await expect(page.locator('header').getByRole('heading', { name: 'fresh start' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Session' }).getByRole('link', { name: /^PR #/ })).toHaveCount(
    0,
  );
});

test('a finished response has Copy and Fork from this response; Fork opens the new Session', async ({ page }) => {
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'apis', 1)], meta: { next_cursor: null } } }),
  );
  let forked: string | null = null;
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({
      json: {
        data: [
          session('s1', 'r1', 'engage platform'),
          ...(forked ? [session('s2', 'r1', 'engage platform (fork)')] : []),
        ],
      },
    }),
  );
  await page.route('**/api/sessions/s1/messages', (route) =>
    route.fulfill({
      json: {
        data: [
          { id: 'm1', role: 'user', status: 'done', parts: [{ kind: 'text', text: 'why?' }], created_at: NOW },
          { id: 'm2', role: 'agent', status: 'done', parts: [{ kind: 'text', text: 'Because.' }], created_at: NOW },
        ],
      },
    }),
  );
  await page.route('**/api/sessions/s2/messages', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/sessions/s1/messages/m2/fork', (route) => {
    forked = route.request().method();
    return route.fulfill({ status: 201, json: { data: session('s2', 'r1', 'engage platform (fork)') } });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  // The operator's own message has no Fork; the agent's finished response has Copy, Fork and its time.
  const response = page.locator('[data-message-id="m2"]');
  await expect(
    page.locator('[data-message-id="m1"]').getByRole('button', { name: 'Fork from this response' }),
  ).toHaveCount(0);
  await expect(response.getByRole('button', { name: 'Copy response' })).toBeVisible();
  await expect(response.locator('time')).toHaveCount(1);
  await response.getByRole('button', { name: 'Fork from this response' }).click();
  await expect(page).toHaveURL(/\/sessions\?session=s2$/);
  expect(forked).toBe('POST');
});

test('a Session that has edited nothing shows no Diff button or panel, even while the panel is open for another', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('ops-console:workspace.session-diff-open', 'true'));
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'apis', 1)], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({ json: { data: [session('s1', 'r1', 'fresh start', 'idle', 'main')] } }),
  );
  await page.route('**/api/sessions/s1/messages', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/sessions/s1/diff', (route) =>
    route.fulfill({ json: { data: { branch: 'main', base: null, additions: 0, deletions: 0, files: [] } } }),
  );
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  await expect(page.locator('header').getByRole('heading', { name: 'fresh start' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Diff/ })).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: 'Diff' })).toHaveCount(0);
});

test('a Session row keeps its Repo chip and state apart, even for a long Repo name', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await repoRoutes(
    page,
    [repo('r1', 'shopify-fraud-orders-lambda-with-a-very-long-name', 1)],
    [session('s1', 'r1', 'engage platform', 'waiting_input')],
  );
  await page.goto(`${daemon.url}/sessions#token=${daemon.token}`);

  const row = page.getByRole('region', { name: 'Needs you' }).getByRole('listitem');
  const chip = row.getByText(/shopify-fraud/);
  const state = row.getByText('question', { exact: true });
  await expect(chip).toBeVisible();
  await expect(state).toBeVisible();
  const [a, b] = [await chip.boundingBox(), await state.boundingBox()];
  expect((a?.x ?? 0) + (a?.width ?? 0)).toBeLessThanOrEqual(b?.x ?? 0);
});

test("the agent's tool steps fold to a count and the latest, and open as short lines", async ({ page }) => {
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'apis', 1)], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({ json: { data: [session('s1', 'r1', 'engage platform', 'working')] } }),
  );
  await page.route('**/api/sessions/s1/messages', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'u1',
            role: 'user',
            status: 'done',
            parts: [{ kind: 'text', text: 'explain engage' }],
            created_at: NOW,
          },
          {
            id: 'a1',
            role: 'agent',
            status: 'streaming',
            parts: [
              { kind: 'text', text: 'Looking.' },
              { kind: 'step', text: '$ ls scripts/platforms' },
              { kind: 'step', text: 'Read scripts/platforms/engage.ts' },
            ],
            created_at: NOW,
          },
        ],
      },
    }),
  );
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  // The run folds to one line: how many steps and the latest, not the commands.
  const toggle = page.getByRole('button', { name: 'Show 2 steps' });
  await expect(toggle).toContainText('2 steps');
  await expect(toggle).toContainText('Read scripts/platforms/engage.ts');
  await expect(page.getByRole('list', { name: 'Agent steps' })).toHaveCount(0);

  await toggle.click();
  const steps = page.getByRole('list', { name: 'Agent steps' }).getByRole('listitem');
  await expect(steps).toHaveText([/Ran ls.*done/, /Read scripts\/platforms\/engage\.ts.*in progress/]);
  await expect(steps.last()).toHaveAttribute('aria-current', 'step');
});

test('a file the agent writes or edits is one collapsed row that opens to its diff', async ({ page }) => {
  const path = '/tmp/oc-data/session/dashboard.html';
  const body = Array.from({ length: 60 }, (_, line) => `<p>generated line ${line}</p>`).join('\n');
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'apis', 1)], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({ json: { data: [session('s1', 'r1', 'dashboard', 'idle')] } }),
  );
  await page.route('**/api/sessions/s1/messages', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'a1',
            role: 'agent',
            status: 'done',
            parts: [
              { kind: 'text', text: 'Writing the page.' },
              { kind: 'diff', file: path, lines: body.split('\n').map((text) => ({ sign: '+', text })) },
              {
                kind: 'diff',
                file: '/work/apis/src/server.ts',
                lines: [
                  { sign: '-', text: 'const port = 3000;' },
                  { sign: '+', text: 'const port = 4000;' },
                ],
              },
              {
                kind: 'diff',
                file: `/work/apis/src/${'deeply-nested-'.repeat(12)}component.test.tsx`,
                lines: [{ sign: '+', text: 'x' }],
              },
            ],
            created_at: NOW,
          },
        ],
      },
    }),
  );
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const created = page.getByRole('button', { name: /dashboard\.html/ });
  const edited = page.getByRole('button', { name: /server\.ts/ });
  // Collapsed: file name, verb and counts, none of the code, and no diff in the page.
  await expect(created).toHaveAttribute('aria-expanded', 'false');
  await expect(created).toContainText('Wrote');
  await expect(created).toContainText('+60');
  await expect(created).toContainText('−0');
  await expect(created.getByTitle(path)).toBeVisible();
  await expect(edited).toContainText('Edited');
  await expect(edited).toContainText('+1');
  await expect(edited).toContainText('−1');
  await expect(page.getByText('generated line 7')).toHaveCount(0);
  await expect(page.getByText('const port = 3000;')).toHaveCount(0);
  // Consecutive file changes stay consecutive rows.
  const rows = page.getByRole('button', { name: /dashboard\.html|server\.ts|component\.test\.tsx/ });
  await expect(rows).toHaveCount(3);
  // A long name shortens in the middle and keeps its ending; the row never grows past its message.
  const long = rows.last();
  await expect(long).toContainText('component.test.tsx');
  expect(await long.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);

  await created.click();
  await expect(created).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText('generated line 7')).toBeVisible();
  await expect(page.getByText('const port = 3000;')).toHaveCount(0);
  const controls = await created.getAttribute('aria-controls');
  expect(controls).toBeTruthy();
  await expect(page.locator(`[id="${controls}"]`)).toContainText('generated line 59');

  await created.click();
  await expect(created).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('generated line 7')).toHaveCount(0);

  // The keyboard opens and closes a row too.
  await edited.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('const port = 3000;')).toBeVisible();
  await page.keyboard.press('Space');
  await expect(page.getByText('const port = 3000;')).toHaveCount(0);
});

test('an open file row stays open while the message streams on', async ({ page }) => {
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket('**/ws', (ws) => {
    socket = ws;
  });
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'apis', 1)], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({ json: { data: [session('s1', 'r1', 'dashboard', 'working')] } }),
  );
  await page.route('**/api/sessions/s1/messages', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'a1',
            role: 'agent',
            status: 'streaming',
            parts: [{ kind: 'diff', file: '/work/apis/src/a.ts', lines: [{ sign: '+', text: 'export const a = 1;' }] }],
            created_at: NOW,
          },
        ],
      },
    }),
  );
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  await page.getByRole('button', { name: /a\.ts/ }).click();
  await expect(page.getByText('export const a = 1;')).toBeVisible();
  await expect.poll(() => socket !== undefined).toBe(true);
  socket?.send(
    JSON.stringify({
      event: 'session.output',
      at: new Date().toISOString(),
      data: {
        session_id: 's1',
        message_id: 'a1',
        part_index: 1,
        part: { kind: 'diff', file: '/work/apis/src/b.ts', lines: [{ sign: '+', text: 'export const b = 2;' }] },
      },
    }),
  );
  await expect(page.getByRole('button', { name: /b\.ts/ })).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('button', { name: /a\.ts/ })).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText('export const a = 1;')).toBeVisible();
  await expect(page.getByText('export const b = 2;')).toHaveCount(0);
});

test('each page folds its list to a rail of its own, and the Sessions rail counts those waiting on you', async ({
  page,
}) => {
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'analytics', 2)], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({
      json: {
        data: [session('s1', 'r1', 'fix login', 'waiting_input'), session('s2', 'r1', 'audit queries')],
        meta: { next_cursor: null },
      },
    }),
  );
  await page.goto(`${daemon.url}/sessions#token=${daemon.token}`);

  await expect(page.getByRole('region', { name: 'Needs you' })).toContainText('fix login');
  await page.getByRole('button', { name: 'Collapse the side panel' }).click();
  const rail = page.getByRole('navigation', { name: 'Sessions list' });
  await expect(rail.getByRole('button', { name: 'Sessions, 1 waiting on you' })).toBeVisible();

  // Folded stays folded through a reload.
  await page.reload();
  await expect(rail).toBeVisible();

  // The Pull requests page keeps its own fold.
  await page.getByRole('navigation', { name: 'Ops Console' }).getByRole('link', { name: 'Pull requests' }).click();
  await expect(page.getByRole('navigation', { name: 'Pull requests list' })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Whose pull requests' })).toBeVisible();

  await page.getByRole('navigation', { name: 'Ops Console' }).getByRole('link', { name: 'Sessions' }).click();
  await rail.getByRole('button', { name: 'Open the side panel' }).click();
  await expect(page.getByRole('region', { name: 'Needs you' })).toContainText('fix login');
});

test('a fold stored before the pages split folds both lists', async ({ page }) => {
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.evaluate(() => localStorage.setItem('ops-console:workspace.pane-collapsed', 'true'));
  await page.goto(`${daemon.url}/sessions`);
  await expect(page.getByRole('navigation', { name: 'Sessions list' })).toBeVisible();
  await page.goto(`${daemon.url}/pull-requests`);
  await expect(page.getByRole('navigation', { name: 'Pull requests list' })).toBeVisible();

  // Unfolding one leaves the other as it was.
  await page
    .getByRole('navigation', { name: 'Pull requests list' })
    .getByRole('button', { name: 'Open the side panel' })
    .click();
  await page.goto(`${daemon.url}/sessions`);
  await expect(page.getByRole('navigation', { name: 'Sessions list' })).toBeVisible();
});

test('the sidebar badges Sessions with the count that need you', async ({ page }) => {
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'analytics', 2)], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({
      json: {
        data: [session('s1', 'r1', 'fix login', 'waiting_input'), session('s2', 'r1', 'audit queries')],
        meta: { next_cursor: null },
      },
    }),
  );
  await page.goto(`${daemon.url}/sessions#token=${daemon.token}`);
  const nav = page.getByRole('navigation', { name: 'Ops Console' });

  await expect(nav.getByRole('link', { name: 'Sessions' })).toContainText('1');
  await expect(nav.getByRole('link', { name: 'Pull requests' })).not.toContainText(/\d/);
});

test('an old /workspace link opens the page and the item it named', async ({ page }) => {
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'analytics', 1)], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({ json: { data: [session('s1', 'r1', 'fix login')], meta: { next_cursor: null } } }),
  );
  await page.route('**/api/sessions/s1/messages', (route) => route.fulfill({ json: { data: [] } }));

  await page.goto(`${daemon.url}/workspace?session=s1#token=${daemon.token}`);
  await expect(page).toHaveURL(/\/sessions\?session=s1$/);
  await expect(page.getByRole('heading', { name: 'fix login' })).toBeVisible();

  await page.goto(`${daemon.url}/workspace?tab=pulls&pr=r1%2F7`);
  await expect(page).toHaveURL(/\/pull-requests\?pr=r1%2F7$/);
  await page.goto(`${daemon.url}/workspace?tab=pulls`);
  await expect(page).toHaveURL(/\/pull-requests$/);
  await page.goto(`${daemon.url}/workspace`);
  await expect(page).toHaveURL(/\/sessions$/);
  await expect(page.getByText('Pick a Session, or start one on a branch.')).toBeVisible();
});

test('Delete drops a queued message after asking: nothing is sent, nothing comes back, what was typed since stays', async ({
  page,
}) => {
  const daemonState = await routeQueue(page);
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const box = page.getByRole('textbox', { name: 'Message' });
  await box.fill('drop this one');
  await queueTyped(page);
  const note = page.getByRole('status').filter({ hasText: 'Queued' });
  await expect(note).toContainText('drop this one');
  await box.fill('and keep this');

  // Cancel leaves the message where it was.
  await note.getByRole('button', { name: 'Delete' }).click();
  const ask = page.getByRole('alertdialog', { name: 'Delete the queued message?' });
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toHaveCount(0);
  await expect(note).toContainText('drop this one');
  expect(daemonState.queued).toBe('drop this one');

  await note.getByRole('button', { name: 'Delete' }).click();
  await ask.getByRole('button', { name: 'Delete' }).click();
  await expect(note).toHaveCount(0);
  expect(daemonState.queued).toBeNull();
  await expect(box).toHaveText('and keep this');
  await page.waitForTimeout(300);
  expect(daemonState.sent).toEqual([]);
});

test('Delete drops a message held after Stop, and it stays gone after a reload', async ({ page }) => {
  const daemonState = await routeQueue(page);
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  await page.getByRole('textbox', { name: 'Message' }).fill('held then dropped');
  await queueTyped(page);
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  const held = page.getByRole('status').filter({ hasText: 'On hold' });
  await expect(held).toContainText('held then dropped');

  await held.getByRole('button', { name: 'Delete' }).click();
  await page
    .getByRole('alertdialog', { name: 'Delete the queued message?' })
    .getByRole('button', { name: 'Delete' })
    .click();
  await expect(held).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeEnabled();
  await expect(page.getByRole('status').filter({ hasText: /Queued|On hold/ })).toHaveCount(0);
  expect(daemonState.sent).toEqual([]);
});

test('Delete is off while Send now is sending', async ({ page }) => {
  await routeQueue(page);
  await page.route(/\/api\/sessions\/s1\/queue\/q\d+\/send$/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return route.fulfill({ json: { data: { steered: false, queued: false, id: null, note: null } } });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  await page.getByRole('textbox', { name: 'Message' }).fill('on its way');
  await queueTyped(page);
  const note = page.getByRole('status').filter({ hasText: 'Queued' });
  await note.getByRole('button', { name: 'Send now' }).click();
  await expect(note.getByRole('button', { name: 'Delete' })).toBeDisabled();
});

test('when the daemon refuses Delete, the question says why and the message stays', async ({ page }) => {
  const daemonState = await routeQueue(page);
  await page.route(/\/api\/sessions\/s1\/queue\/q\d+$/, (route) =>
    route.request().method() === 'DELETE'
      ? route.fulfill({ status: 500, json: { error: { code: 'internal_error', message: 'could not clear it' } } })
      : route.fallback(),
  );
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  await page.getByRole('textbox', { name: 'Message' }).fill('stuck message');
  await queueTyped(page);
  const note = page.getByRole('status').filter({ hasText: 'Queued' });
  await note.getByRole('button', { name: 'Delete' }).click();
  const ask = page.getByRole('alertdialog', { name: 'Delete the queued message?' });
  await ask.getByRole('button', { name: 'Delete' }).click();
  await expect(ask).toContainText('could not clear it');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(note).toContainText('stuck message');
  expect(daemonState.queued).toBe('stuck message');
});

/** Two Sessions of one Repo, the first holding a message sent with a file and a skill, and a daemon that keeps the file. */
async function copyFixture(page: Page, fileStatus = 200) {
  const seen: { uploads: string[]; sent: { text: string; skill?: { kind: string; name: string } } | null } = {
    uploads: [],
    sent: null,
  };
  await repoRoutes(page, [repo('r1', 'apis', 2)], [session('s1', 'r1', 'first'), session('s2', 'r1', 'second')]);
  await page.route('**/api/sessions/s1/messages', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'm1',
            role: 'user',
            status: 'done',
            created_at: NOW,
            skill: { kind: 'builtin', name: 'pr' },
            parts: [
              {
                kind: 'text',
                text: '$pr [📎 shot.png] fix this\n\nAttached files (open each with the Read tool):\n- shot.png: /data/attachments/s1/abc.png (image/png, 3 KB)',
              },
            ],
          },
        ],
      },
    }),
  );
  await page.route('**/api/sessions/s1/attachments/abc.png', (route) =>
    fileStatus === 200
      ? route.fulfill({ status: 200, contentType: 'image/png', body: 'png-bytes' })
      : route.fulfill({ status: fileStatus, json: { error: { code: 'not_found', message: 'gone' } } }),
  );
  await page.route(/\/api\/sessions\/s2\/attachments\?/, (route) => {
    const name = new URL(route.request().url()).searchParams.get('name') ?? '';
    seen.uploads.push(name);
    return route.fulfill({
      status: 201,
      json: { data: { name, path: `/data/attachments/s2/${seen.uploads.length}.png`, size: 2048, type: 'image/png' } },
    });
  });
  await page.route('**/api/sessions/s2/messages', (route) => {
    if (route.request().method() === 'POST') {
      seen.sent = route.request().postDataJSON();
      return route.fulfill({ status: 202, json: { data: { message_id: 'm9' } } });
    }
    return route.fulfill({ json: { data: [] } });
  });
  return seen;
}

/** Pastes `text` into the Message box as the browser would: plain text on the clipboard. */
const pasteText = (page: Page, text: string) =>
  page.getByRole('textbox', { name: 'Message' }).evaluate((element, pasted) => {
    const data = new DataTransfer();
    data.setData('text/plain', pasted);
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);

test('a copied message pastes into another Session with its words, skill and file; the file is attached there', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const seen = await copyFixture(page);
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  await page.getByRole('listitem', { name: 'Your message' }).getByRole('button', { name: 'Copy message' }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  // The words as written: no list of paths, no heading.
  expect(copied).toBe('$pr [📎 shot.png] fix this');

  await page.goto(`${daemon.url}/sessions?session=s2#token=${daemon.token}`);
  const box = page.getByRole('textbox', { name: 'Message' });
  await expect(box).toBeEnabled();
  await pasteText(page, copied);
  await expect(box.locator('[data-mention="[📎 shot.png]"]')).toBeVisible();
  await expect(box.locator('[data-mention="$pr"]')).toBeVisible();
  await expect(box).toContainText('fix this');
  expect(seen.uploads).toEqual(['shot.png']);

  // Sent from here, the file is this Session's own and the skill goes with it.
  await box.press('Enter');
  await expect.poll(() => seen.sent?.skill).toEqual({ kind: 'builtin', name: 'pr' });
  expect(seen.sent?.text).toBe(
    '$pr [📎 shot.png] fix this\n\nAttached files (open each with the Read tool):\n- shot.png: /data/attachments/s2/1.png (image/png, 2 KB)',
  );
});

test('a copied message pasted twice brings a file of its own for each chip, and each × takes one', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const seen = await copyFixture(page);
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  await page.getByRole('listitem', { name: 'Your message' }).getByRole('button', { name: 'Copy message' }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());

  await page.goto(`${daemon.url}/sessions?session=s2#token=${daemon.token}`);
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await expect(box).toBeEnabled();
  await pasteText(page, copied);
  await expect(box.locator('[data-mention="[📎 shot.png]"]')).toBeVisible();
  await pasteText(page, copied);
  await expect(box.locator('[data-mention="[📎 shot (2).png]"]')).toBeVisible();
  expect(seen.uploads).toEqual(['shot.png', 'shot (2).png']);

  await box.getByRole('button', { name: 'Remove shot.png' }).click();
  await expect(box.locator('[data-mention="[📎 shot.png]"]')).toHaveCount(0);
  await expect(box.locator('[data-mention="[📎 shot (2).png]"]')).toBeVisible();
});

test('a copied message whose file is gone pastes its words and says which file did not come', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const seen = await copyFixture(page, 404);
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  await page.getByRole('listitem', { name: 'Your message' }).getByRole('button', { name: 'Copy message' }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());

  await page.goto(`${daemon.url}/sessions?session=s2#token=${daemon.token}`);
  const box = page.getByRole('textbox', { name: 'Message' });
  await expect(box).toBeEnabled();
  await pasteText(page, copied);
  await expect(box).toContainText('fix this');
  await expect(box.locator('[data-mention="[📎 shot.png]"]')).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Not brought back: shot.png' })).toBeVisible();
  expect(seen.uploads).toEqual([]);
});

test('words that name files nothing carried leave those names out and say so; mentions from elsewhere stay text', async ({
  page,
}) => {
  await copyFixture(page);
  await page.goto(`${daemon.url}/sessions?session=s2#token=${daemon.token}`);
  const box = page.getByRole('textbox', { name: 'Message' });
  await expect(box).toBeEnabled();

  await pasteText(page, 'look at [📎 gone.png] and [📎 other.log] please');
  await expect(box).toHaveText('look at and please');
  await expect(page.getByRole('status').filter({ hasText: 'Not brought back: gone.png, other.log' })).toBeVisible();

  // Text from anywhere else stays text: a `$` in prose is not a skill.
  await box.fill('');
  await pasteText(page, 'costs $pr then @src/app.ts');
  await expect(box).toHaveText('costs $pr then @src/app.ts');
  await expect(box.locator('[data-mention]')).toHaveCount(0);
});

test('text copied from the box with an attached file pastes into another Session with the file', async ({ page }) => {
  const seen = await copyFixture(page);
  await page.route('**/api/sessions/s1/messages', (route) => route.fulfill({ json: { data: [] } }));
  await page.route(/\/api\/sessions\/s1\/attachments\?/, (route) => {
    const name = new URL(route.request().url()).searchParams.get('name') ?? '';
    return route.fulfill({
      status: 201,
      json: { data: { name, path: '/data/attachments/s1/abc.png', size: 2048, type: 'image/png' } },
    });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  const box = page.getByRole('textbox', { name: 'Message' });
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'note.png', mimeType: 'image/png', buffer: Buffer.from('png') });
  await expect(box.locator('[data-mention="[📎 note.png]"]')).toBeVisible();
  await box.pressSequentially('see this');
  await box.press('ControlOrMeta+a');
  const copied = await box.evaluate((element) => {
    const data = new DataTransfer();
    element.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
    return data.getData('text/plain');
  });
  expect(copied).toContain('[📎 note.png]');

  await page.goto(`${daemon.url}/sessions?session=s2#token=${daemon.token}`);
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeEnabled();
  await pasteText(page, copied);
  await expect(page.getByRole('textbox', { name: 'Message' }).locator('[data-mention="[📎 note.png]"]')).toBeVisible();
  expect(seen.uploads).toEqual(['note.png']);
});
