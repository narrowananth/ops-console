import { readFileSync } from 'node:fs';
import { expect, type Page, test, type WebSocketRoute } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const NEEDS = 'ops-console:agent-runs.alert-needs-you';
const ENDS = 'ops-console:agent-runs.alert-ends';
const HEALTH = 'ops-console:notify.alert-health';

/** A browser that allows alerts: the headless one answers `denied` whatever the context grants. */
const allowAlerts = (page: Page) =>
  page.addInitScript(() => {
    Object.defineProperty(window, 'Notification', {
      value: class {
        static permission = 'granted';
        static requestPermission = async () => 'granted';
      },
    });
  });

/** The accounts the Agents page reads, with one account signed in. */
async function agents(page: Page) {
  const account = {
    id: 'a1',
    label: 'ops@example.com',
    position: 1,
    signed_in: true,
    agent: 'claude',
    signing_in: false,
    enabled: true,
    email: 'ops@example.com',
    plan: 'pro',
    five_hour_pct: 10,
    five_hour_resets_at: null,
    weekly_pct: 10,
    weekly_resets_at: null,
    usage_seen_at: null,
    last_checked_at: null,
    created_at: '2026-11-06T10:00:00.000Z',
    is_active: true,
    sign_in_link: null,
  };
  await page.route('**/api/agent-accounts', (route) =>
    route.fulfill({
      json: {
        data: [account],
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
}

const stored = (page: Page, key: string) => page.evaluate((one) => localStorage.getItem(one), key);

test('the desktop alerts are set in Notifications on Settings › General, and each asks the browser', async ({
  page,
}) => {
  await allowAlerts(page);
  await agents(page);
  await page.goto(`${daemon.url}/settings?tab=general#token=${daemon.token}`);

  const section = page.getByRole('region', { name: 'Notifications' });
  for (const name of [
    'Alert when a run needs me',
    'Alert when a run ends',
    'Alert when a connection or integration breaks',
  ]) {
    await expect(section.getByRole('switch', { name })).toHaveAttribute('aria-checked', 'false');
  }
  await expect(section).toContainText(
    'A desktop alert when a Connection, Connector or MCP server stops working, and when it recovers.',
  );
  await section.getByRole('switch', { name: 'Alert when a run needs me' }).click();
  await section.getByRole('switch', { name: 'Alert when a run ends' }).click();
  await section.getByRole('switch', { name: 'Alert when a connection or integration breaks' }).click();
  await expect.poll(() => stored(page, NEEDS)).toBe('true');
  await expect.poll(() => stored(page, ENDS)).toBe('true');
  await expect.poll(() => stored(page, HEALTH)).toBe('true');
});

test('a refused browser shows why, and leaves the switch off', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'Notification', {
      value: class {
        static permission = 'denied';
        static requestPermission = async () => 'denied';
      },
    });
  });
  await agents(page);
  await page.goto(`${daemon.url}/settings?tab=general#token=${daemon.token}`);
  const sw = page.getByRole('switch', { name: 'Alert when a run ends' });
  await sw.click();
  await expect(page.getByRole('alert')).toContainText('The browser did not allow alerts.');
  await expect(sw).toHaveAttribute('aria-checked', 'false');
});

test('the Agent runs page has no Alerts card, and its pill reads the status and links to Notifications', async ({
  page,
}) => {
  await allowAlerts(page);
  await agents(page);
  await page.route('**/api/agent-runs', (route) => route.fulfill({ json: { data: [], meta: { next_cursor: null } } }));
  await page.goto(`${daemon.url}/agent-runs#token=${daemon.token}`);

  await expect(page.getByRole('region', { name: 'Alerts' })).toHaveCount(0);
  await expect(page.getByRole('switch', { name: 'Alert when a run needs me' })).toHaveCount(0);
  const pill = page.getByRole('link', { name: 'Alerts off' });
  await expect(pill).toHaveAttribute('href', '/settings#notifications');
  await expect(pill).toHaveAttribute('title', 'Set in Settings › General › Notifications');

  await page.evaluate((key) => localStorage.setItem(key, 'true'), ENDS);
  await page.reload();
  await expect(page.getByRole('link', { name: 'Alerts on' })).toBeVisible();

  await page.getByRole('link', { name: 'Alerts on' }).click();
  await expect(page).toHaveURL(/\/settings#notifications$/);
  await expect(page.getByRole('region', { name: 'Notifications' })).toBeInViewport();
});

test('the pill says blocked when the browser refused alerts', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'Notification', {
      value: class {
        static permission = 'denied';
        static requestPermission = async () => 'denied';
      },
    });
  });
  await page.route('**/api/agent-runs', (route) => route.fulfill({ json: { data: [], meta: { next_cursor: null } } }));
  await page.goto(`${daemon.url}/agent-runs#token=${daemon.token}`);
  await expect(page.getByRole('link', { name: 'Alerts blocked' })).toBeVisible();
});

test('the tabs move with the arrow keys, and a link to #notifications opens the General tab', async ({ page }) => {
  await agents(page);
  await page.route('**/api/agent-accounts/usage**', (route) =>
    route.fulfill({ status: 500, json: { error: { code: 'x', message: 'no' } } }),
  );
  const tab = (name: string) =>
    page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: new RegExp(`^${name}\\b`) });
  await page.goto(`${daemon.url}/settings?tab=usage#token=${daemon.token}`);
  await expect(tab('Usage')).toHaveAttribute('aria-current', 'page');
  await page.evaluate(() => {
    history.pushState(null, '', '/settings#notifications');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  const general = tab('General');
  await expect(general).toHaveAttribute('aria-current', 'page');
  await expect(page).not.toHaveURL(/tab=usage/);
  await expect(page.getByRole('region', { name: 'Notifications' })).toBeInViewport();
  // General is the last tab: Home goes back to Accounts.
  await general.press('Home');
  const accounts = tab('Accounts');
  await expect(accounts).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('region', { name: 'Notifications' })).toHaveCount(0);
  await accounts.focus();
  await accounts.press('ArrowDown');
  await expect(tab('Usage')).toHaveAttribute('aria-current', 'page');
  await expect(page).toHaveURL(/tab=usage/);
  await tab('Usage').press('ArrowUp');
  await expect(accounts).toHaveAttribute('aria-current', 'page');
  await expect(accounts).toContainText('1');
  await expect(page.getByRole('region', { name: 'Accounts', exact: true })).toBeVisible();
});

type Recorded = {
  __shown: unknown[];
  __made: { onclick: ((event: Event) => void) | null }[];
  __asked: number;
  __focused: number;
  __closed: number;
};

/**
 * A browser whose alert permission is `permission`; each alert the page makes is kept with what a click on it does, and
 * asking answers `answer`.
 */
const recordAlerts = (page: Page, permission: string, answer = permission) =>
  page.addInitScript(
    ([start, reply]) => {
      const stubbed = window as unknown as Recorded;
      stubbed.__shown = [];
      stubbed.__made = [];
      stubbed.__asked = 0;
      stubbed.__focused = 0;
      stubbed.__closed = 0;
      window.focus = () => {
        stubbed.__focused++;
      };
      const stub = class {
        static permission = start;
        static requestPermission = async () => {
          stubbed.__asked++;
          stub.permission = reply;
          return reply;
        };
        onclick: ((event: Event) => void) | null = null;
        constructor(title: string, options: unknown) {
          stubbed.__shown.push([title, options]);
          stubbed.__made.push(this);
        }
        close() {
          stubbed.__closed++;
        }
      };
      Object.defineProperty(window, 'Notification', { value: stub });
    },
    [permission, answer],
  );
const shownAlerts = (page: Page) => page.evaluate(() => (window as unknown as Recorded).__shown);
/** Clicks the alert made `index`th, as the system does when the operator clicks it; answers what the click did. */
const clickAlert = (page: Page, index: number) =>
  page.evaluate((at) => {
    const stubbed = window as unknown as Recorded;
    stubbed.__made[at]?.onclick?.(new Event('click'));
    return { focused: stubbed.__focused, closed: stubbed.__closed };
  }, index);

test('Alert status says the browser allows alerts, and Send a test alert shows one now', async ({ page }) => {
  await recordAlerts(page, 'granted');
  await agents(page);
  await page.goto(`${daemon.url}/settings?tab=general#token=${daemon.token}`);
  const section = page.getByRole('region', { name: 'Notifications' });
  const row = section.getByText('Alert status').locator('..');
  await expect(row).toContainText('Allowed for');
  await expect(row).toContainText('none shows while you are on this page');
  await expect(section.getByRole('alert')).toHaveCount(0);

  await section.getByRole('button', { name: 'Send a test alert' }).click();
  await expect(section.getByRole('status')).toContainText('Sent.');
  expect(await shownAlerts(page)).toEqual([
    [
      'Test alert from Ops Console',
      { body: 'If you can read this, desktop alerts work for this browser.', tag: 'test', renotify: true },
    ],
  ]);

  // A click on it only brings the tab to the front.
  expect(await clickAlert(page, 0)).toEqual({ focused: 1, closed: 1 });
  expect(new URL(page.url()).pathname).toBe('/settings');
});

test('an alert left on while the browser blocks alerts says none will show, and a test says why', async ({ page }) => {
  await recordAlerts(page, 'denied');
  await agents(page);
  await page.addInitScript(([key]) => localStorage.setItem(key as string, 'true'), [NEEDS]);
  await page.goto(`${daemon.url}/settings?tab=general#token=${daemon.token}`);
  const section = page.getByRole('region', { name: 'Notifications' });
  await expect(section.getByRole('switch', { name: 'Alert when a run needs me' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(section.getByText('Alert status').locator('..')).toContainText('Blocked in this browser for');
  await expect(section.getByRole('alert')).toContainText(
    'An alert is on, but this browser has not allowed desktop alerts',
  );
  await expect(section.getByRole('alert')).toContainText('Allow notifications for this site in the browser');

  await section.getByRole('button', { name: 'Send a test alert' }).click();
  await expect(section.getByRole('status')).toContainText('The browser did not allow the alert.');
  expect(await shownAlerts(page)).toEqual([]);
});

test('before the browser is asked, the status says so, and a test asks once and then shows the alert', async ({
  page,
}) => {
  await recordAlerts(page, 'default', 'granted');
  await agents(page);
  await page.goto(`${daemon.url}/settings?tab=general#token=${daemon.token}`);
  const section = page.getByRole('region', { name: 'Notifications' });
  await expect(section.getByText('Alert status').locator('..')).toContainText('Not asked yet for');
  await expect(section.getByRole('alert')).toHaveCount(0);

  await section.getByRole('button', { name: 'Send a test alert' }).click();
  await expect(section.getByRole('status')).toContainText('Sent.');
  expect(await page.evaluate(() => (window as unknown as Recorded).__asked)).toBe(1);
  expect(await shownAlerts(page)).toHaveLength(1);
  await expect(section.getByText('Alert status').locator('..')).toContainText('Allowed for');
});

const NOW = new Date().toISOString();

/** Session s1 in Repo r1, as the lists send it. */
const SESSION = {
  id: 's1',
  kind: 'repo',
  title: 'Fix the cart',
  model: 'claude-sonnet-5-5',
  effort: 'high',
  access_mode: 'supervised',
  agent: 'claude',
  supports: { edit: true, warm: true },
  account_id: null,
  repo_id: 'r1',
  branch: 'fix/cart',
  pr_number: null,
  pr_action: null,
  extra_repo_ids: [],
  pull_request: null,
  pull_requests: [],
  alert_id: null,
  state: 'working',
  last_message_preview: null,
  last_error: null,
  created_at: NOW,
  last_active_at: NOW,
  queued_message: null,
  spawned_by: null,
  spawned: [],
  subagents: [],
};

/** The agent run of Session s1, going, with `health`. */
const runOf = (health: string, reason: string) => ({
  session: SESSION,
  running: true,
  outcome: null,
  started_at: NOW,
  finished_at: null,
  can_resume: true,
  can_retry: true,
  subagents: [],
  health,
  health_reason: reason,
  activity: null,
  cost_usd: null,
  tokens: null,
  usage: null,
  limit: null,
  split: [
    { phase: 'thinking', ms: 60_000 },
    { phase: 'reading', ms: 60_000 },
    { phase: 'editing', ms: 0 },
    { phase: 'commands', ms: 0 },
    { phase: 'waiting_you', ms: 0 },
  ],
});

test('a click on a run alert brings the tab to the front and opens the Session', async ({ page }) => {
  await recordAlerts(page, 'granted');
  await page.addInitScript(
    ([key]) => {
      document.hasFocus = () => false;
      localStorage.setItem(key as string, 'true');
    },
    [NEEDS],
  );
  const state = { needs: false };
  await page.route('**/api/agent-runs', (route) =>
    route.fulfill({
      json: {
        data: [state.needs ? runOf('needs_you', 'Waits on your answer') : runOf('on_track', 'On track')],
        meta: { next_cursor: null },
      },
    }),
  );
  await page.route('**/api/repos', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'r1',
            name: 'checkout-api',
            path: '/work/checkout-api',
            host: 'github',
            remote_slug: 'example/checkout-api',
            origin_slug: null,
            default_branch: 'main',
            created_at: NOW,
            branch: 'main',
            dirty: false,
            missing: false,
            session_count: 1,
          },
        ],
        meta: { next_cursor: null },
      },
    }),
  );
  await page.route(/\/api\/sessions\?/, (route) => {
    const kind = new URL(route.request().url()).searchParams.get('kind');
    return route.fulfill({ json: { data: kind === 'repo' ? [SESSION] : [] } });
  });
  await page.route('**/api/sessions/s1/messages', (route) => route.fulfill({ json: { data: [] } }));
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket('**/ws', (ws) => {
    socket = ws;
  });
  await page.goto(`${daemon.url}/agent-runs#token=${daemon.token}`);
  await expect(page.getByRole('main')).toContainText('Fix the cart');
  await expect.poll(() => socket !== undefined).toBe(true);

  // A step of the run reads the run list again, and now the run needs the operator.
  state.needs = true;
  socket?.send(
    JSON.stringify({
      event: 'session.output',
      at: new Date().toISOString(),
      data: { session_id: 's1', message_id: 'm1', part_index: 0, part: { kind: 'step', text: 'Ask a question' } },
    }),
  );
  await expect
    .poll(() => shownAlerts(page))
    .toEqual([['Needs you: Fix the cart', expect.objectContaining({ body: 'Waits on your answer' })]]);

  expect(await clickAlert(page, 0)).toEqual({ focused: 1, closed: 1 });
  await expect(page).toHaveURL(/\/sessions\?session=s1$/);
  await expect(page.getByRole('main')).toContainText('Fix the cart');
});
