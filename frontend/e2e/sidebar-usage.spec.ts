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
  agent: 'claude',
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

/** The accounts the sidebar lists, and what the popover sends when a button or switch is used. */
async function listAccounts(
  page: Page,
  list: ReturnType<typeof account>[],
  pick: string | null,
  proxied = false,
  reads: { hold?: Promise<void>; fail?: string } = {},
) {
  const sent: { method: string; path: string; body: unknown }[] = [];
  await page.route('**/api/cliproxy**', (route) => route.fulfill({ json: { data: hub(proxied) } }));
  await page.route('**/api/agent-accounts**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api', '');
    if (request.method() === 'GET') {
      return route.fulfill({
        json: {
          data: list,
          meta: {
            next_cursor: null,
            active_account_id: list.find((one) => one.is_active)?.id ?? null,
            smart_pick: pick ? { account_id: pick, reason: 'use it first' } : null,
            active_by_agent: {
              claude: list.find((one) => one.is_active)?.id ?? null,
              codex: null,
              gemini: null,
              grok: null,
              deepseek: null,
              antigravity: null,
              cursor: null,
            },
            smart_pick_by_agent: {
              claude: pick ? { account_id: pick, reason: 'use it first' } : null,
              codex: null,
              gemini: null,
              grok: null,
              deepseek: null,
              antigravity: null,
              cursor: null,
            },
            removed: [],
          },
        },
      });
    }
    sent.push({ method: request.method(), path, body: request.postDataJSON() });
    const target = list.find((one) => path.startsWith(`/agent-accounts/${one.id}`));
    if (path.endsWith('/usage-reads')) {
      await reads.hold;
      if (reads.fail) return route.fulfill({ status: 502, json: { error: { code: 'upstream', message: reads.fail } } });
      const read = path === '/agent-accounts/usage-reads' ? list : [target];
      return route.fulfill({ json: { data: { accounts: read, read_at: new Date().toISOString(), throttled: false } } });
    }
    return route.fulfill({ json: { data: target } });
  });
  return sent;
}

const four = () => [
  account('a1', 'ops@example.com', { is_active: true, five_hour_pct: 76, weekly_pct: 58 }),
  account('a2', 'sam@example.com', { five_hour_pct: 12, weekly_pct: 84, smart_note: '16% of the week left' }),
  account('a3', 'dev@example.com', {
    enabled: false,
    usage_error: { message: 'usage request failed (429)', reason: 'other', at: new Date().toISOString() },
  }),
  account('a4', 'team@example.com', { signed_in: false, five_hour_pct: null, weekly_pct: null }),
];

const open = async (page: Page) => {
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  return {
    // The card opens the Usage page; its arrow, the pill, opens the popover.
    card: page.getByRole('link', { name: 'Usage', exact: true }),
    pill: page.getByRole('button', { name: 'Agent accounts' }),
    popover: page.getByRole('dialog', { name: 'Agent accounts' }),
  };
};

test('the open sidebar has one card with the active account, its two windows as labelled bars and the count, and no list', async ({
  page,
}) => {
  await listAccounts(page, four(), 'a2');
  const { card, pill, popover } = await open(page);

  await expect(card).toContainText('ops');
  await expect(card).toContainText(/5-hour\s*76%/);
  await expect(card).toContainText(/Weekly\s*58%/);
  await expect(card).toContainText('4 accounts');
  await expect(card).toHaveAttribute('href', '/usage');
  await expect(card).toHaveAttribute(
    'title',
    /^Open Usage\. ops is active on Claude Code\. 5-hour 76%, resets in .*\. Weekly 58%, resets in .*\. 4 accounts\./,
  );
  await expect(pill).toHaveAttribute('title', /^Agent accounts beside the sidebar\. ops is active on Claude Code\./);
  await expect(page.getByRole('list', { name: 'Claude Code accounts' })).toHaveCount(0);
  await expect(popover).toHaveCount(0);
});

test('the popover opens beside the sidebar, never over it, with the active account first, then the pick, then A to Z', async ({
  page,
}) => {
  await listAccounts(page, four(), 'a2');
  const { pill, popover } = await open(page);
  await pill.click();

  await expect(popover).toContainText('Agent accounts');
  await expect(popover).toContainText('4');
  // One header row: the title, Refresh all and the link out sit on the same line, with the status line under it.
  const title = await popover.getByText('Agent accounts', { exact: true }).boundingBox();
  const refreshAll = await popover.getByRole('button', { name: 'Refresh all' }).boundingBox();
  const out = popover.getByRole('link', { name: 'Open Accounts' });
  const outBox = await out.boundingBox();
  const middle = (box: typeof title) => (box?.y ?? 0) + (box?.height ?? 0) / 2;
  expect(Math.abs(middle(title) - middle(refreshAll))).toBeLessThan(4);
  expect(Math.abs(middle(refreshAll) - middle(outBox))).toBeLessThan(4);
  await expect(out).toHaveAttribute('title', 'Open Accounts in Settings');
  await expect(out).toHaveAttribute('href', '/settings?tab=accounts');
  await expect(popover.getByRole('status').first()).toContainText('Usage seen just now');
  const items = popover.getByRole('listitem');
  expect(await items.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))).toEqual([
    'ops@example.com',
    'sam@example.com',
    'dev@example.com',
    'team@example.com',
  ]);
  const side = await page.locator('aside').boundingBox();
  const box = await popover.boundingBox();
  expect((box?.x ?? 0) >= (side?.x ?? 0) + (side?.width ?? 0)).toBe(true);

  const ops = popover.getByRole('listitem', { name: 'ops@example.com' });
  await expect(ops).toContainText('ACTIVE');
  await expect(ops).toContainText('76% · resets in');
  await expect(ops).toContainText('58% · resets in');
  await expect(ops.getByRole('button', { name: 'Use ops@example.com' })).toHaveCount(0);
  await expect(popover.getByRole('listitem', { name: 'sam@example.com' })).toContainText('PICK');
  const dev = popover.getByRole('listitem', { name: 'dev@example.com' });
  await expect(dev).toContainText('DISABLED');
  await expect(dev).toContainText("Couldn't read usage: usage request failed (429)");
  await expect(dev.getByRole('button', { name: 'Use dev@example.com' })).toBeDisabled();
  await expect(popover.getByRole('listitem', { name: 'team@example.com' })).toContainText('Not signed in.');
  await expect(popover.getByRole('listitem', { name: 'team@example.com' }).getByRole('switch')).toBeDisabled();

  // Sign in for a signed-out account is the way to Settings.
  await popover.getByRole('link', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/settings/);
  await expect(popover).toHaveCount(0);
});

test('the popover is as wide as its rows need: the longest percent stays on one line and ends at its right padding', async ({
  page,
}) => {
  const longest = new Date(Date.now() + (23 * 60 + 59.5) * 60_000).toISOString();
  await listAccounts(
    page,
    [account('a1', 'ops@example.com', { is_active: true, five_hour_pct: 100, five_hour_resets_at: longest })],
    null,
  );
  const { pill, popover } = await open(page);
  await pill.click();

  const ops = popover.getByRole('listitem', { name: 'ops@example.com' });
  await expect(ops).toContainText('100% · resets in 23h 59m');
  const edge = await popover.boundingBox();
  const right = (edge?.x ?? 0) + (edge?.width ?? 0);
  for (const percent of await ops.getByText(/% · resets in/).all()) {
    const box = await percent.boundingBox();
    expect(box?.height ?? 0).toBeLessThanOrEqual(20);
    expect(right - (box?.x ?? 0) - (box?.width ?? 0)).toBeLessThanOrEqual(20);
  }
});

test("Refresh all and an account's Refresh read usage from the popover, and the status line follows the read", async ({
  page,
}) => {
  let release = () => {};
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sent = await listAccounts(page, four(), 'a2', false, { hold });
  const { pill, popover } = await open(page);
  await pill.click();

  await popover.getByRole('button', { name: 'Refresh all' }).click();
  await expect(popover.getByRole('status')).toContainText('Reading…');
  await expect(popover.getByRole('button', { name: 'Refresh all' })).toBeDisabled();
  release();
  await expect.poll(() => sent).toEqual([{ method: 'POST', path: '/agent-accounts/usage-reads', body: null }]);
  await expect(popover.getByRole('status')).toContainText('Read just now');
  await expect(popover.getByRole('button', { name: 'Refresh all' })).toBeEnabled();

  await popover.getByRole('button', { name: 'Refresh sam@example.com' }).click();
  await expect.poll(() => sent.at(-1)).toEqual({ method: 'POST', path: '/agent-accounts/a2/usage-reads', body: null });
  expect(sent).toHaveLength(2);
});

test('a failed read shows in the status line', async ({ page }) => {
  await listAccounts(page, four(), 'a2', false, { fail: 'Anthropic did not answer' });
  const { pill, popover } = await open(page);
  await pill.click();

  await popover.getByRole('button', { name: 'Refresh all' }).click();
  await expect(popover.getByRole('alert')).toContainText('Anthropic did not answer');
});

test('Use and the Enable switch work from the popover, and disabling the active account asks first', async ({
  page,
}) => {
  const sent = await listAccounts(page, four(), 'a2');
  const { pill, popover } = await open(page);
  await pill.click();

  await popover.getByRole('button', { name: 'Use sam@example.com' }).click();
  await expect.poll(() => sent).toEqual([{ method: 'POST', path: '/agent-accounts/a2/activate', body: null }]);

  await popover.getByRole('switch', { name: 'Enabled sam@example.com' }).click();
  await expect
    .poll(() => sent.at(-1))
    .toEqual({ method: 'PATCH', path: '/agent-accounts/a2', body: { enabled: false } });

  await popover.getByRole('switch', { name: 'Enabled ops@example.com' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Disable ops@example.com?' });
  await expect(dialog).toBeVisible();
  // Escape closes the question first and leaves the popover open.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(popover).toBeVisible();
  expect(sent).toHaveLength(2);
});

test('the popover closes after its link to the page already open', async ({ page }) => {
  await listAccounts(page, four(), 'a2');
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);
  const pill = page.getByRole('button', { name: 'Agent accounts', exact: true });
  const popover = page.getByRole('dialog', { name: 'Agent accounts' });

  await pill.click();
  await expect(popover).toBeVisible();
  await popover.getByRole('link', { name: 'Open Accounts' }).click();
  await expect(page).toHaveURL(/\/settings\?tab=accounts$/);
  await expect(popover).toHaveCount(0);
  await expect(pill).toHaveAttribute('aria-expanded', 'false');

  // A Sign in link to the same page closes it too.
  await pill.click();
  await popover.getByRole('link', { name: 'Sign in' }).click();
  await expect(popover).toHaveCount(0);
});

test('Escape and a click outside close the popover, and Escape returns focus to the button', async ({ page }) => {
  await listAccounts(page, four(), 'a2');
  const { pill, popover } = await open(page);

  await pill.click();
  await expect(pill).toHaveAttribute('aria-expanded', 'true');
  await popover.getByRole('button', { name: 'Refresh all' }).focus();
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);
  await expect(pill).toBeFocused();

  await pill.click();
  await expect(popover).toBeVisible();
  await page.locator('main').click({ position: { x: 5, y: 5 } });
  await expect(popover).toHaveCount(0);
});

test('twelve accounts scroll inside the popover, and its header stays in view', async ({ page }) => {
  const names = 'abcdefghijkl'.split('');
  const many = names.map((name, index) =>
    account(`id-${name}`, `${name}@example.com`, { is_active: index === 0, weekly_pct: 10 + index }),
  );
  await listAccounts(page, many, null);
  const { card, pill, popover } = await open(page);
  await expect(card).toContainText('12 accounts');
  await pill.click();

  await expect(popover.getByRole('listitem')).toHaveCount(12);
  // The agents' groups scroll together, under the header.
  const list = popover.getByRole('region', { name: 'Claude Code' }).locator('xpath=..');
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  const box = await popover.boundingBox();
  expect((box?.y ?? -1) >= 0).toBe(true);
  await expect(popover.getByRole('button', { name: 'Refresh all' })).toBeInViewport();
  await list.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(popover.getByRole('listitem', { name: 'l@example.com' })).toBeInViewport();
});

test('the collapsed rail has one gauge with the numbers in its tooltip and a dot for the active level, and it opens Usage', async ({
  page,
}) => {
  const list = four();
  list[0] = account('a1', 'ops@example.com', { is_active: true, five_hour_pct: 95 });
  await listAccounts(page, list, 'a2');
  const { card, pill } = await open(page);
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();

  await expect(card).toHaveText('');
  await expect(card).toHaveAttribute(
    'title',
    /ops is active on Claude Code\. 5-hour 95%, resets in .*\. Weekly 40%, resets in .*\. 4 accounts\./,
  );
  // Past the 5-hour mark the dot takes the accent colour of the bars.
  await expect(card.locator('.bg-accent')).toHaveCount(1);
  // The rail has no room for the arrow: the gauge is the way to Usage.
  await expect(pill).toHaveCount(0);

  await card.click();
  await expect(page).toHaveURL(/\/usage$/);
});

test("under both marks the rail dot is the bars' dark colour", async ({ page }) => {
  await listAccounts(page, four(), 'a2');
  const { card } = await open(page);
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();

  await expect(card.locator('.bg-text')).toHaveCount(1);
  await expect(card.locator('.bg-accent')).toHaveCount(0);
});

test('with CLIProxy on, the button shows its status and the popover pauses Refresh, Use and the switches', async ({
  page,
}) => {
  await listAccounts(page, four(), 'a2', true);
  const { card, pill, popover } = await open(page);

  await expect(card).toContainText('CLIProxy');
  await expect(card).toContainText('connected');
  await pill.click();
  await expect(popover).toContainText('CLIProxy picks the account and tracks the quota');
  await expect(popover.getByRole('button', { name: 'Refresh all' })).toBeDisabled();
  await expect(popover.getByRole('button', { name: 'Use sam@example.com' })).toBeDisabled();
  await expect(popover.getByRole('button', { name: 'Refresh sam@example.com' })).toBeDisabled();
  await expect(popover.getByRole('switch', { name: 'Enabled sam@example.com' })).toBeDisabled();
  await expect(popover.getByRole('switch', { name: 'Enabled sam@example.com' })).toHaveAttribute(
    'title',
    'CLIProxy picks the account',
  );
});

test('Usage bars set to Remaining in Settings › General fill with what is left', async ({ page }) => {
  await listAccounts(page, four(), 'a2');
  await page.goto(`${daemon.url}/settings#token=${daemon.token}`);
  await page.getByRole('group', { name: 'Usage bars' }).getByText('Remaining').click();
  const { pill, popover } = await open(page);
  await pill.click();
  const ops = popover.getByRole('listitem', { name: 'ops@example.com' });
  await expect(ops).toContainText('24% left · resets in');
  await expect(ops).toContainText('42% left · resets in');

  await page.goto(`${daemon.url}/settings#token=${daemon.token}`);
  await page.getByRole('group', { name: 'Usage bars' }).getByText('Used').click();
  await open(page);
  await pill.click();
  await expect(ops).toContainText('76% · resets in');
});
