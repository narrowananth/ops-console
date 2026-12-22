import { writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cli } from './admin-daemon';
import { tempDir } from './helpers';

/** A daemon answering `GET /api/mcp-clients` as the spec gives it, the policy allowing outside MCP clients or not. */
async function fakeDaemon(allowed: boolean) {
  const server: Server = createServer((request, response) => {
    response.writeHead(request.headers.authorization === 'Bearer t0ken' ? 200 : 401, {
      'Content-Type': 'application/json',
    });
    if (request.url === '/api/health') {
      response.end(JSON.stringify({ data: { status: 'ok', version: '1.0.0', started_at: '' } }));
      return;
    }
    response.end(
      JSON.stringify({
        data: [],
        meta: {
          url: 'http://127.0.0.1:4545/mcp',
          allowed,
          message: allowed ? null : "Example Corp's policy does not allow outside MCP clients.",
        },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const dataDir = await tempDir('mcp-data-');
  await writeFile(
    path.join(dataDir, 'runtime.json'),
    JSON.stringify({
      pid: process.pid,
      port: (server.address() as AddressInfo).port,
      version: '1.0.0',
      started_at: '',
      token: 't0ken',
    }),
  );
  servers.push(server);
  return dataDir;
}

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

describe('ops-console mcp url', () => {
  it('prints the MCP URL alone on stdout', async () => {
    const result = await cli(await fakeDaemon(true), ['mcp', 'url']);
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe('http://127.0.0.1:4545/mcp');
    expect(result.stderr).toContain('?tools=deferred');
  });

  it('says the policy turned outside MCP clients off and exits 1', async () => {
    const result = await cli(await fakeDaemon(false), ['mcp', 'url']);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('does not allow outside MCP clients');
  });

  it('takes url only', async () => {
    expect((await cli(await fakeDaemon(true), ['mcp'])).code).toBe(2);
    expect((await cli(await fakeDaemon(true), ['mcp', 'token'])).code).toBe(2);
  });
});
