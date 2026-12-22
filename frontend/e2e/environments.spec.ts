import { readFileSync } from 'node:fs';
import type { GuestView, LinkedEnvironment } from '@ops-console/shared';
import { expect, type Page, type Route, test } from '@playwright/test';
import { fakeSession, type Wire } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const headers = { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' };
const NOW = '2026-12-22T09:00:00.000Z';

type FakeLink = Wire<LinkedEnvironment>;

const link = (change: Partial<FakeLink>): FakeLink => ({
  id: 'e-ssh',
  kind: 'ssh',
  label: 'devbox',
  target: { kind: 'ssh', host: 'devbox.example.com', user: 'ops', port: null, install: true },
  state: 'connected',
  error: null,
  remote_id: 'remote-1',
  remote_version: '0.0.1',
  machine_kind: 'server',
  platform: 'linux',
  capabilities: ['handoff'],
  outdated: true,
  scopes: ['read', 'sessions', 'connections', 'terminal', 'settings'],
  verification_code: null,
  password_prompt: null,
  addresses: [],
  created_at: NOW,
  last_connected_at: NOW,
  ...change,
});

/** One of each: a connected SSH host on an older version, a WSL distribution waiting on a password, a failed console. */
const LINKS: FakeLink[] = [
  link({}),
  link({
    id: 'e-wsl',
    kind: 'wsl',
    label: 'Ubuntu',
    target: { kind: 'wsl', distro: 'Ubuntu', install: true },
    state: 'needs_password',
    outdated: false,
    machine_kind: 'wsl',
    password_prompt: "ops@Ubuntu's password:",
    last_connected_at: null,
  }),
  link({
    id: 'e-console',
    kind: 'console',
    label: 'build box',
    target: { kind: 'console', url: 'https://build.example-tailnet.ts.net' },
    state: 'failed',
    error: 'The other console refused the Link token',
    outdated: false,
    scopes: ['read'],
  }),
];

type Call = { method: string; path: string; body: unknown };

/**
 * Answers this console's environment routes from `links`, and records each call that changes one. `GET /environment`
 * and the forwarding routes reach the daemon.
 */
async function fakeLinks(page: Page, links: FakeLink[], options?: unknown): Promise<Call[]> {
  const calls: Call[] = [];
  await page.route(/\/api\/environments(\/[^/]+(\/(reconnect|password|update))?|\/options)?$/, (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api/, '');
    if (request.method() === 'GET' && path === '/environments') return route.fulfill({ json: { data: links } });
    if (request.method() === 'GET' && path === '/environments/options') {
      return route.fulfill({
        json: {
          data: options ?? {
            ssh: { available: true, hosts: [] },
            wsl: { available: false, distros: [] },
          },
        },
      });
    }
    calls.push({ method: request.method(), path, body: request.postDataJSON() });
    const id = path.split('/')[2];
    const found = links.find((one) => one.id === id) ?? links[0];
    if (request.method() === 'DELETE') return route.fulfill({ status: 204, body: '' });
    return route.fulfill({ json: { data: found } });
  });
  return calls;
}

test.afterEach(async () => {
  // The rename spec names this console; the next spec sees the machine's own name again.
  await fetch(`${daemon.url}/api/environment`, { method: 'PATCH', headers, body: '{"label":null}' });
});

test('Settings › Environments: rename this console and give it back its own name; each link shows its state and actions', async ({
  page,
}) => {
  const calls = await fakeLinks(page, LINKS);
  await page.goto(`${daemon.url}/settings?tab=environments#token=${daemon.token}`);

  // This console: its own name, then a name of the operator's, then its own again.
  await expect(page.getByText("The machine's own name.")).toBeVisible();
  await page.getByRole('button', { name: 'Rename' }).first().click();
  await page.getByRole('textbox', { name: 'Environment label' }).fill('E2E laptop');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/^Named by you\. The machine calls itself /)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Environment: E2E laptop' })).toBeVisible();
  await page.getByRole('button', { name: /^Use / }).click();
  await expect(page.getByText("The machine's own name.")).toBeVisible();

  const list = page.getByRole('list', { name: 'Linked environments' });
  const ssh = list.getByRole('listitem', { name: 'devbox' });
  await expect(ssh).toContainText('Connected');
  await expect(ssh).toContainText('runs 0.0.1');
  await expect(ssh).toContainText('ssh ops@devbox.example.com');
  await ssh.getByRole('button', { name: 'Update' }).click();

  // SSH asks for a password: the row takes it once.
  const wsl = list.getByRole('listitem', { name: 'Ubuntu' });
  await expect(wsl).toContainText('Needs a password');
  await wsl.getByLabel("ops@Ubuntu's password:").fill('hunter2');
  await wsl.getByRole('button', { name: 'Send' }).click();

  const failed = list.getByRole('listitem', { name: 'build box' });
  await expect(failed.getByRole('alert')).toHaveText('The other console refused the Link token');
  await failed.getByRole('button', { name: 'Reconnect' }).click();
  await failed.getByRole('button', { name: 'Unlink' }).click();
  await page.getByRole('alertdialog', { name: 'Unlink build box?' }).getByRole('button', { name: 'Unlink' }).click();

  await expect
    .poll(() => calls)
    .toEqual([
      { method: 'POST', path: '/environments/e-ssh/update', body: null },
      { method: 'POST', path: '/environments/e-wsl/password', body: { password: 'hunter2' } },
      { method: 'POST', path: '/environments/e-console/reconnect', body: null },
      { method: 'DELETE', path: '/environments/e-console', body: null },
    ]);
});

test('Add environment: pick an SSH host from ~/.ssh/config, link it, and follow it as it connects', async ({
  page,
}) => {
  const created: unknown[] = [];
  // The list reads the new link back once it is made.
  const links: FakeLink[] = [];
  await fakeLinks(page, links, {
    ssh: { available: true, hosts: [{ alias: 'devbox', hostname: 'devbox.example.com', user: 'ops', port: 2222 }] },
    wsl: { available: false, distros: [] },
  });
  await page.route(/\/api\/environments$/, (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    created.push(route.request().postDataJSON());
    links.push(link({ state: 'connecting', outdated: false }));
    return route.fulfill({ json: { data: links[0] } });
  });
  // `?add=` opens the dialog, as the Desktop app's File menu does.
  await page.goto(`${daemon.url}/settings?tab=environments&add=ssh#token=${daemon.token}`);
  const dialog = page.getByRole('dialog', { name: 'Add environment' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('radio', { name: 'WSL distribution' })).toBeDisabled();

  await expect(dialog.getByRole('button', { name: 'Link SSH host' })).toBeDisabled();
  await dialog.getByRole('list', { name: 'SSH hosts' }).getByRole('button', { name: 'devbox' }).click();
  await expect(dialog.getByRole('textbox', { name: 'Host' })).toHaveValue('devbox');
  await dialog.getByRole('textbox', { name: 'Port (optional)' }).fill('99999');
  await expect(dialog.getByRole('button', { name: 'Link SSH host' })).toBeDisabled();
  await dialog.getByRole('textbox', { name: 'Port (optional)' }).fill('');
  await dialog.getByRole('button', { name: 'Link SSH host' }).click();

  await expect(dialog.getByText('Starting Ops Console there; a first install takes a minute…')).toBeVisible();
  await expect(dialog).toContainText('ssh ops@devbox.example.com');
  expect(created).toEqual([{ kind: 'ssh', host: 'devbox', user: null, port: null, install: true }]);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toBeHidden();
});

test('the switcher shows an SSH environment in this tab, its Sessions open in an editor here over Remote-SSH, and Back returns', async ({
  page,
}) => {
  await fakeLinks(page, LINKS);
  const proxied: string[] = [];
  // The SSH console answers through this one: its Sessions are faked, everything else reaches this daemon.
  await page.route(/\/api\/environments\/e-ssh\/proxy\//, (route) => {
    const url = new URL(route.request().url());
    const rest = url.pathname.replace(/^\/api\/environments\/e-ssh\/proxy/, '');
    proxied.push(rest);
    if (rest === '/sessions') {
      const kind = url.searchParams.get('kind');
      const sessions =
        kind === 'anonymous' || kind === 'devtools'
          ? []
          : [
              fakeSession({
                title: 'Devbox fix',
                folder: '/home/ops/orders-api',
                created_at: NOW,
                last_active_at: NOW,
              }),
            ];
      return route.fulfill({ json: { data: sessions } });
    }
    if (rest === '/sessions/s1/messages') return route.fulfill({ json: { data: [] } });
    if (rest === '/sessions/s1/diff') {
      return route.fulfill({
        json: { data: { branch: 'main', base: 'main', files: [], additions: 0, deletions: 0 } },
      });
    }
    return route.continue({ url: `${url.origin}/api${rest}${url.search}` });
  });

  await page.goto(`${daemon.url}/sessions#token=${daemon.token}`);
  const switcher = page.getByRole('button', { name: /^Environment: / });
  await expect(switcher).toContainText('1 waiting');
  await switcher.click();
  const menu = page.getByRole('menu', { name: /^Environment: / });
  await expect(menu.getByRole('menuitemradio', { name: /this console/ })).toHaveAttribute('aria-checked', 'true');
  await expect(menu.getByRole('menuitemradio', { name: /^Ubuntu/ })).toBeDisabled();
  await expect(menu.getByRole('menuitemradio', { name: /^build box/ })).toBeDisabled();
  await expect(menu.getByRole('menuitem', { name: /^Update devbox to / })).toBeVisible();
  await menu.getByRole('menuitemradio', { name: /^devbox/ }).click();

  // The tab reloads on devbox's Sessions, every call going through this console.
  await expect(page.getByRole('status').filter({ hasText: 'Showing devbox' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Environment: devbox' })).toBeVisible();
  await expect.poll(() => proxied).toContain('/sessions');

  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  const card = page.getByRole('complementary', { name: 'Session' });
  const folder = 'ssh-remote+ops%40devbox.example.com/home/ops/orders-api';
  await expect(card.getByRole('link', { name: 'Open in VS Code' })).toHaveAttribute(
    'href',
    `vscode://vscode-remote/${folder}`,
  );
  await expect(card.getByRole('link', { name: 'Open in Cursor' })).toHaveAttribute(
    'href',
    `cursor://vscode-remote/${folder}`,
  );
  await expect(card.getByRole('link', { name: 'Open in Windsurf' })).toHaveAttribute(
    'href',
    `windsurf://vscode-remote/${folder}`,
  );
  await expect(card.getByRole('button', { name: 'Show the folder' })).toHaveCount(0);

  await page
    .getByRole('button', { name: /^Back to / })
    .first()
    .click();
  await expect(page.getByRole('status').filter({ hasText: 'Showing devbox' })).toBeHidden();
  await expect(page.getByRole('button', { name: /^Environment: / })).not.toHaveAccessibleName('Environment: devbox');
});

test('Guest page: a Guest link shows the shared Session, takes a proposal, and says so once the link ends', async ({
  browser,
}) => {
  // A guest has paired nothing: a browser with nothing stored.
  const guest = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await guest.newPage();
  const seen: (string | null)[] = [];
  const proposals: unknown[] = [];
  let ended = false;
  const view: Wire<GuestView> = {
    title: 'Checkout latency',
    working: true,
    expires_at: '2026-12-23T09:00:00.000Z',
    messages: [
      { id: 'm1', role: 'operator', at: NOW, text: 'Why is checkout slow?' },
      { id: 'm2', role: 'agent', at: NOW, text: 'The **orders** query scans the whole table.' },
    ],
  };
  await page.route(/\/api\/guest(\/proposals)?$/, (route) => {
    seen.push(route.request().headers().authorization ?? null);
    if (ended) {
      return route.fulfill({
        status: 401,
        json: { error: { code: 'unauthorized', message: 'This Guest link has ended.' } },
      });
    }
    if (route.request().method() === 'POST') {
      proposals.push(route.request().postDataJSON());
      return route.fulfill({ json: { data: { id: 'p1' } } });
    }
    return route.fulfill({ json: { data: view } });
  });

  await page.goto(`${daemon.url}/guest#guest=g-token`);
  await expect(page.getByRole('heading', { name: 'Checkout latency' })).toBeVisible();
  await expect(page.getByText('Working', { exact: true })).toBeVisible();
  const conversation = page.getByRole('region', { name: 'Conversation' });
  await expect(conversation).toContainText('Why is checkout slow?');
  await expect(conversation.locator('strong', { hasText: 'orders' })).toBeVisible();
  // The token leaves the address, so a copied address carries none.
  expect(new URL(page.url()).hash).toBe('');
  expect(seen[0]).toBe('Guest g-token');

  const form = page.getByRole('form', { name: 'Propose a message' });
  await expect(form.getByRole('button', { name: 'Propose' })).toBeDisabled();
  await form.getByPlaceholder('Your name').fill('Sam');
  await form.getByPlaceholder('Propose a message…').fill('Try an index on orders.created_at');
  await form.getByRole('button', { name: 'Propose' }).click();
  await expect(form.getByRole('status')).toHaveText('Proposed. The owner sends it or dismisses it.');
  expect(proposals).toEqual([{ name: 'Sam', text: 'Try an index on orders.created_at', attachments: [] }]);

  // A file that is not an image is refused before it is sent.
  await form
    .getByLabel('Images')
    .setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
  await expect(form.getByRole('alert')).toHaveText('notes.txt: only PNG, JPEG, GIF or WebP images up to 5 MB');

  ended = true;
  await expect(page.getByRole('status').filter({ hasText: 'This Guest link has ended.' })).toBeVisible({
    timeout: 10_000,
  });
  await guest.close();
});
