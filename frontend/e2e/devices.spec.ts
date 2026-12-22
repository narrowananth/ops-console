import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-12-22T10:00:00.000Z';

type Source = {
  id: string;
  config: Record<string, unknown> & { kind: string; label: string };
  has_token: boolean;
  check: { ok: boolean; detail: string; at: string } | null;
};

const iphone = {
  id: 'A1B2-C3D4',
  name: 'iPhone 16',
  platform: 'ios',
  runtime: 'iOS 18.2',
  state: 'shutdown',
  source: 'local',
};
const pixel = {
  id: 'Pixel_8',
  name: 'Pixel_8',
  platform: 'android',
  runtime: null,
  state: 'shutdown',
  source: 'local',
};

/** Answers the Devices calls as the daemon does, and records what the page sent, as `METHOD /path` with its body. */
async function routeDevices(page: Page, start: { sources?: Source[] } = {}) {
  const setting = { enabled: false, agent_access: false };
  const devices = [{ ...iphone }, { ...pixel }];
  let sources = start.sources ?? [];
  const sent: { call: string; body: unknown }[] = [];
  const view = () => ({
    setting,
    tools: [
      { id: 'simctl', name: 'Xcode simctl', version: '16.2' },
      { id: 'adb', name: 'adb', version: '35.0.2' },
      { id: 'emulator', name: 'Android emulator', version: null },
    ],
    local: { devices: setting.enabled ? devices : null, platforms: ['ios', 'android'], error: null },
    sources,
  });
  await page.route(/\/api\/devices(\/.*)?(\?.*)?$/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api/, '');
    const body = request.postData() ? JSON.parse(request.postData() ?? '') : undefined;
    sent.push({ call: `${request.method()} ${path}${url.search}`, body });
    if (request.method() === 'GET') return route.fulfill({ json: { data: view() } });
    if (path === '/devices/settings') {
      if (body.agent_access === true && !(body.enabled ?? setting.enabled)) {
        return route.fulfill({
          status: 409,
          json: { error: { code: 'invalid_state', message: 'Turn the Device hub on first' } },
        });
      }
      Object.assign(setting, body);
      if (!setting.enabled) setting.agent_access = false;
      return route.fulfill({ json: { data: setting } });
    }
    const act = path.match(/^\/devices\/local\/([^/]+)\/actions$/);
    if (act) {
      const device = devices.find((one) => one.id === decodeURIComponent(act[1] ?? ''));
      if (device) device.state = body.action === 'boot' ? 'booted' : 'shutdown';
      return route.fulfill({ json: { data: device } });
    }
    const checked = (one: Source): Source => ({
      ...one,
      check:
        one.config.kind === 'simlock'
          ? { ok: false, detail: 'gateway.example.com did not answer', at: NOW }
          : { ok: true, detail: '3 devices', at: NOW },
    });
    if (path === '/devices/sources' && request.method() === 'POST') {
      const one = checked({
        id: `s${sources.length + 1}`,
        config: body.source,
        has_token: Boolean(body.token),
        check: null,
      });
      sources = [...sources, one];
      return route.fulfill({ json: { data: one } });
    }
    if (path === '/devices/sources/checks') {
      sources = sources.map(checked);
      return route.fulfill({ json: { data: sources } });
    }
    const one = path.match(/^\/devices\/sources\/([^/]+)(\/check)?$/);
    if (one) {
      const id = one[1];
      if (request.method() === 'DELETE') {
        sources = sources.filter((entry) => entry.id !== id);
        return route.fulfill({ status: 204 });
      }
      sources = sources.map((entry) =>
        entry.id !== id
          ? entry
          : checked({
              ...entry,
              config: body?.source ?? entry.config,
              has_token: body?.token === '' ? false : body?.token ? true : entry.has_token,
            }),
      );
      return route.fulfill({ json: { data: sources.find((entry) => entry.id === id) } });
    }
    return route.fallback();
  });
  return { sent };
}

const open = (page: Page) => page.goto(`${daemon.url}/settings?tab=devices#token=${daemon.token}`);

test.describe('Settings › Devices', () => {
  test('the Device hub lists, starts and stops this machine’s devices; agent access needs the hub', async ({
    page,
  }) => {
    const { sent } = await routeDevices(page);
    await open(page);
    const hub = page.getByRole('region', { name: 'Device hub' });
    await expect(hub).toContainText('Xcode simctl 16.2');
    await expect(hub).toContainText('Android emulator not found');
    const agent = page.getByRole('switch', { name: 'Agent device access' });
    await expect(agent).toBeDisabled();
    await expect(page.getByText("Turn the Device hub on to list this machine's devices.")).toBeVisible();

    await page.getByRole('switch', { name: 'Device hub' }).click();
    await expect(page.getByRole('switch', { name: 'Device hub' })).toHaveAttribute('aria-checked', 'true');
    const list = page.getByRole('list', { name: 'Devices on this machine' });
    await expect(list.getByRole('listitem')).toHaveCount(2);
    const phone = list.getByRole('listitem', { name: 'iPhone 16' });
    await expect(phone).toContainText('iOS · iOS 18.2 · Off');
    await phone.getByRole('button', { name: 'Start' }).click();
    await expect(phone).toContainText('Running');
    await phone.getByRole('button', { name: 'Stop' }).click();
    await expect(phone).toContainText('Off');

    await expect(agent).toBeEnabled();
    await agent.click();
    await expect(agent).toHaveAttribute('aria-checked', 'true');
    // The hub off turns agent access off too.
    await page.getByRole('switch', { name: 'Device hub' }).click();
    await expect(agent).toHaveAttribute('aria-checked', 'false');
    await expect(agent).toBeDisabled();

    await page.getByRole('button', { name: 'Check tools' }).click();
    await expect.poll(() => sent.map((one) => one.call)).toContain('GET /devices?fresh=true');
    expect(sent.filter((one) => one.call.startsWith('POST /devices/local')).map((one) => one.body)).toEqual([
      { action: 'boot' },
      { action: 'shutdown' },
    ]);
  });

  test('adds a Mac over SSH and a Simlock pool, checks them, edits a token and removes a source', async ({ page }) => {
    const { sent } = await routeDevices(page);
    await open(page);
    const sources = page.getByRole('region', { name: 'Device sources' });
    await expect(sources).toContainText('No Device source yet');

    await page.getByRole('button', { name: 'Add source' }).click();
    await page.getByRole('menuitem', { name: 'Mac over SSH' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByRole('heading')).toHaveText('Add Mac over SSH');
    await dialog.getByLabel('Name').fill('Build Mac');
    await dialog.getByLabel('SSH target').fill('-oProxyCommand=evil');
    await expect(dialog.getByRole('alert')).toContainText('not starting with -');
    await expect(dialog.getByRole('button', { name: 'Save and check' })).toBeDisabled();
    await dialog.getByLabel('SSH target').fill('ada@mac.example.com');
    await dialog.getByLabel('Port').fill('2222');
    await dialog.getByRole('button', { name: 'Save and check' }).click();
    await expect(dialog).toBeHidden();
    const mac = sources.getByRole('listitem', { name: 'Build Mac' });
    await expect(mac).toContainText('ada@mac.example.com:2222');
    await expect(mac).toContainText('Answers: 3 devices');

    await page.getByRole('button', { name: 'Add source' }).click();
    await page.getByRole('menuitem', { name: 'Simlock pool' }).click();
    await dialog.getByLabel('Gateway').fill('https://gateway.example.com:4700');
    await dialog.getByLabel('Agent token').fill('simlock-secret');
    await dialog.getByRole('button', { name: 'Save and check' }).click();
    await expect(dialog).toBeHidden();
    const pool = sources.getByRole('listitem', { name: 'Simlock' });
    await expect(pool).toContainText('Failed: gateway.example.com did not answer');
    const added = sent.filter((one) => one.call === 'POST /devices/sources').map((one) => one.body);
    expect(added).toEqual([
      {
        source: { kind: 'ssh', label: 'Build Mac', target: 'ada@mac.example.com', port: 2222, identity_file: null },
      },
      {
        source: {
          kind: 'simlock',
          label: 'Simlock',
          gateway_url: 'https://gateway.example.com:4700',
          max_leases: 2,
          max_lease_minutes: 60,
        },
        token: 'simlock-secret',
      },
    ]);

    // The saved token never comes back; Remove token sends an empty one.
    await pool.getByRole('button', { name: 'Edit' }).click();
    await expect(dialog.getByLabel('Agent token')).toHaveValue('');
    await expect(dialog).toContainText('A token is saved in the Keychain');
    await dialog.getByRole('button', { name: 'Remove token' }).click();
    await dialog.getByRole('button', { name: 'Save and check' }).click();
    await expect(dialog).toBeHidden();
    expect(sent.find((one) => one.call === 'PUT /devices/sources/s2')?.body).toMatchObject({ token: '' });

    await sources.getByRole('button', { name: 'Check all' }).click();
    await expect.poll(() => sent.map((one) => one.call)).toContain('POST /devices/sources/checks');

    await mac.getByRole('button', { name: 'Remove' }).click();
    await expect(dialog.getByRole('heading')).toHaveText('Remove Build Mac?');
    await dialog.getByRole('button', { name: 'Remove' }).click();
    await expect(mac).toBeHidden();
    await expect(sources.getByRole('listitem')).toHaveCount(1);
  });

  test('is listed under Code in Settings', async ({ page }) => {
    await routeDevices(page);
    await page.goto(`${daemon.url}/settings#token=${daemon.token}`);
    await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Devices' }).click();
    await expect(page).toHaveURL(/tab=devices/);
    await expect(page.getByRole('region', { name: 'Device hub' })).toBeVisible();
  });
});
