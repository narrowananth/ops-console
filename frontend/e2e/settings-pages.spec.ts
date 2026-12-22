import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-12-21T10:00:00.000Z';

const open = (page: Page, address: string) => page.goto(`${daemon.url}${address}#token=${daemon.token}`);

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
  worktree_cleanup: null,
});

test.describe('Settings › Archive', () => {
  /** 120 archived Sessions over two Repos and none, answered 100 to a page, newest archived first. */
  async function archive(page: Page) {
    const all = Array.from({ length: 120 }, (_, at) =>
      fakeSession({
        id: `a${at}`,
        title: `Archived ${at}`,
        repo_id: at === 0 ? null : at % 2 === 0 ? 'r1' : 'r2',
        kind: at === 0 ? 'anonymous' : 'repo',
        branch: at === 7 ? 'fix/empty-cart' : 'main',
        archived_at: new Date(Date.parse(NOW) - at * 60_000).toISOString(),
      }),
    );
    const reads: URLSearchParams[] = [];
    await page.route('**/api/repos', (route) =>
      route.fulfill({
        json: { data: [repo('r1', 'checkout-api'), repo('r2', 'billing')], meta: { next_cursor: null } },
      }),
    );
    await page.route(/\/api\/sessions\?/, (route) => {
      const query = new URL(route.request().url()).searchParams;
      if (query.get('archived') !== 'true') return route.fallback();
      reads.push(query);
      const q = query.get('q')?.toLowerCase() ?? '';
      const matches = all.filter((one) => q === '' || one.title.toLowerCase().includes(q) || one.branch?.includes(q));
      const from = Number(query.get('cursor') ?? 0);
      const page = matches.slice(from, from + 100);
      return route.fulfill({
        json: { data: page, meta: { next_cursor: from + 100 < matches.length ? String(from + 100) : null } },
      });
    });
    const unarchived: string[] = [];
    await page.route(/\/api\/sessions\/[^/]+\/unarchive$/, (route) => {
      const id = route.request().url().split('/').at(-2) ?? '';
      unarchived.push(id);
      return route.fulfill({ json: { data: { ...all.find((one) => one.id === id), archived_at: null } } });
    });
    return { reads, unarchived };
  }

  test('lists every archived Session under its Repo, a chunk at a time, reading the next page when the drawn rows run out', async ({
    page,
  }) => {
    const { reads } = await archive(page);
    await open(page, '/settings/archived');
    await expect(page).toHaveURL(/\/settings\?tab=archive/);
    const pane = page.getByRole('region', { name: 'Archive', exact: true }).last();
    await expect(pane.getByText('100+ archived Sessions')).toBeVisible();
    // Repos A→Z, No Repo last; 50 rows drawn at first.
    await expect(pane.getByRole('heading', { level: 3 })).toHaveText(['billing', 'checkout-api', 'No Repo']);
    await expect(pane.getByRole('listitem')).toHaveCount(50);
    await expect(pane.getByRole('listitem').first()).toContainText('created');

    await pane.getByRole('button', { name: 'Show more' }).click();
    await expect(pane.getByRole('listitem')).toHaveCount(100);
    await expect.poll(() => reads.some((read) => read.get('cursor') === '100')).toBe(true);
    await pane.getByRole('button', { name: 'Show more' }).click();
    await expect(pane.getByRole('listitem')).toHaveCount(120);
    await expect(pane.getByText('120 archived Sessions')).toBeVisible();
    await expect(pane.getByRole('button', { name: 'Show more' })).toHaveCount(0);
  });

  test('searches on the daemon, and a row’s right-click menu unarchives it', async ({ page }) => {
    const { reads, unarchived } = await archive(page);
    await open(page, '/settings?tab=archive');
    const pane = page.getByRole('region', { name: 'Archive', exact: true }).last();
    await pane.getByRole('searchbox', { name: 'Search archived Sessions' }).fill('empty-cart');
    await expect(pane.getByRole('listitem')).toHaveCount(1);
    expect(reads.some((read) => read.get('q') === 'empty-cart')).toBe(true);
    await pane.getByRole('listitem').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Unarchive' }).click();
    await expect.poll(() => unarchived).toEqual(['a7']);

    await pane.getByRole('searchbox', { name: 'Search archived Sessions' }).fill('nothing like it');
    await expect(pane.getByText('No archived Session matches “nothing like it”.')).toBeVisible();
  });

  test('with none archived, says how a Session gets here', async ({ page }) => {
    await page.route(/\/api\/sessions\?/, (route) =>
      new URL(route.request().url()).searchParams.get('archived') === 'true'
        ? route.fulfill({ json: { data: [], meta: { next_cursor: null } } })
        : route.fallback(),
    );
    await open(page, '/settings?tab=archive');
    await expect(page.getByText('No archived Sessions')).toBeVisible();
    await expect(page.getByText(/Archive a Session from its ⋯ menu/)).toBeVisible();
  });
});
