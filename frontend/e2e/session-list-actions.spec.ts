import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';
import { open, routeInbox, rowOf } from './inbox-fixture';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const openSession = (page: Page, id: string) => page.goto(`${daemon.url}/sessions?session=${id}#token=${daemon.token}`);
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Selected Sessions' });
const posted = (state: Awaited<ReturnType<typeof routeInbox>>, path: string) =>
  state.calls.filter((call) => call.path === path).length;

test('an unread row is bold with a dot, and opening it marks it read', async ({ page }) => {
  const state = await routeInbox(page, [
    fakeSession({ id: 's1', title: 'Fix the cart', unread: true, can_mark_unread: true }),
    fakeSession({ id: 's2', title: 'Tidy the logs' }),
  ]);
  await open(page);
  const row = rowOf(page, 'Fix the cart');
  await expect(row).toHaveAttribute('data-unread', 'true');
  await expect(row.getByRole('img', { name: 'Unread' })).toBeVisible();
  await expect(row.getByText('Fix the cart')).toHaveCSS('font-weight', '700');
  await expect(rowOf(page, 'Tidy the logs').getByRole('img', { name: 'Unread' })).toHaveCount(0);

  await row.getByRole('button').first().click();
  await expect.poll(() => posted(state, '/sessions/s1/read')).toBe(1);
  await expect(row.getByRole('img', { name: 'Unread' })).toHaveCount(0);
});

test('right-click and Shift+F10 open the row menu: Pin, Settle, Copy link, Copy ID and Archive', async ({ page }) => {
  await routeInbox(page, [fakeSession({ id: 's1', title: 'Fix the cart' })]);
  await open(page);

  await rowOf(page, 'Fix the cart').click({ button: 'right' });
  await expect(page.getByRole('menuitem')).toHaveText(['Pin', 'Settle', /^Copy link/, 'Copy ID', 'Archive']);
  await page.keyboard.press('Escape');

  await rowOf(page, 'Fix the cart').getByRole('button').first().focus();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menuitem')).toHaveText(['Pin', 'Settle', /^Copy link/, 'Copy ID', 'Archive']);
});

test('Mod+click and Shift+click build a Selection; its bar settles them all, and Escape clears it', async ({
  page,
}) => {
  const state = await routeInbox(page, [
    fakeSession({ id: 's1', title: 'First', last_active_at: '2026-01-04T00:00:00.000Z' }),
    fakeSession({ id: 's2', title: 'Second', last_active_at: '2026-01-03T00:00:00.000Z' }),
    fakeSession({ id: 's3', title: 'Third', last_active_at: '2026-01-02T00:00:00.000Z' }),
    fakeSession({ id: 's4', title: 'Fourth', last_active_at: '2026-01-01T00:00:00.000Z' }),
  ]);
  await open(page);
  const rows = page.locator('li[data-row-id]');
  const titles = await rows.allInnerTexts();
  const ordered = ['First', 'Second', 'Third', 'Fourth'].sort(
    (a, b) => titles.findIndex((one) => one.includes(a)) - titles.findIndex((one) => one.includes(b)),
  );
  const [a, , c] = ordered as [string, string, string, string];

  await rowOf(page, a)
    .getByRole('button')
    .first()
    .click({ modifiers: ['ControlOrMeta'] });
  await expect(bar(page)).toContainText('1 selected');
  await rowOf(page, c)
    .getByRole('button')
    .first()
    .click({ modifiers: ['Shift'] });
  await expect(bar(page)).toContainText('3 selected');
  await expect(page.locator('li[data-picked]')).toHaveCount(3);

  await page.keyboard.press('Escape');
  await expect(bar(page)).toHaveCount(0);
  await expect(page.locator('li[data-picked]')).toHaveCount(0);

  await rowOf(page, a)
    .getByRole('button')
    .first()
    .click({ modifiers: ['ControlOrMeta'] });
  await rowOf(page, c)
    .getByRole('button')
    .first()
    .click({ modifiers: ['ControlOrMeta'] });
  await expect(bar(page)).toContainText('2 selected');

  // Right-clicking a picked row offers the Selection's actions.
  await rowOf(page, a).click({ button: 'right' });
  await expect(page.getByRole('menu')).toContainText('2 Sessions');
  await page.keyboard.press('Escape');

  await bar(page).getByRole('button', { name: 'Settle' }).click();
  await expect
    .poll(() =>
      state.calls
        .filter((call) => call.path.endsWith('/settle'))
        .map((call) => call.path)
        .sort(),
    )
    .toEqual([a, c].map((title) => `/sessions/${state.sessions.find((one) => one.title === title)?.id}/settle`).sort());
  await expect(page.getByRole('status').filter({ hasText: '2 Sessions' })).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
});

test('a plain click opens the row and clears the Selection', async ({ page }) => {
  await routeInbox(page, [fakeSession({ id: 's1', title: 'First' }), fakeSession({ id: 's2', title: 'Second' })]);
  await open(page);
  await rowOf(page, 'First')
    .getByRole('button')
    .first()
    .click({ modifiers: ['ControlOrMeta'] });
  await rowOf(page, 'Second')
    .getByRole('button')
    .first()
    .click({ modifiers: ['ControlOrMeta'] });
  await expect(bar(page)).toContainText('2 selected');
  await rowOf(page, 'Second').getByRole('button').first().click();
  await expect(bar(page)).toHaveCount(0);
  await expect(page).toHaveURL(/session=s2/);
});

test('the palette marks the open Session unread, and then read', async ({ page }) => {
  const state = await routeInbox(page, [fakeSession({ id: 's1', title: 'Fix the cart', can_mark_unread: true })]);
  await openSession(page, 's1');
  await expect(rowOf(page, 'Fix the cart')).toBeVisible();
  const palette = page.getByTestId('command-palette');

  await page.keyboard.press('ControlOrMeta+k');
  await palette.getByRole('combobox').fill('Mark unread');
  await palette.getByRole('option', { name: /Mark unread/ }).click();
  await expect.poll(() => posted(state, '/sessions/s1/unread')).toBe(1);
  // Marked unread while open, it stays unread until opened again.
  await expect(rowOf(page, 'Fix the cart')).toHaveAttribute('data-unread', 'true');

  await page.keyboard.press('ControlOrMeta+k');
  await palette.getByRole('combobox').fill('Mark read');
  await palette.getByRole('option', { name: /^Mark read/ }).click();
  await expect(rowOf(page, 'Fix the cart')).not.toHaveAttribute('data-unread', 'true');
});

test('the palette offers Mark unread disabled for a Session with no finished turn', async ({ page }) => {
  await routeInbox(page, [fakeSession({ id: 's1', title: 'Fresh one' })]);
  await openSession(page, 's1');
  await expect(rowOf(page, 'Fresh one')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.getByTestId('command-palette');
  await palette.getByRole('combobox').fill('Mark unread');
  const row = palette.getByRole('option', { name: /Mark unread/ });
  await expect(row).toContainText('No turn has finished yet');
  await expect(row).toHaveAttribute('aria-disabled', 'true');
});

test('Settled sits at the foot of the Sessions list, below a short Active list', async ({ page }) => {
  await routeInbox(page, [
    fakeSession({ id: 's1', title: 'Fix the cart' }),
    fakeSession({ id: 's2', title: 'Old work', settled_at: '2026-01-01T00:00:00.000Z' }),
  ]);
  await open(page);
  const dock = page.locator('[data-settled-dock]');
  await expect(dock).toContainText('Settled');
  const list = await page.getByRole('heading', { name: 'Sessions' }).locator('xpath=ancestor::aside[1]').boundingBox();
  const box = await dock.boundingBox();
  const active = await rowOf(page, 'Fix the cart').boundingBox();
  if (!list || !box || !active) throw new Error('not drawn');
  // Far below the one Active row, flush with the list's foot.
  expect(box.y - (active.y + active.height)).toBeGreaterThan(200);
  expect(Math.abs(list.y + list.height - (box.y + box.height))).toBeLessThan(40);
});
