import { expect, type Page, test } from '@playwright/test';
import { fakeSession } from './fixtures';
import { open, routeInbox, rowOf, section } from './inbox-fixture';

const menu = async (page: Page, title: string) => {
  await rowOf(page, title).hover();
  await page.getByRole('button', { name: `Actions for ${title}` }).click();
};

test('Pin moves a Session to Pinned; Unpin puts it back with an Undo that mod+z runs', async ({ page }) => {
  const state = await routeInbox(page, [fakeSession({ id: 's1', title: 'Fix the cart' })]);
  await open(page);
  await menu(page, 'Fix the cart');
  await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
  await expect(section(page, 'Pinned')).toContainText('Fix the cart');

  await menu(page, 'Fix the cart');
  await page.getByRole('menuitem', { name: 'Unpin' }).click();
  await expect(section(page, 'Active')).toContainText('Fix the cart');
  await expect(page.getByRole('status').filter({ hasText: 'Unpinned “Fix the cart”' })).toBeVisible();
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => state.calls.filter((call) => call.path === '/sessions/s1/pin').length).toBe(2);
  await expect(section(page, 'Pinned')).toContainText('Fix the cart');
});

test('Archive takes a Session out of the inbox with Undo', async ({ page }) => {
  const state = await routeInbox(page, [fakeSession({ id: 's1', title: 'Fix the cart' })]);
  await open(page);
  await menu(page, 'Fix the cart');
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  await expect(rowOf(page, 'Fix the cart')).toHaveCount(0);
  await page.getByRole('status').filter({ hasText: 'Archived' }).getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => state.calls.some((call) => call.path === '/sessions/s1/unarchive')).toBe(true);
  await expect(rowOf(page, 'Fix the cart')).toBeVisible();
});

test('Settled lists 10 at a time with Show more', async ({ page }) => {
  const settled = Array.from({ length: 25 }, (_, index) =>
    fakeSession({
      id: `s${index + 1}`,
      title: `Done ${index + 1}`,
      settled_at: new Date(Date.now() - index * 60_000).toISOString(),
      settled_by: 'operator',
    }),
  );
  await routeInbox(page, settled);
  await open(page);
  const done = section(page, 'Settled');
  await done.getByRole('button', { name: 'Fold Settled' }).click();
  await expect(done.locator('li[data-row-id]')).toHaveCount(10);
  await done.getByRole('button', { name: 'Show more (15)' }).click();
  await expect(done.locator('li[data-row-id]')).toHaveCount(20);
  await done.getByRole('button', { name: 'Show more (5)' }).click();
  await expect(done.locator('li[data-row-id]')).toHaveCount(25);
  await expect(done.getByRole('button', { name: /Show more/ })).toHaveCount(0);
});

test('dragging down from a row’s Settle button settles the run of rows it passes, with one Undo; Escape cancels', async ({
  page,
}) => {
  const state = await routeInbox(
    page,
    ['One', 'Two', 'Three', 'Four'].map((title, index) =>
      fakeSession({ id: `s${index + 1}`, title, last_active_at: new Date(Date.now() - index * 60_000).toISOString() }),
    ),
  );
  await open(page);
  const settle = async (title: string) => {
    await rowOf(page, title).hover();
    return page.getByRole('button', { name: `Settle ${title}` }).boundingBox();
  };
  const from = await settle('One');
  const to = (await rowOf(page, 'Three').boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
  if (!from) throw new Error('no Settle button');
  // Escape cancels a drag: nothing settles.
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, to.y + to.height / 2, { steps: 6 });
  await expect(page.locator('li[data-row-id].ring-1')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(state.calls.filter((call) => call.path.endsWith('/settle'))).toEqual([]);

  const again = await settle('One');
  if (!again) throw new Error('no Settle button');
  await page.mouse.move(again.x + again.width / 2, again.y + again.height / 2);
  await page.mouse.down();
  await page.mouse.move(again.x + again.width / 2, to.y + to.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect
    .poll(() => state.calls.filter((call) => call.path.endsWith('/settle')).map((call) => call.path))
    .toEqual(['/sessions/s1/settle', '/sessions/s2/settle', '/sessions/s3/settle']);
  const toast = page.getByRole('status').filter({ hasText: 'Settled: 3 Sessions' });
  await expect(toast).toBeVisible();
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => state.calls.filter((call) => call.path.endsWith('/unsettle')).length).toBe(3);
});
