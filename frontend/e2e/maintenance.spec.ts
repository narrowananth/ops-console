import { readFileSync } from 'node:fs';
import { type Maintenance, PressureLevel } from '@ops-console/shared';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const GiB = 1024 ** 3;

const calm: Maintenance = {
  resources: {
    memory: PressureLevel.None,
    cpu: PressureLevel.None,
    io: PressureLevel.None,
    disk: PressureLevel.None,
    disk_free_bytes: 200 * GiB,
    severe_since: {},
  },
  keep_awake: { on: true, supported: true, holding: true },
  database: { bytes: 3 * GiB, reclaimable_bytes: 2 * GiB, offered: true, reclaiming: false, last: null },
};

const troubled = (since: number): Maintenance => ({
  ...calm,
  resources: {
    ...calm.resources,
    memory: PressureLevel.Severe,
    disk: PressureLevel.Severe,
    cpu: PressureLevel.Elevated,
    disk_free_bytes: 4 * GiB,
    severe_since: { memory: since, disk: since },
  },
});

/** Answers `/api/maintenance` with what `state` holds now, and records the reclaims the page asks for. */
async function maintenance(page: Page, first: Maintenance) {
  const state = { current: first, reclaims: 0 };
  await page.route('**/api/maintenance**', (route) => {
    if (route.request().method() === 'POST') {
      state.reclaims += 1;
      state.current = { ...state.current, database: { ...state.current.database, reclaiming: true } };
      return route.fulfill({ status: 202, json: { data: state.current } });
    }
    return route.fulfill({ json: { data: state.current } });
  });
  return state;
}

const open = (page: Page, at = '/') => page.goto(`${daemon.url}${at}#token=${daemon.token}`);

test('the Sidebar warns of severe levels only, and a hide lasts in this browser until the problem comes back', async ({
  page,
}) => {
  const state = await maintenance(page, troubled(1000));
  await open(page);
  const notice = page.getByRole('region', { name: 'Resource notice' });
  await expect(notice).toContainText('Low on memory');
  await expect(notice).toContainText('Almost out of disk space');
  await expect(notice).toContainText('4.00 GiB left where Ops Console keeps its data and Session worktrees.');
  // Elevated CPU is a busy machine, not a warning.
  await expect(notice).not.toContainText('Machine overloaded');

  await notice.getByRole('button', { name: 'Until it clears' }).click();
  await expect(notice).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Ops Console' })).toBeVisible();
  await expect(notice).toHaveCount(0);

  // The same problems as a new episode show again.
  state.current = troubled(2000);
  await page.reload();
  await expect(notice).toContainText('Low on memory');
  await notice.getByRole('button', { name: 'For an hour' }).click();
  await expect(notice).toHaveCount(0);
});

test('Settings › General › Background work shows Keep awake', async ({ page }) => {
  await maintenance(page, calm);
  await open(page, '/settings?tab=general');
  const section = page.getByRole('region', { name: 'Background work' });
  await expect(section.getByRole('switch', { name: 'Keep awake while agents work' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(section).toContainText('Keeping this machine awake now.');
});

test('Settings › Storage & privacy › Database offers Reclaim from 1 GiB', async ({ page }) => {
  const state = await maintenance(page, calm);
  await open(page, '/settings?tab=storage');
  const section = page.getByRole('region', { name: 'Database' });
  await expect(section).toContainText('3.00 GiB, 2.00 GiB reclaimable.');

  await section.getByRole('button', { name: 'Reclaim' }).click();
  await expect(section.getByRole('button', { name: 'Reclaiming…' })).toBeDisabled();
  expect(state.reclaims).toBe(1);
});

test('Dismiss hides the Reclaim offer in this browser until another 1 GiB is free', async ({ page }) => {
  const state = await maintenance(page, calm);
  await open(page, '/settings?tab=storage');
  const section = page.getByRole('region', { name: 'Database' });
  await section.getByRole('button', { name: 'Dismiss' }).click();
  await expect(section.getByRole('button', { name: 'Reclaim' })).toHaveCount(0);
  await expect(section).toContainText('Reclaim dismissed');
  await page.reload();
  await expect(section).toContainText('Reclaim dismissed');

  state.current = { ...calm, database: { ...calm.database, reclaimable_bytes: 3 * GiB + 1 } };
  await page.reload();
  await expect(section.getByRole('button', { name: 'Reclaim' })).toBeVisible();
});
