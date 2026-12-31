import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { writeOpenPage } from '../../cli/src/open-page';
import { fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const SIGN_IN = 'Run ops-console open to sign in.';
const DAEMON_DOWN = 'The console daemon is not running. Run ops-console start.';

test('the URL from ops-console open signs in, hides the token and shows the shell', async ({ page }) => {
  await page.goto(`${daemon.url}/#token=${daemon.token}`);

  const nav = page.getByRole('navigation');
  await expect(nav.getByRole('link', { name: 'Monitor' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Sessions' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Pull requests' })).toBeVisible();
  expect(page.url()).not.toContain(daemon.token);
  expect(page.url()).not.toContain('#');
  expect(await page.evaluate(() => localStorage.getItem('ops-console.token'))).toBe(daemon.token);

  await page.reload();
  await expect(nav.getByRole('link', { name: 'Monitor' })).toBeVisible();

  // Closing the tab and opening the console again stays signed in.
  const again = await page.context().newPage();
  await page.close();
  await again.goto(daemon.url);
  await expect(again.getByRole('navigation').getByRole('link', { name: 'Monitor' })).toBeVisible();
});

test('the page ops-console open writes signs in, at the page it names', async ({ page }) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'ops-console-open-'));
  const running = {
    pid: 1,
    port: Number(new URL(daemon.url).port),
    version: '',
    started_at: '',
    token: daemon.token,
  };
  await page.goto(pathToFileURL(await writeOpenPage(dataDir, running, '/repos?from=open')).href);

  await expect(page.getByRole('heading', { name: 'Repos', exact: true })).toBeVisible();
  expect(page.url()).toBe(`http://127.0.0.1:${running.port}/repos?from=open`);
  expect(await page.evaluate(() => localStorage.getItem('ops-console.token'))).toBe(daemon.token);
  // The page itself is no step to go back to.
  expect(await page.evaluate(() => history.length)).toBeLessThanOrEqual(2);
  await rm(dataDir, { recursive: true });
});

test('the sidebar holds every page, and Setup and Connections are no page of it', async ({ page }) => {
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  const nav = page.getByRole('navigation');
  await expect(nav.getByRole('link')).toHaveText([
    'Sessions',
    'Pull requests',
    'Monitor',
    'Repos',
    'Integrations',
    'Servers',
    'Skills',
  ]);
  // Settings sits at the foot, apart from the pages.
  await expect(page.getByRole('link', { name: /^Settings/ })).toBeVisible();

  await nav.getByRole('link', { name: 'Repos' }).click();
  // Exact: the page also has an "Imported repos" heading, and a name matches as a substring.
  await expect(page.getByRole('heading', { name: 'Repos', exact: true })).toBeVisible();
  expect(page.url()).toContain('/repos');

  await nav.getByRole('link', { name: 'Integrations' }).click();
  await expect(page.getByRole('heading', { name: 'Integrations', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Setup agent/ })).toHaveCount(0);
  // No Connections page: the agent saves them in a Session, and the old address opens Sessions.
  await page.goto(`${daemon.url}/connections`);
  await expect(page).toHaveURL(/\/sessions$/);
  // The old Setup address opens Welcome.
  await page.goto(`${daemon.url}/setup`);
  await expect(page).toHaveURL(/\/welcome$/);

  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await nav.getByRole('link', { name: 'Monitor' }).hover();
  await expect(page.getByRole('tooltip')).toHaveText('Monitor');
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
});

test('Full Disk Access reads off with its steps, opens System Settings, and reads on when the window comes back', async ({
  page,
}) => {
  let granted = false;
  let opened = 0;
  await page.route('**/api/terminals/disk-access', (route) =>
    route.fulfill({ json: { data: { granted, app_path: '/Applications/Ops Console.app' } } }),
  );
  await page.route('**/api/terminals/disk-access/settings', (route) => {
    opened += 1;
    return route.fulfill({ status: 204 });
  });
  await page.goto(`${daemon.url}/settings?tab=general#token=${daemon.token}`);
  const disk = page.getByRole('main').getByRole('listitem', { name: 'Full Disk Access' });
  await expect(disk).toContainText('off');
  await expect(disk).toContainText('Drag Ops Console from the Finder window');
  await expect(disk).toContainText('ops-console stop');
  await disk.getByRole('button', { name: 'Open System Settings' }).click();
  await expect.poll(() => opened).toBe(1);

  granted = true;
  await disk.getByRole('button', { name: 'Check again' }).click();
  await expect(disk).toContainText('on');
  await expect(disk.getByRole('button')).toHaveCount(0);
});

test('pnpm dev runs as Ops Console (dev), and asks for Full Disk Access under that name', async ({ page }) => {
  await page.route('**/api/terminals/disk-access', (route) =>
    route.fulfill({ json: { data: { granted: false, app_path: '/repo/backend/.data/Ops Console (dev).app' } } }),
  );
  await page.goto(`${daemon.url}/settings?tab=general#token=${daemon.token}`);
  const disk = page.getByRole('main').getByRole('listitem', { name: 'Full Disk Access' });
  await expect(disk).toContainText('Drag Ops Console (dev) from the Finder window');
  await expect(disk).toContainText('stop pnpm dev and run it again');
  await expect(disk.getByRole('button', { name: 'Open System Settings' })).toBeVisible();
});

test('a daemon that is no app reads off · dev build, with nothing to open', async ({ page }) => {
  await page.route('**/api/terminals/disk-access', (route) =>
    route.fulfill({ json: { data: { granted: false, app_path: null } } }),
  );
  await page.goto(`${daemon.url}/settings?tab=general#token=${daemon.token}`);
  const disk = page.getByRole('main').getByRole('listitem', { name: 'Full Disk Access' });
  await expect(disk).toContainText('off · dev build');
  await expect(disk.getByRole('button', { name: 'Open System Settings' })).toHaveCount(0);
});

test('Start at login shows in the On this machine section, after Notifications', async ({ page }) => {
  await page.route('**/api/terminals/start-at-login', (route) =>
    route.fulfill({ json: { data: { on: true, dev_build: false, os: 'darwin' } } }),
  );
  await page.goto(`${daemon.url}/settings?tab=general#token=${daemon.token}`);
  const main = page.getByRole('main');
  const login = main.getByRole('listitem', { name: 'Start at login' });
  await expect(login).toContainText('on');
  await expect(login.getByRole('button', { name: 'Open Login Items' })).toBeVisible();
  const headings = await main.getByRole('heading', { level: 2 }).allTextContents();
  expect(headings.at(-1)).toBe('On this machine');
});

/** Answers `/api/machine/admin` from `state`, as the daemon would; a PUT runs `answer` and records its body. */
async function mockAdmin(
  page: Page,
  state: { current: Record<string, unknown> },
  answer: (body: { on: boolean; password?: string }) => { status: number; json: unknown } | null = () => null,
) {
  const sent: unknown[] = [];
  await page.route('**/api/machine/admin', async (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as { on: boolean; password?: string };
      sent.push(body);
      const refused = answer(body);
      if (refused) return route.fulfill(refused);
    }
    await route.fulfill({ json: { data: state.current } });
  });
  return sent;
}

const admin = (state: string, extra: Record<string, unknown> = {}) => ({
  on: state === 'on',
  state,
  os: 'linux',
  mechanism: 'sudo',
  problem: state === 'not_working' ? 'password no longer accepted' : null,
  ...extra,
});

test('a banner on every page asks for the sudo password while Administrator access waits for it, and Save fixes it', async ({
  page,
}) => {
  const state = { current: admin('waiting_for_password') };
  const sent = await mockAdmin(page, state, (body) => {
    if (body.password !== 'right') {
      return { status: 409, json: { error: { code: 'invalid_state', message: 'sudo did not accept that password' } } };
    }
    state.current = admin('on');
    return null;
  });
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  const banner = page.getByRole('region', { name: 'Administrator access' });
  await expect(banner).toContainText('Administrator access is on but needs your sudo password');
  await page.getByRole('navigation').getByRole('link', { name: 'Integrations' }).click();
  await expect(banner).toBeVisible();

  await banner.getByLabel('Your sudo password').fill('wrong');
  await banner.getByRole('button', { name: 'Save' }).click();
  await expect(banner.getByRole('alert')).toHaveText('sudo did not accept that password');
  await banner.getByLabel('Your sudo password').fill('right');
  await banner.getByRole('button', { name: 'Save' }).click();
  await expect(banner).toHaveCount(0);
  expect(sent).toEqual([
    { on: true, password: 'wrong' },
    { on: true, password: 'right' },
  ]);

  // The Accounts & Privacy row reads the same state.
  await page.goto(`${daemon.url}/settings?tab=general#token=${daemon.token}`);
  await expect(page.getByRole('main').getByRole('listitem', { name: 'Administrator access' })).toContainText('● on');
});

test('the banner closes until the page loads again, reads not_working, and Turn off turns it off', async ({ page }) => {
  const state = { current: admin('not_working') };
  const sent = await mockAdmin(page, state, (body) => {
    state.current = admin(body.on ? 'on' : 'off');
    return null;
  });
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  const banner = page.getByRole('region', { name: 'Administrator access' });
  await expect(banner).toContainText('sudo no longer accepts the password the console keeps.');
  await banner.getByRole('button', { name: 'Close' }).click();
  await expect(banner).toHaveCount(0);
  await page.reload();
  await expect(banner).toBeVisible();

  await banner.getByRole('button', { name: 'Turn off' }).click();
  await expect(banner).toHaveCount(0);
  expect(sent).toEqual([{ on: false }]);
  await page.goto(`${daemon.url}/settings?tab=general#token=${daemon.token}`);
  const row = page.getByRole('main').getByRole('listitem', { name: 'Administrator access' });
  await expect(row).toContainText('○ off');
  await row.getByRole('button', { name: 'Turn on' }).click();
  await expect(row).toContainText('● on');
  expect(sent).toEqual([{ on: false }, { on: true }]);
});

test('on Windows the banner asks for approval, and Approve (UAC) asks the daemon to raise it', async ({ page }) => {
  const state = { current: admin('waiting_for_approval', { os: 'win32', mechanism: 'elevated_task' }) };
  const sent = await mockAdmin(page, state);
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  const banner = page.getByRole('region', { name: 'Administrator access' });
  await expect(banner).toContainText('Administrator access is on but needs your approval');
  await expect(banner.getByLabel('Your sudo password')).toHaveCount(0);
  await banner.getByRole('button', { name: 'Approve (UAC)' }).click();
  await expect.poll(() => sent).toEqual([{ on: true }]);
});

test('no banner while Administrator access works or is off', async ({ page }) => {
  const state = { current: admin('on') };
  await mockAdmin(page, state);
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await expect(page.getByRole('navigation')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Administrator access' })).toHaveCount(0);
});

test('off macOS, On this machine has no Full Disk Access, and Start at login turns on and off in place', async ({
  page,
}) => {
  await page.route('**/api/terminals/disk-access', (route) =>
    route.fulfill({ json: { data: { granted: null, app_path: null } } }),
  );
  const asked: unknown[] = [];
  let on = false;
  await page.route('**/api/terminals/start-at-login', async (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as { on: boolean };
      asked.push(body);
      on = body.on;
    }
    await route.fulfill({ json: { data: { on, dev_build: false, os: 'linux' } } });
  });
  await page.goto(`${daemon.url}/settings?tab=general#token=${daemon.token}`);
  const main = page.getByRole('main');
  const login = main.getByRole('listitem', { name: 'Start at login' });
  await expect(login).toContainText('systemd starts it when you log in.');
  await expect(login.getByRole('button', { name: 'Open Login Items' })).toHaveCount(0);
  await expect(main.getByRole('listitem', { name: 'Full Disk Access' })).toHaveCount(0);
  await expect(main.getByRole('listitem', { name: 'Keychain' })).not.toContainText('macOS');

  await login.getByRole('button', { name: 'Turn on' }).click();
  await expect(login).toContainText('● on');
  await login.getByRole('button', { name: 'Turn off' }).click();
  await expect(login).toContainText('✕ off');
  expect(asked).toEqual([{ on: true }, { on: false }]);
});

test('General leaves the same gap above On this machine as between its other sections (Behavior 1)', async ({
  page,
}) => {
  await page.goto(`${daemon.url}/settings?tab=general#token=${daemon.token}`);
  await expect(page.locator('#on-this-machine')).toBeVisible();
  // Background work sits above it now that Notifications has a tab of its own.
  const above = await page.locator('#background').boundingBox();
  const below = await page.locator('#on-this-machine').boundingBox();
  expect(above && below).toBeTruthy();
  if (!above || !below) return;
  expect(below.y - (above.y + above.height)).toBeGreaterThanOrEqual(24);
});

test('two neighbouring sidebar items never touch, so the selected one’s shadow and a hovered one stay apart (Behavior 2)', async ({
  page,
}) => {
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  const nav = page.getByRole('navigation', { name: 'Ops Console' });
  const links = nav.getByRole('link');
  const count = await links.count();
  for (let at = 1; at < count; at += 1) {
    const [a, b] = [await links.nth(at - 1).boundingBox(), await links.nth(at).boundingBox()];
    if (!a || !b || b.y < a.y) continue;
    // Items of one group sit closer than the gap between groups; none sits closer than 6 px.
    expect(b.y - (a.y + a.height), `item ${at}`).toBeGreaterThanOrEqual(6);
  }
});

test('a visit to /setup opens Welcome, /permissions the Sessions page, and no screen names the Setup agent', async ({
  page,
}) => {
  await page.goto(`${daemon.url}/setup#token=${daemon.token}`);
  await expect(page.getByRole('heading', { name: 'Welcome to Ops Console' })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/welcome');
  await page.goto(`${daemon.url}/permissions#token=${daemon.token}`);
  await expect(page.getByRole('heading', { name: 'Sessions', level: 1 })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/sessions');
  await expect(page.getByRole('navigation').getByRole('link', { name: /Setup|Permissions/ })).toHaveCount(0);
});

test('Integrations lists Connectors in their groups and MCP servers, and opens one beside the list', async ({
  page,
}) => {
  const server = (name: string, usedBy: string | null) => ({
    name,
    scope: 'user',
    repo_id: null,
    transport: 'http',
    target: 'https://mcp.example.com/mcp',
    config_file: '~/.claude.json',
    auth: 'oauth',
    status: 'ok',
    status_detail: null,
    tools: ['search'],
    tool_count: 1,
    env_keys: [],
    has_headers: false,
    enabled: true,
    registered: true,
    used_by: usedBy,
  });
  await page.route('**/api/mcp-servers', (route) =>
    route.fulfill({
      json: {
        data: [server('atlassian', 'jira'), server('sentry-tools', null)],
        meta: { next_cursor: null, connection_server_count: 0 },
      },
    }),
  );
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Integrations' }).click();
  const drawer = page.getByRole('main');

  const list = drawer;
  await expect(list.getByRole('list', { name: 'Chat' }).getByRole('listitem', { name: 'Slack' })).toBeVisible();
  await expect(
    list.getByRole('list', { name: 'Code & tickets' }).getByRole('listitem', { name: 'GitHub' }),
  ).toBeVisible();
  await expect(
    list.getByRole('list', { name: 'Code & tickets' }).getByRole('listitem', { name: 'Jira' }),
  ).toBeVisible();
  await expect(list.getByRole('list', { name: 'Run & ship' }).getByRole('listitem', { name: 'Shopify' })).toContainText(
    'not connected',
  );
  await expect(
    list.getByRole('list', { name: 'Other MCP servers' }).getByRole('listitem', { name: 'sentry-tools' }),
  ).toBeVisible();
  // Jira's card stands for its server.
  await expect(list.getByRole('listitem', { name: 'atlassian' })).toHaveCount(0);

  await list.getByRole('listitem', { name: 'sentry-tools' }).getByRole('button').first().click();
  await expect(drawer.getByText('Tools', { exact: true })).toBeVisible();
  await drawer.getByRole('button', { name: 'Close', exact: true }).click();
  await list.getByRole('listitem', { name: 'Shopify' }).getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(drawer.getByText('Connect Shopify to Ops Console')).toBeVisible();
  await expect(drawer.getByText('Reached through Shopify Dev MCP.')).toBeVisible();
});

test('Connect asks for nothing, shows GitHub its one-time code and sign-in page, and Cancel stops it', async ({
  page,
}) => {
  const github = {
    id: 'github',
    name: 'GitHub',
    via: 'gh CLI + GitHub MCP',
    status: 'off',
    status_detail: null,
    account_label: null,
    login: null,
    config: { org: null },
    last_checked_at: null,
    sign_in: null as { code: string | null; url: string | null } | null,
    pick: null,
  };
  await page.route('**/api/connectors', (route) =>
    route.fulfill({ json: { data: [github], meta: { next_cursor: null } } }),
  );
  await page.route('**/api/connectors/github/connect', (route) => {
    github.sign_in = { code: 'WXYZ-1234', url: 'https://github.com/login/device' };
    return route.fulfill({ status: 202 });
  });
  await page.route('**/api/connectors/github/sign-in', (route) => {
    github.sign_in = null;
    return route.fulfill({ json: { data: github } });
  });
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Integrations' }).click();
  const drawer = page.getByRole('main');
  await drawer.getByRole('listitem', { name: 'GitHub' }).getByRole('button', { name: 'Connect', exact: true }).click();

  const step = drawer.getByRole('region', { name: 'Sign in' });
  await expect(step).toContainText("Opens GitHub's sign-in page in your browser. Nothing to fill in here.");
  await expect(drawer.getByRole('textbox')).toHaveCount(0);
  await step.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(step).toContainText('WXYZ-1234');
  await expect(step.getByRole('link', { name: 'Open GitHub ↗' })).toHaveAttribute(
    'href',
    'https://github.com/login/device',
  );
  await expect(step.getByRole('button', { name: 'Waiting…' })).toBeDisabled();

  await step.getByRole('button', { name: 'Cancel' }).click();
  await expect(step.getByRole('button', { name: 'Connect', exact: true })).toBeEnabled();
  await expect(step).not.toContainText('WXYZ-1234');
  await expect(step.getByRole('button', { name: 'Cancel' })).toHaveCount(0);
});

test('slashdocs asks for its server, saves it, then connects through its CLI', async ({ page }) => {
  const slashdocs = {
    id: 'slashdocs',
    name: 'slashdocs',
    via: 'slashdocs CLI',
    status: 'off',
    status_detail: null,
    account_label: null as string | null,
    login: null as string | null,
    config: { server: '' },
    last_checked_at: null,
    sign_in: null,
    pick: null,
  };
  const calls: string[] = [];
  await page.route('**/api/connectors', (route) =>
    route.fulfill({ json: { data: [slashdocs], meta: { next_cursor: null } } }),
  );
  await page.route('**/api/connectors/slashdocs', (route) => {
    calls.push(`PATCH ${JSON.stringify(route.request().postDataJSON())}`);
    slashdocs.config = route.request().postDataJSON().config;
    return route.fulfill({ json: { data: slashdocs } });
  });
  await page.route('**/api/connectors/slashdocs/connect', (route) => {
    calls.push('connect');
    Object.assign(slashdocs, { status: 'ok', login: 'operator@example.com', account_label: 'slashdocs.example.com' });
    return route.fulfill({ status: 202 });
  });
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Integrations' }).click();
  const drawer = page.getByRole('main');
  await drawer
    .getByRole('listitem', { name: 'slashdocs' })
    .getByRole('button', { name: 'Connect', exact: true })
    .click();

  await drawer.getByRole('textbox', { name: 'slashdocs server' }).fill('slashdocs.example.com');
  const step = drawer.getByRole('region', { name: 'Sign in' });
  await step.getByRole('button', { name: 'Connect', exact: true }).click();

  await expect(step.getByText('Signed in as operator@example.com.')).toBeVisible();
  await expect(step.getByText('slashdocs.example.com', { exact: true })).toBeVisible();
  expect(calls).toEqual(['PATCH {"config":{"server":"slashdocs.example.com"}}', 'connect']);
});

test('a client route loads the shell on a fresh page', async ({ page }) => {
  await page.goto(`${daemon.url}/pull-requests#token=${daemon.token}`);
  await expect(page.getByRole('link', { name: 'Pull requests' })).toHaveClass(/font-extrabold/);
});

/**
 * How far the tab's icon is from the sidebar logo: the largest gap of any colour channel, tile and glyph both. The page
 * reads the icon the link points at, and a canvas turns the logo's oklch and the icon's hex into the same sRGB.
 */
const iconFromLogo = (page: Page) =>
  page.evaluate(async () => {
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const tile = document.querySelector('[aria-label="Ops Console logo"] rect');
    const glyph = document.querySelector('[aria-label="Ops Console logo"] path');
    const href = document.querySelector('link[rel="icon"]')?.getAttribute('href');
    if (!canvas || !tile || !glyph || !href) return Number.POSITIVE_INFINITY;
    const rgb = (css: string | null | undefined) => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = css ?? 'transparent';
      canvas.fillRect(0, 0, 1, 1);
      return Array.from(canvas.getImageData(0, 0, 1, 1).data.slice(0, 3));
    };
    const icon = new DOMParser().parseFromString(await (await fetch(href)).text(), 'image/svg+xml');
    const pairs = [
      [rgb(getComputedStyle(tile).fill), rgb(icon.querySelector('rect')?.getAttribute('fill'))],
      [rgb(getComputedStyle(glyph).stroke), rgb(icon.querySelector('path')?.getAttribute('stroke'))],
    ];
    return Math.max(
      ...pairs.flatMap(([logo = [], tab = []]) => logo.map((value, at) => Math.abs(value - (tab[at] ?? 0)))),
    );
  });

test('the tab icon follows the console’s theme and looks like the sidebar logo in each', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await expect.poll(() => iconFromLogo(page)).toBeLessThanOrEqual(2);

  await page.getByRole('button', { name: 'Switch to light mode' }).click();
  await expect.poll(() => iconFromLogo(page)).toBeLessThanOrEqual(2);

  await page.reload();
  await expect.poll(() => iconFromLogo(page)).toBeLessThanOrEqual(2);
  await page.getByRole('button', { name: 'Switch to dark mode' }).click();
  await expect.poll(() => iconFromLogo(page)).toBeLessThanOrEqual(2);

  // A theme picked in Appearance sets its colours on the root element; the icon takes them up.
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--color-accent', '#6e56cf');
    document.documentElement.style.setProperty('--color-on-fill', '#ffffff');
  });
  await expect.poll(() => iconFromLogo(page)).toBeLessThanOrEqual(2);
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', /%236e56cf/);
});

test('without a token the shell asks to sign in', async ({ page }) => {
  await page.goto(daemon.url);
  await expect(page.getByRole('status')).toHaveText(SIGN_IN);
});

test('a token the daemon refuses asks to sign in', async ({ page }) => {
  await page.goto(`${daemon.url}/#token=not-the-token`);
  await expect(page.getByRole('status')).toHaveText(SIGN_IN);
});

test('a link with a token the daemon refuses leaves a signed-in console signed in, at its own page', async ({
  page,
}) => {
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  const monitor = page.getByRole('navigation').getByRole('link', { name: 'Monitor' });
  await expect(monitor).toBeVisible();

  // Any website can lead the browser to this address.
  await page.goto('about:blank');
  await page.goto(`${daemon.url}/#token=not-the-token&page=/settings`);
  await expect(monitor).toBeVisible();
  expect(page.url()).not.toMatch(/token|settings/);
  expect(await page.evaluate(() => localStorage.getItem('ops-console.token'))).toBe(daemon.token);
});

test('a daemon that does not answer says to start it', async ({ page }) => {
  await page.route('**/api/health', (route) => route.abort('connectionrefused'));
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await expect(page.getByRole('status')).toHaveText(DAEMON_DOWN);
});

test('picks stay through page switches, reloads and reopening the console', async ({ page, context }) => {
  await page.goto(`${daemon.url}/pull-requests?pr=r1%2F7#token=${daemon.token}`);
  const nav = page.getByRole('navigation');
  await expect(page).toHaveURL(/\/pull-requests\?pr=r1%2F7$/);

  await nav.getByRole('link', { name: 'Integrations' }).click();
  await page
    .getByRole('list', { name: 'Run & ship' })
    .getByRole('listitem', { name: 'Shopify' })
    .getByRole('button', { name: 'Connect', exact: true })
    .click();
  await expect(page).toHaveURL(/\/integrations\?open=connector%3Ashopify$/);

  // The sidebar brings each page back as it was left.
  await nav.getByRole('link', { name: 'Pull requests' }).click();
  await expect(page).toHaveURL(/\/pull-requests\?pr=r1%2F7$/);
  await nav.getByRole('link', { name: 'Integrations' }).click();
  await expect(page.getByText('Connect Shopify to Ops Console')).toBeVisible();

  await page.reload();
  await expect(page.getByText('Connect Shopify to Ops Console')).toBeVisible();

  // A new tab at `/` opens the last page, still signed in.
  const again = await context.newPage();
  await page.close();
  await again.goto(daemon.url);
  await expect(again).toHaveURL(/\/integrations\?open=connector%3Ashopify$/);
  await expect(again.getByText('Connect Shopify to Ops Console')).toBeVisible();
});

test('a stored choice that no longer reads falls back to the default', async ({ page }) => {
  await page.goto(`${daemon.url}/pull-requests#token=${daemon.token}`);
  const whose = page.getByRole('group', { name: 'Whose pull requests' });
  await whose.getByRole('button', { name: 'All', exact: true }).click();
  await page.reload();
  await expect(whose.getByRole('button', { name: 'All', exact: true })).toHaveAttribute('aria-pressed', 'true');

  await page.evaluate(() => localStorage.setItem('ops-console:workspace.pr-whose', '"nobody"'));
  await page.reload();
  await expect(whose.getByRole('button', { name: 'Mine', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

/** The sidebar button's tip: its name and its shortcut, mod+b (t3code's), as this OS writes it. */
const SIDEBAR_TIP = /^Collapse sidebar\s+(⌘B|Ctrl\+B)$/;

test('a control explains itself on hover and on keyboard focus, then keeps its title', async ({ page }) => {
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  const collapse = page.getByRole('button', { name: 'Collapse sidebar' });
  const tip = page.getByRole('tooltip');

  await collapse.hover();
  await expect(tip).toHaveText(SIDEBAR_TIP);
  await expect(collapse).toHaveAccessibleDescription(SIDEBAR_TIP);
  await page.mouse.move(600, 400);
  await expect(tip).toHaveCount(0);
  await expect(collapse).toHaveAttribute('title', SIDEBAR_TIP);

  await collapse.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(tip).toHaveText(SIDEBAR_TIP);
  await page.keyboard.press('Escape');
  await expect(tip).toHaveCount(0);
});

test('the Sessions page has no page bar: the Session header is the top bar and the transcript sits right under it', async ({
  page,
}) => {
  const now = '2026-10-31T10:00:00.000Z';
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route('**/api/repos', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'r1',
            name: 'apis',
            path: '/work/apis',
            host: 'github',
            remote_slug: 'example/apis',
            origin_slug: null,
            default_branch: 'main',
            created_at: now,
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
  const session = fakeSession({
    title: 'fresh start',
    created_at: now,
    last_active_at: now,
  });
  await page.route(/\/api\/sessions\?kind=repo/, (route) => route.fulfill({ json: { data: [session] } }));
  await page.route('**/api/sessions/s1/messages', (route) => route.fulfill({ json: { data: [] } }));
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const sessionHeader = page.locator('header').filter({ has: page.getByRole('heading', { name: 'fresh start' }) });
  await expect(sessionHeader).toBeVisible();
  const box = await sessionHeader.boundingBox();
  expect(box?.y).toBeLessThan(60);
  // The page title stays for assistive tech and the heading outline.
  await expect(page.getByRole('heading', { name: 'Sessions', level: 1 })).toHaveCount(1);
});

test('a page with an action gets one slim bar and keeps the action in it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${daemon.url}/skills?tab=yours#token=${daemon.token}`);

  const bar = page.locator('header').filter({ has: page.getByRole('heading', { name: 'Skills', level: 1 }) });
  const action = bar.getByRole('button', { name: 'New Skill' });
  await expect(action).toBeVisible();
  const box = await bar.boundingBox();
  expect(box?.height).toBeLessThan(48);
  const actionBox = await action.boundingBox();
  expect(actionBox?.height).toBeLessThanOrEqual(box?.height ?? 0);
});
