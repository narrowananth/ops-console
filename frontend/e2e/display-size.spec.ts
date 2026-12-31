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

for (const size of ['small', 'medium', 'large'])
  test(`the folded sidebar keeps its buttons whole and names each entry beside it at ${size}`, async ({ page }) => {
    await page.addInitScript((value) => localStorage.setItem('ops-console-ui-scale', value), size);
    await page.goto(`${daemon.url}/settings#token=${daemon.token}`);
    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    for (const name of [/^Switch to (dark|light) mode$/, 'Expand sidebar']) {
      const button = await page.getByRole('button', { name }).boundingBox();
      expect(button?.height).toBeGreaterThan(26);
    }

    const entry = page.getByRole('navigation', { name: 'Ops Console' }).getByRole('link', { name: 'Skills' });
    // At Large the entries scroll in this window, and a scroll puts the name away: scroll first, then point.
    await entry.scrollIntoViewIfNeeded();
    await entry.hover();
    const row = await entry.boundingBox();
    const tip = await page.getByRole('tooltip').filter({ hasText: 'Skills' }).boundingBox();
    if (!row || !tip) throw new Error('nothing drawn');
    expect(Math.abs(tip.y + tip.height / 2 - (row.y + row.height / 2))).toBeLessThan(2);
    expect(tip.x).toBeGreaterThan(row.x + row.width);
  });
