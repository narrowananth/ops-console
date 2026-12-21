import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const MODE = 'ops-console:notify.mode';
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
/** The Notifications section; the tab around it is a region of the same name. */
const notificationsSection = (page: Page) =>
  page.locator('#notifications').getByRole('region', { name: 'Notifications' });

test('Session notifications are one mode in Settings › General, and choosing notifications asks the browser', async ({
  page,
}) => {
  await allowAlerts(page);
  await agents(page);
  await page.goto(`${daemon.url}/settings?tab=notifications#token=${daemon.token}`);

  const section = notificationsSection(page);
  const mode = section.getByLabel('Session notifications');
  await expect(mode).toHaveValue('off');
  await expect(mode.locator('option')).toHaveText([
    'Off',
    'Notifications only',
    'Sound only',
    'Notifications with sound',
  ]);
  await expect(section.getByRole('switch', { name: 'In-app notifications' })).toHaveAttribute('aria-checked', 'false');
  await expect(section).toContainText(
    'A desktop alert when a Connection, Connector or MCP server stops working, and when it recovers.',
  );
  await mode.selectOption('notifications-and-sound');
  await section.getByRole('switch', { name: 'In-app notifications' }).click();
  await section.getByRole('switch', { name: 'Alert when a connection or integration breaks' }).click();
  await expect.poll(() => stored(page, MODE)).toBe('"notifications-and-sound"');
  await expect.poll(() => stored(page, 'ops-console:notify.in-app')).toBe('true');
  await expect.poll(() => stored(page, HEALTH)).toBe('true');

  const reader = page.getByRole('region', { name: 'Screen reader' });
  await expect(reader.getByLabel('Screen reader announcements')).toHaveValue('status');
  await expect(reader.getByRole('switch', { name: 'Screen reader window title' })).toHaveAttribute(
    'aria-checked',
    'false',
  );
});

test('a refused browser says why, offers Sound only, and leaves the mode as it was', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'Notification', {
      value: class {
        static permission = 'denied';
        static requestPermission = async () => 'denied';
      },
    });
  });
  await agents(page);
  await page.goto(`${daemon.url}/settings?tab=notifications#token=${daemon.token}`);
  const mode = page.getByLabel('Session notifications');
  await mode.selectOption('notifications');
  await expect(notificationsSection(page)).toContainText(
    'Allow notifications in your browser or system settings, then choose this option again. Sound only is still available.',
  );
  await expect(mode).toHaveValue('off');
  await mode.selectOption('sound');
  await expect(mode).toHaveValue('sound');
});

test('the Agent runs page has no Alerts card, and its pill reads the status and links to Notifications', async ({
  page,
}) => {
  await allowAlerts(page);
  await agents(page);
  await page.route('**/api/agent-runs', (route) => route.fulfill({ json: { data: [], meta: { next_cursor: null } } }));
  await page.goto(`${daemon.url}/agent-runs#token=${daemon.token}`);

  await expect(page.getByRole('region', { name: 'Alerts' })).toHaveCount(0);
  await expect(page.getByLabel('Session notifications')).toHaveCount(0);
  const pill = page.getByRole('link', { name: 'Alerts off' });
  await expect(pill).toHaveAttribute('href', '/settings?tab=notifications');
  await expect(pill).toHaveAttribute('title', 'Set in Settings › Notifications');

  await page.evaluate((key) => localStorage.setItem(key, '"notifications"'), MODE);
  await page.reload();
  await expect(page.getByRole('link', { name: 'Alerts on' })).toBeVisible();

  await page.getByRole('link', { name: 'Alerts on' }).click();
  await expect(page).toHaveURL(/\/settings\?tab=notifications$/);
  await expect(notificationsSection(page)).toBeInViewport();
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

test('the tabs move with the arrow keys, and an old link to #notifications opens the Notifications tab', async ({
  page,
}) => {
  await agents(page);
  const tab = (name: string) =>
    page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: new RegExp(`^${name}\\b`) });
  await page.goto(`${daemon.url}/settings?tab=keybindings#token=${daemon.token}`);
  await expect(tab('Keybindings')).toHaveAttribute('aria-current', 'page');
  await page.evaluate(() => {
    history.pushState(null, '', '/settings#notifications');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  const notifications = tab('Notifications');
  await expect(notifications).toHaveAttribute('aria-current', 'page');
  await expect(page).toHaveURL(/tab=notifications#notifications$/);
  await expect(notificationsSection(page)).toBeInViewport();
  await notifications.focus();
  await notifications.press('ArrowUp');
  await expect(tab('Keybindings')).toHaveAttribute('aria-current', 'page');
  await expect(page).toHaveURL(/tab=keybindings/);
  await tab('Keybindings').press('ArrowDown');
  await expect(notifications).toHaveAttribute('aria-current', 'page');
  // The next group starts with Accounts.
  await notifications.press('ArrowDown');
  const accounts = tab('Accounts');
  await expect(accounts).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('region', { name: 'Notifications' })).toHaveCount(0);
  await accounts.press('Home');
  await expect(tab('General')).toHaveAttribute('aria-current', 'page');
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
  await page.goto(`${daemon.url}/settings?tab=notifications#token=${daemon.token}`);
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
  await page.addInitScript(([key]) => localStorage.setItem(key as string, '"notifications"'), [MODE]);
  await page.goto(`${daemon.url}/settings?tab=notifications#token=${daemon.token}`);
  const section = page.getByRole('region', { name: 'Notifications' });
  await expect(section.getByLabel('Session notifications')).toHaveValue('notifications');
  await expect(section.getByText('Alert status').locator('..')).toContainText('Blocked in this browser for');
  await expect(section.getByRole('alert')).toContainText('Notifications are on, but this browser has not allowed them');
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
  await page.goto(`${daemon.url}/settings?tab=notifications#token=${daemon.token}`);
  const section = page.getByRole('region', { name: 'Notifications' });
  await expect(section.getByText('Alert status').locator('..')).toContainText('Not asked yet for');
  await expect(section.getByRole('alert')).toHaveCount(0);

  await section.getByRole('button', { name: 'Send a test alert' }).click();
  await expect(section.getByRole('status')).toContainText('Sent.');
  expect(await page.evaluate(() => (window as unknown as Recorded).__asked)).toBe(1);
  expect(await shownAlerts(page)).toHaveLength(1);
  await expect(section.getByText('Alert status').locator('..')).toContainText('Allowed for');
});
