import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-12-21T10:00:00.000Z';

const repo = (id: string, name: string) => ({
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
  session_count: 1,
});

const session = (extra: Record<string, unknown> = {}) => ({
  id: 's1',
  kind: 'repo',
  title: 'login retries',
  model: 'claude-opus-5-5',
  effort: 'medium',
  access_mode: 'auto',
  agent: 'claude',
  supports: { edit: true, warm: false, steer: 'native', plan: false },
  account_id: null,
  repo_id: 'r1',
  branch: 'fix/login',
  pr_number: null,
  pr_action: null,
  extra_repo_ids: [] as string[],
  pull_request: null,
  pull_requests: [],
  alert_id: null,
  state: 'idle',
  last_message_preview: null,
  last_error: null,
  created_at: NOW,
  last_active_at: NOW,
  queued_message: null,
  queued_messages: [],
  spawned_by: null,
  spawned: [],
  subagents: [],
  pinned_at: null,
  pin_order: null,
  active_order: null,
  settled_at: null,
  settled_by: null,
  reopened_at: null,
  archived_at: null,
  auto_settle: true,
  ...extra,
});

const file = (name: string, lines: [string, string][], status = 'modified') => ({
  name,
  old_name: null,
  status,
  additions: lines.filter(([sign]) => sign === '+').length,
  deletions: lines.filter(([sign]) => sign === '-').length,
  binary: false,
  truncated: false,
  lines: lines.map(([sign, text]) => ({ sign, text })),
});

const LOGIN = file('src/auth/login.ts', [
  [' ', '@@ -1,3 +1,4 @@'],
  [' ', 'export function login() {'],
  ['-', '  const retries = 1;'],
  ['+', '  const retries = 3;'],
  ['+', '  const backoff = 200;'],
]);
const LOGIN_TEST = file(
  'src/auth/login.test.ts',
  [
    [' ', '@@ -0,0 +1 @@'],
    ['+', 'it("retries three times", () => {});'],
  ],
  'added',
);
const UNCOMMITTED = file(
  'notes.md',
  [
    [' ', '@@ -0,0 +1 @@'],
    ['+', 'remember the backoff'],
  ],
  'added',
);
const TURN = file('src/auth/token.ts', [
  [' ', '@@ -1 +1 @@'],
  ['-', 'const ttl = 60;'],
  ['+', 'const ttl = 600;'],
]);

const diffOf = (source: string, files: ReturnType<typeof file>[], extra: Record<string, unknown> = {}) => ({
  data: {
    branch: 'fix/login',
    base: 'origin/main',
    files,
    additions: files.reduce((sum, one) => sum + one.additions, 0),
    deletions: files.reduce((sum, one) => sum + one.deletions, 0),
    source,
    commit: null,
    turn: null,
    truncated: false,
    ...extra,
  },
});

const checkpoint = (
  ordinal: number,
  messageId: string | null,
  files: { path: string; additions: number; deletions: number }[] = [],
  repos: { repo_id: string; files: { path: string; additions: number; deletions: number }[] }[] = [],
) => ({
  ordinal,
  message_id: messageId,
  status: 'ready',
  files,
  additions: files.reduce((sum, one) => sum + one.additions, 0),
  deletions: files.reduce((sum, one) => sum + one.deletions, 0),
  created_at: NOW,
  repos: repos.map((one) => ({
    ...one,
    status: 'ready',
    additions: one.files.reduce((sum, file) => sum + file.additions, 0),
    deletions: one.files.reduce((sum, file) => sum + file.deletions, 0),
  })),
});

type Seen = { diffs: URLSearchParams[]; sent: string[]; opened: unknown[]; rewound: unknown[] };

/** A Repo Session with two turns, a branch of two files, one commit and an Opened Repo, all answered here. */
async function routes(
  page: Page,
  options: { extraRepos?: boolean; refused?: string | null; branchFiles?: ReturnType<typeof file>[] } = {},
): Promise<Seen> {
  const seen: Seen = { diffs: [], sent: [], opened: [], rewound: [] };
  let rewoundTo: string | null = null;
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: [repo('r1', 'apis'), repo('r2', 'billing')], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/sessions(\?.*)?$/, (route) =>
    route.fulfill({ json: { data: [session(options.extraRepos ? { extra_repo_ids: ['r2'] } : {})] } }),
  );
  await page.route('**/api/sessions/s1/messages', (route) => {
    if (route.request().method() === 'POST') {
      seen.sent.push(route.request().postDataJSON().text);
      return route.fulfill({ status: 202, json: { data: { message_id: 'u9' } } });
    }
    const all = [
      { id: 'u1', role: 'user', status: 'done', created_at: NOW, parts: [{ kind: 'text', text: 'raise the retries' }] },
      { id: 'a1', role: 'agent', status: 'done', created_at: NOW, parts: [{ kind: 'text', text: 'Raised.' }] },
      { id: 'u2', role: 'user', status: 'done', created_at: NOW, parts: [{ kind: 'text', text: 'longer token ttl' }] },
      { id: 'a2', role: 'agent', status: 'done', created_at: NOW, parts: [{ kind: 'text', text: 'Longer.' }] },
    ];
    return route.fulfill({ json: { data: rewoundTo === 'u2' ? all.slice(0, 2) : all } });
  });
  await page.route('**/api/sessions/s1/checkpoints', (route) =>
    route.fulfill({
      json: {
        data: [
          checkpoint(0, null),
          checkpoint(
            1,
            'u1',
            [{ path: 'src/auth/login.ts', additions: 2, deletions: 1 }],
            options.extraRepos ? [{ repo_id: 'r2', files: [{ path: 'invoice.ts', additions: 4, deletions: 0 }] }] : [],
          ),
          checkpoint(2, 'u2', [{ path: 'src/auth/token.ts', additions: 1, deletions: 1 }]),
        ],
        meta: { files_restore_refused: options.refused ?? null },
      },
    }),
  );
  await page.route(/\/api\/sessions\/s1\/diff\/commits/, (route) =>
    route.fulfill({
      json: {
        data: {
          base: 'origin/main',
          commits: [{ sha: 'a'.repeat(40), subject: 'Raise login retries', committed_at: NOW }],
          truncated: false,
        },
      },
    }),
  );
  await page.route(/\/api\/sessions\/s1\/diff\/refs/, (route) =>
    route.fulfill({
      json: {
        data: {
          automatic: 'origin/main',
          head: 'fix/login',
          choices: [
            { label: 'fix/login', local: 'fix/login', remote: null },
            { label: 'main', local: 'main', remote: 'origin/main' },
            { label: 'release', local: null, remote: 'origin/release' },
          ],
        },
      },
    }),
  );
  await page.route(/\/api\/sessions\/s1\/diff(\?|$)/, (route) => {
    const params = new URL(route.request().url()).searchParams;
    seen.diffs.push(params);
    const source = params.get('source') ?? 'branch';
    if (source === 'turn') return route.fulfill({ json: diffOf('turn', [TURN], { turn: Number(params.get('turn')) }) });
    if (source === 'uncommitted') return route.fulfill({ json: diffOf('uncommitted', [UNCOMMITTED]) });
    if (source === 'commit') {
      return route.fulfill({
        json: diffOf('commit', [LOGIN], { commit: { sha: params.get('commit'), subject: 'Raise login retries' } }),
      });
    }
    return route.fulfill({ json: diffOf('branch', options.branchFiles ?? [LOGIN, LOGIN_TEST]) });
  });
  await page.route('**/api/sessions/s1/open-folder', (route) => {
    seen.opened.push(route.request().postDataJSON());
    return route.fulfill({ status: 204 });
  });
  await page.route('**/api/sessions/s1/messages/*/rewind', (route) => {
    seen.rewound.push({ url: route.request().url(), body: route.request().postDataJSON() });
    rewoundTo = route.request().url().includes('/u2/') ? 'u2' : 'u1';
    return route.fulfill({
      json: { data: { reverted: { files: ['src/auth/token.ts'], insertions: 1, deletions: 1 }, unrestored: [] } },
    });
  });
  return seen;
}

const open = async (page: Page) => {
  await page.addInitScript(() => localStorage.setItem('ops-console:workspace.session-diff-open', 'true'));
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  return page.getByRole('complementary', { name: 'Diff' });
};

test('the Diff panel reads Changes, Uncommitted, the latest turn, any turn and one commit', async ({ page }) => {
  const seen = await routes(page);
  const panel = await open(page);
  const source = panel.getByRole('button', { name: /Diff source/ });
  await expect(source).toContainText('Changes');
  await expect(panel).toContainText('fix/login →');

  await source.click();
  await page.getByRole('option', { name: /Uncommitted/ }).click();
  await panel.getByRole('button', { name: 'Expand all files' }).click();
  await expect(panel.getByText('remember the backoff')).toBeVisible();

  await source.click();
  await page.getByRole('option', { name: /Latest turn/ }).click();
  await expect(source).toContainText('Latest turn');
  await panel.getByRole('button', { name: 'Expand all files' }).click();
  await expect(panel.getByText('const ttl = 600;')).toBeVisible();
  expect(seen.diffs.at(-1)?.get('turn')).toBe('2');

  await source.click();
  await page.getByRole('option', { name: /^Turn 1/ }).click();
  await expect(source).toContainText('Turn 1');
  await expect.poll(() => seen.diffs.at(-1)?.get('turn')).toBe('1');

  await source.click();
  await page.getByRole('option', { name: /Raise login retries/ }).click();
  await expect.poll(() => seen.diffs.at(-1)?.get('commit')).toBe('a'.repeat(40));
  // The commit's short SHA links to its page on the Git host.
  await expect(panel.getByRole('link', { name: 'aaaaaaa' })).toHaveAttribute(
    'href',
    `https://github.com/example/apis/commit/${'a'.repeat(40)}`,
  );
});

test('the Diff panel compares with a picked base, picks an Opened Repo, and hides whitespace and test files', async ({
  page,
}) => {
  const seen = await routes(page, { extraRepos: true });
  const panel = await open(page);
  // Hide whitespace is on by default (Settings › Diffs); the toolbar turns it off for the page.
  await expect.poll(() => seen.diffs.some((one) => one.get('ignore_whitespace') === 'true')).toBe(true);
  await panel.getByRole('button', { name: 'Show whitespace changes' }).click();
  await expect(panel.getByRole('button', { name: 'Hide whitespace changes' })).toHaveAttribute('aria-pressed', 'false');

  await panel.getByRole('button', { name: /Compare with/ }).click();
  await expect(page.getByRole('option', { name: /origin\/release.*Remote only/ })).toBeVisible();
  await page.getByRole('option', { name: /^main$/ }).click();
  await expect.poll(() => seen.diffs.some((one) => one.get('base') === 'main')).toBe(true);

  await panel.getByRole('button', { name: /Repository/ }).click();
  await page.getByRole('option', { name: /billing/ }).click();
  await expect.poll(() => seen.diffs.find((one) => one.get('repo_id') === 'r2')?.toString()).toBe('repo_id=r2');

  await expect(panel.getByRole('button', { name: /^Open src\/auth\/login\.test\.ts/ })).toBeVisible();
  await panel.getByRole('button', { name: 'Hide test files' }).click();
  await expect(panel.getByRole('button', { name: /^Open src\/auth\/login\.test\.ts/ })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: /^Open src\/auth\/login\.ts/ })).toBeVisible();
});

test('the Diff panel shows several turns together, and an Opened Repo’s turns', async ({ page }) => {
  const seen = await routes(page, { extraRepos: true });
  const panel = await open(page);
  const source = panel.getByRole('button', { name: /Diff source/ });
  await source.click();
  // The Session's own turn counts what its Opened Repos' checkpoints changed too.
  await expect(page.getByRole('option', { name: /^Turn 1/ })).toContainText('1 more in Opened Repos');
  await page.getByRole('option', { name: /Latest turn/ }).click();
  await expect.poll(() => seen.diffs.at(-1)?.get('turn')).toBe('2');

  await panel.getByRole('button', { name: /Turn range/ }).click();
  await page.getByRole('option', { name: /From turn 1/ }).click();
  await expect.poll(() => seen.diffs.at(-1)?.toString()).toBe('source=turn&turn=2&from_turn=1&ignore_whitespace=true');

  // The same turns in the Opened Repo, read from its own checkpoints.
  await panel.getByRole('button', { name: /Repository/ }).click();
  await page.getByRole('option', { name: /billing/ }).click();
  await expect
    .poll(() => seen.diffs.at(-1)?.toString())
    .toBe('source=turn&repo_id=r2&turn=2&from_turn=1&ignore_whitespace=true');
  await source.click();
  await expect(page.getByRole('option', { name: /^Turn 1/ })).toContainText('1 file +4 −0');
  await page.getByRole('option', { name: /^Turn 1/ }).click();
  // Picking one turn drops the range.
  await expect.poll(() => seen.diffs.at(-1)?.toString()).toBe('source=turn&repo_id=r2&turn=1&ignore_whitespace=true');
});

test('the Diff panel folds files, shows a file tree, finds text with mod+f and opens a file in the editor', async ({
  page,
}) => {
  const seen = await routes(page);
  const panel = await open(page);
  await expect(panel.getByText('const backoff = 200;')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Show file tree' }).click();
  const tree = panel.getByRole('navigation', { name: 'Changes files' });
  await tree
    .getByRole('button', { name: /login\.ts/ })
    .first()
    .click();
  await expect(panel.getByText('const backoff = 200;')).toBeVisible();
  await panel.getByRole('button', { name: 'Collapse all files' }).click();
  await expect(panel.getByText('const backoff = 200;')).toHaveCount(0);

  await panel.getByRole('button', { name: 'Expand all files' }).click();
  await panel.getByText('const backoff = 200;').click();
  await page.keyboard.press('ControlOrMeta+f');
  const find = panel.getByRole('textbox', { name: 'Find in diff' });
  await expect(find).toBeFocused();
  await panel.getByRole('button', { name: 'Collapse all files' }).click();
  await find.fill('retries');
  // Matching files unfold; Enter moves to the next match.
  await expect(panel).toContainText('1 of 3');
  await expect(panel.locator('mark[data-find-current]')).toHaveText('retries');
  await find.press('Enter');
  await expect(panel).toContainText('2 of 3');
  await find.press('Shift+Enter');
  await expect(panel).toContainText('1 of 3');

  await panel.getByRole('button', { name: 'Open src/auth/login.ts, modified, in the editor' }).click();
  // At the file's first changed line, in the editor picked or the first one this machine has.
  await expect
    .poll(() => seen.opened)
    .toEqual([expect.objectContaining({ target: 'editor', path: 'src/auth/login.ts', line: 1 })]);

  await panel.getByRole('button', { name: 'Wrap' }).click();
  await expect(panel.getByRole('button', { name: 'Enable diff line wrapping' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
});

test('lines picked in the diff become comments in the composer and go to the agent in one message', async ({
  page,
}) => {
  const seen = await routes(page);
  const panel = await open(page);
  await panel.getByRole('button', { name: 'Expand all files' }).click();
  const added = panel.getByRole('cell', { name: 'New line 2' });
  await added.click();
  await panel.getByRole('cell', { name: 'New line 3' }).click({ modifiers: ['Shift'] });
  const box = panel.getByRole('form', { name: 'Comment on lines +2 to +3' });
  await box.getByRole('textbox', { name: 'Comment' }).fill('Make the backoff a setting');
  await box.getByRole('textbox', { name: 'Comment' }).press('ControlOrMeta+Enter');
  await expect(panel.getByText('Make the backoff a setting')).toBeVisible();

  // A second comment on another file, as a quote.
  await panel.getByRole('button', { name: /Diff source/ }).click();
  await page.getByRole('option', { name: /Uncommitted/ }).click();
  await panel.getByRole('button', { name: 'Expand all files' }).click();
  await panel.getByRole('cell', { name: 'New line 1' }).click();
  await panel.getByRole('form', { name: 'Comment on lines +1' }).getByRole('button', { name: 'Quote' }).click();

  const chips = page.getByRole('list', { name: 'Review comments' });
  await expect(chips.getByRole('listitem')).toHaveText([/login\.ts \+2 to \+3/, /notes\.md \+1 \(quote\)/]);
  await page.getByRole('textbox', { name: 'Message' }).fill('Please address these');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect.poll(() => seen.sent.length).toBe(1);
  const sent = seen.sent[0] ?? '';
  expect(sent).toMatch(
    /^Please address these\n\n<review_comment sectionTitle="Changes" filePath="src\/auth\/login\.ts" rangeLabel="\+2 to \+3">/,
  );
  expect(sent).toContain('Make the backoff a setting\n```diff\n+  const retries = 3;\n+  const backoff = 200;\n```');
  expect(sent).toContain(
    '<review_comment sectionTitle="Uncommitted" filePath="notes.md" rangeLabel="+1">\n```diff\n+remember the backoff',
  );
  await expect(chips).toHaveCount(0);
});

test('Edit from here rewinds to any prompt with or without the files and puts the prompt back in the box', async ({
  page,
}) => {
  const seen = await routes(page);
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  const prompts = page.getByRole('listitem', { name: 'Your message' });
  await expect(prompts).toHaveCount(2);
  await prompts.last().hover();
  await prompts.last().getByRole('button', { name: 'Edit from here' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Edit from here?' });
  await expect(dialog.getByRole('button', { name: 'Revert files too' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Revert files too' }).click();
  await expect
    .poll(() => seen.rewound)
    .toEqual([{ url: expect.stringContaining('/messages/u2/rewind'), body: { restore_files: true } }]);
  await expect(prompts).toHaveCount(1);
  await expect(page.getByRole('textbox', { name: 'Message' })).toContainText('longer token ttl');
  await expect(page.getByRole('status').filter({ hasText: 'Put back 1 file' })).toContainText('src/auth/token.ts');
});

test('a prompt Edit from here brings back is in the box when the operator left the page meanwhile', async ({
  page,
}) => {
  const seen = await routes(page);
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(/\/rewind$/, async (route) => {
    await held;
    return route.fallback();
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  const go = (path: string) =>
    page.evaluate((to) => {
      history.pushState(null, '', to);
      dispatchEvent(new PopStateEvent('popstate'));
    }, path);
  const prompts = page.getByRole('listitem', { name: 'Your message' });
  await prompts.last().hover();
  await prompts.last().getByRole('button', { name: 'Edit from here' }).click();
  await page.getByRole('button', { name: 'Revert files too' }).click();
  await go('/settings');
  await expect(prompts).toHaveCount(0);
  answer();
  await expect.poll(() => seen.rewound.length).toBe(1);
  await go('/sessions?session=s1');
  await expect(page.getByRole('textbox', { name: 'Message' })).toContainText('longer token ttl');
});

test('Revert files too is off, with why, while another Session works in the folder', async ({ page }) => {
  await routes(page, { refused: 'File restore needs a folder only this Session works in.' });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  const prompt = page.getByRole('listitem', { name: 'Your message' }).first();
  await prompt.hover();
  await prompt.getByRole('button', { name: 'Edit from here' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Edit from here?' });
  await expect(dialog.getByRole('button', { name: 'Revert files too' })).toBeDisabled();
  await expect(dialog).toContainText('File restore needs a folder only this Session works in.');
  await expect(dialog.getByRole('button', { name: 'Revert and keep changes' })).toBeEnabled();
});

test('Settings › Diffs sets the layout, file state and colors the panel starts with', async ({ page }) => {
  await routes(page);
  await page.goto(`${daemon.url}/settings?tab=diffs#token=${daemon.token}`);
  await page.getByRole('radio', { name: 'Split' }).check({ force: true });
  await page.getByRole('radio', { name: 'Expanded' }).check({ force: true });
  await page.getByRole('radio', { name: 'Blue & orange' }).check({ force: true });
  await expect(page.locator('html')).toHaveAttribute('data-diff-colors', 'blue-orange');
  await page.getByRole('switch', { name: 'Open Changes proactively' }).click();
  await expect(page.getByRole('switch', { name: 'Open Changes proactively' })).toHaveAttribute('aria-checked', 'true');

  const panel = await open(page);
  await expect(panel.getByRole('button', { name: 'Split' })).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByText('const backoff = 200;')).toBeVisible();
});

test('a long diff draws files as a scroll reaches them, and a too-long wrapped line has a screen-reader note', async ({
  page,
}) => {
  const many = Array.from({ length: 14 }, (_, at) =>
    file(`src/many/f${at}.ts`, [
      [' ', '@@ -1,30 +1,30 @@'],
      ...Array.from({ length: 30 }, (_, line): [string, string] => ['+', `line ${line} of file ${at}`]),
    ]),
  );
  const long = file('src/huge.min.js', [
    [' ', '@@ -0,0 +1 @@'],
    ['+', 'x'.repeat(100_001)],
  ]);
  await routes(page, { branchFiles: [long, ...many] });
  const panel = await open(page);
  await panel.getByRole('button', { name: 'Expand all files' }).click();

  // The wrapped line is hidden from screen readers; its number says why.
  const number = panel.locator('[data-diff-file="src/huge.min.js"] td[data-line-number="1"]').last();
  await expect(number).toHaveAttribute('aria-label', /too long for screen readers/);
  await expect(panel.locator('[data-diff-file="src/huge.min.js"] td[aria-hidden="true"]')).toHaveCount(1);
  // Unwrapped, the line reads as any other.
  await panel.getByRole('button', { name: 'Wrap' }).click();
  await expect(number).toHaveAttribute('aria-label', 'New line 1');

  // Files far below wait for a scroll; the first ones draw at once.
  const last = panel.locator('[data-diff-file="src/many/f13.ts"]');
  await expect(panel.getByText('line 0 of file 0', { exact: true })).toBeAttached();
  await expect(last.locator('[data-diff-pending]')).toHaveCount(1);
  await last.scrollIntoViewIfNeeded();
  await expect(last.locator('[data-diff-pending]')).toHaveCount(0);
  await expect(last.getByText('line 29 of file 13', { exact: true })).toBeVisible();
});
