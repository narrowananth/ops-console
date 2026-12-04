import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const IN_AN_HOUR = new Date(Date.now() + 3_600_000).toISOString();
const IN_THREE_DAYS = new Date(Date.now() + 72 * 3_600_000).toISOString();

const account = (id: string, email: string, change: Record<string, unknown> = {}) => ({
  id,
  label: email,
  position: 1,
  signed_in: true,
  signing_in: false,
  enabled: true,
  email,
  plan: 'pro',
  five_hour_pct: 20,
  five_hour_resets_at: IN_AN_HOUR,
  weekly_pct: 40,
  weekly_resets_at: IN_THREE_DAYS,
  usage_seen_at: new Date().toISOString(),
  usage_error: null,
  last_checked_at: null,
  created_at: new Date().toISOString(),
  is_active: false,
  sign_in_link: null,
  ...change,
});

const hub = (enabled: boolean) => ({
  enabled,
  address: 'http://127.0.0.1:8317',
  has_key: true,
  status: 'connected',
  status_detail: null,
  checked_at: null,
});

/** The accounts the sidebar lists. */
async function listAccounts(page: Page, list: ReturnType<typeof account>[], pick: string | null, proxied = false) {
  await page.route('**/api/cliproxy**', (route) => route.fulfill({ json: { data: hub(proxied) } }));
  await page.route('**/api/agent-accounts**', (route) =>
    route.fulfill({
      json: {
        data: list,
        meta: {
          next_cursor: null,
          active_account_id: list.find((one) => one.is_active)?.id ?? null,
          smart_pick: pick ? { account_id: pick, reason: 'use it first' } : null,
        },
      },
    }),
  );
}

const three = [
  account('a1', 'ops@example.com', { is_active: true, five_hour_pct: 76, weekly_pct: 58 }),
  account('a2', 'sam@example.com', { five_hour_pct: 12, weekly_pct: 84, smart_note: '16% of the week left' }),
  account('a3', 'dev@example.com', { enabled: false }),
  account('a4', 'team@example.com', { signed_in: false, five_hour_pct: null, weekly_pct: null }),
];

test('the open sidebar lists every signed-in account with its bars, the active one and the Smart pick marked', async ({
  page,
}) => {
  await listAccounts(page, three, 'a2');
  await page.goto(`${daemon.url}/#token=${daemon.token}`);

  const panel = page.getByRole('region', { name: 'Claude account usage' });
  const rows = panel.getByRole('listitem');
  // A to Z; the signed-out account is left out.
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('dev');
  await expect(rows.nth(1)).toContainText('ops');
  await expect(rows.nth(2)).toContainText('sam');
  await expect(rows.nth(1)).toContainText('ACTIVE');
  await expect(rows.nth(1)).toContainText('76');
  await expect(rows.nth(1)).toContainText('58');
  await expect(rows.nth(2)).toContainText('PICK');
  await expect(rows.nth(0)).not.toContainText('ACTIVE');

  // Hovering shows the resets and the Smart note.
  await expect(panel.getByTitle(/16% of the week left/)).toContainText('sam');
  await expect(panel.getByTitle(/5-hour 76% · resets in/)).toContainText('ops');
  await expect(panel.getByTitle(/Disabled: skipped/)).toContainText('dev');

  // The title opens Accounts & Privacy.
  await panel.getByRole('link').click();
  await expect(page).toHaveURL(/\/agents/);
});

test('with CLIProxy on, the sidebar shows its status and no account list', async ({ page }) => {
  await listAccounts(page, three, null, true);
  await page.goto(`${daemon.url}/#token=${daemon.token}`);

  await expect(page.getByRole('link', { name: 'Claude account hub' })).toContainText('connected');
  await expect(page.getByRole('region', { name: 'Claude account usage' })).toHaveCount(0);
});

test('the collapsed rail shows each account in micro-bars, and a click opens the same list', async ({ page }) => {
  await listAccounts(page, three, 'a2');
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();

  await expect(page.getByRole('region', { name: 'Claude account usage' })).toHaveCount(0);
  const rail = page.getByRole('button', { name: 'Claude account usage' });
  await expect(rail).toBeVisible();
  await expect(rail).toHaveAttribute('title', 'Claude account usage: 3 accounts');

  await rail.click();
  const popover = page.getByRole('dialog', { name: 'Claude account usage' });
  await expect(popover.getByRole('listitem')).toHaveCount(3);
  await expect(popover).toContainText('ACTIVE');
  await expect(popover).toContainText('PICK');

  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);

  await rail.click();
  await popover.getByRole('link').click();
  await expect(page).toHaveURL(/\/agents/);
  await expect(popover).toHaveCount(0);
});

test('the rail holds five accounts and counts the rest, keeping the active one in view', async ({ page }) => {
  const many = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name, index) =>
    account(`id-${name}`, `${name}@example.com`, { is_active: index === 6 }),
  );
  await listAccounts(page, many, null);
  await page.goto(`${daemon.url}/#token=${daemon.token}`);

  // The open panel scrolls instead of growing past its cap.
  const list = page.getByRole('region', { name: 'Claude account usage' }).getByRole('list');
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(page.getByRole('button', { name: 'Claude account usage' })).toContainText('+2');
  // The ringed one is the active account, though it sorts last.
  await expect(page.getByRole('button', { name: 'Claude account usage' }).locator('.ring-ok')).toHaveCount(1);
  await page.getByRole('button', { name: 'Claude account usage' }).click();
  await expect(page.getByRole('dialog', { name: 'Claude account usage' }).getByRole('listitem')).toHaveCount(7);
});
