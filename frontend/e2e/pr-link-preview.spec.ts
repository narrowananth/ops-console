import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-02T09:00:00.000Z';
const PR_URL = 'https://github.com/acme/orders-api/pull/12';
const OTHER_URL = 'https://github.com/acme/billing/pull/3';

const REPO = {
  id: 'r1',
  name: 'orders-api',
  path: '/work/orders-api',
  host: 'github',
  remote_slug: 'acme/orders-api',
  origin_slug: null,
  default_branch: 'main',
  created_at: NOW,
  branch: 'main',
  dirty: false,
  missing: false,
  session_count: 1,
};

/** A Session whose agent reply names a pull request of the imported Repo, and one of a Repo not imported. */
async function open(page: Page, preview: (route: Parameters<Parameters<Page['route']>[1]>[0]) => Promise<void>) {
  const asked: string[] = [];
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [REPO], meta: { next_cursor: null } } }));
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => {
    const kind = new URL(route.request().url()).searchParams.get('kind');
    return route.fulfill({
      json: {
        data: kind === 'anonymous' || kind === 'devtools' ? [] : [fakeSession({ title: 'Retry the order sync' })],
      },
    });
  });
  await page.route('**/api/sessions/s1/messages', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'm1',
            role: 'agent',
            status: 'done',
            created_at: NOW,
            parts: [{ kind: 'text', text: `Opened ${PR_URL} and saw ${OTHER_URL} too.` }],
          },
        ],
      },
    }),
  );
  await page.route(/\/api\/pull-request-preview\?/, (route) => {
    asked.push(new URL(route.request().url()).searchParams.get('url') ?? '');
    return preview(route);
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  return asked;
}

test('a pull request link of an imported Repo shows its card on hover, read once', async ({ page }) => {
  const asked = await open(page, (route) =>
    route.fulfill({
      json: {
        data: {
          repo_id: 'r1',
          host: 'github',
          slug: 'acme/orders-api',
          number: 12,
          title: 'Retry the order sync',
          author: 'octo',
          state: 'open',
          draft: true,
          checks: 'failed',
          review_state: 'changes_requested',
          branch: 'fix/retry',
          base_branch: 'main',
        },
      },
    }),
  );
  const link = page.getByRole('link', { name: PR_URL });
  await link.hover();
  const card = page.getByRole('tooltip');
  await expect(card).toContainText('Retry the order sync');
  await expect(card).toContainText('acme/orders-api #12 · Draft pull request by octo');
  await expect(card).toContainText('fix/retry → main');
  await expect(card).toContainText('Checks failed · Changes requested');

  await page.mouse.move(0, 0);
  await expect(card).toHaveCount(0);
  await link.hover();
  await expect(card).toContainText('Retry the order sync');
  expect(asked).toEqual([PR_URL]);

  // A pull request of a Repo the console has not imported stays a plain link.
  await page.mouse.move(0, 0);
  await page.getByRole('link', { name: OTHER_URL }).hover();
  await page.waitForTimeout(800);
  await expect(card).toHaveCount(0);
  expect(asked).toEqual([PR_URL]);
});

test('a pull request the host cannot read says why in the card', async ({ page }) => {
  await open(page, (route) =>
    route.fulfill({
      status: 404,
      json: { error: { code: 'not_found', message: 'orders-api has no pull request #12' } },
    }),
  );
  await page.getByRole('link', { name: PR_URL }).hover();
  await expect(page.getByRole('tooltip')).toContainText('orders-api has no pull request #12');
});
