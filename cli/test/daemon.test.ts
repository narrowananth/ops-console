import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from './helpers';

const servers: Server[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  vi.unstubAllEnvs();
  vi.resetModules();
});

/**
 * A daemon's health route that answers nothing sooner than `delayMs` from now, the runtime file naming it with `pid`,
 * and the lock. The Authorization header of each request it gets is in `tokens`.
 */
async function daemonAnsweringAfter(delayMs: number, pid: number, lock: string | null = `${pid}\n`) {
  const readyAt = Date.now() + delayMs;
  const tokens: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    tokens.push(request.headers.authorization);
    setTimeout(
      () => {
        response.setHeader('content-type', 'application/json');
        response.end(
          JSON.stringify({ data: { status: 'ok', version: '1.3.0', started_at: new Date().toISOString() } }),
        );
      },
      Math.max(0, readyAt - Date.now()),
    );
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const dataDir = await tempDir('ops-console-daemon-');
  const { port } = server.address() as AddressInfo;
  await writeFile(
    path.join(dataDir, 'runtime.json'),
    JSON.stringify({ pid, port, token: 't', version: '1.3.0', started_at: new Date().toISOString() }),
  );
  if (lock !== null) await writeFile(path.join(dataDir, 'daemon.lock'), lock);
  vi.stubEnv('OPS_CONSOLE_DATA_DIR', dataDir);
  return { dataDir, tokens };
}

/** The pid of a process that has already exited. */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', '']);
  await new Promise((resolve) => child.once('exit', resolve));
  return child.pid as number;
}

describe('the running daemon', () => {
  it('waits for a live daemon busy in its first seconds instead of calling it stopped', async () => {
    await daemonAnsweringAfter(3000, process.pid);
    const { runningDaemon } = await import('../src/daemon');
    expect(await runningDaemon(0)).toBeNull();
    expect(await runningDaemon(15_000)).toMatchObject({ pid: process.pid });
  }, 30_000);

  it('calls a daemon whose process is gone stopped at once, whatever the patience', async () => {
    await daemonAnsweringAfter(3000, await deadPid());
    const { runningDaemon } = await import('../src/daemon');
    const started = Date.now();
    expect(await runningDaemon(15_000)).toBeNull();
    expect(Date.now() - started).toBeLessThan(5000);
  }, 30_000);

  it('sends nothing to the port of a daemon that crashed, though another program answers there', async () => {
    const { tokens } = await daemonAnsweringAfter(0, await deadPid());
    const { runningDaemon } = await import('../src/daemon');
    expect(await runningDaemon()).toBeNull();
    expect(tokens).toEqual([]);
  });

  it.each([
    // The start time in ms, then Linux's ticks since boot: no process runs since 2020, or since the first tick.
    ['took the pid after a crash', () => `${process.pid}\n${Date.parse('2020-01-01T00:00:00Z')}\n1\n`],
    ['is not the one the lock names', () => `${process.ppid}\n`],
    ['holds no lock', () => null],
  ])('sends nothing when the live process %s', async (_case, lock) => {
    const { tokens } = await daemonAnsweringAfter(0, process.pid, lock());
    const { runningDaemon } = await import('../src/daemon');
    expect(await runningDaemon()).toBeNull();
    expect(tokens).toEqual([]);
  });

  // Linux reads /proc and starts no program for it.
  it.skipIf(process.platform === 'linux')('sends nothing when the OS cannot say when the process started', async () => {
    const { dataDir, tokens } = await daemonAnsweringAfter(0, process.pid, `${process.pid}\n${Date.now()}\n`);
    // No `ps` and no PowerShell there.
    vi.stubEnv('PATH', dataDir);
    const { runningDaemon } = await import('../src/daemon');
    await expect(runningDaemon()).rejects.toThrow(/Could not check that process \d+ is the Ops Console daemon/);
    expect(tokens).toEqual([]);
  });

  it('knows the holder by the start time a daemon writes in its lock', async () => {
    const startedAt = Date.now() - Math.round(process.uptime() * 1000);
    await daemonAnsweringAfter(0, process.pid, `${process.pid}\n${startedAt}\n`);
    const { runningDaemon } = await import('../src/daemon');
    expect(await runningDaemon()).toMatchObject({ pid: process.pid });
  });
});
