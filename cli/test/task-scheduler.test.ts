import { readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DaemonSpec } from '../src/daemon-spec';
import { alive } from '../src/service';
import { taskSchedulerFor } from '../src/task-scheduler';
import { tempDir } from './helpers';

const FAKES = path.join(import.meta.dirname, 'fakes');

// The Windows service manager against a fake schtasks, on any host that runs its script: Windows finds only a real
// schtasks.exe, so there the release workflow starts and stops the installed console under Task Scheduler instead.
describe.skipIf(process.platform === 'win32')('the Windows task', () => {
  const savedPath = process.env.PATH;
  let dir: string;
  let spec: DaemonSpec;

  beforeEach(async () => {
    dir = await realpath(await tempDir('task-'));
    process.env.PATH = `${FAKES}${path.delimiter}${process.env.PATH}`;
    process.env.FAKE_SCHTASKS_STATE = path.join(dir, 'schtasks');
    // A daemon that says what it was started with, then runs until it is ended.
    const script = path.join(dir, 'daemon.mjs');
    await writeFile(
      script,
      "console.log('started in', process.cwd(), 'for', process.env.OPS_CONSOLE_DATA_DIR);\nsetInterval(() => {}, 1000);\n",
    );
    spec = {
      program: process.execPath,
      args: [script],
      env: { PATH: '/usr/bin:/bin', OPS_CONSOLE_DATA_DIR: path.join(dir, 'data 100%') },
      logFile: path.join(dir, 'logs/daemon.log'),
      workingDir: dir,
    };
  });

  afterEach(async () => {
    const pid = Number(await readFile(path.join(dir, 'schtasks/pid'), 'utf8').catch(() => '0'));
    if (pid > 0 && alive(pid)) process.kill(pid, 'SIGKILL');
    process.env.PATH = savedPath;
    delete process.env.FAKE_SCHTASKS_STATE;
  });

  const logged = async () => {
    const deadline = Date.now() + 5000;
    let log = '';
    while (!log.includes('started') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      log = await readFile(spec.logFile, 'utf8').catch(() => '');
    }
    return log;
  };
  const daemonPid = async () => Number(await readFile(path.join(dir, 'schtasks/pid'), 'utf8'));
  const query = async () => (await readFile(path.join(dir, 'schtasks/task.json'), 'utf8').catch(() => null)) !== null;

  it('registers the task and runs the daemon with its environment, folder and log', async () => {
    const manager = taskSchedulerFor(path.join(dir, 'daemon.cmd'), () => spec);

    const result = await manager.load();

    expect(result.ok).toBe(true);
    expect(await logged()).toContain(`started in ${dir} for ${path.join(dir, 'data 100%')}`);
  });

  it('ends the daemon on stop and leaves the task disabled, so login does not start it', async () => {
    const manager = taskSchedulerFor(path.join(dir, 'daemon.cmd'), () => spec);
    await manager.load();
    await logged();
    const pid = await daemonPid();

    await manager.unload();

    expect(alive(pid)).toBe(false);
    const task = JSON.parse(await readFile(path.join(dir, 'schtasks/task.json'), 'utf8'));
    expect(task.enabled).toBe(false);
  });

  it('starts again after a stop, and uninstall deletes the task and its scripts', async () => {
    const manager = taskSchedulerFor(path.join(dir, 'daemon.cmd'), () => spec);
    await manager.load();
    await manager.unload();

    expect((await manager.load()).ok).toBe(true);
    expect(alive(await daemonPid())).toBe(true);

    await manager.remove();

    expect(await query()).toBe(false);
    await expect(stat(path.join(dir, 'daemon.cmd'))).rejects.toThrow(/ENOENT/);
    await expect(stat(path.join(dir, 'daemon.vbs'))).rejects.toThrow(/ENOENT/);
  });
});
