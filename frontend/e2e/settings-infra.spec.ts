import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

test.use({ storageState: { cookies: [], origins: [] } });

test("the palette's Change appearance shows on Settings › Appearance at once", async ({ page }) => {
  await page.goto(`${daemon.url}/settings?tab=appearance#token=${daemon.token}`);
  const theme = page.getByRole('group', { name: 'Theme' });
  await expect(theme.getByRole('radio', { name: 'System' })).toBeChecked();

  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.getByTestId('command-palette');
  await palette.getByRole('combobox').fill('Change appearance');
  await page.keyboard.press('Enter');
  await palette.getByRole('option', { name: /^Dark/ }).click();
  await expect(theme.getByRole('radio', { name: 'Dark' })).toBeChecked();

  // The sidebar's button and the palette read the same choice.
  await page.getByRole('button', { name: 'Switch to light mode' }).click();
  await expect(theme.getByRole('radio', { name: 'Light' })).toBeChecked();
  await page.keyboard.press('ControlOrMeta+k');
  await palette.getByRole('combobox').fill('Change appearance');
  await page.keyboard.press('Enter');
  await expect(palette.getByRole('option', { name: /^Light/ })).toContainText('Current');
});

test('/ opens Settings search; a hit opens its tab at the row, opening the fold it sits in', async ({ page }) => {
  await page.goto(`${daemon.url}/settings#token=${daemon.token}`);
  const search = page.getByRole('combobox', { name: 'Search settings' });
  const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(crumbs).toHaveText(/Settings›General/);
  await page.getByRole('heading', { name: 'Background work' }).click();
  await page.keyboard.press('/');
  await expect(search).toBeFocused();
  await search.fill('tool calls');
  const hits = page.getByRole('listbox', { name: 'Settings found' });
  await expect(hits.getByRole('option').first()).toContainText('Tool calls in chat');
  await expect(hits.getByRole('option').first()).toContainText('Chat › Conversation');
  await search.press('Enter');
  await expect(page).toHaveURL(/tab=chat#setting-tool-calls$/);
  await expect(page.locator('#setting-tool-calls')).toBeInViewport();
  await expect(crumbs).toHaveText(/Chat›Conversation/);

  // mod+F finds a row inside Advanced, which opens.
  await page.getByRole('heading', { name: 'Composer' }).click();
  await page.keyboard.press('ControlOrMeta+f');
  await expect(search).toBeFocused();
  await search.fill('settled worktrees');
  await hits.getByRole('option', { name: /Delete settled worktrees/ }).click();
  await expect(page).toHaveURL(/tab=worktrees#setting-cleanup-settled$/);
  await expect(page.getByRole('switch', { name: 'Delete settled worktrees' })).toBeVisible();

  await search.fill('no such setting anywhere');
  await expect(hits).toContainText('No setting matches');
});

test('a changed row shows Reset; Restore defaults lists what changes and puts the tab back', async ({ page }) => {
  await page.goto(`${daemon.url}/settings?tab=chat#token=${daemon.token}`);
  const restore = page.getByRole('button', { name: 'Restore defaults', exact: true });
  await expect(restore).toBeDisabled();
  const wrap = page.getByRole('switch', { name: 'Wrap code' });
  await wrap.click();
  await expect(wrap).not.toBeChecked();
  await page.getByRole('button', { name: 'Reset Wrap code to default' }).click();
  await expect(wrap).toBeChecked();
  await expect(page.getByRole('button', { name: 'Reset Wrap code to default' })).toHaveCount(0);

  await wrap.click();
  await page.getByRole('switch', { name: 'Render math' }).click();
  await restore.click();
  const dialog = page.getByRole('alertdialog', { name: 'Restore Chat to its defaults?' });
  await expect(dialog.getByRole('list', { name: 'Settings to restore' }).getByRole('listitem')).toHaveText([
    'Render math',
    'Wrap code',
  ]);
  await dialog.getByRole('button', { name: 'Restore defaults' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(wrap).toBeChecked();
  await expect(page.getByRole('switch', { name: 'Render math' })).not.toBeChecked();
  await expect(restore).toBeDisabled();

  // Restore all defaults reaches the other tabs too.
  await page.goto(`${daemon.url}/settings?tab=diffs#token=${daemon.token}`);
  await page.getByRole('switch', { name: 'Wrap long lines' }).click();
  await page.goto(`${daemon.url}/settings?tab=appearance#token=${daemon.token}`);
  await page.getByRole('button', { name: 'Restore all defaults' }).click();
  const all = page.getByRole('alertdialog', { name: 'Restore every setting?' });
  await expect(all.getByRole('listitem').filter({ hasText: 'Wrap long lines' })).toHaveText(
    'Wrap long lines · Diffs & pull requests',
  );
  await all.getByRole('button', { name: 'Cancel' }).click();
  await expect(all).toHaveCount(0);
});

test('an old Settings address opens where that page or section lives now', async ({ page }) => {
  await page.goto(`${daemon.url}/settings?tab=privacy#token=${daemon.token}`);
  await expect(page).toHaveURL(/\/settings\?tab=storage/);
  await page.goto(`${daemon.url}/settings#display`);
  await expect(page).toHaveURL(/\/settings\?tab=appearance#display$/);
  await page.goto(`${daemon.url}/settings?tab=usage`);
  await expect(page).toHaveURL(/\/usage$/);
  await page.goto(`${daemon.url}/settings?tab=runs`);
  await expect(page).toHaveURL(/\/activity$/);
});
