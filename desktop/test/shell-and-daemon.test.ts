import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ReleaseChannel, type Runtime } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { CliCommand, PATH_MARK, shellProfile } from '../src/cli-command';
import { CRASH_RELOAD_MS, CrashReloads, isPopOutName, popOutSize } from '../src/popouts';
import { DesktopSettings } from '../src/settings';
import {
  DaemonSupervisor,
  RECOVERY_FROM_ATTEMPT,
  recoveryDetails,
  recoveryPage,
  restartDelay,
} from '../src/supervisor';
import { isWebLink, isWebPageFile, WebLinks, webPageFileUrl } from '../src/web-links';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function temp(): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'desktop-')));
  dirs.push(dir);
  return dir;
}

async function machine(options: { installed?: boolean; shell?: string; path?: string[] } = {}) {
  const home = await temp();
  const command = path.join(home, '.ops-console', 'current', 'bin', 'ops-console');
  if (options.installed !== false) {
    await mkdir(path.dirname(command), { recursive: true });
    await writeFile(command, '#!/bin/sh\n');
    await chmod(command, 0o755);
  }
  const folders = options.path ?? ['/usr/bin'];
  const cli = new CliCommand({
    platform: 'linux',
    home,
    env: { SHELL: options.shell ?? '/bin/zsh' },
    command,
    loginPath: async () => folders.join(':'),
  });
  return { home, command, cli, folders };
}

describe('the ops-console command', () => {
  it('links the installed command into ~/.local/bin, offers Add to PATH, and writes one marked line', async () => {
    const { home, cli, command } = await machine();
    expect((await cli.state()).link).toBeNull();
    const installed = await cli.install();
    expect(installed).toMatchObject({
      command,
      link: path.join(home, '.local/bin/ops-console'),
      on_path: false,
      problem: null,
    });
    expect(installed.path_setup).toEqual({ file: path.join(home, '.zshrc'), added: false });
    await cli.addToPath();
    await cli.addToPath();
    const profile = await readFile(path.join(home, '.zshrc'), 'utf8');
    expect(profile).toBe(`\n${PATH_MARK}\nexport PATH="$PATH:$HOME/.local/bin"\n`);
    expect((await cli.state()).path_setup).toMatchObject({ added: true });
  });

  it('is on PATH when a terminal finds the link first, and leaves another ops-console that runs first alone', async () => {
    const { home, cli } = await machine();
    await cli.install();
    const local = path.join(home, '.local/bin');
    const onPath = new CliCommand({
      platform: 'linux',
      home,
      env: { SHELL: '/bin/zsh' },
      command: path.join(home, '.ops-console/current/bin/ops-console'),
      loginPath: async () => local,
    });
    expect(await onPath.state()).toMatchObject({ on_path: true, path_setup: null });
    const other = await temp();
    await writeFile(path.join(other, 'ops-console'), '#!/bin/sh\n');
    const shadowed = new CliCommand({
      platform: 'linux',
      home,
      env: {},
      command: path.join(home, '.ops-console/current/bin/ops-console'),
      loginPath: async () => `${other}:${local}`,
    });
    expect(await shadowed.state()).toMatchObject({ on_path: false, shadowed_by: path.join(other, 'ops-console') });
    expect((await shadowed.addToPath()).problem).toBe(
      `Another ops-console at ${path.join(other, 'ops-console')} runs first; Ops Console leaves it in place.`,
    );
  });

  it('removes only its own link, and leaves a file another install put there', async () => {
    const { home, cli } = await machine();
    await mkdir(path.join(home, '.local/bin'), { recursive: true });
    await writeFile(path.join(home, '.local/bin/ops-console'), 'brew');
    expect((await cli.install()).problem).toContain('Another ops-console is already at');
    expect((await cli.remove()).problem).toContain('is not a link Ops Console made');
    await rm(path.join(home, '.local/bin/ops-console'));
    await cli.install();
    expect((await cli.remove()).link).toBeNull();
  });

  it('links on the first launch only once, never when another ops-console is on PATH', async () => {
    const { cli, home } = await machine();
    let marked = 0;
    await cli.firstLaunch(false, () => marked++);
    expect(marked).toBe(1);
    expect((await cli.state()).link).not.toBeNull();
    await cli.remove();
    await cli.firstLaunch(true, () => marked++);
    expect((await cli.state()).link).toBeNull();

    const other = await temp();
    await writeFile(path.join(other, 'ops-console'), '');
    const busy = new CliCommand({
      platform: 'linux',
      home,
      env: {},
      command: path.join(home, '.ops-console/current/bin/ops-console'),
      loginPath: async () => other,
    });
    await busy.firstLaunch(false, () => undefined);
    expect((await busy.state()).link).toBeNull();
    const missing = await machine({ installed: false });
    expect((await missing.cli.install()).problem).toBe('The ops-console command needs an installed console.');
  });

  it('writes to the shell the operator logs in with: zsh, bash (not on macOS) and fish', () => {
    expect(shellProfile({ platform: 'linux', home: '/h', env: { SHELL: '/bin/bash' } })?.file).toBe('/h/.bashrc');
    expect(shellProfile({ platform: 'darwin', home: '/h', env: { SHELL: '/bin/bash' } })).toBeNull();
    expect(shellProfile({ platform: 'linux', home: '/h', env: { SHELL: '/usr/bin/fish' } })?.line).toBe(
      'fish_add_path --append --path $HOME/.local/bin',
    );
    expect(shellProfile({ platform: 'darwin', home: '/h', env: { SHELL: '/bin/zsh', ZDOTDIR: '/z' } })?.file).toBe(
      '/z/.zshrc',
    );
  });
});

const runtime = (token: string): Runtime =>
  ({ pid: 1, port: 4545, token, version: '2.3.0', started_at: '' }) as Runtime;

function supervised(script: { running: (Runtime | null)[]; starts: { code: number; output: string }[] }) {
  const timers: { run: () => void; ms: number }[] = [];
  const events: string[] = [];
  const supervisor = new DaemonSupervisor({
    running: async () => (script.running.length > 1 ? (script.running.shift() ?? null) : (script.running[0] ?? null)),
    start: async () => script.starts.shift() ?? { code: 1, output: 'no' },
    setTimer: (run, ms) => {
      timers.push({ run, ms });
      return timers.length;
    },
    clearTimer: () => undefined,
    up: (r) => events.push(`up ${r.token}`),
    failing: (f) => events.push(`failing ${f.attempt}`),
    log: () => undefined,
  });
  const tick = async () => {
    const next = timers.shift();
    next?.run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return next?.ms;
  };
  return { supervisor, events, tick, timers };
}

describe('the daemon supervisor', () => {
  it('backs off from half a second to ten, and never gives up', () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(restartDelay)).toEqual([500, 1000, 2000, 4000, 8000, 10000, 10000]);
  });

  it('starts a daemon that stopped answering, shows the recovery page from the third failed start, and signs in once it answers', async () => {
    const s = supervised({
      running: [null, runtime('b')],
      starts: [
        { code: 1, output: 'one' },
        { code: 1, output: 'two' },
        { code: 1, output: 'three' },
        { code: 0, output: '' },
      ],
    });
    s.supervisor.watch(runtime('a'));
    await s.tick();
    for (let attempt = 1; attempt <= RECOVERY_FROM_ATTEMPT; attempt++) await s.tick();
    expect(s.events).toEqual(['failing 3']);
    await s.tick();
    expect(s.events).toEqual(['failing 3', 'up b']);
  });

  it('counts a start that failed at launch, which the main window shows, as the first', async () => {
    const s = supervised({ running: [null], starts: [] });
    s.supervisor.failedAtLaunch();
    expect(s.events).toEqual([]);
    expect(await s.tick()).toBe(1000);
    expect(s.events).toEqual([]);
    expect(await s.tick()).toBe(2000);
    expect(s.events).toEqual(['failing 3']);
  });

  it('signs in again when the daemon restarted on its own with a new token', async () => {
    const s = supervised({ running: [runtime('new')], starts: [] });
    s.supervisor.watch(runtime('old'));
    await s.tick();
    expect(s.events).toEqual(['up new']);
  });

  it('writes the recovery page with what may fix it, and the details to copy', () => {
    const html = recoveryPage({
      reason: 'ops-console start exited 1',
      output: '<boom>',
      offer: { kind: 'update', version: '2.3.1' },
      version: '2.3.0',
      logFile: '/logs/daemon.log',
      bar: false,
    });
    expect(html).toContain('Ops Console could not start');
    expect(html).toContain('Update to 2.3.1');
    expect(html).toContain('&lt;boom&gt;');
    expect(html).toContain('https://startup-recovery.invalid/copy');
    expect(html).toContain('Ops Console tries again in the background. Logs: /logs/daemon.log');
    expect(html).toContain('<html><head>');
    const inMain = recoveryPage({
      reason: 'r',
      output: '',
      offer: { kind: 'releases' },
      version: '1',
      logFile: 'l',
      bar: true,
    });
    expect(inMain).toContain('The daemon wrote no output.');
    expect(inMain).toContain('<html data-window-bar>');
    expect(inMain).toContain('<div class="bar"></div>');
    expect(recoveryDetails('2.3.0', 'darwin', 'arm64', 'why', 'out')).toBe(
      'Ops Console 2.3.0 (darwin arm64) could not start.\nwhy\n\nout',
    );
  });
});

describe('Session windows and crashes', () => {
  it('sizes a Session window as t3code’s pop-out, and knows its name', () => {
    expect(popOutSize({ width: 1920, height: 1080 }, { width: 960, height: 640 })).toEqual({
      width: 1080,
      height: 800,
      minWidth: 960,
      minHeight: 640,
    });
    expect(popOutSize({ width: 900, height: 600 }, { width: 960, height: 640 })).toMatchObject({
      width: 900,
      minWidth: 900,
    });
    expect(isPopOutName('ops-console-session-abc')).toBe(true);
    expect(isPopOutName('ops-console-tab-abc')).toBe(false);
  });

  it('reloads a crashed page after half a second, three times a minute at most, then when the oldest ages out', () => {
    const reloads = new CrashReloads();
    expect([reloads.next(0), reloads.next(1_000), reloads.next(2_000)]).toEqual([
      CRASH_RELOAD_MS,
      CRASH_RELOAD_MS,
      CRASH_RELOAD_MS,
    ]);
    expect(reloads.next(3_000)).toBe(57_500);
  });
});

describe('the default browser', () => {
  it('takes web links and HTML files, and holds them until the page can show them', () => {
    expect(isWebLink('https://example.com/a')).toBe(true);
    expect(isWebLink('ops-console://sessions/x')).toBe(false);
    expect(isWebPageFile('/tmp/report.html')).toBe(true);
    expect(isWebPageFile('/tmp/report.pdf')).toBe(false);
    expect(webPageFileUrl('/tmp/a b.html')).toBe('file:///tmp/a%20b.html');
    const delivered: string[] = [];
    let raised = 0;
    const links = new WebLinks(
      (url) => delivered.push(url),
      () => raised++,
    );
    links.receive('https://example.com/1');
    expect(delivered).toEqual([]);
    expect(raised).toBe(1);
    links.setReady(true);
    links.receive('https://example.com/2');
    expect(delivered).toEqual(['https://example.com/1', 'https://example.com/2']);
  });
});

describe('the Desktop app’s own settings', () => {
  it('keep the track (its build’s until chosen), the Custom frontend and the first launch, and know a fresh install', async () => {
    const dir = await temp();
    const file = path.join(dir, 'settings.json');
    const fresh = new DesktopSettings(file, '2.3.1-nightly.20261221.4');
    expect(fresh.existed).toBe(false);
    expect(fresh.channel).toBe(ReleaseChannel.Nightly);
    fresh.update({ update_channel: ReleaseChannel.Stable, custom_frontend: { kind: 'folder', path: '/x' } });
    const again = new DesktopSettings(file, '2.3.0');
    expect(again.existed).toBe(true);
    expect(again.channel).toBe(ReleaseChannel.Stable);
    expect(again.customFrontend).toEqual({ kind: 'folder', path: '/x' });
    await writeFile(file, '{ broken');
    expect(new DesktopSettings(file, '2.3.0').customFrontend).toBeNull();
  });
});
