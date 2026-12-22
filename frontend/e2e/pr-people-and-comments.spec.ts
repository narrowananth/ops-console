import { expect, test } from '@playwright/test';
import { dropdown, pick } from './dropdown';
import { HEAD, NOW, openPullRequest, PULL, pullRequest, routeHost } from './pr-host-fixture';

const comment = (extra: Record<string, unknown> = {}) => ({
  id: 'c1',
  parent_id: null,
  author: 'me',
  by_agent: false,
  is_mine: true,
  body: 'Guard the empty cart.',
  file_path: null,
  line: null,
  resolved: false,
  outdated: null,
  hunk: null,
  created_at: NOW,
  reply_count: 0,
  reactions: [{ reaction: '+1', count: 2, mine: false }],
  ...extra,
});

test('Reviewers and labels are added and removed from the side cards', async ({ page }) => {
  await page.route('**/api/repos/r1/pull-request-options', (route) =>
    route.fulfill({
      json: {
        data: {
          labels: [
            { name: 'bug', color: null },
            { name: 'docs', color: null },
          ],
          people: ['kim', 'lee', 'someone'],
          merge_methods: ['squash'],
        },
      },
    }),
  );
  const detail = { current: pullRequest({ reviewers: ['kim'], labels: ['bug'] }) };
  const sent = await routeHost(page, detail, (one) => {
    const body = one.body as { reviewers?: string[]; labels?: string[] };
    detail.current = { ...detail.current, ...body };
    return { status: 200, json: { data: detail.current } };
  });
  await openPullRequest(page);

  const people = page.getByRole('region', { name: 'People' });
  await expect(people.getByRole('list', { name: 'Reviewers' })).toContainText('kim');
  await pick(dropdown(people, 'Add reviewer'), 'lee');
  await expect(people.getByRole('list', { name: 'Reviewers' })).toContainText('lee');

  const labels = page.getByRole('region', { name: 'Labels' });
  await labels.getByRole('button', { name: 'Remove label bug' }).click();
  await expect(labels.getByRole('list', { name: 'Labels' })).toHaveCount(0);
  await pick(dropdown(labels, 'Add label'), 'docs');
  await expect(labels.getByRole('list', { name: 'Labels' })).toContainText('docs');

  expect(sent).toEqual([
    { method: 'PUT', path: `${PULL}/reviewers`, body: { reviewers: ['kim', 'lee'] } },
    { method: 'PUT', path: `${PULL}/labels`, body: { labels: [] } },
    { method: 'PUT', path: `${PULL}/labels`, body: { labels: ['docs'] } },
  ]);
});

test('A comment of yours is edited in place, and a reaction is added and taken back', async ({ page }) => {
  const detail = { current: pullRequest({ comments: [comment()] }) };
  const sent = await routeHost(page, detail, (one) => {
    if (one.path.endsWith('/body')) {
      const edited = comment({ body: (one.body as { body: string }).body });
      detail.current = { ...detail.current, comments: [edited] };
      return { status: 200, json: { data: edited } };
    }
    const { on } = one.body as { on: boolean };
    return {
      status: 200,
      json: { data: comment({ reactions: [{ reaction: '+1', count: on ? 3 : 2, mine: on }] }) },
    };
  });
  await openPullRequest(page);

  await page.getByRole('button', { name: 'More for this comment' }).click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  const box = page.getByRole('textbox', { name: 'Edit comment' });
  await box.fill('Guard the empty cart before checkout.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(box).toHaveCount(0);
  await expect(page.getByText('Guard the empty cart before checkout.')).toBeVisible();

  const thumbs = page.getByRole('button', { name: '+1 reaction, 2' });
  await thumbs.click();
  await expect(page.getByRole('button', { name: '+1 reaction, 3' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: '+1 reaction, 3' }).click();
  await expect(page.getByRole('button', { name: '+1 reaction, 2' })).toHaveAttribute('aria-pressed', 'false');

  expect(sent).toEqual([
    { method: 'PUT', path: `${PULL}/comments/c1/body`, body: { body: 'Guard the empty cart before checkout.' } },
    { method: 'POST', path: `${PULL}/comments/c1/reactions`, body: { reaction: '+1', on: true } },
    { method: 'POST', path: `${PULL}/comments/c1/reactions`, body: { reaction: '+1', on: false } },
  ]);
});

test('Changes on a commit opens what that commit alone changed', async ({ page }) => {
  await page.route(`**${PULL}/commits/${HEAD}/diff*`, (route) =>
    route.fulfill({
      json: {
        data: {
          sha: HEAD,
          files: [
            {
              name: 'src/cart.ts',
              additions: 1,
              deletions: 0,
              lines: [
                { sign: ' ', text: '@@ -1,1 +1,2 @@' },
                { sign: ' ', text: 'export function total() {' },
                { sign: '+', text: '  if (!cart.length) return 0;' },
              ],
            },
          ],
        },
      },
    }),
  );
  const detail = {
    current: pullRequest({
      commits: [{ sha: HEAD, message: 'Guard empty carts', author: 'someone', created_at: NOW, url: null }],
    }),
  };
  await routeHost(page, detail);
  await openPullRequest(page);
  await page.getByRole('tab', { name: /Commits/ }).click();
  const toggle = page.getByRole('button', { name: `Changes in ${HEAD.slice(0, 7)}` });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const changes = page.getByRole('region', { name: `Changes in ${HEAD.slice(0, 7)}` });
  await expect(changes).toContainText('src/cart.ts');
  await expect(changes).toContainText('if (!cart.length) return 0;');
  await toggle.click();
  await expect(changes).toHaveCount(0);
});
