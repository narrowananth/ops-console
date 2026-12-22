import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-12-22T10:00:00.000Z';
const LATER = new Date(Date.now() + 3_600_000).toISOString();

const account = (credits: object[], change: Record<string, unknown> = {}) => ({
  id: 'a1',
  agent: 'claude',
  label: 'ops@example.com',
  position: 1,
  signed_in: true,
  signing_in: false,
  enabled: true,
  email: 'ops@example.com',
  plan: 'max',
  five_hour_pct: 100,
  five_hour_resets_at: LATER,
  weekly_pct: 40,
  weekly_resets_at: LATER,
  usage_seen_at: NOW,
  usage_error: null,
  reset_credits: credits,
  last_checked_at: null,
  created_at: NOW,
  is_active: true,
  sign_in_link: null,
  sign_in_code: null,
  sign_in_paste: false,
  ...change,
});

const NONE = { codex: null, gemini: null, grok: null, deepseek: null, antigravity: null, cursor: null };

const FIVE_HOUR = {
  credit_id: 'g1',
  label: '5-hour reset',
  description: 'Refills your 5-hour limit.',
  available: 2,
  expires_at: null,
};

test("a Claude account's reset credit is claimed after a confirm, and the outcome shows", async ({ page }) => {
  let credits: object[] = [FIVE_HOUR];
  const claims: unknown[] = [];
  await page.route('**/api/cliproxy**', (route) =>
    route.fulfill({
      json: {
        data: {
          enabled: false,
          address: 'http://127.0.0.1:8317',
          has_key: false,
          status: 'no_key',
          status_detail: null,
          checked_at: null,
        },
      },
    }),
  );
  await page.route('**/api/agent-accounts**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/models')) return route.fulfill({ json: { data: [] } });
    if (request.method() === 'POST' && path.endsWith('/a1/reset-credits')) {
      claims.push(request.postDataJSON());
      credits = [{ ...FIVE_HOUR, available: 1 }];
      return route.fulfill({ json: { data: { outcome: 'reset' } } });
    }
    return route.fulfill({
      json: {
        data: [account(credits)],
        meta: {
          next_cursor: null,
          active_account_id: 'a1',
          smart_pick: null,
          active_by_agent: { claude: 'a1', ...NONE },
          smart_pick_by_agent: { claude: null, ...NONE },
          removed: [],
        },
      },
    });
  });
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);

  const row = page.getByRole('listitem', { name: 'ops@example.com' });
  await row.getByRole('button', { name: '5-hour reset · 2 left' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Claim a 5-hour reset?' });
  await expect(dialog).toContainText('Refills your 5-hour limit.');
  await dialog.getByRole('button', { name: 'Claim' }).click();
  await expect(dialog).toHaveCount(0);
  expect(claims).toEqual([{ credit_id: 'g1' }]);
  await expect(row.getByRole('status')).toHaveText('Reset claimed: the limits are refilled.');
  await expect(row.getByRole('button', { name: '5-hour reset · 1 left' })).toBeVisible();
});
