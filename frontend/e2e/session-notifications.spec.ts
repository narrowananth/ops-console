import { readFileSync } from 'node:fs';
import { expect, type Page, test, type WebSocketRoute } from '@playwright/test';
import { dropdown, pick } from './dropdown';
import { fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const NOW = new Date().toISOString();
const OPEN = fakeSession({ id: 's1', title: 'Fix the cart', branch: 'fix/cart', created_at: NOW, last_active_at: NOW });
const OTHER = fakeSession({ id: 's2', title: 'Tidy the logs', branch: 'tidy', created_at: NOW, last_active_at: NOW });
const ARCHIVED = fakeSession({ id: 's4', title: 'Old work', archived_at: NOW });

type Recorded = {
  __shown: [string, { body: string; tag: string; silent: boolean }][];
  __made: { onclick: ((event: Event) => void) | null }[];
  __focused: number;
  __closed: number;
  __played: number[];
};

/**
 * A page that records each system notification it makes and each note it plays. `focused` is whether the operator
 * looks at the page: a page in front gets toasts, one behind gets system notifications.
 */
async function prepare(page: Page, options: { focused: boolean; storage: Record<string, string> }) {
  await page.addInitScript(
    ([focused, storage]) => {
      // Set once: a reload keeps what the page itself stored since.
      if (!sessionStorage.getItem('prepared')) {
        sessionStorage.setItem('prepared', '1');
        for (const [key, value] of Object.entries(storage as Record<string, string>)) localStorage.setItem(key, value);
      }
      const stubbed = window as unknown as Recorded;
      stubbed.__shown = [];
      stubbed.__made = [];
      stubbed.__focused = 0;
      stubbed.__closed = 0;
      stubbed.__played = [];
      document.hasFocus = () => focused as boolean;
      window.focus = () => {
        stubbed.__focused++;
      };
      const stub = class {
        static permission = 'granted';
        static requestPermission = async () => 'granted';
        onclick: ((event: Event) => void) | null = null;
        constructor(title: string, options: { body: string; tag: string; silent: boolean }) {
          stubbed.__shown.push([title, options]);
          stubbed.__made.push(this);
        }
        close() {
          stubbed.__closed++;
        }
      };
      Object.defineProperty(window, 'Notification', { value: stub });
      class Param {
        value = 0;
        setValueAtTime() {}
        linearRampToValueAtTime() {}
        exponentialRampToValueAtTime() {}
      }
      class Node {
        connect(next: unknown) {
          return next;
        }
      }
      (window as unknown as { AudioContext: unknown }).AudioContext = class {
        state = 'running';
        get currentTime() {
          return performance.now() / 1000;
        }
        destination = new Node();
        createOscillator() {
          const oscillator = Object.assign(new Node(), {
            type: 'sine',
            frequency: new Param(),
            start: () => stubbed.__played.push(oscillator.frequency.value),
            stop() {},
          });
          return oscillator;
        }
        createGain() {
          return Object.assign(new Node(), { gain: new Param() });
        }
        async resume() {}
      };
    },
    [options.focused, options.storage] as const,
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
            session_count: 4,
          },
        ],
        meta: { next_cursor: null },
      },
    }),
  );
  const sessions = { list: [OPEN, OTHER, ARCHIVED] };
  let listed = 0;
  await page.route(/\/api\/sessions\?/, async (route) => {
    const kind = new URL(route.request().url()).searchParams.get('kind');
    await route.fulfill({ json: { data: kind === 'repo' ? sessions.list : [] } });
    if (kind === 'repo') listed++;
  });
  await page.route(/\/api\/sessions\/s\d\/messages/, (route) => route.fulfill({ json: { data: [] } }));
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket('**/ws', (ws) => {
    sockets.push(ws);
  });
  return {
    sessions,
    /** The page's `index`th socket, counting each load: 0 for the first page, 1 after a reload. */
    socket: async (index = 0) => {
      // The events name Sessions the page has read by then.
      await expect.poll(() => sockets.length > index && listed > index).toBe(true);
      return sockets[index] as WebSocketRoute;
    },
  };
}

const send = (socket: WebSocketRoute, event: string, data: unknown) =>
  socket.send(JSON.stringify({ event, at: new Date().toISOString(), data }));

const finished = (sessionId: string, messageId: string, outcome: string, startedBy = 'operator') => ({
  session_id: sessionId,
  message_id: messageId,
  status: outcome === 'done' || outcome === 'stopped' || outcome === 'paused' ? 'done' : 'failed',
  state: outcome === 'done' || outcome === 'stopped' || outcome === 'paused' ? 'idle' : 'failed',
  error_code: null,
  started_by: startedBy,
  outcome,
});

const shown = (page: Page) =>
  page.evaluate(() => (window as unknown as Recorded).__shown.map(([title, options]) => [title, options.body]));
const played = (page: Page) => page.evaluate(() => (window as unknown as Recorded).__played);
const badge = (page: Page) => page.locator('link[data-notification-badge="badge"]');

test('with the page behind, each Session event shows one system notification, and a click opens the Session', async ({
  page,
}) => {
  const { socket } = await prepare(page, {
    focused: false,
    storage: { 'ops-console:notify.mode': '"notifications"' },
  });
  await page.goto(`${daemon.url}/settings?tab=notifications#token=${daemon.token}`);
  const ws = await socket();
  await expect(dropdown(page, 'Session notifications')).toHaveText('Notifications only');

  send(ws, 'approval.requested', { approval_id: 'a1', session_id: 's1', kind: 'command', summary: 'rm -rf build' });
  // The same request again, as a reconnect could send it, stays quiet.
  send(ws, 'approval.requested', { approval_id: 'a1', session_id: 's1', kind: 'command', summary: 'rm -rf build' });
  send(ws, 'question.asked', { session_id: 's2', request_id: 'q1' });
  send(ws, 'session.finished', finished('s1', 'm1', 'rate_limited'));
  send(ws, 'session.finished', finished('s2', 'm2', 'failed'));
  send(ws, 'session.finished', finished('s1', 'm3', 'done'));
  // A stopped run, a job's run and anything of an archived Session stay quiet.
  send(ws, 'session.finished', finished('s2', 'm4', 'stopped'));
  send(ws, 'session.finished', finished('s2', 'm5', 'done', 'console'));
  send(ws, 'approval.requested', { approval_id: 'a2', session_id: 's4', kind: 'command', summary: 'ls' });
  await expect
    .poll(() => shown(page))
    .toEqual([
      ['Approval needed', 'Fix the cart'],
      ['Input needed', 'Tidy the logs'],
      ['Usage limit reached', 'Fix the cart'],
      ['Session failed', 'Tidy the logs'],
      ['Session completed', 'Fix the cart'],
    ]);
  const options = await page.evaluate(() => (window as unknown as Recorded).__shown[0]?.[1]);
  // Windows adds a sequence: it closes a toast that reuses a tag as soon as it shows.
  expect(options).toMatchObject({ silent: true, tag: expect.stringMatching(/^[0-9a-f]{16}(-\d+)?$/) });

  // Two Sessions have unread notifications: the tab's icon carries the count.
  await expect(badge(page)).toHaveCount(1);
  await expect(page.locator('link[data-notification-badge="own"]')).toHaveAttribute('rel', 'x-unbadged-icon');

  const clicked = await page.evaluate(() => {
    const stubbed = window as unknown as Recorded;
    stubbed.__made[4]?.onclick?.(new Event('click'));
    return stubbed.__focused;
  });
  expect(clicked).toBe(1);
  await expect(page).toHaveURL(/\/sessions\?session=s1$/);

  // Focus on the window reads them all: the badge goes.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(badge(page)).toHaveCount(0);
  await expect(page.locator('link[rel="icon"]')).toHaveCount(1);
});

test('with the page in front, another Session shows an in-app toast; the open one and a switched-off toast stay quiet', async ({
  page,
}) => {
  const { socket } = await prepare(page, {
    focused: true,
    storage: { 'ops-console:notify.mode': '"notifications"', 'ops-console:notify.in-app': 'true' },
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  const ws = await socket();
  const toasts = page.getByRole('region', { name: 'Notification toasts' }).getByRole('listitem');
  // The Sessions list first: a toast for a Session the page has not read yet names it only "Session".
  await expect(page.getByRole('main')).toContainText('Tidy the logs');

  send(ws, 'session.finished', finished('s1', 'm1', 'done'));
  send(ws, 'session.finished', finished('s2', 'm2', 'done'));
  send(ws, 'approval.requested', { approval_id: 'a1', session_id: 's2', kind: 'command', summary: 'ls' });
  await expect(toasts).toHaveCount(2);
  await expect(toasts.nth(0)).toContainText('Session completed');
  await expect(toasts.nth(0)).toContainText('Tidy the logs');
  await expect(toasts.nth(1)).toContainText('Approval needed');
  // A page in front makes no system notification.
  expect(await shown(page)).toEqual([]);

  // Opening the Session closes its toasts.
  await toasts.nth(1).getByRole('button', { name: 'Open Session' }).click();
  await expect(page).toHaveURL(/session=s2/);
  await expect(toasts).toHaveCount(0);

  await page.evaluate(() => localStorage.setItem('ops-console:notify.in-app', 'false'));
  await page.reload();
  const again = await socket(1);
  send(again, 'session.finished', finished('s1', 'm9', 'done'));
  await page.waitForTimeout(300);
  await expect(page.getByRole('region', { name: 'Notification toasts' }).getByRole('listitem')).toHaveCount(0);
});

test('a toast leaves after five seconds unless the pointer rests on it', async ({ page }) => {
  await page.clock.install();
  const { socket } = await prepare(page, {
    focused: true,
    storage: { 'ops-console:notify.in-app': 'true' },
  });
  await page.goto(`${daemon.url}/settings?tab=notifications#token=${daemon.token}`);
  const ws = await socket();
  send(ws, 'question.asked', { session_id: 's2', request_id: 'q1' });
  const toast = page.getByRole('region', { name: 'Notification toasts' }).getByRole('listitem');
  await expect(toast).toContainText('Input needed');
  await toast.hover();
  await page.clock.runFor(8_000);
  await expect(toast).toHaveCount(1);
  await page.mouse.move(5, 5);
  await page.clock.runFor(5_100);
  await expect(toast).toHaveCount(0);
});

test('sound plays per event: a chime when a turn completes, a repeated note when a Session needs you', async ({
  page,
}) => {
  const { socket } = await prepare(page, { focused: true, storage: { 'ops-console:notify.mode': '"sound"' } });
  await page.goto(`${daemon.url}/settings?tab=notifications#token=${daemon.token}`);
  const ws = await socket();
  // Audio starts only after the operator touched the page.
  await page.mouse.click(5, 5);

  send(ws, 'session.finished', finished('s1', 'm1', 'done', 'console'));
  send(ws, 'session.finished', finished('s1', 'm2', 'done'));
  await expect.poll(() => played(page)).toEqual([784, 1046.5]);
  send(ws, 'approval.requested', { approval_id: 'a1', session_id: 's2', kind: 'command', summary: 'ls' });
  await expect.poll(() => played(page)).toEqual([784, 1046.5, 987.8, 987.8]);
  // A burst of the same sound plays once.
  send(ws, 'question.asked', { session_id: 's1', request_id: 'q1' });
  await page.waitForTimeout(100);
  expect(await played(page)).toHaveLength(4);

  await pick(dropdown(page, 'Session notifications'), 'Off');
  send(ws, 'session.finished', finished('s2', 'm3', 'done'));
  await page.waitForTimeout(700);
  expect(await played(page)).toHaveLength(4);
  await expect(page.getByRole('slider', { name: 'Volume' })).toBeDisabled();
  // Play still sounds with the mode off.
  await page.getByRole('button', { name: 'Play' }).click();
  await expect.poll(async () => (await played(page)).slice(4)).toEqual([784, 1046.5]);
});

test('screen readers hear other Sessions in the background, and the open Session by the chosen level', async ({
  page,
}) => {
  const { socket } = await prepare(page, { focused: true, storage: {} });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  const ws = await socket();
  // Events go to what has drawn: wait for the Session and the list.
  await expect(page.getByRole('main')).toContainText('Tidy the logs');
  const background = page.getByTestId('background-announcer');
  const status = page.getByTestId('session-status-announcer');
  const detail = page.getByTestId('session-detail-announcer');

  send(ws, 'approval.requested', { approval_id: 'a1', session_id: 's2', kind: 'command', summary: 'ls' });
  await expect(background).toHaveText('Needs approval: Tidy the logs');
  send(ws, 'session.finished', finished('s2', 'm1', 'failed'));
  await expect(background).toHaveText('Failed: Tidy the logs');
  send(ws, 'session.finished', finished('s2', 'm2', 'stopped'));
  await expect(background).toHaveText('Stopped: Tidy the logs');
  // The open Session says nothing in the background.
  send(ws, 'session.finished', finished('s1', 'm4', 'done'));
  await page.waitForTimeout(200);
  await expect(background).toHaveText('Stopped: Tidy the logs');

  // The open Session: its turn starting, needing you, and ending.
  const updated = (state: string) => ({
    session_id: 's1',
    title: 'Fix the cart',
    state,
    account_id: null,
    branch: 'main',
  });
  send(ws, 'session.updated', updated('working'));
  await expect(status).toHaveText('Working');
  send(ws, 'question.asked', { session_id: 's1', request_id: 'q9' });
  await expect(status).toHaveText('Needs your input');
  send(ws, 'session.updated', updated('working'));
  send(ws, 'session.output', {
    session_id: 's1',
    message_id: 'm5',
    part_index: 0,
    part: { kind: 'text', text: '**Found** it.' },
  });
  send(ws, 'session.output', {
    session_id: 's1',
    message_id: 'm5',
    part_index: 1,
    part: { kind: 'step', text: 'Read cart.ts' },
  });
  send(ws, 'session.updated', updated('idle'));
  send(ws, 'session.finished', finished('s1', 'm5', 'done'));
  await expect(status).toHaveText('Done');
  // Status only reads no messages.
  await expect(detail).toHaveText('');

  await page.goto(`${daemon.url}/settings?tab=notifications`);
  await pick(dropdown(page, 'Screen reader announcements'), 'Everything');
  await page.goto(`${daemon.url}/sessions?session=s1`);
  const next = await socket(2);
  await expect(page.getByRole('main')).toContainText('Tidy the logs');
  send(next, 'session.updated', updated('idle'));
  send(next, 'session.updated', updated('working'));
  await expect(status).toHaveText('Working');
  send(next, 'session.output', {
    session_id: 's1',
    message_id: 'm6',
    part_index: 0,
    part: { kind: 'text', text: 'Looking at the cart.' },
  });
  send(next, 'session.output', {
    session_id: 's1',
    message_id: 'm6',
    part_index: 1,
    part: { kind: 'step', text: 'Read cart.ts' },
  });
  await expect(detail).toHaveText('Agent: Looking at the cart.');
  // The step waits until the message has been read.
  await expect(detail).toHaveText('Read cart.ts', { timeout: 5_000 });
});

test('the window title names the open Session and its Repo, and leads with its status when asked', async ({ page }) => {
  const { sessions } = await prepare(page, { focused: true, storage: {} });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  await expect(page).toHaveTitle('checkout-api / Fix the cart - Ops Console');
  await page.goto(`${daemon.url}/settings?tab=notifications`);
  await expect(page).toHaveTitle('Ops Console');

  await page.getByRole('switch', { name: 'Screen reader window title' }).click();
  sessions.list = [{ ...OPEN, state: 'waiting_approval' }, OTHER];
  await page.goto(`${daemon.url}/sessions?session=s1`);
  await expect(page).toHaveTitle('Needs approval: Fix the cart - checkout-api - Ops Console');
});

test('a browser that used the console keeps its chime and alerts in the mode; a new one starts Off', async ({
  browser,
}) => {
  const mode = async (storage: Record<string, string>) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.addInitScript((entries) => {
      if (sessionStorage.getItem('prepared')) return;
      sessionStorage.setItem('prepared', '1');
      for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
    }, storage);
    await page.goto(`${daemon.url}/settings?tab=notifications#token=${daemon.token}`);
    const value = await dropdown(page, 'Session notifications').textContent();
    await context.close();
    return value;
  };
  // The chime was on unless turned off.
  expect(await mode({ 'ops-console:workspace.list.folded': '[]' })).toBe('Sound only');
  expect(await mode({ 'ops-console:notify.sound': 'false', 'ops-console:agent-runs.alert-ends': 'true' })).toBe(
    'Notifications only',
  );
  expect(await mode({ 'ops-console:agent-runs.alert-needs-you': 'true' })).toBe('Notifications with sound');
  expect(await mode({ 'ops-console:notify.sound': 'false' })).toBe('Off');
  expect(await mode({})).toBe('Off');
});

test('Only when a Session needs you skips finished turns; Approvals and failures still notify', async ({ page }) => {
  const { socket } = await prepare(page, {
    focused: false,
    storage: { 'ops-console:notify.mode': '"notifications"' },
  });
  await page.goto(`${daemon.url}/settings?tab=notifications#token=${daemon.token}`);
  const ws = await socket();
  const only = page.getByRole('switch', { name: 'Only when a Session needs you' });
  await expect(only).toHaveAttribute('aria-checked', 'false');
  await only.click();
  await expect(only).toHaveAttribute('aria-checked', 'true');

  send(ws, 'session.finished', finished('s1', 'm1', 'done'));
  send(ws, 'approval.requested', { approval_id: 'a1', session_id: 's1', kind: 'command', summary: 'ls' });
  send(ws, 'session.finished', finished('s2', 'm2', 'failed'));
  await expect
    .poll(() => shown(page))
    .toEqual([
      ['Approval needed', 'Fix the cart'],
      ['Session failed', 'Tidy the logs'],
    ]);
});

const DEVICE = {
  id: 'd1',
  name: 'Pixel',
  scopes: ['sessions'],
  route: 'lan',
  state: 'pending',
  created_at: NOW,
  last_seen_at: NOW,
  last_address: null,
  verification_code: '482913',
  approval_expires_at: new Date(Date.now() + 600_000).toISOString(),
  approved_at: null,
  current: false,
};
const requested = { id: 'd1', state: 'pending', change: 'requested', name: 'Pixel' };

test('Device join requests: off, a request raises no system notification; the card still shows', async ({ page }) => {
  const { socket } = await prepare(page, {
    focused: false,
    storage: { 'ops-console:notify.mode': '"notifications"' },
  });
  await page.route('**/api/paired-devices', (route) => route.fulfill({ json: { data: [DEVICE] } }));
  await page.goto(`${daemon.url}/settings?tab=notifications#token=${daemon.token}`);
  const ws = await socket();
  const toggle = page.getByRole('switch', { name: 'Device join requests' });
  await expect(toggle).toHaveAttribute('aria-checked', 'true');

  send(ws, 'paired_device.changed', requested);
  await expect.poll(() => shown(page)).toEqual([['Pixel wants to connect', 'Approve it if it shows the same code.']]);

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  send(ws, 'paired_device.changed', requested);
  await page.waitForTimeout(300);
  expect(await shown(page)).toHaveLength(1);
  await expect(page.getByRole('alertdialog', { name: 'Pixel wants to connect' })).toBeVisible();
});

test('Not now closes the card and mutes join request notifications for a day; Unmute ends it', async ({ page }) => {
  const { socket } = await prepare(page, {
    focused: false,
    storage: { 'ops-console:notify.mode': '"notifications"' },
  });
  await page.route('**/api/paired-devices', (route) => route.fulfill({ json: { data: [DEVICE] } }));
  await page.goto(`${daemon.url}/settings?tab=notifications#token=${daemon.token}`);
  const ws = await socket();
  const card = page.getByRole('alertdialog', { name: 'Pixel wants to connect' });
  await card.getByRole('button', { name: 'Not now' }).click();
  await expect(card).toHaveCount(0);
  const until = await page.evaluate(() => localStorage.getItem('ops-console:notify.device-requests-muted-until'));
  const left = Date.parse(JSON.parse(until ?? 'null')) - Date.now();
  expect(left).toBeGreaterThan(23 * 3600_000);
  expect(left).toBeLessThanOrEqual(24 * 3600_000);

  send(ws, 'paired_device.changed', requested);
  await page.waitForTimeout(300);
  expect(await shown(page)).toEqual([]);

  await expect(page.getByText(/Muted until/)).toBeVisible();
  await page.getByRole('button', { name: 'Unmute' }).click();
  await expect(page.getByText(/Muted until/)).toHaveCount(0);
  send(ws, 'paired_device.changed', requested);
  await expect.poll(() => shown(page)).toHaveLength(1);
});
