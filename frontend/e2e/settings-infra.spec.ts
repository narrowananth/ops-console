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
