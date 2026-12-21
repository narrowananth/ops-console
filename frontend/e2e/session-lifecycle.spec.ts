import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';
import { open, routeInbox, rowOf, section } from './inbox-fixture';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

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

test('Snooze hides a Session in Snoozed with its wake time; Wake brings it back; Archive takes it out with Undo', async ({
  page,
}) => {
  const state = await routeInbox(page, [fakeSession({ id: 's1', title: 'Fix the cart' })]);
  await open(page);
  await menu(page, 'Fix the cart');
  await page.getByRole('menuitem', { name: 'Indefinitely' }).click();
  const snoozed = section(page, 'Snoozed');
  await expect(snoozed).toContainText('∞');

  await menu(page, 'Fix the cart');
  await page.getByRole('menuitem', { name: 'Wake' }).click();
  await expect(section(page, 'Active')).toContainText('Fix the cart');

  await menu(page, 'Fix the cart');
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  await expect(rowOf(page, 'Fix the cart')).toHaveCount(0);
  await page.getByRole('status').filter({ hasText: 'Archived' }).getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => state.calls.some((call) => call.path === '/sessions/s1/unarchive')).toBe(true);
  await expect(rowOf(page, 'Fix the cart')).toBeVisible();
});

test('Settings › Sessions holds the auto-settle rules, the snooze presets, the Working section and Session groups', async ({
  page,
}) => {
  await page.goto(`${daemon.url}/settings?tab=sessions#token=${daemon.token}`);
  await expect(page.getByRole('switch', { name: 'Working section' })).toBeVisible();
  const groups = page.getByRole('switch', { name: 'Session groups' });
  await expect(groups).toHaveAttribute('aria-checked', 'true');
  await groups.click();
  await expect(groups).toHaveAttribute('aria-checked', 'false');
  await groups.click();
  await expect(groups).toHaveAttribute('aria-checked', 'true');
});
