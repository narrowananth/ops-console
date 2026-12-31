import { spawnSync } from 'node:child_process';
import { readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DaemonSpec } from '../src/daemon-spec';
import { alive } from '../src/service';
import { type Elevate, type TaskStep, taskSchedulerFor } from '../src/task-scheduler';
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
    // A daemon with health and the stop route, as the real one serves them; with FAKE_DAEMON_DEAF it has no stop route,
    // as a daemon from before it, or a hung one, answers.
    await writeFile(
      script,
      `import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const data = process.env.OPS_CONSOLE_DATA_DIR;
const server = createServer((request, response) => {
  if (request.url === '/api/daemon/stop' && request.method === 'POST' && !process.env.FAKE_DAEMON_DEAF) {
    writeFileSync(path.join(data, 'stop-requested'), '');
    response.writeHead(202).end();
    setTimeout(() => process.exit(0), 100);
    return;
  }
  response.writeHead(request.url === '/api/health' ? 200 : 404).end('{}');
});
server.listen(0, '127.0.0.1', () => {
  mkdirSync(data, { recursive: true });
  writeFileSync(path.join(data, 'daemon.lock'), process.pid + '\\n');
  const { port } = server.address();
  const runtime = { pid: process.pid, port, version: '1.0.0', started_at: '', token: 't' };
  writeFileSync(path.join(data, 'runtime.json'), JSON.stringify(runtime));
  console.log('started in', process.cwd(), 'for', data);
});
`,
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
    const deadline = Date.now() + 30_000;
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

  /** UAC as the tests see it: the steps run as given, or the prompt is refused. Every elevation is recorded. */
  const uac = (refuse = false) => {
    const asked: TaskStep[][] = [];
    const elevate: Elevate = (steps) => {
      asked.push(steps);
      if (refuse) return { ok: false, refused: true, output: '' };
      let ok = true;
      for (const step of steps) {
        if (!('schtasks' in step)) continue;
        const result = spawnSync('schtasks', step.schtasks);
        if (step.must && result.status !== 0) ok = false;
      }
      return { ok, refused: false, output: '' };
    };
    return { elevate, asked };
  };
  const runLevel = async () => {
    const task = JSON.parse(await readFile(path.join(dir, 'schtasks/task.json'), 'utf8'));
    return /<RunLevel>(\w+)<\/RunLevel>/.exec(task.xml)?.[1];
  };

  it('admin on registers the task with highest privileges through one UAC prompt, and runs it', async () => {
    const { elevate, asked } = uac();
    const manager = taskSchedulerFor(path.join(dir, 'daemon.cmd'), () => spec, elevate);
    await manager.load();

    const result = await manager.setAdmin(true);

    expect(result.ok).toBe(true);
    expect(asked).toHaveLength(1);
    expect(await runLevel()).toBe('HighestAvailable');
    expect(manager.elevated()).toBe(true);
    expect(alive(await daemonPid())).toBe(true);
  });

  it('keeps highest privileges when an update restarts the task, asking the daemon to stop with no UAC prompt', async () => {
    const { elevate, asked } = uac();
    const manager = taskSchedulerFor(path.join(dir, 'daemon.cmd'), () => spec, elevate);
    await manager.setAdmin(true);
    await logged();
    const before = await daemonPid();

    expect((await manager.restart()).ok).toBe(true);

    expect(await runLevel()).toBe('HighestAvailable');
    expect(asked).toHaveLength(1);
    expect(alive(before)).toBe(false);
    expect(alive(await daemonPid())).toBe(true);
  });

  it('stops an elevated daemon by asking it, with no UAC prompt, and start clears the stop so it runs again', async () => {
    const { elevate, asked } = uac();
    const manager = taskSchedulerFor(path.join(dir, 'daemon.cmd'), () => spec, elevate);
    await manager.setAdmin(true);
    await logged();
    const pid = await daemonPid();
    const stopFile = path.join(spec.env.OPS_CONSOLE_DATA_DIR ?? '', 'stop-requested');

    await manager.unload();

    expect(asked).toHaveLength(1);
    expect(alive(pid)).toBe(false);
    expect((await stat(stopFile)).isFile()).toBe(true);

    expect((await manager.load()).ok).toBe(true);
    await expect(stat(stopFile)).rejects.toThrow(/ENOENT/);
    expect(alive(await daemonPid())).toBe(true);
  });

  it('ends an elevated daemon through UAC when it does not answer the stop', async () => {
    spec.env.FAKE_DAEMON_DEAF = '1';
    const { elevate, asked } = uac();
    const manager = taskSchedulerFor(path.join(dir, 'daemon.cmd'), () => spec, elevate);
    await manager.setAdmin(true);
    await logged();
    const pid = await daemonPid();

    await manager.unload();

    expect(asked).toHaveLength(2);
    expect(alive(pid)).toBe(false);
  });

  it('admin off registers it with least privilege again', async () => {
    const { elevate } = uac();
    const manager = taskSchedulerFor(path.join(dir, 'daemon.cmd'), () => spec, elevate);
    await manager.setAdmin(true);

    expect((await manager.setAdmin(false)).ok).toBe(true);

    expect(await runLevel()).toBe('LeastPrivilege');
    expect(manager.elevated()).toBe(false);
  });

  it('says UAC refused and leaves the task and its daemon as they were when the operator says no', async () => {
    const manager = taskSchedulerFor(path.join(dir, 'daemon.cmd'), () => spec, uac(true).elevate);
    await manager.load();
    await logged();
    const running = await daemonPid();

    const result = await manager.setAdmin(true);

    expect(result).toMatchObject({ ok: false, refused: true });
    expect(result.output).toBe('Windows did not allow administrator access (UAC refused)');
    expect(await runLevel()).toBe('LeastPrivilege');
    expect(alive(running)).toBe(true);
  });
});
