import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { openTarget } from '../src/browser';
import { cleanup, freePort, install, type Machine, machine, makeRelease, opsConsole, tempDir } from './helpers';

const onMac = process.platform === 'darwin';
let older: string;
let newer: string;
let broken: string;
const machines: Machine[] = [];

beforeAll(async () => {
  if (!onMac) return;
  [older, newer, broken] = await Promise.all([
    makeRelease('1.0.0'),
    makeRelease('1.1.0'),
    makeRelease('1.2.0', 'arm64', 'darwin', { broken: true }),
  ]);
});

afterEach(async () => {
  for (const m of machines.splice(0)) await cleanup(m);
});

async function installed(release: string): Promise<Machine> {
  const m = await machine(release, await freePort());
  machines.push(m);
  expect((await install(m)).code).toBe(0);
  return m;
}

const version = async (m: Machine) => (await opsConsole(m, '--version')).stdout.trim();

describe.runIf(onMac)('ops-console update on a track', () => {
  it('refuses an older release without --allow-downgrade and leaves current where it was', async () => {
    const m = await installed(newer);
    m.env.OPS_CONSOLE_RELEASE_URL = `file://${older}`;
    const refused = await opsConsole(m, 'update', '--yes');
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(
      'ops-console 1.0.0 is older than the installed 1.1.0. Pass --allow-downgrade to install it anyway.',
    );
    expect(await version(m)).toBe('1.1.0');

    expect((await opsConsole(m, 'update', '--allow-downgrade', '--yes')).code).toBe(0);
    expect(await version(m)).toBe('1.0.0');
  });

  it('checks its flags and an exact version', async () => {
    const m = await installed(older);
    expect((await opsConsole(m, 'update', '--channel', 'beta')).stderr).toContain('--channel takes stable or nightly.');
    expect((await opsConsole(m, 'update', 'latest')).stderr).toContain("'latest' is not an exact ops-console version.");
    expect((await opsConsole(m, 'update', '1.0.0')).stdout).toContain('ops-console is already on 1.0.0 (stable).');
  });

  it('obeys a Managed policy that turns updates off or keeps the machine on Stable', async () => {
    const m = await installed(older);
    const policy = path.join(m.home, 'policy.json');
    m.env.OPS_CONSOLE_POLICY_FILE = policy;
    await writeFile(
      policy,
      JSON.stringify({ schemaVersion: 1, organization: 'Example Corp', limits: { updates: { mode: 'off' } } }),
    );
    const off = await opsConsole(m, 'update', '--yes');
    expect(off.code).toBe(1);
    expect(off.stderr).toContain('Example Corp manages Ops Console updates.');

    await writeFile(
      policy,
      JSON.stringify({
        schemaVersion: 1,
        organization: 'Example Corp',
        limits: { updates: { mode: 'auto', allowNightly: false } },
      }),
    );
    const nightly = await opsConsole(m, 'update', '--channel', 'nightly');
    expect(nightly.stderr).toContain(
      'Example Corp manages Ops Console updates. Only stable releases can be installed.',
    );

    await writeFile(policy, '{ broken');
    expect((await opsConsole(m, 'update')).stderr).toContain(
      'Updates are off because Ops Console cannot use the managed policy',
    );
  });

  it('installs without restarting a running daemon unless told to, with no terminal to ask', async () => {
    const m = await installed(older);
    await opsConsole(m, 'start');
    m.env.OPS_CONSOLE_RELEASE_URL = `file://${newer}`;
    const result = await opsConsole(m, 'update');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('ops-console 1.1.0 is installed; the daemon still runs 1.0.0.');
    expect((await opsConsole(m, 'status')).stdout).toMatch(/version\s+1\.0\.0/);
  });

  it('copies the database first, and goes back to the old version and the copy when the new one never answers', async () => {
    const m = await installed(older);
    await opsConsole(m, 'start');
    m.env.OPS_CONSOLE_RELEASE_URL = `file://${broken}`;
    m.env.OPS_CONSOLE_UPDATE_GUARD_MS = '4000';

    const result = await opsConsole(m, 'update', '--yes');

    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      'ops-console 1.2.0 did not start (it did not answer within 4 seconds), so the console went back to 1.0.0 and restored its database from before the update.',
    );
    expect(await version(m)).toBe('1.0.0');
    const rollback = JSON.parse(await readFile(path.join(m.dataDir, 'update-rollback.json'), 'utf8'));
    expect(rollback).toMatchObject({ from: '1.0.0', to: '1.2.0' });
    const [copy] = await readdir(path.join(m.dataDir, 'db-backup'));
    expect(await readdir(path.join(m.dataDir, 'db-backup', copy ?? ''))).toContain('state.db');
    // The old version runs again, and its next start reads the rollback.
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && !/version\s+1\.0\.0/.test((await opsConsole(m, 'status')).stdout)) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    expect((await opsConsole(m, 'status')).stdout).toMatch(/version\s+1\.0\.0/);
  });
});

describe.runIf(onMac)('ops-console browser and open', () => {
  it('remembers a browser for open, shows it, and goes back to the default', async () => {
    const m = await installed(older);
    await opsConsole(m, 'start');
    expect((await opsConsole(m, 'browser')).stdout.trim()).toBe('the default browser');
    expect((await opsConsole(m, 'browser', 'Firefox')).stdout).toContain('ops-console open uses Firefox.');
    expect((await opsConsole(m, 'browser', 'show')).stdout.trim()).toBe('Firefox');
    await opsConsole(m, 'open');
    expect((await m.opened())[0]).toMatch(/^-a Firefox http:\/\/127\.0\.0\.1:\d+\/#signin=/);
    await opsConsole(m, 'browser', 'default');
    expect((await opsConsole(m, 'browser', 'show')).stdout.trim()).toBe('the default browser');
  });

  it('opens the desktop app when it is installed, and a browser with --browser or OPS_CONSOLE_BROWSER', async () => {
    const m = await installed(older);
    await opsConsole(m, 'start');
    const app = path.join(await tempDir('apps-'), 'Ops Console.app');
    await mkdir(app);
    m.env.OPS_CONSOLE_DESKTOP_APP = app;

    const desktop = await opsConsole(m, 'open');
    expect(desktop.stdout).toContain('Opening the Ops Console desktop app');
    expect(await m.opened()).toEqual([`-a ${app}`]);

    await opsConsole(m, 'open', '--browser');
    expect((await m.opened())[1]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#signin=/);

    m.env.OPS_CONSOLE_BROWSER = 'Safari';
    await opsConsole(m, 'open');
    expect((await m.opened())[2]).toMatch(/^-a Safari http/);
  });
});

describe('where open shows the console', () => {
  const base = {
    named: null,
    forceBrowser: false,
    env: {},
    remembered: null,
    desktop: null,
    platform: 'linux' as const,
  };
  it('follows the order: named, --browser, OPS_CONSOLE_BROWSER, remembered, desktop app, $BROWSER, default', () => {
    expect(openTarget({ ...base, named: 'firefox', desktop: '/app' })).toMatchObject({ browser: 'firefox' });
    expect(openTarget({ ...base, forceBrowser: true, desktop: '/app', remembered: 'chromium' })).toMatchObject({
      kind: 'browser',
      browser: null,
    });
    expect(openTarget({ ...base, env: { OPS_CONSOLE_BROWSER: 'brave' }, remembered: 'chromium' })).toMatchObject({
      browser: 'brave',
      why: 'env',
    });
    expect(openTarget({ ...base, remembered: 'chromium', desktop: '/app' })).toMatchObject({ browser: 'chromium' });
    expect(openTarget({ ...base, desktop: '/app', env: { BROWSER: 'w3m' } })).toEqual({ kind: 'desktop', app: '/app' });
    expect(openTarget({ ...base, env: { BROWSER: 'firefox:chromium' } })).toMatchObject({
      browser: 'firefox',
      why: 'linux-env',
    });
    expect(openTarget({ ...base, platform: 'darwin', env: { BROWSER: 'firefox' } })).toMatchObject({ browser: null });
  });
});
