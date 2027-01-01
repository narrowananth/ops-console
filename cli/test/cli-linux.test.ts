import { spawn } from 'node:child_process';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanup,
  freePort,
  HOST_ARCH,
  install,
  type Machine,
  machine,
  makeRelease,
  openedPage,
  opsConsole,
} from './helpers';

// The CLI picks its service manager from the OS it runs on; this is the Linux suite, cli.test.ts the Mac's.
const onLinux = process.platform === 'linux';

let release: string;
let nextRelease: string;
const machines: Machine[] = [];

beforeAll(async () => {
  if (!onLinux) return;
  [release, nextRelease] = await Promise.all([
    makeRelease('1.0.0', HOST_ARCH, 'linux'),
    makeRelease('1.1.0', HOST_ARCH, 'linux'),
  ]);
});

afterEach(async () => {
  for (const m of machines.splice(0)) await cleanup(m);
});

async function installed(env: NodeJS.ProcessEnv = {}): Promise<Machine> {
  const m = await machine(release, await freePort());
  Object.assign(m.env, { FAKE_UNAME_S: 'Linux', FAKE_UNAME_M: process.arch === 'arm64' ? 'aarch64' : 'x86_64' }, env);
  machines.push(m);
  expect((await install(m)).code).toBe(0);
  return m;
}

const unitFile = (m: Machine) => path.join(m.home, '.config/systemd/user/ops-console.service');
const runtime = async (m: Machine) => JSON.parse(await readFile(path.join(m.dataDir, 'runtime.json'), 'utf8'));

describe.runIf(onLinux)('on Linux with a systemd user manager', () => {
  it('writes the unit, enables and starts it, and returns once the daemon answers', async () => {
    const m = await installed();

    const result = await opsConsole(m, 'start');

    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/running on http:\/\/127\.0\.0\.1:\d+/);
    expect(result.stdout).not.toContain('login');
    expect(await m.calls()).toEqual(expect.arrayContaining(['--user enable ops-console.service']));
    expect(await readFile(unitFile(m), 'utf8')).toContain(path.join(m.installDir, 'current/app/main.js'));
    expect(await readFile(m.logFile, 'utf8')).toContain('started 1.0.0');
    // The log holds what commands print, so no other user of the machine may open its folder.
    expect((await stat(path.dirname(m.logFile))).mode & 0o777).toBe(0o700);
    expect((await opsConsole(m, 'status')).code).toBe(0);
  });

  it("hands the desktop session's display and bus to the user manager, so the daemon reaches the desktop", async () => {
    const m = await installed({ DISPLAY: ':1', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' });
    delete m.env.WAYLAND_DISPLAY;
    delete m.env.XAUTHORITY;

    expect((await opsConsole(m, 'start')).code).toBe(0);

    const jobEnv = JSON.parse(await readFile(path.join(m.home, '.fake-systemctl/job-env.json'), 'utf8'));
    expect(jobEnv).toMatchObject({ DISPLAY: ':1', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' });
    expect(jobEnv).not.toHaveProperty('XAUTHORITY');
  });

  it('imports the session again when update restarts the unit', async () => {
    const m = await installed({ DISPLAY: ':1' });
    await opsConsole(m, 'start');
    m.env.DISPLAY = ':2';

    m.env.OPS_CONSOLE_RELEASE_URL = `file://${nextRelease}`;
    expect((await opsConsole(m, 'update', '--yes')).code).toBe(0);

    const jobEnv = JSON.parse(await readFile(path.join(m.home, '.fake-systemctl/job-env.json'), 'utf8'));
    expect(jobEnv.DISPLAY).toBe(':2');
  });

  it('stops and disables the unit, and status then says stopped', async () => {
    const m = await installed();
    await opsConsole(m, 'start');

    expect((await opsConsole(m, 'stop')).code).toBe(0);

    expect(await m.calls()).toEqual(
      expect.arrayContaining(['--user stop ops-console.service', '--user disable ops-console.service']),
    );
    const after = await opsConsole(m, 'status');
    expect(after.code).toBe(3);
    expect(after.stdout.trim()).toBe('stopped');
  });

  it('restarts a running daemon on the new version after update', async () => {
    const m = await installed();
    await opsConsole(m, 'start');

    m.env.OPS_CONSOLE_RELEASE_URL = `file://${nextRelease}`;
    const result = await opsConsole(m, 'update', '--yes');

    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect((await opsConsole(m, 'status')).stdout).toMatch(/version\s+1\.1\.0/);
  });

  it('removes the unit, the install and the link on uninstall, and keeps data and logs', async () => {
    const m = await installed();
    await opsConsole(m, 'start');

    const result = await opsConsole(m, 'uninstall');

    expect(result.code).toBe(0);
    expect(result.stdout).toContain(m.dataDir);
    await expect(stat(unitFile(m))).rejects.toThrow(/ENOENT/);
    await expect(stat(m.installDir)).rejects.toThrow(/ENOENT/);
    await expect(stat(path.join(m.home, '.local/bin/ops-console'))).rejects.toThrow(/ENOENT/);
    expect((await stat(path.join(m.dataDir, 'state.db'))).isFile()).toBe(true);
    expect((await stat(m.logFile)).isFile()).toBe(true);
  });
});

describe.runIf(onLinux)('on Linux with no systemd user manager', () => {
  it('runs the daemon on its own, says it will not start at login, and stop ends it', async () => {
    const m = await installed({ FAKE_SYSTEMCTL_NO_MANAGER: '1' });

    const started = await opsConsole(m, 'start');

    expect(started.code).toBe(0);
    expect(started.stdout).toMatch(/running on http:\/\/127\.0\.0\.1:\d+/);
    expect(started.stdout).toContain('will not start at login');
    await expect(stat(unitFile(m))).rejects.toThrow(/ENOENT/);
    const { pid } = await runtime(m);
    expect(Number(await readFile(path.join(m.dataDir, 'daemon.pid'), 'utf8'))).toBe(pid);

    expect((await opsConsole(m, 'stop')).code).toBe(0);

    expect((await opsConsole(m, 'status')).code).toBe(3);
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it('starts the new version in place of the old one on update', async () => {
    const m = await installed({ FAKE_SYSTEMCTL_NO_MANAGER: '1' });
    await opsConsole(m, 'start');
    const before = (await runtime(m)).pid;

    m.env.OPS_CONSOLE_RELEASE_URL = `file://${nextRelease}`;
    expect((await opsConsole(m, 'update', '--yes')).code).toBe(0);

    expect((await opsConsole(m, 'status')).stdout).toMatch(/version\s+1\.1\.0/);
    expect(() => process.kill(before, 0)).toThrow();
  });

  it('leaves alone a process that took over the pid of a daemon gone since', async () => {
    const m = await installed({ FAKE_SYSTEMCTL_NO_MANAGER: '1' });
    const stranger = spawn('sleep', ['30']);
    await mkdir(m.dataDir, { recursive: true });
    await writeFile(path.join(m.dataDir, 'daemon.pid'), `${stranger.pid}\n`);

    expect((await opsConsole(m, 'stop')).code).toBe(0);

    expect(stranger.exitCode).toBeNull();
    stranger.kill();
  });
});

describe.runIf(onLinux)('ops-console open on Linux', () => {
  it('opens the console through a private page with xdg-open, the token on no command line and never printed', async () => {
    const m = await installed();
    await opsConsole(m, 'start');
    const { token } = await runtime(m);
    const entries = path.join(m.home, '.local/share/applications');
    await mkdir(entries, { recursive: true });
    await writeFile(path.join(entries, 'browser.desktop'), '[Desktop Entry]\nExec=browser %u\n');

    const result = await opsConsole(m, 'open');

    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    const [opened = ''] = await m.opened();
    expect(opened).toMatch(/^file:\/\/\S+\.html$/);
    expect(opened + result.stdout + result.stderr).not.toContain(token);
    expect((await stat(openedPage(opened))).mode & 0o777).toBe(0o600);
    expect(await readFile(openedPage(opened), 'utf8')).toContain(token);
  });

  it('opens a web address without the browser’s own messages, and says so when none opens', async () => {
    const m = await installed();
    const url = 'http://localhost:5173/';
    expect(await opsConsole(m, 'browser', 'open', url)).toEqual({ code: 0, stdout: '', stderr: '' });
    expect(await m.opened()).toEqual([url]);

    m.env.FAKE_OPEN_EXIT = '3';
    expect(await opsConsole(m, 'browser', 'open', url)).toEqual({
      code: 3,
      stdout: '',
      stderr: `The browser did not open ${url}.\n`,
    });
  });

  it('runs the browser program named with the page', async () => {
    const m = await installed();
    await opsConsole(m, 'start');
    const { token } = await runtime(m);

    const result = await opsConsole(m, 'open', 'firefox');

    expect(result.code).toBe(0);
    const deadline = Date.now() + 30_000;
    while ((await m.opened()).length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    const [opened = ''] = await m.opened();
    expect(opened).toMatch(/^firefox file:\/\/\S+\.html$/);
    expect(await readFile(openedPage(opened), 'utf8')).toContain(token);
    expect(result.stdout).toContain('in firefox');
  });
});
