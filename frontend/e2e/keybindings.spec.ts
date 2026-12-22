import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

/** The F6 area focus is in, by its `data-focus-area` name. */
const focusedArea = (page: Page) =>
  page.evaluate(() => document.activeElement?.closest<HTMLElement>('[data-focus-area]')?.dataset.focusArea ?? null);

test('Settings › Keybindings rebinds a command: capture, conflict and unknown-condition notes, save, reset', async ({
  page,
}) => {
  await page.goto(`${daemon.url}/settings?tab=keybindings#token=${daemon.token}`);
  await page.getByRole('searchbox', { name: 'Search keybindings' }).fill('sidebar');
  const rows = page.getByRole('list', { name: 'Keybindings' }).getByRole('listitem');
  await expect(rows).toHaveCount(1);
  const row = rows.first();
  await expect(row).toContainText('Toggle sidebar');
  await expect(row).toContainText('Default');

  const shortcut = row.getByRole('button', { name: 'Shortcut for Toggle sidebar' });
  await shortcut.click();
  await expect(shortcut).toHaveText('Press shortcut');
  await page.keyboard.press('ControlOrMeta+j');
  await expect(row).toContainText('Conflicts with Toggle terminals.');

  const when = row.getByRole('textbox', { name: 'When for Toggle sidebar' });
  await when.fill('fooBar && !editableFocus');
  await expect(row).toContainText('Unknown condition: fooBar');

  await shortcut.click();
  await page.keyboard.press('ControlOrMeta+g');
  await when.fill('!editableFocus');
  await expect(row).not.toContainText('Conflicts with');
  await row.getByRole('button', { name: 'Save' }).click();

  const saved = page.getByRole('list', { name: 'Keybindings' }).getByRole('listitem').first();
  await expect(saved).toContainText('Custom');
  await page.locator('h2', { hasText: 'Keybindings' }).click();
  await page.keyboard.press('ControlOrMeta+b');
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+g');
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+g');
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();

  await saved.getByRole('button', { name: 'Reset to default' }).click();
  await expect(page.getByRole('list', { name: 'Keybindings' }).getByRole('listitem').first()).toContainText('Default');
  await page.locator('h2', { hasText: 'Keybindings' }).click();
  await page.keyboard.press('ControlOrMeta+b');
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+b');
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
});

test('Unassign frees a default shortcut, and Reset to default brings it back', async ({ page }) => {
  await page.goto(`${daemon.url}/settings?tab=keybindings#token=${daemon.token}`);
  await page.getByRole('searchbox', { name: 'Search keybindings' }).fill('cycle system');
  const row = page.getByRole('list', { name: 'Keybindings' }).getByRole('listitem').first();
  await row.getByRole('button', { name: 'Unassign' }).click();
  await expect(row.getByRole('button', { name: 'Shortcut for Cycle System, Light and Dark' })).toHaveText('Unassigned');
  await page
    .getByRole('list', { name: 'Keybindings' })
    .getByRole('listitem')
    .first()
    .getByRole('button', { name: 'Reset to default' })
    .click();
  await expect(page.getByRole('list', { name: 'Keybindings' }).getByRole('listitem').first()).toContainText('Default');
});

test('F6 and Shift+F6 move focus between the sidebar, the list and the page, round the end', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${daemon.url}/settings?tab=appearance#token=${daemon.token}`);
  await expect(page.getByRole('heading', { name: 'Display' })).toBeVisible();

  await page.keyboard.press('F6');
  await expect.poll(() => focusedArea(page)).toBe('sidebar');
  await page.keyboard.press('F6');
  await expect.poll(() => focusedArea(page)).toBe('list');
  await page.keyboard.press('F6');
  await expect.poll(() => focusedArea(page)).toBe('content');
  await page.keyboard.press('F6');
  await expect.poll(() => focusedArea(page)).toBe('sidebar');
  await page.keyboard.press('Shift+F6');
  await expect.poll(() => focusedArea(page)).toBe('content');

  // An area keeps the control last focused in it.
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Storage & privacy' }).focus();
  await page.keyboard.press('F6');
  await page.keyboard.press('Shift+F6');
  await expect(
    page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Storage & privacy' }),
  ).toBeFocused();
});
