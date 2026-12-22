import { expect, type Page, test } from '@playwright/test';
import { dropdown, pick } from './dropdown';
import { daemon, NOW } from './pr-host-fixture';

const row = (number: number, extra: Record<string, unknown>) => ({
  repo_id: 'r1',
  host: 'github',
  slug: 'example/checkout-api',
  number,
  url: `https://github.com/example/checkout-api/pull/${number}`,
  title: `Pull ${number}`,
  author: 'someone',
  branch: `branch-${number}`,
  base_branch: 'main',
  head_sha: '9c1e4b7d00000000000000000000000000000000',
  state: 'open',
  review_state: 'none',
  approved_by: [] as string[],
  checks: 'passed',
  additions: 1,
  deletions: 0,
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
  auto_merge: null,
  ...extra,
});

const ROWS = [
  row(1, { title: 'Fix the cart', checks: 'failed', author: 'lee', labels: ['bug'] }),
  row(2, { title: 'Docs for refunds', author: 'kim', draft: true }),
  row(3, { title: 'Faster search', slug: 'example/search', repo_id: 'r2', checks: 'failed', author: 'kim' }),
  row(4, { title: 'Bump deps', author: 'lee', base_branch: 'release', review_state: 'approved' }),
];

type View = { id: string; name: string; filters: unknown; created_at: string };

/** The pull request list and the saved views, answered here; `views` is what the daemon keeps. */
async function routeList(page: Page) {
  const views: View[] = [];
  const sent: { method: string; body: unknown }[] = [];
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => route.fulfill({ json: { data: [] } }));
  await page.route(/\/api\/pull-requests(\?.*)?$/, (route) =>
    route.fulfill({ json: { data: ROWS, meta: { synced_at: NOW, stale: false, next_cursor: null } } }),
  );
  await page.route(/\/api\/pull-request-views(\/.*)?$/, (route) => {
    const request = route.request();
    if (request.method() === 'GET') return route.fulfill({ json: { data: views, meta: { next_cursor: null } } });
    sent.push({ method: request.method(), body: request.postDataJSON() });
    if (request.method() === 'POST') {
      const body = request.postDataJSON() as { name: string; filters: unknown };
      const view = { id: `v${views.length + 1}`, name: body.name, filters: body.filters, created_at: NOW };
      views.push(view);
      return route.fulfill({ status: 201, json: { data: view } });
    }
    views.splice(0, views.length);
    return route.fulfill({ status: 204 });
  });
  return sent;
}

const titles = (page: Page) =>
  page.getByRole('listitem').getByText(/^(Fix the cart|Docs for refunds|Faster search|Bump deps)$/);

test('Filters narrow the list by checks, author, draft and base, and Group by sorts it by repository', async ({
  page,
}) => {
  await routeList(page);
  await page.goto(`${daemon.url}/pull-requests#token=${daemon.token}`);
  await page.getByRole('group', { name: 'Whose pull requests' }).getByRole('button', { name: 'All' }).click();
  await expect(titles(page)).toHaveCount(4);

  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  const filters = page.getByRole('group', { name: 'Filters' });
  await pick(dropdown(filters, 'Checks'), 'Failing');
  await expect(titles(page)).toHaveText(['Fix the cart', 'Faster search']);
  await pick(dropdown(filters, 'Author'), 'kim');
  await expect(titles(page)).toHaveText(['Faster search']);
  await expect(page.getByRole('button', { name: /^Filters/ })).toHaveText('Filters · 2');

  await filters.getByRole('button', { name: 'Clear filters' }).click();
  await pick(dropdown(filters, 'Draft'), 'Drafts');
  await expect(titles(page)).toHaveText(['Docs for refunds']);
  await pick(dropdown(filters, 'Draft'), 'Any');
  await pick(dropdown(filters, 'Base'), 'release');
  await expect(titles(page)).toHaveText(['Bump deps']);
  await pick(dropdown(filters, 'Base'), 'Any');

  await pick(dropdown(page, 'Group by'), 'Repository');
  await expect(page.getByRole('region', { name: 'example/checkout-api' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'example/search' })).toBeVisible();
  await expect(page.getByText('Changes requested')).toHaveCount(0);
});

test('A saved view keeps the filters, puts them back when picked, and can be deleted', async ({ page }) => {
  const sent = await routeList(page);
  await page.goto(`${daemon.url}/pull-requests#token=${daemon.token}`);
  const whose = page.getByRole('group', { name: 'Whose pull requests' });
  await whose.getByRole('button', { name: 'Others' }).click();
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await pick(dropdown(page.getByRole('group', { name: 'Filters' }), 'Checks'), 'Failing');

  const view = dropdown(page, 'Saved view');
  await view.click();
  await page.getByRole('searchbox', { name: 'Search Saved view' }).fill('Failing');
  await page.getByRole('option', { name: /Save these filters as “Failing”/ }).click();
  await expect(view).toHaveText(/Failing/);

  await whose.getByRole('button', { name: 'Mine' }).click();
  await page.getByRole('group', { name: 'Filters' }).getByRole('button', { name: 'Clear filters' }).click();
  await expect(view).toHaveText(/None/);

  await pick(view, 'Failing');
  await expect(whose.getByRole('button', { name: 'Others' })).toHaveAttribute('aria-pressed', 'true');
  await expect(titles(page)).toHaveText(['Fix the cart', 'Faster search']);

  await page.getByRole('button', { name: 'Delete view Failing' }).click();
  await expect(view).toHaveText(/None/);
  await expect(titles(page)).toHaveText(['Fix the cart', 'Faster search']);
  expect(sent).toEqual([
    {
      method: 'POST',
      body: {
        name: 'Failing',
        filters: {
          whose: 'others',
          q: '',
          repo: null,
          author: null,
          label: null,
          review: null,
          checks: 'failed',
          draft: null,
          base_branch: null,
          group: 'next',
        },
      },
    },
    { method: 'DELETE', body: null },
  ]);
});
