import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-06T10:00:00.000Z';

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
  five_hour_pct: 38,
  five_hour_resets_at: new Date(Date.now() + 3 * 3_600_000).toISOString(),
  weekly_pct: 56,
  weekly_resets_at: new Date(Date.now() + 4 * 86_400_000).toISOString(),
  usage_seen_at: NOW,
  last_checked_at: NOW,
  created_at: NOW,
  is_active: false,
  sign_in_link: null,
  ...change,
});

const ACCOUNTS = [
  account('a1', 'ops@example.com', { is_active: true }),
  account('a2', 'sam@example.com'),
  account('a3', 'dev@example.com', { enabled: false, weekly_pct: 98 }),
];

const tokenCounts = { input: 6_100_000, output: 1_400_000, cache_read: 24_000_000, cache_write: 1_200_000 };
const day = (date: string, cost: number, byAccount: [string | null, number][], byWork: [string, number][]) => ({
  date,
  cost_usd: cost,
  tokens: Math.round(cost * 60_000),
  runs: cost > 0 ? 4 : 0,
  by_account: byAccount.map(([account_id, cost_usd]) => ({ account_id, cost_usd })),
  by_work: byWork.map(([work, cost_usd]) => ({ work, cost_usd })),
});

const REPORT = {
  range: '7d',
  account_id: null,
  from: '2026-10-31',
  to: '2026-11-06',
  totals: { tokens: tokenCounts, total_tokens: 32_700_000, cost_usd: 536.45, runs: 78, subagents: 153 },
  days: [
    day(
      '2026-10-31',
      48,
      [
        ['a1', 30],
        ['a2', 12],
        [null, 6],
      ],
      [['chat', 48]],
    ),
    day(
      '2026-11-01',
      92,
      [
        ['a1', 50],
        ['a2', 30],
        [null, 12],
      ],
      [
        ['chat', 60],
        ['agent_review', 32],
      ],
    ),
    day(
      '2026-11-02',
      61,
      [
        ['a1', 43],
        ['a3', 18],
      ],
      [['chat', 61]],
    ),
    day(
      '2026-11-03',
      30,
      [
        ['a1', 16],
        ['a2', 14],
      ],
      [['chat', 30]],
    ),
    day(
      '2026-11-04',
      22,
      [
        ['a1', 18],
        [null, 4],
      ],
      [['agent_review', 22]],
    ),
    day(
      '2026-11-05',
      134,
      [
        ['a1', 74],
        ['a2', 34],
        ['a3', 16],
        [null, 10],
      ],
      [
        ['chat', 100],
        ['fix', 34],
      ],
    ),
    day(
      '2026-11-06',
      149,
      [
        ['a1', 92],
        ['a2', 45],
        [null, 12],
      ],
      [['chat', 149]],
    ),
  ],
  accounts: [
    {
      account_id: 'a1',
      label: 'ops@example.com',
      removed: false,
      enabled: true,
      tokens: 18_400_000,
      cost_usd: 312.4,
      runs: 41,
      subagents: 96,
    },
    {
      account_id: 'a2',
      label: 'sam@example.com',
      removed: false,
      enabled: true,
      tokens: 9_100_000,
      cost_usd: 148.75,
      runs: 22,
      subagents: 37,
    },
    {
      account_id: 'a3',
      label: 'dev@example.com',
      removed: false,
      enabled: false,
      tokens: 2_200_000,
      cost_usd: 31.1,
      runs: 6,
      subagents: 8,
    },
    {
      account_id: null,
      label: 'Not attributed',
      removed: false,
      enabled: true,
      tokens: 3_000_000,
      cost_usd: 44.2,
      runs: 9,
      subagents: 12,
    },
  ],
};

const ONE = {
  ...REPORT,
  account_id: 'a3',
  totals: {
    tokens: { input: 400_000, output: 90_000, cache_read: 1_600_000, cache_write: 110_000 },
    total_tokens: 2_200_000,
    cost_usd: 31.1,
    runs: 6,
    subagents: 8,
  },
  days: REPORT.days.map((one, index) =>
    index === 2
      ? day(
          one.date,
          31.1,
          [['a3', 31.1]],
          [
            ['chat', 18.4],
            ['agent_review', 12.7],
          ],
        )
      : day(one.date, 0, [], []),
  ),
  accounts: [REPORT.accounts[2]],
};

const EMPTY = {
  ...REPORT,
  totals: {
    ...REPORT.totals,
    tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
    total_tokens: 0,
    cost_usd: 0,
    runs: 0,
    subagents: 0,
  },
  days: REPORT.days.map((one) => day(one.date, 0, [], [])),
};

/** The lists the page reads, and every usage request it makes. */
async function mock(page: Page, answer: (url: URL) => { status?: number; json: unknown }, list = ACCOUNTS) {
  const asked: string[] = [];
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
  await page.route('**/api/agent-accounts', (route) =>
    route.fulfill({
      json: {
        data: list,
        meta: {
          next_cursor: null,
          active_account_id: 'a1',
          smart_pick: null,
          active_by_agent: {
            claude: 'a1',
            codex: null,
            gemini: null,
            grok: null,
            deepseek: null,
            antigravity: null,
            cursor: null,
          },
          smart_pick_by_agent: {
            claude: null,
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
    }),
  );
  await page.route('**/api/agent-accounts/usage**', (route) => {
    const url = new URL(route.request().url());
    asked.push(`${url.searchParams.get('range')}|${url.searchParams.get('account')}`);
    return route.fulfill(answer(url));
  });
  return asked;
}

const settingsTab = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: new RegExp(`^${name}\\b`) });

// The page names the year of a date in another year, so a test that reads dates opens it on the report's day.
const onReportDay = (page: Page) => page.clock.setFixedTime(new Date(2026, 10, 6, 10));

const open = (page: Page, query = '') => page.goto(`${daemon.url}/agents?tab=usage${query}#token=${daemon.token}`);

test('Usage shows all accounts: the figures, the daily cost and each account, and links to Insights', async ({
  page,
}) => {
  await mock(page, () => ({ json: { data: REPORT } }));
  await open(page);

  const figures = (title: string) => page.getByRole('region', { name: title, exact: true });
  await expect(figures('Tokens')).toContainText('32.7M');
  await expect(figures('Tokens')).toContainText('in 6.1M · out 1.4M · cache 25.2M');
  await expect(figures('Estimated cost')).toContainText('$536');
  await expect(figures('Estimated cost')).toContainText('at API prices, not billed');
  await expect(figures('Agent runs')).toContainText('78');
  await expect(figures('Subagents')).toContainText('153');
  await expect(figures('Subagents')).toContainText('2.0 per run');

  await expect(page.getByRole('group', { name: 'Cost per day' })).toContainText('Fri 6 · today');
  const table = page.getByRole('region', { name: 'By account' }).getByRole('table');
  await expect(table.getByRole('row', { name: /ops@example.com Claude Code ACTIVE/ })).toContainText('$312');
  await expect(table.getByRole('row', { name: /dev@example.com Claude Code DISABLED/ })).toContainText('$31.10');
  await expect(table.getByRole('row', { name: /Not attributed/ })).toContainText('runs before accounts were tracked');
  await expect(table.getByRole('row', { name: /All accounts/ })).toContainText('$536');

  // What the agents did lives on Insights now: Usage links there.
  for (const block of ['By work', 'By subagent type', 'Top spenders']) {
    await expect(page.getByRole('region', { name: block })).toHaveCount(0);
  }
  await expect(page.getByRole('link', { name: 'See what the agents did in Insights' })).toHaveAttribute(
    'href',
    '/activity?tab=insights',
  );
});

test('one account shows its own bars, its state and a trend by work, and links to its Insights', async ({ page }) => {
  const asked = await mock(page, (url) => ({
    json: { data: url.searchParams.get('account') === 'a3' ? ONE : REPORT },
  }));
  // One account opens from Insights and the Accounts page, by its address.
  await open(page, '&account=a3');
  await expect.poll(() => asked).toContain('7d|a3');
  await expect(page.getByText('Agents skip it. Enable it on the Accounts tab.')).toBeVisible();
  await expect(page.getByText('DISABLED').first()).toBeVisible();
  await expect(page.getByText('Weekly', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Cost per day').locator('..')).toContainText('stacked by work');
  await expect(page.getByRole('region', { name: 'By account' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'See what the agents did in Insights' })).toHaveAttribute(
    'href',
    '/activity?tab=insights&account=a3',
  );
  await expect(page.getByRole('group', { name: 'Agent' }).getByRole('button', { name: 'All agents' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
});

test('a range asks again, and the address keeps it', async ({ page }) => {
  const asked = await mock(page, () => ({ json: { data: REPORT } }));
  await open(page);
  await expect.poll(() => asked).toEqual(['7d|null']);

  await page.getByRole('button', { name: '30 days' }).click();
  await expect(page).toHaveURL(/range=30d/);
  await expect.poll(() => asked.at(-1)).toBe('30d|null');
  await page.getByRole('button', { name: 'Today' }).click();
  await expect.poll(() => asked.at(-1)).toBe('today|null');
  await page.getByRole('button', { name: '7 days' }).click();
  await expect(page).not.toHaveURL(/range=/);
});

test('an empty range says so and links the other ranges', async ({ page }) => {
  const asked = await mock(page, () => ({ json: { data: EMPTY } }));
  await open(page);

  await expect(page.getByText('No agent runs in the last 7 days')).toBeVisible();
  await expect(page.getByText('Estimated cost')).toHaveCount(0);
  await page.getByText('Runs show here once they end.').getByRole('button', { name: '90 days' }).click();
  await expect.poll(() => asked.at(-1)).toBe('90d|null');
  await expect(page.getByText('No agent runs in the last 90 days')).toBeVisible();
});

test('a failed read shows the error and Try again reads it again', async ({ page }) => {
  let fail = true;
  await mock(page, () =>
    fail
      ? { status: 500, json: { error: { code: 'internal', message: 'the daemon did not answer' } } }
      : { json: { data: REPORT } },
  );
  await open(page);

  await expect(page.getByRole('alert')).toContainText('Could not read usage:');
  fail = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Estimated cost')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('with every account disabled both tabs say so, and Open Accounts goes back to the list', async ({ page }) => {
  const off = ACCOUNTS.map((one) => ({ ...one, enabled: false, is_active: false }));
  await mock(page, () => ({ json: { data: REPORT } }), off);
  await open(page);

  const banner = page.getByRole('alert').filter({ hasText: 'Every agent account is disabled.' });
  await expect(banner).toBeVisible();
  await banner.getByRole('button', { name: 'Open Accounts' }).click();
  await expect(page).not.toHaveURL(/tab=usage/);
  await expect(settingsTab(page, 'Accounts')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('alert').filter({ hasText: 'Every agent account is disabled.' })).toBeVisible();
});

test('the old Accounts address opens Settings › Accounts, and its Usage tab the Usage page', async ({ page }) => {
  await mock(page, () => ({ json: { data: REPORT } }));
  await page.goto(`${daemon.url}/agents#token=${daemon.token}`);
  await expect(settingsTab(page, 'Accounts')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('list', { name: 'Claude Code accounts' })).toBeVisible();
  await open(page);
  await expect(page).toHaveURL(/\/usage$/);
  await expect(page.getByText('Estimated cost')).toBeVisible();
});

for (const width of [1440, 1024]) {
  test(`the Accounts and Usage tabs read whole at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 2600 });
    await mock(page, (url) => ({ json: { data: url.searchParams.get('account') === 'a3' ? ONE : REPORT } }));
    await page.goto(`${daemon.url}/agents#token=${daemon.token}`);
    await expect(page.getByRole('list', { name: 'Claude Code accounts' })).toBeVisible();
    await page.screenshot({ path: path.join(tmpdir(), `account-usage-accounts-${width}.png`), fullPage: true });
    await open(page);
    await expect(page.getByText('Estimated cost')).toBeVisible();
    await page.screenshot({ path: path.join(tmpdir(), `account-usage-all-${width}.png`), fullPage: true });
    await open(page, '&account=a3');
    await expect(page.getByText('Agents skip it. Enable it on the Accounts tab.')).toBeVisible();
    await page.screenshot({ path: path.join(tmpdir(), `account-usage-one-${width}.png`), fullPage: true });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflow).toBe(false);
  });
}

test('an unknown range in the address falls back to 7 days', async ({ page }) => {
  const asked = await mock(page, () => ({ json: { data: REPORT } }));
  await open(page, '&range=year');
  await expect.poll(() => asked).toEqual(['7d|null']);
  await expect(page.getByRole('button', { name: '7 days' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: '90 days' })).toHaveAttribute('aria-pressed', 'false');
});

test('All time shows the Usage history, says since when, and links to 90 days of Insights', async ({ page }) => {
  await onReportDay(page);
  const ALL = { ...REPORT, range: 'all' };
  const asked = await mock(page, (url) => ({
    json: { data: url.searchParams.get('range') === 'all' ? ALL : REPORT },
  }));
  await open(page, '&range=all');
  await expect.poll(() => asked.at(-1)).toBe('all|null');
  await expect(
    page.getByText('Usage history is kept on this machine for as long as Ops Console runs here, since Sat 31 Oct'),
  ).toBeVisible();
  await expect(page.getByText('Deleting Sessions never removes it.')).toBeVisible();
  for (const block of ['Cost per day', 'By account']) {
    await expect(page.getByRole('region', { name: block })).toBeVisible();
  }
  await expect(page.getByRole('link', { name: 'See what the agents did in Insights' })).toHaveAttribute(
    'href',
    '/activity?tab=insights&range=90d',
  );
  await page.getByRole('button', { name: '90 days' }).click();
  await expect(page).toHaveURL(/range=90d/);
  await expect.poll(() => asked.at(-1)).toBe('90d|null');
  await expect(page.getByText('Usage history is kept on this machine')).toHaveCount(0);
});

test('Not attributed has its own chip when the all-accounts read has that bucket, and picking it shows it', async ({
  page,
}) => {
  const NONE = { ...REPORT, account_id: null, accounts: [REPORT.accounts[3]], totals: { ...REPORT.totals, runs: 9 } };
  const asked = await mock(page, (url) => ({
    json: { data: url.searchParams.get('account') === 'none' ? NONE : REPORT },
  }));
  await open(page);

  const chip = page.getByRole('button', { name: 'Not attributed' });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(page).toHaveURL(/account=none/);
  await expect.poll(() => asked.at(-1)).toBe('7d|none');
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('runs that no account can be named for')).toBeVisible();
});

test('runs through CLIProxy have their own chip, and picking it asks for the cliproxy bucket', async ({ page }) => {
  const PROXY = {
    account_id: 'cliproxy',
    label: 'CLIProxy',
    removed: false,
    enabled: true,
    tokens: 1_000_000,
    cost_usd: 9,
    runs: 3,
    subagents: 0,
  };
  const proxied = { ...REPORT, accounts: [...REPORT.accounts.slice(0, 3), PROXY] };
  const asked = await mock(page, (url) => ({
    json: {
      data:
        url.searchParams.get('account') === 'cliproxy'
          ? { ...proxied, account_id: 'cliproxy', accounts: [PROXY] }
          : proxied,
    },
  }));
  await open(page);

  const chip = page.getByRole('button', { name: 'CLIProxy' });
  await chip.click();
  await expect(page).toHaveURL(/account=cliproxy/);
  await expect.poll(() => asked.at(-1)).toBe('7d|cliproxy');
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('runs signed in through CLIProxy')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Not attributed' })).toHaveCount(0);
});

test('a removed account shows by its email with a Removed chip, and one removed before emails were kept as Unknown account', async ({
  page,
}) => {
  const removed = (account_id: string, label: string, cost_usd: number) => ({
    account_id,
    label,
    removed: true,
    enabled: true,
    tokens: 500_000,
    cost_usd,
    runs: 2,
    subagents: 0,
  });
  const report = {
    ...REPORT,
    accounts: [
      ...REPORT.accounts.slice(0, 3),
      removed('gone', 'left@example.com', 12),
      removed('lost', 'Unknown account', 3),
      REPORT.accounts[3],
    ],
    // The legend names only accounts with a bar, so their cost lands on the last day.
    days: REPORT.days.map((one, index) =>
      index === REPORT.days.length - 1
        ? {
            ...one,
            by_account: [...one.by_account, { account_id: 'gone', cost_usd: 12 }, { account_id: 'lost', cost_usd: 3 }],
          }
        : one,
    ),
  };
  await mock(page, () => ({ json: { data: report } }));
  await open(page);

  const legend = page.getByRole('list', { name: 'Legend' });
  await expect(legend.getByRole('listitem').filter({ hasText: 'left@example.com' })).toContainText('Removed');
  await expect(legend.getByRole('listitem').filter({ hasText: 'Unknown account' })).toContainText('Removed');
  await expect(legend.getByRole('listitem').filter({ hasText: 'ops@example.com' })).not.toContainText('Removed');
  const table = page.getByRole('region', { name: 'By account' }).getByRole('table');
  await expect(table.getByRole('row', { name: /left@example.com Removed/ })).toContainText('$12');
  await expect(table.getByRole('row', { name: /Unknown account Removed/ })).toContainText('$3');
  await expect(table.getByRole('row', { name: /ops@example.com Claude Code ACTIVE/ })).not.toContainText('Removed');
});

test('no Not attributed chip when nothing is unattributed', async ({ page }) => {
  const clean = { ...REPORT, accounts: REPORT.accounts.slice(0, 3) };
  await mock(page, () => ({ json: { data: clean } }));
  await open(page);
  await expect(page.getByRole('group', { name: 'Agent' }).getByRole('button', { name: 'Claude Code' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Not attributed' })).toHaveCount(0);
});

test('an account with no runs counted says so and points to Not attributed', async ({ page }) => {
  const asked = await mock(page, (url) => ({
    json: { data: url.searchParams.get('account') === 'a2' ? { ...EMPTY, account_id: 'a2' } : REPORT },
  }));
  await open(page, '&account=a2');

  await expect(page.getByText('No runs counted for sam@example.com in this range yet.')).toBeVisible();
  await expect(page.getByText('earlier runs are under')).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'Not attributed' }).last().click();
  await expect(page).toHaveURL(/account=none/);
  await expect.poll(() => asked.at(-1)).toBe('7d|none');
});

test('the chips filter by agent: All agents, then each agent with accounts, narrowing the page to its accounts', async ({
  page,
}) => {
  const codex = account('c1', 'ops@example.com', { agent: 'codex', plan: 'plus' });
  const withCodex = {
    ...REPORT,
    accounts: [
      ...REPORT.accounts,
      {
        account_id: 'c1',
        label: 'ops@example.com',
        removed: false,
        enabled: true,
        tokens: 900_000,
        cost_usd: 0,
        runs: 5,
        subagents: 2,
      },
    ],
  };
  await mock(page, () => ({ json: { data: withCodex } }), [...ACCOUNTS, codex]);
  await open(page);

  const chips = page.getByRole('group', { name: 'Agent' }).getByRole('button');
  await expect(chips).toHaveText(['All agents', 'Claude Code', 'Codex', 'Not attributed']);
  await expect(chips.first()).toHaveAttribute('aria-pressed', 'true');
  const table = page.getByRole('region', { name: 'By account' }).getByRole('table');
  // Two accounts share an email: the agent badge tells them apart.
  await expect(table.getByRole('row', { name: /ops@example.com Claude Code ACTIVE/ })).toBeVisible();
  await expect(table.getByRole('row', { name: /ops@example.com Codex/ })).toContainText('—');

  await chips.filter({ hasText: 'Codex' }).click();
  await expect(page).toHaveURL(/agent=codex/);
  await expect(table.getByRole('row')).toHaveText([/Account/, /ops@example\.comCodex/, /All accounts/]);
  await expect(page.getByRole('region', { name: 'Agent runs', exact: true })).toContainText('5');
});

const usagePage = (page: Page, query = '') => page.goto(`${daemon.url}/usage${query}#token=${daemon.token}`);
const viewButton = (page: Page, name: string) =>
  page.getByRole('group', { name: 'View' }).getByRole('button', { name, exact: true });

test('C, T and L pick Cost, Tokens and Limits, and the address keeps the view', async ({ page }) => {
  await mock(page, () => ({ json: { data: REPORT } }));
  await usagePage(page);
  await expect(page.getByRole('group', { name: 'Cost per day' })).toBeVisible();
  await expect(viewButton(page, 'Cost')).toHaveAttribute('aria-pressed', 'true');

  await page.keyboard.press('t');
  await expect(viewButton(page, 'Tokens')).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(/view=tokens/);
  const chart = page.getByRole('group', { name: 'Tokens per day' });
  await expect(chart).toContainText('8.9MFri 6');
  await expect(page.getByText('in this range', { exact: true }).locator('..')).toContainText('32.7M');
  await expect(page.getByRole('group', { name: 'Cost per day' })).toHaveCount(0);

  await page.keyboard.press('l');
  await expect(viewButton(page, 'Limits')).toHaveAttribute('aria-pressed', 'true');
  const limits = page.getByRole('list', { name: 'Account limits' });
  await expect(limits.getByRole('listitem')).toHaveCount(3);
  await expect(limits.getByRole('listitem', { name: 'dev@example.com' })).toContainText('Weekly');
  await expect(limits.getByRole('listitem', { name: 'ops@example.com' })).toContainText('5-hour');

  await page.reload();
  await expect(viewButton(page, 'Limits')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('c');
  await expect(viewButton(page, 'Cost')).toHaveAttribute('aria-pressed', 'true');
  await expect(page).not.toHaveURL(/view=/);
});

test('the view keys wait while typing, and the period keys pick Today to 90 days', async ({ page }) => {
  const asked = await mock(page, () => ({ json: { data: REPORT } }));
  await usagePage(page);
  await expect(page.getByRole('group', { name: 'Cost per day' })).toBeVisible();
  const mac = await page.evaluate(() => /mac/i.test(navigator.platform));
  const range = (name: string) => page.getByRole('group', { name: 'Range' }).getByRole('button', { name });

  await page.keyboard.press('ControlOrMeta+Shift+1');
  await expect(range('Today')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => asked).toContain('today|null');
  await page.keyboard.press(mac ? 'Meta+Alt+3' : 'Control+Shift+3');
  await expect(range('30 days')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press(mac ? 'Meta+Alt+4' : 'Control+Shift+4');
  await expect(range('90 days')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('ControlOrMeta+Shift+2');
  await expect(range('7 days')).toHaveAttribute('aria-pressed', 'true');

  // Typing a letter in a field is typing: the view stays.
  await page.evaluate(() => {
    const field = document.createElement('input');
    field.setAttribute('aria-label', 'Scratch');
    document.body.append(field);
  });
  await page.getByLabel('Scratch').fill('');
  await page.getByLabel('Scratch').press('t');
  await expect(viewButton(page, 'Cost')).toHaveAttribute('aria-pressed', 'true');
});

test('Limits says so when no account reports limits, and shows a failed read per account', async ({ page }) => {
  const none = { five_hour_pct: null, weekly_pct: null, five_hour_resets_at: null, weekly_resets_at: null };
  await mock(page, () => ({ json: { data: REPORT } }), [
    account('a1', 'ops@example.com', { ...none, is_active: true }),
  ]);
  await usagePage(page, '?view=limits');
  await expect(page.getByText('No Agent account reports limits')).toBeVisible();

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await mock(page, () => ({ json: { data: REPORT } }), [
    account('a1', 'ops@example.com', { is_active: true }),
    account('a2', 'sam@example.com', {
      ...none,
      usage_error: { message: 'signed out', reason: 'auth', at: NOW },
    }),
  ]);
  await page.reload();
  const limits = page.getByRole('list', { name: 'Account limits' });
  await expect(limits.getByRole('listitem', { name: 'sam@example.com' }).getByRole('alert')).toContainText(
    'Could not read its limits: signed out',
  );
  await expect(limits.getByRole('listitem', { name: 'ops@example.com' })).toContainText('Weekly');
});

const MODELS = {
  ...REPORT,
  days: REPORT.days.map((one, index) => ({
    ...one,
    by_model:
      index === 6
        ? [
            { model: 'claude-opus-4-6', cost_usd: 120, tokens: 4_000_000 },
            { model: 'gateway/fast', cost_usd: 29, tokens: 2_000_000 },
          ]
        : [],
  })),
  models: [
    {
      model: 'claude-opus-4-6',
      tokens: { input: 3_000_000, output: 800_000, cache_read: 20_000_000, cache_write: 900_000 },
      total_tokens: 24_700_000,
      cost_usd: 420.5,
      cost_by_type: { input: 45, output: 60, cache_read: 30, cache_write: 16.9 },
      cache_savings_usd: 270,
      price: 'list',
      priced_as: null,
    },
    {
      model: 'gateway/fast',
      tokens: { input: 3_100_000, output: 600_000, cache_read: 4_000_000, cache_write: 300_000 },
      total_tokens: 8_000_000,
      cost_usd: 115.95,
      cost_by_type: { input: 40, output: 50, cache_read: 12, cache_write: 13.95 },
      cache_savings_usd: 36,
      price: 'estimate',
      priced_as: null,
    },
  ],
  cost_by_type: { input: 85, output: 110, cache_read: 42, cache_write: 30.85, other: 268.6 },
  cache_savings_usd: 306,
  unpriced_tokens: 1_200_000,
};

test('Usage splits cost by kind of token and by model, says what the cache saved, and a model opens its detail', async ({
  page,
}) => {
  await mock(page, () => ({ json: { data: MODELS } }));
  await open(page);

  const kinds = page.getByRole('region', { name: 'By kind of token' });
  await expect(kinds.getByRole('list', { name: 'Cost by kind of token legend' })).toContainText('Output$110');
  await expect(kinds).toContainText('Cache savings $306');
  await expect(kinds).toContainText('1.2M tokens (4%) are not priced');

  const models = page.getByRole('region', { name: 'By model' }).getByRole('table');
  await expect(models.getByRole('row').nth(1)).toContainText('claude-opus-4-6list price78%');
  await expect(models.getByRole('row', { name: /gateway\/fast estimate/ })).toContainText('$116');

  await models.getByRole('button', { name: 'claude-opus-4-6' }).click();
  const detail = page.getByRole('dialog', { name: 'claude-opus-4-6' });
  await expect(detail.getByRole('row', { name: /Cache read/ })).toContainText('20.0M$30.00');
  await expect(detail).toContainText('Cache savings $270');
  await expect(detail.getByRole('group', { name: 'claude-opus-4-6 per day' })).toBeVisible();
  await detail.getByRole('button', { name: 'Close' }).click();
  await expect(detail).toHaveCount(0);
});

test('Prices sets a price for a model and a Model alias, saves both, and reads usage again', async ({ page }) => {
  const asked = await mock(page, () => ({ json: { data: MODELS } }));
  const saved: unknown[] = [];
  await page.route('**/api/settings', (route) => {
    if (route.request().method() === 'PATCH') {
      saved.push(route.request().postDataJSON());
      return route.fulfill({ json: { data: {} } });
    }
    return route.fulfill({
      json: { data: { usage_prices: [], usage_model_aliases: [{ alias: 'old/', model: 'claude-sonnet-4' }] } },
    });
  });
  await open(page);

  await page.getByRole('region', { name: 'By model' }).getByRole('button', { name: 'gateway/fast' }).click();
  await page.getByRole('button', { name: 'Set a price for this model' }).click();
  const prices = page.getByRole('dialog', { name: 'Prices' });
  await expect(prices.getByLabel('Model 1', { exact: true })).toHaveValue('gateway/fast');
  await expect(prices.getByRole('button', { name: 'Save prices' })).toBeDisabled();
  await prices.getByLabel('Input price 1').fill('1');
  await prices.getByLabel('Output price 1').fill('5');
  await prices.getByLabel('Cache read price 1').fill('0.1');
  await prices.getByLabel('Cache write price 1').fill('1.25');
  await expect(prices.getByLabel('Alias 1', { exact: true })).toHaveValue('old/');
  await prices.getByRole('button', { name: 'Remove alias 1' }).click();
  await prices.getByRole('button', { name: 'Add alias' }).click();
  await prices.getByLabel('Alias 1', { exact: true }).fill('my-gateway/opus');
  await prices.getByLabel('Priced as 1', { exact: true }).fill('claude-opus-4');
  const before = asked.length;
  await prices.getByRole('button', { name: 'Save prices' }).click();
  await expect(prices).toHaveCount(0);
  expect(saved).toEqual([
    {
      usage_prices: [{ model: 'gateway/fast', input: 1, output: 5, cache_read: 0.1, cache_write: 1.25 }],
      usage_model_aliases: [{ alias: 'my-gateway/opus', model: 'claude-opus-4' }],
    },
  ]);
  await expect.poll(() => asked.length).toBeGreaterThan(before);
});

test('Today charts cost per hour; the window names its days, and Refresh reads again', async ({ page }) => {
  await onReportDay(page);
  const at = (hour: number) => new Date(2026, 10, 6, hour).toISOString();
  const today = {
    ...REPORT,
    range: 'today',
    from: '2026-11-06',
    to: '2026-11-06',
    days: [REPORT.days[6]],
    hours: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((hour) => ({
      at: at(hour),
      cost_usd: hour === 9 ? 42 : hour === 8 ? 12 : 0,
      tokens: hour >= 8 ? 900_000 : 0,
      runs: hour >= 8 ? 2 : 0,
      by_account: hour >= 8 ? [{ account_id: 'a1', cost_usd: hour === 9 ? 42 : 12 }] : [],
    })),
  };
  const asked = await mock(page, (url) => ({
    json: { data: url.searchParams.get('range') === 'today' ? today : REPORT },
  }));
  await open(page, '&range=today');

  const chart = page.getByRole('region', { name: 'Cost per hour' });
  await expect(chart).toContainText('$54.00');
  await expect(chart).toContainText('peak, 09:00');
  await expect(page.getByRole('region', { name: 'Cost per day' })).toHaveCount(0);
  await expect(page.getByTitle('The days this covers')).toHaveText('6 Nov');

  const before = asked.length;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect.poll(() => asked.length).toBeGreaterThan(before);

  await page.getByRole('button', { name: '7 days' }).click();
  await expect(page.getByTitle('The days this covers')).toHaveText('31 Oct – 6 Nov');
});
