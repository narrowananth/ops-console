import { spawn } from 'node:child_process';
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanup,
  freePort,
  install,
  type Machine,
  machine,
  makeRelease,
  openedPage,
  opsConsole,
  tempDir,
} from './helpers';

let release: string;
let nextRelease: string;
const machines: Machine[] = [];

// The launchd suite; cli-linux.test.ts drives the same commands under systemd.
const onMac = process.platform === 'darwin';

beforeAll(async () => {
  if (!onMac) return;
  [release, nextRelease] = await Promise.all([makeRelease('1.0.0'), makeRelease('1.1.0')]);
});

afterEach(async () => {
  for (const m of machines.splice(0)) await cleanup(m);
});

async function installed(): Promise<Machine> {
  const m = await machine(release, await freePort());
  machines.push(m);
  expect((await install(m)).code).toBe(0);
  return m;
}

const uid = process.getuid?.();

describe.runIf(onMac)('ops-console start', () => {
  it('writes a KeepAlive plist pointing at current, bootstraps it and returns once healthy', async () => {
    const m = await installed();
    const result = await opsConsole(m, 'start');

    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/running on http:\/\/127\.0\.0\.1:\d+/);
    const plist = await readFile(path.join(m.home, 'Library/LaunchAgents/dev.ops-console.plist'), 'utf8');
    // The daemon runs as Ops Console.app, so macOS names it Ops Console in System Settings.
    expect(plist).toContain(
      `<string>${path.join(m.installDir, 'current/Ops Console.app/Contents/MacOS/Ops Console')}</string>`,
    );
    expect(plist).toContain(`<string>${path.join(m.installDir, 'current/app/main.js')}</string>`);
    expect(plist).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(plist).toMatch(/<key>KeepAlive<\/key>\s*<true\/>/);
    // Chrome inherits the job's priority; without this the Session browser runs at 20 to 30 frames a second.
    expect(plist).toMatch(/<key>ProcessType<\/key>\s*<string>Interactive<\/string>/);
    // Keychain calls that wait for a password must not use up the thread pool the daemon's file reads share.
    expect(plist).toMatch(/<key>UV_THREADPOOL_SIZE<\/key>\s*<string>16<\/string>/);
    expect(await m.calls()).toEqual(
      expect.arrayContaining([
        `enable gui/${uid}/dev.ops-console`,
        `bootstrap gui/${uid} ${path.join(m.home, 'Library/LaunchAgents/dev.ops-console.plist')}`,
      ]),
    );
    expect((await opsConsole(m, 'status')).code).toBe(0);
  });

  it('says so and exits 0 when the daemon already runs', async () => {
    const m = await installed();
    await opsConsole(m, 'start');
    const again = await opsConsole(m, 'start');
    expect(again.code).toBe(0);
    expect(again.stdout).toMatch(/already running/);
  });

  it('waits on when one check of the new daemon fails', async () => {
    const m = await installed();
    const bin = await tempDir('bin-');
    const asked = path.join(bin, 'asked');
    await writeFile(
      path.join(bin, 'ps'),
      // The daemon asks for its own start time first; the command's first question is the one that fails.
      `#!/bin/sh
case "$(/bin/ps -o args= -p $PPID)" in *cli/ops-console.js*) ;; *) exec /bin/ps "$@" ;; esac
[ -e '${asked}' ] && exec /bin/ps "$@"
touch '${asked}'
exit 1
`,
    );
    await chmod(path.join(bin, 'ps'), 0o755);
    m.env.PATH = `${bin}:${m.env.PATH}`;

    const result = await opsConsole(m, 'start');
    expect([result.code, result.stderr]).toEqual([0, '']);
    expect((await stat(asked)).isFile()).toBe(true);
  });

  it('prints the log and fails when the port is taken', async () => {
    const m = await installed();
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(Number(m.env.OPS_CONSOLE_PORT), '127.0.0.1', resolve));
    m.env.OPS_CONSOLE_START_TIMEOUT_MS = '4000';

    const result = await opsConsole(m, 'start');

    blocker.close();
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(`port ${m.env.OPS_CONSOLE_PORT} is already in use`);
  });

  it('prints why a daemon that writes a long error did not start, and nothing an earlier one wrote', async () => {
    const m = await installed();
    await mkdir(path.dirname(m.logFile), { recursive: true });
    await writeFile(m.logFile, 'an earlier start\n');
    await writeFile(
      path.join(m.installDir, 'current/app/main.js'),
      `for (let line = 1; line <= 200; line++) console.error(line === 28 ? 'the reason' : \`line \${line}\`);\n`,
    );
    m.env.OPS_CONSOLE_START_TIMEOUT_MS = '2000';

    const result = await opsConsole(m, 'start');

    expect(result.code).toBe(1);
    const [said, ...log] = result.stderr.trimEnd().split('\n');
    expect(said).toBe(`The daemon did not answer within 2 seconds. What it wrote to ${m.logFile}:`);
    expect(log).toHaveLength(61);
    expect([log[0], log[27], log[39], log[40], log[41], log[60]]).toEqual([
      'line 1',
      'the reason',
      'line 40',
      '…',
      'line 181',
      'line 200',
    ]);
  });
});

describe.runIf(onMac)('ops-console stop and status', () => {
  it('reports pid, version, port and health while running, and exits 3 once stopped', async () => {
    const m = await installed();
    await opsConsole(m, 'start');
    const runtime = JSON.parse(await readFile(path.join(m.dataDir, 'runtime.json'), 'utf8'));

    const running = await opsConsole(m, 'status');
    expect(running.code).toBe(0);
    expect(running.stdout).toMatch(/^running/);
    expect(running.stdout).toMatch(new RegExp(`pid\\s+${runtime.pid}`));
    expect(running.stdout).toMatch(/version\s+1\.0\.0/);
    expect(running.stdout).toMatch(new RegExp(`port\\s+${m.env.OPS_CONSOLE_PORT}`));
    expect(running.stdout).toMatch(/health\s+ok/);

    const stopped = await opsConsole(m, 'stop');
    expect(stopped.code).toBe(0);
    expect(await m.calls()).toEqual(
      expect.arrayContaining([`bootout gui/${uid}/dev.ops-console`, `disable gui/${uid}/dev.ops-console`]),
    );
    const after = await opsConsole(m, 'status');
    expect(after.code).toBe(3);
    expect(after.stdout.trim()).toBe('stopped');
    await expect(stat(path.join(m.dataDir, 'runtime.json'))).rejects.toThrow(/ENOENT/);
  });

  it('prints one JSON object for scripts with --json, keeping the exit codes', async () => {
    const m = await installed();
    await opsConsole(m, 'start');
    const runtime = JSON.parse(await readFile(path.join(m.dataDir, 'runtime.json'), 'utf8'));

    const running = await opsConsole(m, 'status', '--json');
    expect(running.code).toBe(0);
    expect(JSON.parse(running.stdout)).toEqual({
      running: true,
      pid: runtime.pid,
      version: '1.0.0',
      port: Number(m.env.OPS_CONSOLE_PORT),
      health: 'ok',
      data_dir: m.dataDir,
      log_file: m.logFile,
      service: { manager: 'launchd', state: 'ok' },
      resources: expect.objectContaining({ memory: expect.any(String), disk: expect.any(String) }),
    });

    await opsConsole(m, 'stop');
    const stopped = await opsConsole(m, 'status', '--json');
    expect(stopped.code).toBe(3);
    expect(JSON.parse(stopped.stdout)).toMatchObject({
      running: false,
      pid: null,
      health: null,
      service: { manager: 'launchd', state: 'service-stopped' },
      resources: null,
    });
  });
});

describe.runIf(onMac)('ops-console doctor', () => {
  it('checks the installed console and changes nothing on a dry run', async () => {
    const m = await installed();
    await opsConsole(m, 'start');
    const calls = (await m.calls()).length;
    const result = await opsConsole(m, 'doctor', '--dry-run');
    expect(result.stdout).toMatch(/^Service +ok +launchd job dev\.ops-console is loaded$/m);
    expect(result.stdout).toMatch(/^Database +ok +.*integrity ok$/m);
    expect(result.stdout).toMatch(
      new RegExp(`^Port +ok +${m.env.OPS_CONSOLE_PORT} answers: ops-console 1\\.0\\.0`, 'm'),
    );
    // Reading the job is all it did with launchd.
    expect((await m.calls()).slice(calls).every((call) => call.startsWith('print '))).toBe(true);

    const bad = await opsConsole(m, 'doctor', '--force');
    expect(bad.code).toBe(2);
  });
});

describe.runIf(onMac)('ops-console service', () => {
  it('installs, reports, restarts and uninstalls the launchd job', async () => {
    const m = await installed();
    expect((await opsConsole(m, 'service', 'status')).stdout).toContain('  Status: not installed');

    const install = await opsConsole(m, 'service', 'install');
    expect(install.code).toBe(0);
    expect(install.stdout).toContain('Service installed · ops-console@1.0.0');
    expect(install.stdout).toContain(`Log: ${m.logFile}`);
    const again = await opsConsole(m, 'service', 'install');
    expect(again.stdout).toContain('Ops Console service is already installed with ops-console@1.0.0');

    const status = await opsConsole(m, 'service', 'status');
    expect(status.code).toBe(0);
    expect(status.stdout).toContain('  Status: installed · ops-console@1.0.0');
    expect(status.stdout).toContain(`  Logs: ${m.logFile}`);
    expect(status.stdout).not.toContain('Memory protection');

    const before = JSON.parse(await readFile(path.join(m.dataDir, 'runtime.json'), 'utf8')).pid;
    const restart = await opsConsole(m, 'service', 'restart');
    expect(restart.code).toBe(0);
    expect(restart.stdout).toContain('Restarted the Ops Console service on ops-console@1.0.0.');
    expect(JSON.parse(await readFile(path.join(m.dataDir, 'runtime.json'), 'utf8')).pid).not.toBe(before);

    expect((await opsConsole(m, 'service', 'protect')).stderr).toContain('is for Linux');
    const removed = await opsConsole(m, 'service', 'uninstall');
    expect(removed.stdout).toContain('Removed the Ops Console service.');
    expect((await opsConsole(m, 'service', 'status')).code).toBe(1);
    expect((await opsConsole(m, 'service', 'restart')).code).toBe(1);
  });
});

describe.runIf(onMac)('ops-console open', () => {
  it('opens the console through a private page, the session token on no command line and never printed', async () => {
    const m = await installed();
    await opsConsole(m, 'start');
    const { token } = JSON.parse(await readFile(path.join(m.dataDir, 'runtime.json'), 'utf8'));

    const result = await opsConsole(m, 'open');

    expect(result.code).toBe(0);
    const [opened = ''] = await m.opened();
    expect(opened).toMatch(/^-a \/Applications\/Safari\.app file:\/\/\S+\.html$/);
    expect(opened + result.stdout + result.stderr).not.toContain(token);
    const page = openedPage(opened);
    expect((await stat(page)).mode & 0o777).toBe(0o600);
    expect((await stat(path.dirname(page))).mode & 0o777).toBe(0o700);
    expect(await readFile(page, 'utf8')).toContain(
      `location.replace("http://127.0.0.1:${m.env.OPS_CONSOLE_PORT}/#token=${token}&page=%2F")`,
    );
  });

  it('opens it signed in in the browser app named, for a second browser', async () => {
    const m = await installed();
    await opsConsole(m, 'start');
    const { token } = JSON.parse(await readFile(path.join(m.dataDir, 'runtime.json'), 'utf8'));

    const result = await opsConsole(m, 'open', 'Firefox');

    expect(result.code).toBe(0);
    const [opened = ''] = await m.opened();
    expect(opened).toMatch(/^-a Firefox file:\/\/\S+\.html$/);
    expect(await readFile(openedPage(opened), 'utf8')).toContain(token);
    expect(result.stdout).toContain('in Firefox');
    expect(opened + result.stdout).not.toContain(token);
  });

  it('prints the link when no browser opens, or none is known to read the page', async () => {
    const m = await installed();
    await opsConsole(m, 'start');
    const { token } = JSON.parse(await readFile(path.join(m.dataDir, 'runtime.json'), 'utf8'));
    const link = `http://127.0.0.1:${m.env.OPS_CONSOLE_PORT}/#token=${token}`;

    m.env.FAKE_OPEN_EXIT = '1';
    const failed = await opsConsole(m, 'open');
    expect(failed.code).toBe(1);
    expect(failed.stderr).toContain(link);

    // The default browser opens no HTML files.
    m.env.FAKE_MAC_BROWSER = '';
    const unknown = await opsConsole(m, 'open');
    expect(unknown.code).toBe(0);
    expect(unknown.stdout).toContain(link);
    expect(await m.opened()).toHaveLength(1);
  });

  it('tells the operator to start the daemon when it is stopped', async () => {
    const m = await installed();
    const result = await opsConsole(m, 'open');
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('ops-console start');
    expect(await m.opened()).toEqual([]);
  });
});

describe.runIf(onMac)('ops-console logs', () => {
  it('follows the daemon log', async () => {
    const m = await installed();
    await opsConsole(m, 'start');
    // Its own process group, so the kill below reaches `tail` the way Ctrl-C does.
    const child = spawn(path.join(m.home, '.local/bin/ops-console'), ['logs'], { env: m.env, detached: true });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    const deadline = Date.now() + 5000;
    while (!output.includes('started') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    expect(output).toContain('started 1.0.0');

    await opsConsole(m, 'stop');
    while (!output.includes('stopped') && Date.now() < deadline + 5000) await new Promise((r) => setTimeout(r, 100));
    process.kill(-(child.pid ?? 0), 'SIGINT');
    expect(output).toContain('stopped');
  });
});

describe.runIf(onMac)('ops-console update', () => {
  it('installs the latest release and restarts a running daemon on it', async () => {
    const m = await installed();
    await opsConsole(m, 'start');

    m.env.OPS_CONSOLE_RELEASE_URL = `file://${nextRelease}`;
    const result = await opsConsole(m, 'update', '--yes');

    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect((await opsConsole(m, '--version')).stdout.trim()).toBe('1.1.0');
    expect((await opsConsole(m, 'status')).stdout).toMatch(/version\s+1\.1\.0/);
  });

  it('restarts through launchd once, without loading the job again', async () => {
    const m = await installed();
    await opsConsole(m, 'start');
    const before = (await m.calls()).filter((call) => call.startsWith('bootstrap')).length;

    m.env.OPS_CONSOLE_RELEASE_URL = `file://${nextRelease}`;
    expect((await opsConsole(m, 'update', '--yes')).code).toBe(0);

    const calls = await m.calls();
    expect(calls.filter((call) => call.startsWith('kickstart'))).toEqual([`kickstart -k gui/${uid}/dev.ops-console`]);
    expect(calls.filter((call) => call.startsWith('bootstrap'))).toHaveLength(before);
  });

  it('leaves a stopped daemon stopped', async () => {
    const m = await installed();
    m.env.OPS_CONSOLE_RELEASE_URL = `file://${nextRelease}`;
    expect((await opsConsole(m, 'update', '--yes')).code).toBe(0);
    expect((await opsConsole(m, '--version')).stdout.trim()).toBe('1.1.0');
    expect((await opsConsole(m, 'status')).code).toBe(3);
  });
});

describe.runIf(onMac)('ops-console uninstall', () => {
  it('stops the daemon, removes the install, plist and link, and keeps data and logs', async () => {
    const m = await installed();
    await opsConsole(m, 'start');
    const bin = path.join(m.home, '.local/bin/ops-console');

    const result = await opsConsole(m, 'uninstall');

    expect(result.code).toBe(0);
    expect(result.stdout).toContain(m.dataDir);
    expect(result.stdout).toContain(path.join(m.home, 'Library/Logs/ops-console'));
    await expect(stat(m.installDir)).rejects.toThrow(/ENOENT/);
    await expect(stat(path.join(m.home, 'Library/LaunchAgents/dev.ops-console.plist'))).rejects.toThrow(/ENOENT/);
    await expect(stat(bin)).rejects.toThrow(/ENOENT/);
    expect((await stat(path.join(m.dataDir, 'state.db'))).isFile()).toBe(true);
    expect((await stat(m.logFile)).isFile()).toBe(true);
  });
});
