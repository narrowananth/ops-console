import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONSOLE_BRIDGE_ENV, runConsoleToolsBridge } from '../src/agent/console-tools-bridge';
import { BRIDGE_ENV, runHostedBridge } from '../src/mcp/hosted-bridge';
import { PROCESS_ID_VAR, writeBrowserScript } from '../src/processes/terminal-browser';
import { tempDir } from './helpers';

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.unstubAllEnvs();
});

/**
 * The data folder of a daemon that crashed: since then another program took its port, and the OS gave its pid to a
 * process that started later, which this test's own process stands in for. `asked` is what reached the port.
 */
async function crashed(ticks = ''): Promise<{ dir: string; runtimeFile: string; asked: string[] }> {
  const asked: string[] = [];
  const other = createServer((request, response) => {
    asked.push(`${request.method} ${request.url} ${request.headers.authorization}`);
    response.end('{"data":{}}');
  });
  await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
  stops.push(() => other.close());
  const dir = await tempDir();
  const runtimeFile = path.join(dir, 'runtime.json');
  const { port } = other.address() as AddressInfo;
  const started_at = new Date(1).toISOString();
  await writeFile(
    runtimeFile,
    JSON.stringify({ pid: process.pid, port, version: '1.0.0', started_at, token: 'dummy-token' }),
  );
  await writeFile(path.join(dir, 'daemon.lock'), `${process.pid}\n1\n${ticks}\n`);
  return { dir, runtimeFile, asked };
}

describe('the port of a crashed daemon gets no token', () => {
  it('from the Hosted bridge, which says the console is not running', async () => {
    const { runtimeFile, asked } = await crashed();
    const log = new PassThrough();
    const env = { [BRIDGE_ENV.key]: 'dummy-key', [BRIDGE_ENV.runtime]: runtimeFile };
    const args = ['tracker', 'http', 'http://127.0.0.1:9/mcp'];
    expect(await runHostedBridge(args, env, new PassThrough(), new PassThrough(), log)).toBe(1);
    expect(String(log.read())).toContain('Ops Console is not running');
    expect(asked).toEqual([]);
  });

  it('from the Console tools bridge, which says the console is not running', async () => {
    const { runtimeFile, asked } = await crashed();
    const input = new PassThrough();
    const output = new PassThrough();
    const env = { [CONSOLE_BRIDGE_ENV.key]: 'dummy-key', [CONSOLE_BRIDGE_ENV.runtime]: runtimeFile };
    const exited = runConsoleToolsBridge(env, input, output);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })}\n`);
    const [answer] = await once(output, 'data');
    expect(String(answer)).toContain('Ops Console is not running');
    input.end();
    await exited;
    expect(asked).toEqual([]);
  });

  it.runIf(process.platform !== 'win32')('and a bridge says so when the OS cannot tell when it started', async () => {
    const { dir, runtimeFile, asked } = await crashed();
    const log = new PassThrough();
    const env = { [BRIDGE_ENV.key]: 'dummy-key', [BRIDGE_ENV.runtime]: runtimeFile };
    const args = ['tracker', 'http', 'http://127.0.0.1:9/mcp'];
    // No `ps` in this folder.
    vi.stubEnv('PATH', dir);
    expect(await runHostedBridge(args, env, new PassThrough(), new PassThrough(), log)).toBe(1);
    const said = String(log.read());
    expect(said).toContain(`Could not check that process ${process.pid} is the Ops Console daemon`);
    expect(said).not.toContain('not running');
    expect(asked).toEqual([]);
  });

  it.runIf(process.platform !== 'win32')("from a terminal's `$BROWSER`", async () => {
    const { dir, runtimeFile, asked } = await crashed('1');
    const script = await writeBrowserScript(dir, runtimeFile);
    if (script === null) throw new Error('no $BROWSER program');
    const run = promisify(execFile)(script, ['http://localhost:5173/'], { env: { [PROCESS_ID_VAR]: 'proc_1' } });
    await expect(run).rejects.toMatchObject({ code: 1, stderr: 'Ops Console is not running\n' });
    expect(asked).toEqual([]);
  });
});
