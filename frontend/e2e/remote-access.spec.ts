import { readFileSync } from 'node:fs';
import { readDesktopLink } from '@ops-console/shared';
import { expect, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const headers = { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' };

/** Turns Remote access off again, so the specs after this one see the console as it starts. */
test.afterEach(async () => {
  await fetch(`${daemon.url}/api/remote-access`, { method: 'PUT', headers, body: '{"mode":"off"}' });
  await fetch(`${daemon.url}/api/remote-access`, { method: 'PATCH', headers, body: '{"require_approval":false}' });
});

test('Remote access: turn on This network, pair a device by typed code, it sees the console, Revoke sends it back to Pair', async ({
  page,
  browser,
}) => {
  await page.goto(`${daemon.url}/settings?tab=remote#token=${daemon.token}`);
  await expect(page.getByText('No devices paired.')).toBeVisible();
  // The radio reads the mode back from the request it starts, a render later than check() looks: click, then wait.
  const lan = page.getByRole('radio', { name: 'This network' });
  await lan.click({ force: true });
  await expect(lan).toBeChecked();
  await expect(page.getByText('cross the network unencrypted')).toBeVisible();

  const access = (await (await fetch(`${daemon.url}/api/remote-access`, { headers })).json()) as {
    data: { addresses: string[] };
  };
  // The Remote port answers on this machine's network addresses; a runner with none has nothing to pair over.
  const address = access.data.addresses[0];
  test.skip(address === undefined, 'no network address to reach the Remote port on');

  await page.getByRole('button', { name: 'Pair a device' }).click();
  await page.getByRole('checkbox', { name: /Sessions/ }).check();
  await expect(page.getByText(/The agent can run commands on .+ for this device\./)).toBeVisible();
  await page.getByRole('button', { name: 'Make code' }).click();
  await expect(page.getByRole('img', { name: 'QR code of the pairing link' })).toBeVisible();
  const code = (await page.locator('code', { hasText: /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{2}$/ }).textContent()) ?? '';
  // The desktop app's link carries the same pairing link.
  const link = (await page.locator('code', { hasText: '/pair#code=' }).textContent()) ?? '';
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByRole('button', { name: 'Copy desktop link' }).click();
  const desktopLink = await page.evaluate(() => navigator.clipboard.readText());
  expect(desktopLink).toMatch(/^ops-console:\/\/pair\?url=/);
  expect(readDesktopLink(desktopLink)).toEqual({ kind: 'pair', url: link });

  // Another device: its own browser context, on the Remote port's address, with nothing stored.
  const other = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const remote = await other.newPage();
  await remote.goto(`${address}/`);
  await expect(remote.getByRole('form', { name: 'Pair this device' })).toBeVisible();
  await expect(remote.getByText("This connection isn't encrypted")).toBeVisible();
  await remote.getByRole('textbox', { name: 'Pairing code' }).fill('WRONG-CODE-00');
  await remote.getByRole('button', { name: 'Pair' }).click();
  await expect(remote.getByRole('alert')).toContainText('wrong, used or expired');
  await remote.getByRole('textbox', { name: 'Pairing code' }).fill(code);
  await remote.getByRole('textbox', { name: 'Device name' }).fill('E2E laptop');
  await remote.getByRole('button', { name: 'Pair' }).click();
  await expect(remote.getByRole('link', { name: /, remote$/ })).toBeVisible();

  // Back on this machine the device is listed; Revoke ends it, and its page shows Pair again.
  const row = page.getByRole('listitem').filter({ hasText: 'E2E laptop' });
  await expect(row).toContainText('Active');
  await expect(row).toContainText('read, sessions');
  await row.getByRole('button', { name: 'Revoke' }).click();
  await page.getByRole('alertdialog', { name: 'Revoke E2E laptop?' }).getByRole('button', { name: 'Revoke' }).click();
  // Ended devices fold away under a count.
  await page.getByRole('button', { name: 'Show 1 ended device' }).click();
  await expect(page.getByRole('list', { name: 'Ended devices' }).getByRole('listitem')).toContainText('Revoked');
  await remote.reload();
  await expect(remote.getByRole('form', { name: 'Pair this device' })).toBeVisible();
  await other.close();
});

/** Makes a Pairing code on this machine through the API, for the approval spec. */
async function makeCode(): Promise<string> {
  const made = (await (
    await fetch(`${daemon.url}/api/pairing-codes`, { method: 'POST', headers, body: '{"scopes":[]}' })
  ).json()) as { data: { code: string } };
  return made.data.code;
}

test('Require approval: a new device waits showing a code, the console approves it from a card, then it is in; a denied one is back at Pair', async ({
  page,
  browser,
}) => {
  await fetch(`${daemon.url}/api/remote-access`, { method: 'PUT', headers, body: '{"mode":"lan"}' });
  const access = (await (await fetch(`${daemon.url}/api/remote-access`, { headers })).json()) as {
    data: { addresses: string[] };
  };
  const address = access.data.addresses[0];
  test.skip(address === undefined, 'no network address to reach the Remote port on');

  await page.goto(`${daemon.url}/settings?tab=remote#token=${daemon.token}`);
  await page.getByRole('switch', { name: 'Require approval for new devices' }).click();
  await expect(page.getByText(/waits up to 10 minutes until you approve it/)).toBeVisible();

  const other = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const remote = await other.newPage();
  await remote.goto(`${address}/pair`);
  await remote.getByRole('textbox', { name: 'Pairing code' }).fill(await makeCode());
  await remote.getByRole('textbox', { name: 'Device name' }).fill('Waiting laptop');
  await remote.getByRole('button', { name: 'Pair' }).click();
  const waiting = remote.getByRole('region', { name: 'Waiting for approval' });
  await expect(waiting).toBeVisible();
  const code = (await waiting.locator('code', { hasText: /^[0-9A-Z]{4}-[0-9A-Z]{4}$/ }).textContent()) ?? '';
  expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);

  // Elsewhere on this machine, a card asks; it shows the same code.
  await page.goto(`${daemon.url}/sessions`);
  const card = page.getByRole('alertdialog', { name: 'Waiting laptop wants to connect' });
  await expect(card).toContainText(code);
  await card.getByRole('button', { name: 'Approve' }).click();
  await expect(card).toHaveCount(0);
  await expect(remote.getByRole('link', { name: /, remote$/ })).toBeVisible();

  // A second device is denied from the Remote access tab: its page goes back to Pair and says why.
  const second = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const denied = await second.newPage();
  await denied.goto(`${address}/pair`);
  await denied.getByRole('textbox', { name: 'Pairing code' }).fill(await makeCode());
  await denied.getByRole('textbox', { name: 'Device name' }).fill('Unknown tablet');
  await denied.getByRole('button', { name: 'Pair' }).click();
  await expect(denied.getByRole('region', { name: 'Waiting for approval' })).toBeVisible();
  await page.goto(`${daemon.url}/settings?tab=remote`);
  const row = page.getByRole('listitem', { name: 'Unknown tablet waits for approval' });
  await row.getByRole('button', { name: 'Deny' }).click();
  await expect(row).toHaveCount(0);
  await expect(denied.getByRole('form', { name: 'Pair this device' })).toBeVisible();
  await expect(denied.getByRole('status').filter({ hasText: 'did not let this device in' })).toBeVisible();

  await fetch(`${daemon.url}/api/remote-access`, { method: 'PATCH', headers, body: '{"require_approval":false}' });
  await other.close();
  await second.close();
});

test('Tailscale missing: the card installs it, shows the failure, then the next step, and Check again turns it on', async ({
  page,
}) => {
  const base = {
    port: 4546,
    tailscale_port: 443,
    error: null,
    tailnet: null,
    active_devices: 0,
    pending_devices: 0,
    require_approval: false,
    machine: 'devbox',
    device: null,
  };
  let access: Record<string, unknown> = { ...base, mode: 'off', addresses: [] };
  let check: Record<string, unknown> = { state: 'missing', detail: null, platform: 'darwin', dns_name: null };
  const tailscale = {
    id: 'tailscale',
    name: 'Tailscale',
    found: false,
    version: null,
    detail: null,
    installing: false,
    queued: false,
    items: [],
    kind: 'connector',
    used_by: [],
    installable: true,
    hint: null,
    commands: [{ label: 'Homebrew', command: 'brew install --cask tailscale-app' }],
    output: [],
    install_failed: false,
  };
  let tool: Record<string, unknown> = tailscale;
  const puts: unknown[] = [];
  await page.route('**/api/remote-access', (route) => {
    if (route.request().method() !== 'PUT') return route.fulfill({ json: { data: access } });
    puts.push(route.request().postDataJSON());
    if (check.state !== 'running') {
      return route.fulfill({
        status: 424,
        json: {
          error: {
            code: 'tailscale_unavailable',
            message: 'Tailscale is not installed on this machine. Install Tailscale, then try again.',
          },
        },
      });
    }
    access = { ...base, mode: 'tailscale', addresses: ['https://devbox.example-tailnet.ts.net'] };
    return route.fulfill({ json: { data: access } });
  });
  await page.route('**/api/remote-access/tailscale', (route) => route.fulfill({ json: { data: check } }));
  const opened: string[] = [];
  await page.route('**/api/remote-access/tailscale/open', (route) => {
    opened.push(route.request().method());
    return route.fulfill({ status: 204 });
  });
  await page.route('**/api/paired-devices', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/machine/local-tools', (route) => route.fulfill({ json: { data: [tool] } }));
  await page.route('**/api/machine/local-tools/install', (route) => {
    tool = { ...tailscale, installing: true, output: ['==> Downloading Tailscale-1.92.1-macos.pkg'] };
    return route.fulfill({ status: 202, json: { data: [tool] } });
  });

  await page.goto(`${daemon.url}/settings?tab=remote#token=${daemon.token}`);
  await page.getByRole('radio', { name: 'Tailscale' }).click({ force: true });
  // Picking Tailscale asks first, for the HTTPS port; with Tailscale missing there is no address to preview.
  const setup = page.getByRole('alertdialog', { name: 'Set up Tailscale HTTPS?' });
  await expect(setup.getByTestId('tailscale-preview')).toContainText('No MagicDNS name yet');
  await setup.getByRole('button', { name: 'Turn on' }).click();
  await expect.poll(() => puts[0]).toEqual({ mode: 'tailscale', tailscale_port: 443 });
  const card = page.getByRole('region', { name: 'Install Tailscale' });
  await expect(card).toContainText('your tailnet');
  await expect(card).toContainText('This machine does not have Tailscale yet.');
  // The mode went back; the card stands in for the bare error line.
  await expect(page.getByRole('radio', { name: 'Off' })).toBeChecked();
  await expect(page.getByText('Tailscale is not installed on this machine.')).toHaveCount(0);

  const install = page.waitForRequest((request) => request.url().endsWith('/api/machine/local-tools/install'));
  await card.getByRole('button', { name: 'Install Tailscale' }).click();
  expect((await install).postDataJSON()).toEqual({ ids: ['tailscale'] });
  await expect(card.getByRole('button', { name: 'Installing Tailscale…' })).toBeDisabled();
  await expect(card).toContainText('==> Downloading Tailscale-1.92.1-macos.pkg');

  // The installer's password prompt fails without Administrator access: the reason and the command to run by hand.
  tool = {
    ...tailscale,
    install_failed: true,
    detail: 'install failed: sudo: a terminal is required to read the password',
    output: ['==> Installing Cask tailscale-app', 'sudo: a terminal is required to read the password'],
  };
  await expect(card.getByRole('alert')).toContainText('a terminal is required', { timeout: 10_000 });
  await expect(card).toContainText('brew install --cask tailscale-app');

  // Tried again, it installs: the card reads Tailscale again and moves on to signing in.
  await card.getByRole('button', { name: 'Try the install again' }).click();
  check = { state: 'signed_out', detail: null, platform: 'darwin', dns_name: null };
  tool = { ...tailscale, found: true, version: '1.92.1' };
  const signIn = page.getByRole('region', { name: 'Sign in to Tailscale' });
  await expect(signIn).toContainText('no one is signed in', { timeout: 10_000 });
  await signIn.getByRole('button', { name: 'Open Tailscale' }).click();
  await expect.poll(() => opened).toEqual(['POST']);

  // Signed in: Check again turns Remote access on through Tailscale.
  check = { state: 'running', detail: null, platform: 'darwin', dns_name: 'devbox.example-tailnet.ts.net' };
  await signIn.getByRole('button', { name: 'Check again' }).click();
  await expect(page.getByRole('radio', { name: 'Tailscale' })).toBeChecked();
  await expect(page.getByText('https://devbox.example-tailnet.ts.net')).toBeVisible();
  await expect(signIn).toHaveCount(0);
  expect(puts.at(-1)).toEqual({ mode: 'tailscale' });
});

const ACCESS_BASE = {
  port: 4546,
  error: null,
  tailnet: null,
  active_devices: 0,
  pending_devices: 0,
  require_approval: false,
  machine: 'devbox',
  device: null,
};

test('Tailscale HTTPS: the setup dialog previews the address for the port picked, and turning it off asks first', async ({
  page,
}) => {
  let access: Record<string, unknown> = { ...ACCESS_BASE, mode: 'off', tailscale_port: 443, addresses: [] };
  const puts: Record<string, unknown>[] = [];
  await page.route('**/api/remote-access', (route) => {
    if (route.request().method() !== 'PUT') return route.fulfill({ json: { data: access } });
    const body = route.request().postDataJSON() as Record<string, unknown>;
    puts.push(body);
    const port = (body.tailscale_port as number | undefined) ?? (access.tailscale_port as number);
    access =
      body.mode === 'tailscale'
        ? {
            ...access,
            mode: 'tailscale',
            tailscale_port: port,
            addresses: [`https://devbox.example-tailnet.ts.net${port === 443 ? '' : `:${port}`}`],
          }
        : { ...access, mode: body.mode, addresses: [] };
    return route.fulfill({ json: { data: access } });
  });
  await page.route('**/api/remote-access/tailscale', (route) =>
    route.fulfill({
      json: { data: { state: 'running', detail: null, platform: 'darwin', dns_name: 'devbox.example-tailnet.ts.net' } },
    }),
  );
  await page.route('**/api/paired-devices', (route) => route.fulfill({ json: { data: [] } }));

  await page.goto(`${daemon.url}/settings?tab=remote#token=${daemon.token}`);
  await page.getByRole('radio', { name: 'Tailscale' }).click({ force: true });
  const setup = page.getByRole('alertdialog', { name: 'Set up Tailscale HTTPS?' });
  const preview = setup.getByTestId('tailscale-preview');
  await expect(preview).toHaveText('https://devbox.example-tailnet.ts.net');
  const field = setup.getByRole('textbox', { name: 'HTTPS port' });
  await field.fill('0');
  await expect(setup.getByText('Enter a port from 1 to 65535.')).toBeVisible();
  await expect(setup.getByRole('button', { name: 'Turn on' })).toBeDisabled();
  await field.fill('8443');
  await expect(preview).toHaveText('https://devbox.example-tailnet.ts.net:8443');
  // Cancel leaves the mode as it was.
  await setup.getByRole('button', { name: 'Cancel' }).click();
  await expect(setup).toHaveCount(0);
  expect(puts).toEqual([]);

  await page.getByRole('radio', { name: 'Tailscale' }).click({ force: true });
  await setup.getByRole('textbox', { name: 'HTTPS port' }).fill('8443');
  await setup.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByRole('radio', { name: 'Tailscale' })).toBeChecked();
  expect(puts.at(-1)).toEqual({ mode: 'tailscale', tailscale_port: 8443 });
  await expect(page.getByText('Tailscale Serve answers on port 8443')).toBeVisible();
  await expect(page.getByText('https://devbox.example-tailnet.ts.net:8443')).toBeVisible();

  // Leaving Tailscale asks; Cancel keeps it on.
  await page.getByRole('radio', { name: 'Off' }).click({ force: true });
  const off = page.getByRole('alertdialog', { name: 'Turn off Tailscale HTTPS?' });
  await expect(off).toContainText('port 8443');
  await off.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('radio', { name: 'Tailscale' })).toBeChecked();
  expect(puts).toHaveLength(1);
  await page.getByRole('radio', { name: 'Off' }).click({ force: true });
  await off.getByRole('button', { name: 'Turn off' }).click();
  await expect(page.getByRole('radio', { name: 'Off' })).toBeChecked();
  expect(puts.at(-1)).toEqual({ mode: 'off' });
});

test('Paired devices: ended ones fold under a count, and Revoke asks, offering to require approval too', async ({
  page,
}) => {
  const access = { ...ACCESS_BASE, mode: 'lan', tailscale_port: 443, addresses: ['http://192.0.2.10:4546'] };
  const device = (id: string, name: string, state: string) => ({
    id,
    name,
    scopes: ['read'],
    route: 'lan',
    state,
    created_at: '2026-12-01T10:00:00.000Z',
    last_seen_at: '2026-12-20T10:00:00.000Z',
    last_address: null,
    verification_code: 'ABCD-EFGH',
    approval_expires_at: null,
    approved_at: '2026-12-01T10:00:00.000Z',
    current: false,
    client: null,
    bound: false,
  });
  let devices = [
    device('d1', 'Work laptop', 'active'),
    device('d2', 'Old phone', 'expired'),
    device('d3', 'Lost tablet', 'revoked'),
  ];
  const ended: string[] = [];
  const patches: unknown[] = [];
  await page.route('**/api/remote-access', (route) => {
    if (route.request().method() === 'PATCH') {
      patches.push(route.request().postDataJSON());
      return route.fulfill({ json: { data: { ...access, require_approval: true } } });
    }
    return route.fulfill({ json: { data: access } });
  });
  await page.route('**/api/paired-devices', (route) => route.fulfill({ json: { data: devices } }));
  await page.route('**/api/paired-devices/*', (route) => {
    const id = route.request().url().split('/').at(-1) ?? '';
    ended.push(id);
    devices = devices.map((one) => (one.id === id ? { ...one, state: 'revoked' } : one));
    return route.fulfill({ status: 204 });
  });

  await page.goto(`${daemon.url}/settings?tab=remote#token=${daemon.token}`);
  await expect(page.getByTestId('devices-summary')).toHaveText('1 active, 2 ended.');
  await expect(page.getByText('Old phone')).toHaveCount(0);
  const fold = page.getByRole('button', { name: 'Show 2 ended devices' });
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await fold.click();
  const endedList = page.getByRole('list', { name: 'Ended devices' });
  await expect(endedList.getByRole('listitem')).toHaveCount(2);
  await expect(endedList).toContainText('Old phone');
  await expect(endedList).toContainText('Lost tablet');
  await page.getByRole('button', { name: 'Hide ended devices' }).click();
  await expect(endedList).toHaveCount(0);

  const row = page.getByRole('listitem').filter({ hasText: 'Work laptop' });
  await row.getByRole('button', { name: 'Revoke' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Revoke Work laptop?' });
  await expect(dialog).toContainText('pair with a new code');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(ended).toEqual([]);

  await row.getByRole('button', { name: 'Revoke' }).click();
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'Revoke' }).click();
  await expect(dialog).toHaveCount(0);
  expect(ended).toEqual(['d1']);
  await expect.poll(() => patches).toEqual([{ require_approval: true }]);
  await expect(page.getByTestId('devices-summary')).toHaveText('0 active, 3 ended.');
});

test('Remote access through Tailscale warns about an exit node and Tailscale SSH', async ({ page }) => {
  const access = {
    mode: 'tailscale',
    port: 4546,
    addresses: ['https://devbox.example-tailnet.ts.net'],
    error: null,
    tailnet: { exit_node: { name: 'exit.example-tailnet.ts.net', online: false }, ssh: true },
    active_devices: 0,
    pending_devices: 0,
    require_approval: false,
    machine: 'devbox',
    device: null,
  };
  await page.route('**/api/remote-access', (route) => route.fulfill({ json: { data: access } }));
  await page.route('**/api/paired-devices', (route) => route.fulfill({ json: { data: [] } }));
  await page.goto(`${daemon.url}/settings?tab=remote#token=${daemon.token}`);
  const notes = page.getByRole('list', { name: 'Tailscale warnings' });
  await expect(notes).toContainText('exit node exit.example-tailnet.ts.net, which is offline');
  await expect(notes).toContainText('Tailscale SSH is on');
});
