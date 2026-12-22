import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';
import { open as openInbox, REPO, routeInbox, rowOf, section } from './inbox-fixture';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const openGeneral = (page: Page) => page.goto(`${daemon.url}/settings#token=${daemon.token}`);
const confirmations = (page: Page) => page.getByRole('region', { name: 'Confirmations' });

const menu = async (page: Page, title: string) => {
  await rowOf(page, title).hover();
  await page.getByRole('button', { name: `Actions for ${title}` }).click();
};

test('Sidebar pages hides links in this browser; a hidden page still opens from its address', async ({ page }) => {
  await openGeneral(page);
  const nav = page.getByRole('navigation', { name: 'Ops Console' });
  await expect(nav.getByRole('link', { name: 'Monitor' })).toBeVisible();
  await page.getByRole('switch', { name: 'Show Monitor' }).click();
  await page.getByRole('switch', { name: 'Show Skills' }).click();
  await expect(nav.getByRole('link', { name: 'Monitor' })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Skills' })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Sessions' })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('switch', { name: 'Show Monitor' })).toHaveAttribute('aria-checked', 'false');
  await expect(nav.getByRole('link', { name: 'Monitor' })).toHaveCount(0);
  await page.goto(`${daemon.url}/monitor#token=${daemon.token}`);
  await expect(page).toHaveURL(/\/monitor/);

  await openGeneral(page);
  await page.getByRole('switch', { name: 'Show Monitor' }).click();
  await page.getByRole('switch', { name: 'Show Skills' }).click();
  await expect(nav.getByRole('link', { name: 'Monitor' })).toBeVisible();
});

test('Repo order lists Repos by name, newest imported or most Sessions', async ({ page }) => {
  const repo = (id: string, name: string, created_at: string, session_count: number) => ({
    ...REPO,
    id,
    name,
    path: `/work/${name}`,
    created_at,
    session_count,
  });
  await page.route('**/api/repos', (route) =>
    route.fulfill({
      json: {
        data: [
          repo('r1', 'billing', '2026-12-01T00:00:00.000Z', 2),
          repo('r2', 'checkout-api', '2026-12-20T00:00:00.000Z', 1),
          repo('r3', 'admin', '2026-12-10T00:00:00.000Z', 9),
        ],
        meta: { next_cursor: null },
      },
    }),
  );
  const names = () =>
    page
      .getByRole('region', { name: 'Imported repos' })
      .locator(':scope > div > section > ul > li')
      .evaluateAll((items) => items.map((item) => item.getAttribute('aria-label')));
  await page.goto(`${daemon.url}/repos#token=${daemon.token}`);
  await expect.poll(names).toEqual(['admin', 'billing', 'checkout-api']);

  for (const [choice, order] of [
    ['Newest', ['checkout-api', 'admin', 'billing']],
    ['Most Sessions', ['admin', 'billing', 'checkout-api']],
  ] as const) {
    await openGeneral(page);
    await page.getByRole('group', { name: 'Repo order' }).getByText(choice).click();
    await page.goto(`${daemon.url}/repos#token=${daemon.token}`);
    await expect.poll(names).toEqual(order);
  }
  await openGeneral(page);
  await page.getByRole('group', { name: 'Repo order' }).getByText('Name').click();
});

test('Confirm unpin and Confirm archive ask first; Cancel leaves the Session as it was', async ({ page }) => {
  await openGeneral(page);
  const unpin = confirmations(page).getByRole('switch', { name: 'Confirm unpin' });
  const archive = confirmations(page).getByRole('switch', { name: 'Confirm archive' });
  await expect(unpin).toHaveAttribute('aria-checked', 'false');
  await expect(archive).toHaveAttribute('aria-checked', 'false');
  await unpin.click();
  await archive.click();

  const state = await routeInbox(page, [
    fakeSession({ id: 's1', title: 'Fix the cart', pinned_at: '2026-12-21T10:00:00.000Z', pin_order: 1 }),
    fakeSession({ id: 's2', title: 'Tidy logs' }),
  ]);
  await openInbox(page);
  await expect(section(page, 'Pinned')).toContainText('Fix the cart');
  const ask = page.getByRole('alertdialog');
  await menu(page, 'Fix the cart');
  await page.getByRole('menuitem', { name: 'Unpin' }).click();
  await expect(ask.getByRole('heading')).toHaveText('Unpin “Fix the cart”?');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(section(page, 'Pinned')).toContainText('Fix the cart');
  await menu(page, 'Fix the cart');
  await page.getByRole('menuitem', { name: 'Unpin' }).click();
  await ask.getByRole('button', { name: 'Unpin' }).click();
  await expect(section(page, 'Active')).toContainText('Fix the cart');

  await menu(page, 'Tidy logs');
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  await expect(ask.getByRole('heading')).toHaveText('Archive “Tidy logs”?');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(rowOf(page, 'Tidy logs')).toBeVisible();
  expect(state.calls.some((call) => call.path === '/sessions/s2/archive')).toBe(false);
  await menu(page, 'Tidy logs');
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  await ask.getByRole('button', { name: 'Archive' }).click();
  await expect(rowOf(page, 'Tidy logs')).toHaveCount(0);

  await openGeneral(page);
  await unpin.click();
  await archive.click();
  await expect(unpin).toHaveAttribute('aria-checked', 'false');
});

test('Confirm delete off deletes an archived Session at once', async ({ page }) => {
  const gone = fakeSession({
    id: 'd1',
    title: 'Old scratch',
    kind: 'anonymous',
    repo_id: null,
    archived_at: '2026-12-21T10:00:00.000Z',
  });
  const deleted: string[] = [];
  await page.route(/\/api\/sessions\?/, (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get('archived') !== 'true') return route.fallback();
    return route.fulfill({ json: { data: deleted.length ? [] : [gone], meta: { next_cursor: null } } });
  });
  await page.route(/\/api\/sessions\/d1$/, (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    deleted.push('d1');
    return route.fulfill({ status: 204 });
  });
  await openGeneral(page);
  const remove = confirmations(page).getByRole('switch', { name: 'Confirm delete' });
  await expect(remove).toHaveAttribute('aria-checked', 'true');
  await remove.click();

  await page.goto(`${daemon.url}/settings?tab=archive#token=${daemon.token}`);
  const pane = page.getByRole('region', { name: 'Archive', exact: true }).last();
  await pane.getByRole('listitem').filter({ hasText: 'Old scratch' }).getByRole('button', { name: 'Delete' }).click();
  await expect.poll(() => deleted).toEqual(['d1']);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);

  await openGeneral(page);
  await remove.click();
  await expect(remove).toHaveAttribute('aria-checked', 'true');
});
