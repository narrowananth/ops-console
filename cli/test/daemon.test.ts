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

/** A daemon's health route that answers nothing sooner than `delayMs` from now, and the runtime file naming it with `pid`. */
async function daemonAnsweringAfter(delayMs: number, pid: number): Promise<void> {
  const readyAt = Date.now() + delayMs;
  const server = createServer((_request, response) => {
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
  vi.stubEnv('OPS_CONSOLE_DATA_DIR', dataDir);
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
});
