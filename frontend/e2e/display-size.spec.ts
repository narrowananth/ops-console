import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

// A fresh browser: no size chosen yet, so the console starts at Medium.
test.use({ storageState: { cookies: [], origins: [] } });

const zoom = (page: Page) => page.evaluate(() => document.documentElement.style.zoom);

test('the console starts at Medium (90%), and Display size on Settings › General sets Small, Medium or Large', async ({
  page,
}) => {
  await page.goto(`${daemon.url}/settings?tab=appearance#token=${daemon.token}`);
  const sizes = page.getByRole('group', { name: 'Display size' });
  await expect(sizes.getByRole('radio', { name: 'Medium' })).toBeChecked();
  expect(await zoom(page)).toBe('0.9');

  await sizes.getByText('Small').click();
  await expect(sizes.getByRole('radio', { name: 'Small' })).toBeChecked();
  expect(await zoom(page)).toBe('0.8');

  await sizes.getByText('Large').click();
  expect(await zoom(page)).toBe('');
});

test('the size chosen stays after a reload', async ({ page }) => {
  await page.goto(`${daemon.url}/settings?tab=appearance#token=${daemon.token}`);
  await page.getByRole('group', { name: 'Display size' }).getByText('Small').click();
  await page.reload();
  await expect(page.getByRole('group', { name: 'Display size' }).getByRole('radio', { name: 'Small' })).toBeChecked();
  expect(await zoom(page)).toBe('0.8');
});
