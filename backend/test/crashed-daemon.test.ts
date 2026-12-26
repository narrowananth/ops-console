import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { CONSOLE_BRIDGE_ENV, runConsoleToolsBridge } from '../src/agent/console-tools-bridge';
import { CHALLENGE_HEADER, daemonProof, PROOF_HEADER, provenRuntime } from '../src/common/daemon-proof';
import { BRIDGE_ENV, runHostedBridge } from '../src/mcp/hosted-bridge';
import { PROCESS_ID_VAR, writeBrowserScript } from '../src/processes/terminal-browser';
import { startTestDaemon, tempDir } from './helpers';

const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/**
 * The data folder of a daemon that crashed: since then another program took its port, and the OS gave its pid to a
 * process that started later, which this test's own process stands in for. `asked` is what reached the port, whose
 * program answers a challenge as well as it can without the token.
 */
async function crashed(ticks = ''): Promise<{ dir: string; runtimeFile: string; asked: string[] }> {
  const asked: string[] = [];
  const other = createServer((request, response) => {
    asked.push(`${request.method} ${request.url} ${request.headers.authorization}`);
    response.setHeader(PROOF_HEADER, daemonProof('a-guess', String(request.headers[CHALLENGE_HEADER])));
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

/** What a bridge asks before it sends anything of the operator's. */
const CHALLENGE = 'GET /api/health undefined';

describe('the port of a crashed daemon gets no token', () => {
  it('from the Hosted bridge, which says the console is not running', async () => {
    const { runtimeFile, asked } = await crashed();
    const log = new PassThrough();
    const env = { [BRIDGE_ENV.key]: 'dummy-key', [BRIDGE_ENV.runtime]: runtimeFile };
    const args = ['tracker', 'http', 'http://127.0.0.1:9/mcp'];
    expect(await runHostedBridge(args, env, new PassThrough(), new PassThrough(), log)).toBe(1);
    expect(String(log.read())).toContain('Ops Console is not running');
    expect(asked).toEqual([CHALLENGE]);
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
    expect(asked).toEqual([CHALLENGE]);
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

describe('a daemon proves itself to a bridge', () => {
  it('with the token in its runtime file, and not with the one an earlier start left', async () => {
    const dataDir = await tempDir();
    const daemon = await startTestDaemon({ dataDir });
    stops.push(() => daemon.stop());
    const runtimeFile = path.join(dataDir, 'runtime.json');
    const runtime = await provenRuntime(runtimeFile);
    expect(runtime).toMatchObject({ port: daemon.port, token: daemon.token });

    await writeFile(runtimeFile, JSON.stringify({ ...runtime, token: 'token-of-an-earlier-start' }));
    expect(await provenRuntime(runtimeFile)).toBeNull();
  });

  it('in the refusal of a request with no token, which stays refused', async () => {
    const daemon = await startTestDaemon();
    stops.push(() => daemon.stop());
    const refused = await fetch(`${daemon.url}/api/health`, { headers: { [CHALLENGE_HEADER]: 'one' } });
    expect(refused.status).toBe(401);
    expect(refused.headers.get(PROOF_HEADER)).toBe(daemonProof(daemon.token, 'one'));
    expect((await fetch(`${daemon.url}/api/health`)).headers.has(PROOF_HEADER)).toBe(false);
  });
});
