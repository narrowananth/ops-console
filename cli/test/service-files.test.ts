import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DaemonSpec } from '../src/daemon-spec';
import { systemdUnit } from '../src/systemd';
import { daemonCmd, daemonVbs, taskXml } from '../src/task-scheduler';
import { tempDir } from './helpers';

const FAKES = path.join(import.meta.dirname, 'fakes');

/** A daemon whose paths and env hold what unit and batch files treat as special: spaces, %, $, quotes. */
const awkward = (dir: string): DaemonSpec => ({
  program: process.execPath,
  args: [path.join(dir, 'dump $HOME 100%.mjs')],
  env: { PATH: '/usr/bin:/bin', OPS_CONSOLE_DATA_DIR: path.join(dir, 'data "a" 50% $USER') },
  logFile: path.join(dir, 'log 1%.log'),
  workingDir: dir,
});

describe.skipIf(process.platform === 'win32')('the systemd user unit', () => {
  it('runs the daemon with its arguments, environment and log as written, through systemd quoting', async () => {
    const home = await tempDir('unit-');
    const spec = awkward(home);
    const out = path.join(home, 'seen.json');
    await writeFile(
      spec.args[0] ?? '',
      `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(out)}, JSON.stringify({ argv: process.argv.slice(1), data: process.env.OPS_CONSOLE_DATA_DIR }));
console.log('started');
`,
    );
    const unitDir = path.join(home, '.config/systemd/user');
    await mkdir(unitDir, { recursive: true });
    await writeFile(path.join(unitDir, 'ops-console.service'), systemdUnit(spec));

    const started = spawnSync(path.join(FAKES, 'systemctl'), ['--user', 'restart', 'ops-console.service'], {
      env: { ...process.env, HOME: home, FAKE_SYSTEMCTL_STATE: path.join(home, 'state') },
    });
    expect(started.status).toBe(0);
    const deadline = Date.now() + 30_000;
    let seen = '';
    while (!seen && Date.now() < deadline) {
      seen = await readFile(out, 'utf8').catch(() => '');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    expect(JSON.parse(seen)).toEqual({ argv: spec.args, data: spec.env.OPS_CONSOLE_DATA_DIR });
    expect(await readFile(spec.logFile, 'utf8')).toContain('started');
  });

  it('starts at login and again whenever the daemon stops', () => {
    const unit = systemdUnit(awkward('/home/ada'));
    expect(unit).toMatch(/^Restart=always$/m);
    expect(unit).toMatch(/^\[Install\]\nWantedBy=default\.target$/m);
  });
});

describe('the Windows task', () => {
  it('starts at the logon of the user who ran start, hidden, with no time limit, restarted on failure', () => {
    const xml = taskXml('CORP\\R&D <ada>', 'C:\\Users\\ada\\AppData\\Local\\ops-console\\daemon.vbs', 'C:\\x');

    expect(xml).toMatch(/<LogonTrigger>\s*<Enabled>true<\/Enabled>\s*<UserId>CORP\\R&amp;D &lt;ada&gt;<\/UserId>/);
    expect(xml).toMatch(/<LogonType>InteractiveToken<\/LogonType>/);
    expect(xml).toMatch(/<Hidden>true<\/Hidden>/);
    expect(xml).toMatch(/<ExecutionTimeLimit>PT0S<\/ExecutionTimeLimit>/);
    expect(xml).toMatch(/<RestartOnFailure>\s*<Interval>PT1M<\/Interval>/);
    expect(xml).toContain(
      '<Arguments>//B //NoLogo "C:\\Users\\ada\\AppData\\Local\\ops-console\\daemon.vbs"</Arguments>',
    );
  });

  it('sets the daemon environment in a batch file, keeping % literal, and appends its output to the log', () => {
    const cmd = daemonCmd({
      program: 'C:\\ops\\current\\node\\node.exe',
      args: ['C:\\ops\\current\\app\\main.js'],
      env: { PATH: 'C:\\100%\\bin;C:\\Windows', OPS_CONSOLE_DATA_DIR: 'C:\\ops\\data' },
      logFile: 'C:\\ops\\logs\\daemon.log',
      workingDir: 'C:\\ops',
    });
    const lines = cmd.split('\r\n');

    expect(lines).toContain('set "PATH=C:\\100%%\\bin;C:\\Windows"');
    expect(lines).toContain('set "OPS_CONSOLE_DATA_DIR=C:\\ops\\data"');
    expect(lines).toContain(
      '"C:\\ops\\current\\node\\node.exe" "C:\\ops\\current\\app\\main.js" >> "C:\\ops\\logs\\daemon.log" 2>&1',
    );
  });

  it('runs the batch file with no window, again each time it ends, unless the daemon was asked to stop', () => {
    const vbs = daemonVbs(
      'C:\\Users\\ada\\AppData\\Local\\ops-console\\daemon.cmd',
      'C:\\Users\\ada\\AppData\\Local\\ops-console\\data\\stop-requested',
    );
    expect(vbs).toContain(
      'If Not files.FileExists("C:\\Users\\ada\\AppData\\Local\\ops-console\\data\\stop-requested") Then shell.Run """C:\\Users\\ada\\AppData\\Local\\ops-console\\daemon.cmd""", 0, True',
    );
    expect(vbs).toMatch(/^Do\r\n[\s\S]*\r\nLoop\r\n$/m);
  });
});
