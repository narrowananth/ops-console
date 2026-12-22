import { expect, test } from '@playwright/test';
import { fakeSession } from './fixtures';
import { open, routeInbox, rowOf, section } from './inbox-fixture';

const NOW = new Date().toISOString();

test('a group lists its Sessions across Repos under one heading; a running one stays there, a folded one names what waits, and the fold survives a reload', async ({
  page,
}) => {
  await routeInbox(
    page,
    [
      fakeSession({ id: 's1', title: 'Fix the cart', group_id: 'g1', group_order: 1, state: 'working' }),
      fakeSession({
        id: 's2',
        kind: 'anonymous',
        repo_id: null,
        branch: null,
        title: 'Draft the plan',
        group_id: 'g1',
        group_order: 2,
        state: 'waiting_input',
      }),
      fakeSession({ id: 's3', title: 'Loose one' }),
    ],
    [{ id: 'g1', name: 'Checkout', icon: '🛒', position: 0, created_at: NOW }],
  );
  await open(page);
  const active = section(page, 'Active');
  const group = active.getByRole('listitem', { name: 'Group Checkout' });
  await expect(group.getByRole('list', { name: 'Checkout Sessions' }).locator('li[data-row-id]')).toHaveText([
    /Fix the cart/,
    /Draft the plan/,
  ]);
  // The running Session stays with its group, not in Working.
  await expect(section(page, 'Working')).toHaveCount(0);
  await group.getByRole('button', { name: 'Fold group Checkout' }).click();
  await expect(group.getByRole('button', { name: 'Fold group Checkout' })).toContainText('needs you');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Fold group Checkout' })).toHaveAttribute('aria-expanded', 'false');
});

test('New Session in group starts the Session in that group', async ({ page }) => {
  const state = await routeInbox(
    page,
    [fakeSession({ id: 's1', title: 'Fix the cart', group_id: 'g1', group_order: 1 })],
    [{ id: 'g1', name: 'Checkout', icon: null, position: 0, created_at: NOW }],
  );
  await open(page);
  await page.getByRole('button', { name: 'Fold group Checkout' }).hover();
  await page.getByRole('button', { name: 'Actions for group Checkout' }).click();
  await page.getByRole('menuitem', { name: 'New Session in group' }).click();
  await expect(page.getByText('Joins the group Checkout when it starts.')).toBeVisible();
  await page.getByRole('button', { name: 'Repo for a new Session' }).click();
  await page.getByRole('option', { name: /No Repo/ }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect
    .poll(() => state.calls.find((call) => call.path === '/sessions')?.body)
    .toEqual({ kind: 'anonymous', group_id: 'g1' });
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
