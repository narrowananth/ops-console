import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { HealthStatus } from '@ops-console/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpConnectionTester } from '../src/connections/connection-tester';
import { NpmPackages } from '../src/mcp/npm-packages';
import { fakeNpm } from './fakes/npm';
import { tempDir, writeProgram } from './helpers';

describe('McpConnectionTester', () => {
  it('says why a server that exits at start failed, with the secret hidden', async () => {
    const script = path.join(await tempDir(), 'server.js');
    await writeFile(
      script,
      [
        "console.error('starting');",
        `console.error('Fatal error: password authentication failed for user "reader" (' + process.env.DSN + ')');`,
        "console.error('  routine: auth_failed');",
        'process.exit(1);',
      ].join('\n'),
    );
    const result = await new McpConnectionTester('test').run('postgres', {
      target: `${process.execPath} ${script}`,
      env: { DSN: 'postgres://reader:hunter2@db.example.com/orders' },
    });
    expect(result.status).toBe(HealthStatus.Fail);
    expect(result.detail).toBe('Fatal error: password authentication failed for user "reader" (***)');
  });

  it('hides a short password where it stands alone, but not a short value inside a number', async () => {
    const script = path.join(await tempDir(), 'server.js');
    await writeFile(
      script,
      "console.error('MCP error -32001: Request timed out for redis://u:' + process.env.REDIS_PWD + '@db.example.com'); process.exit(1);",
    );
    const result = await new McpConnectionTester('test').run('redis', {
      target: `${process.execPath} ${script}`,
      env: { REDIS_HOST: 'db.example.com', REDIS_PORT: '6379', REDIS_DB: '0', REDIS_PWD: 'pw12' },
    });
    expect(result.detail).toBe('MCP error -32001: Request timed out for redis://u:***@***');
  });
});

describe('McpConnectionTester errors', () => {
  it('leaves no part of a connection string that a long error is cut inside', async () => {
    const script = path.join(await tempDir(), 'server.js');
    await writeFile(
      script,
      "console.error('Error: ' + 'x'.repeat(200) + ' ' + process.env.MDB_URI + ' did not answer'); process.exit(1);",
    );
    const password = 'dummyA1-dummyB2-dummyC3';
    const hosts = 'db-0.example.com:27017,db-1.example.com:27017,db-2.example.com:27017';
    const result = await new McpConnectionTester('test').run('mongodb', {
      target: `${process.execPath} ${script}`,
      env: { MDB_URI: `mongodb://app:${password}@${hosts}/orders?replicaSet=rs0&authSource=admin` },
    });
    expect(result.detail).toMatch(/^Error: x{200} \*\*\* did not answer$/);
  });
});

describe('McpConnectionTester answers', () => {
  async function serverAnswering(text: string) {
    const script = path.join(await tempDir(), 'server.mjs');
    await writeFile(
      script,
      `import { McpServer } from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/server/mcp.js'))};
import { StdioServerTransport } from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/server/stdio.js'))};
const server = new McpServer({ name: 'fake', version: '1.0.0' });
server.registerTool('read', {}, () => ({ content: [{ type: 'text', text: ${JSON.stringify(text)} }] }));
await server.connect(new StdioServerTransport());`,
    );
    return { target: `${process.execPath} ${script}`, env: {}, ping: { tool: 'read', args: {} } };
  }

  it('fails a Firebase read that answers only an error, as the missing database does, and passes a null read', async () => {
    const missing = await new McpConnectionTester('test').run(
      'firebase',
      await serverAnswering('{\n  "error" : "404 Not Found"\n}\n'),
    );
    expect(missing).toMatchObject({ status: HealthStatus.Fail, detail: '404 Not Found' });
    const empty = await new McpConnectionTester('test').run('firebase', await serverAnswering('null'));
    expect(empty.status).toBe(HealthStatus.Ok);
  });
});

describe('McpConnectionTester pool', () => {
  /** A server that counts its starts in a file, and answers `ping` with a pid. */
  async function counting() {
    const dir = await tempDir();
    const starts = path.join(dir, 'starts');
    const script = path.join(dir, 'server.mjs');
    await writeFile(
      script,
      `import { appendFileSync } from 'node:fs';
import { McpServer } from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/server/mcp.js'))};
import { StdioServerTransport } from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/server/stdio.js'))};
appendFileSync(${JSON.stringify(starts)}, 'x');
const server = new McpServer({ name: 'fake', version: '1.0.0' });
server.registerTool('ping', {}, () => ({ content: [{ type: 'text', text: 'pong' }] }));
await server.connect(new StdioServerTransport());`,
    );
    const launch = { target: `${process.execPath} ${script}`, env: { DSN: 'a' }, ping: { tool: 'ping', args: {} } };
    return { launch, count: async () => (await readFile(starts, 'utf8').catch(() => '')).length };
  }

  it('starts the server once for repeat checks of one Connection, and again after it is forgotten', async () => {
    const { launch, count } = await counting();
    const tester = new McpConnectionTester('test');
    try {
      expect((await tester.run('postgres', launch, 'one')).status).toBe(HealthStatus.Ok);
      expect((await tester.run('postgres', launch, 'one')).status).toBe(HealthStatus.Ok);
      expect(await count()).toBe(1);
      await tester.forget('one');
      expect((await tester.run('postgres', launch, 'one')).status).toBe(HealthStatus.Ok);
      expect(await count()).toBe(2);
    } finally {
      await tester.close();
    }
  });

  it('starts a new server when the Connection’s launch changed, and starts one per check without a pool', async () => {
    const { launch, count } = await counting();
    const tester = new McpConnectionTester('test');
    try {
      await tester.run('postgres', launch, 'one');
      await tester.run('postgres', { ...launch, env: { DSN: 'b' } }, 'one');
      expect(await count()).toBe(2);
      await tester.run('postgres', launch);
      await tester.run('postgres', launch);
      expect(await count()).toBe(4);
    } finally {
      await tester.close();
    }
  });

  it('fails the check, and starts nothing, while every release of the server’s package is too new', async () => {
    const fake = fakeNpm();
    fake.state.published = { '1.0.0': Date.now() - 1000 };
    const tester = new McpConnectionTester('test', undefined, new NpmPackages(await tempDir(), { npm: fake.npm }));
    const result = await tester.run('postgres', { target: 'npx -y @bytebase/dbhub@latest', env: {} });
    expect(result.status).toBe(HealthStatus.Fail);
    expect(result.detail).toContain('npx -y @bytebase/dbhub@<version>');
  });

  it('stops a kept server after it sits idle', async () => {
    const { launch, count } = await counting();
    const tester = new McpConnectionTester('test', 100);
    await tester.run('postgres', launch, 'one');
    await new Promise((resolve) => setTimeout(resolve, 400));
    await tester.run('postgres', launch, 'one');
    expect(await count()).toBe(2);
    await tester.close();
  });
});

describe('McpConnectionTester of npx servers', () => {
  const TARGET = 'npx -y @bytebase/dbhub@latest --transport stdio';
  const ping = { tool: 'ping', args: {} };
  afterEach(() => vi.unstubAllEnvs());

  /** A package whose bin is an MCP server that logs each start's arguments, and dies at start `failures` times first. */
  async function installed(failures: number) {
    const dir = await tempDir();
    const starts = path.join(dir, 'starts');
    const server = path.join(dir, 'server.mjs');
    await writeFile(
      server,
      `import { appendFileSync, readFileSync } from 'node:fs';
import { McpServer } from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/server/mcp.js'))};
import { StdioServerTransport } from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/server/stdio.js'))};
appendFileSync(${JSON.stringify(starts)}, JSON.stringify(process.argv.slice(2)) + '\\n');
if (readFileSync(${JSON.stringify(starts)}, 'utf8').split('\\n').length <= ${failures + 1}) {
  console.error("Error: Cannot find module 'iconv-lite'");
  process.exit(1);
}
const server = new McpServer({ name: 'fake', version: '1.0.0' });
server.registerTool('ping', {}, () => ({ content: [{ type: 'text', text: 'pong' }] }));
await server.connect(new StdioServerTransport());`,
    );
    const fake = fakeNpm({ script: () => `import(${JSON.stringify(`file://${server}`)});` });
    const tester = new McpConnectionTester('test', undefined, new NpmPackages(await tempDir(), { npm: fake.npm }));
    const started = async () =>
      (await readFile(starts, 'utf8').catch(() => ''))
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    return { tester, fake, started, dir, server };
  }

  it('starts the installed package, so a check starts what a run starts', async () => {
    const { tester, fake, started } = await installed(0);
    const result = await tester.run('postgres', { target: TARGET, env: {}, ping });
    expect(result.status).toBe(HealthStatus.Ok);
    expect(await started()).toEqual([['--transport', 'stdio']]);
    expect(fake.state.installs).toBe(1);
    await tester.close();
  });

  it.skipIf(process.platform === 'win32')('starts a server that npx fetches itself, as a run does', async () => {
    const { tester, started, dir, server } = await installed(0);
    await writeProgram(
      path.join(dir, 'cli.js'),
      `#!/usr/bin/env node\nimport(${JSON.stringify(`file://${server}`)});\n`,
    );
    await writeFile(
      path.join(dir, 'package.json'),
      '{ "name": "example-server", "version": "1.0.0", "bin": "cli.js" }',
    );
    const home = await tempDir();
    await writeFile(path.join(home, '.npmrc'), 'offline=true\n');
    vi.stubEnv('HOME', home);
    const target = `npx -y --package=${dir} example-server --port 1`;
    const result = await tester.run('postgres', { target, env: {}, ping });
    expect(result).toMatchObject({ status: HealthStatus.Ok });
    expect(await started()).toEqual([['--port', '1']]);
    await tester.close();
  });

  it('leaves uvx alone', async () => {
    const { tester, fake } = await installed(0);
    await tester.run('clickhouse', { target: 'uvx mcp-clickhouse', env: {}, ping });
    expect(fake.calls).toEqual([]);
  });

  it('installs again and starts once more when the server dies at start for a missing module', async () => {
    const { tester, fake, started } = await installed(1);
    const result = await tester.run('postgres', { target: TARGET, env: {}, ping });
    expect(result.status).toBe(HealthStatus.Ok);
    expect(await started()).toHaveLength(2);
    expect(fake.state.installs).toBe(2);
    await tester.close();
  });

  it('retries only once and says why the second start failed', async () => {
    const { tester, fake, started } = await installed(5);
    const result = await tester.run('postgres', { target: TARGET, env: {}, ping });
    expect(result).toMatchObject({ status: HealthStatus.Fail, detail: "Error: Cannot find module 'iconv-lite'" });
    expect(await started()).toHaveLength(2);
    expect(fake.state.installs).toBe(2);
  });
});
