import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-01T09:00:00.000Z';
const HEAD = '9c1e4b7d00000000000000000000000000000000';
const ALL = [
  'edit',
  'close',
  'draft',
  'reviewers',
  'labels',
  'delete_branch',
  'update_branch',
  'auto_merge',
  'edit_comment',
  'reactions',
  'checks',
];

// The pull request and every host write are answered here, so each test sees exactly what the page sent.

const pullRequest = (extra: Record<string, unknown> = {}) => ({
  repo_id: 'r1',
  host: 'github',
  slug: 'example/checkout-api',
  number: 7,
  url: 'https://github.com/example/checkout-api/pull/7',
  title: 'Guard empty carts',
  author: 'someone',
  branch: 'fix/empty-cart',
  base_branch: 'main',
  head_sha: HEAD,
  state: 'open',
  review_state: 'approved',
  approved_by: ['lead'],
  checks: 'passed',
  additions: 3,
  deletions: 1,
  body: 'Carts can be empty.',
  opened_at: NOW,
  merged_at: null,
  is_mine: false,
  by_agent: false,
  comment_count: 0,
  resolved_count: 0,
  agent_session_id: null,
  latest_agent_review: null,
  draft: false,
  labels: [] as string[],
  reviewers: [] as string[],
  auto_merge: null as string | null,
  files: [] as unknown[],
  comments: [] as unknown[],
  action_sessions: [] as unknown[],
  commits: [] as unknown[],
  conflicts: { state: 'clean', files: [] as string[], checked_at: null as string | null },
  capabilities: ALL,
  merge_methods: ['squash', 'merge', 'rebase'],
  viewed_files: [] as string[],
  stack: [] as unknown[],
  ...extra,
});

type Sent = { method: string; path: string; body: unknown };

/**
 * Answers the pull request with `detail.current` and every write under it with `answer`, recording what was sent. A
 * write that answers a pull request replaces `detail.current`, as the host would.
 */
async function routeHost(
  page: Page,
  detail: { current: ReturnType<typeof pullRequest> },
  answer: (sent: Sent) => { status: number; json?: unknown } = () => ({ status: 200, json: { data: detail.current } }),
) {
  const sent: Sent[] = [];
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/repos/r1/star', (route) => route.fulfill({ json: { data: { starred: false } } }));
  await page.route('**/api/repos/r1/pull-requests/7/checks', (route) =>
    route.fulfill({ json: { data: [], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/repos\/r1\/pull-requests\/7(\/.*)?$/, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET' && path === '/api/repos/r1/pull-requests/7') {
      return route.fulfill({ json: { data: detail.current } });
    }
    if (request.method() === 'GET') return route.fallback();
    const one = { method: request.method(), path, body: request.postDataJSON() };
    sent.push(one);
    const answered = answer(one);
    return route.fulfill({ status: answered.status, json: answered.json });
  });
  return sent;
}

const openPullRequest = (page: Page) => page.goto(`${daemon.url}/pull-requests?pr=r1/7#token=${daemon.token}`);
const PULL = '/api/repos/r1/pull-requests/7';

test('Merge asks for a method, names the commit read, and can delete the branch and drop agent credit', async ({
  page,
}) => {
  const detail = { current: pullRequest() };
  const sent = await routeHost(page, detail);
  await openPullRequest(page);

  await page.getByRole('button', { name: 'Merge', exact: true }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Merge #7?' });
  await expect(dialog).toContainText('9c1e4b7');
  // The host's default comes first and is picked.
  await expect(dialog.getByRole('radio', { name: 'Squash' })).toBeChecked();
  await dialog.getByText('Remove agent credit from the message').click();
  await dialog.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(sent).toEqual([
    {
      method: 'POST',
      path: `${PULL}/merge`,
      body: { expected_head_sha: HEAD, method: 'squash', delete_branch: true, remove_agent_credit: true },
    },
  ]);
});

test('A merge refused because the branch moved says so and reads the pull request again', async ({ page }) => {
  const detail = { current: pullRequest() };
  await routeHost(page, detail, () => ({
    status: 409,
    json: { error: { code: 'head_moved', message: 'moved' } },
  }));
  await openPullRequest(page);
  await page.getByRole('button', { name: 'Merge', exact: true }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Merge #7?' });
  await dialog.getByRole('radio', { name: 'Rebase' }).check({ force: true });
  await expect(dialog.getByText('Remove agent credit from the message')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Someone pushed to the branch since you read it');
});

test('Merge when ready sets auto-merge, which shows on the page and turns off from the menu', async ({ page }) => {
  const detail = { current: pullRequest() };
  const sent = await routeHost(page, detail, (one) => {
    detail.current = pullRequest({ auto_merge: one.method === 'PUT' ? 'squash' : null });
    return { status: 200, json: { data: detail.current } };
  });
  await openPullRequest(page);
  await page.getByRole('button', { name: 'Merge', exact: true }).click();
  await page.getByRole('button', { name: 'Merge when ready' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Auto-merge is on' })).toContainText('squash');

  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Turn off auto-merge' }).click();
  await expect(page.getByText('Auto-merge is on')).toHaveCount(0);
  expect(sent).toEqual([
    { method: 'PUT', path: `${PULL}/auto-merge`, body: { method: 'squash', expected_head_sha: HEAD } },
    { method: 'DELETE', path: `${PULL}/auto-merge`, body: null },
  ]);
});

test('Edit, draft, close, reopen and update branch go to the host from the More actions menu', async ({ page }) => {
  const detail = { current: pullRequest() };
  const sent = await routeHost(page, detail, (one) => {
    const body = (one.body ?? {}) as Record<string, unknown>;
    if (one.method === 'PATCH') detail.current = { ...detail.current, ...body } as typeof detail.current;
    return { status: 200, json: { data: detail.current } };
  });
  await openPullRequest(page);
  const menu = page.getByRole('button', { name: 'More actions' });

  await menu.click();
  await page.getByRole('menuitem', { name: 'Edit title and description' }).click();
  const edit = page.getByRole('alertdialog', { name: 'Edit title and description' });
  await edit.getByRole('textbox', { name: 'Title' }).fill('Guard empty and null carts');
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: '#7 Guard empty and null carts' })).toBeVisible();

  await menu.click();
  await page.getByRole('menuitem', { name: 'Convert to draft' }).click();
  await expect(page.getByRole('button', { name: 'Merge', exact: true })).toBeDisabled();

  await menu.click();
  await page.getByRole('menuitem', { name: 'Update branch' }).click();

  await menu.click();
  await page.getByRole('menuitem', { name: 'Close PR…' }).click();
  await page.getByRole('alertdialog', { name: 'Close #7?' }).getByRole('button', { name: 'Close PR' }).click();
  await menu.click();
  await expect(page.getByRole('menuitem', { name: 'Reopen PR' })).toBeVisible();
  await page.keyboard.press('Escape');

  expect(sent).toEqual([
    { method: 'PATCH', path: PULL, body: { title: 'Guard empty and null carts' } },
    { method: 'PATCH', path: PULL, body: { draft: true } },
    { method: 'POST', path: `${PULL}/update-branch`, body: { expected_head_sha: HEAD } },
    { method: 'PATCH', path: PULL, body: { state: 'closed' } },
  ]);
});

test('A merged pull request offers Revert, which opens the new one, and Delete branch, which asks first', async ({
  page,
}) => {
  const detail = { current: pullRequest({ state: 'merged', merged_at: NOW }) };
  const sent = await routeHost(page, detail, (one) =>
    one.path.endsWith('/revert')
      ? {
          status: 201,
          json: {
            data: { number: 8, url: 'https://github.com/example/checkout-api/pull/8', branch: 'revert-7-9c1e4b7' },
          },
        }
      : { status: 200, json: { data: detail.current } },
  );
  await openPullRequest(page);
  const menu = page.getByRole('button', { name: 'More actions' });
  await menu.click();
  await expect(page.getByRole('menuitem', { name: /Close PR|Reopen PR/ })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Delete branch…' }).click();
  await page
    .getByRole('alertdialog', { name: 'Delete fix/empty-cart?' })
    .getByRole('button', { name: 'Delete branch' })
    .click();

  await menu.click();
  await page.getByRole('menuitem', { name: 'Revert…' }).click();
  await page.getByRole('alertdialog', { name: 'Revert #7?' }).getByRole('button', { name: 'Open revert PR' }).click();
  await expect(page).toHaveURL(/pr=r1%2F8/);
  expect(sent.map((one) => `${one.method} ${one.path}`)).toEqual([`DELETE ${PULL}/branch`, `POST ${PULL}/revert`]);
});

test('GitLab says merge request: the menu reads Close MR', async ({ page }) => {
  const detail = {
    current: pullRequest({ host: 'gitlab', url: 'https://gitlab.com/example/checkout-api/-/merge_requests/7' }),
  };
  await routeHost(page, detail);
  await openPullRequest(page);
  await page.getByRole('button', { name: 'More actions' }).click();
  await expect(page.getByRole('menuitem', { name: 'Close MR…' })).toBeVisible();
});
