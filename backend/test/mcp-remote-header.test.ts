import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CONNECTOR_SERVERS, ConnectorId, jenkinsServer, McpTransport } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { splitCommand } from '../src/mcp/command-line';
import { launcherArgv, unwrapLauncher } from '../src/mcp/launcher';
import { tempDir } from './helpers';

const run = promisify(execFile);
const MARKER = 'rnd_header-proof-6Hk2Qx9Vb3Lw';
const EXEC = path.resolve(import.meta.dirname, 'fakes/header-exec.ts');

type Seen = { method: string; url: string; authorization: string | undefined };

/**
 * Enough of MCP's streamable HTTP at `route` for a client to initialize and list tools, recording each request's header.
 * With `refuse`, every request to `route` answers 401, as a server that turns the header away does.
 */
async function standIn(route: string, refuse = false): Promise<{ url: string; seen: Seen[]; close(): Promise<void> }> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    seen.push({ method: req.method ?? '', url: req.url ?? '', authorization: req.headers.authorization });
    if (refuse && req.url === route) {
      res.writeHead(401, { 'content-type': 'text/plain' }).end('Unauthorized');
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' }).end();
      return;
    }
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const message = JSON.parse(body) as { id?: number; method: string; params?: { protocolVersion?: string } };
      if (message.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      const result =
        message.method === 'initialize'
          ? {
              protocolVersion: message.params?.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: 'header-stand-in', version: '1' },
            }
          : { tools: [] };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}${route}`,
    seen,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const one of open.splice(0)) await one.close().catch(() => {});
});

/** The package comes from the real registry; with it unreachable nothing is proved, so nothing is claimed. */
const registryAnswers = async () =>
  (await run('npm', ['view', 'mcp-remote', 'version'], { timeout: 20_000 }).catch(() => null)) !== null;

/**
 * The server's words as `claude mcp add` is given them and `mcp-exec` reads them back, started through the launcher with
 * `header` as its Keychain item holds it. Answers the client and what the server printed on stderr.
 */
async function launched(name: string, target: string, header: string) {
  const packages = await tempDir(`${name}-packages-`);
  const authDir = await tempDir(`${name}-mcp-auth-`);
  const [command, ...args] = splitCommand(target);
  const [launcher, launcherArgs] = launcherArgv('/opt/ops-console', name, command as string, args);
  const wrapped = unwrapLauncher(launcher, launcher, launcherArgs);
  expect(wrapped).toMatchObject({ name, command: 'npx' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', EXEC, packages, name, header, wrapped?.command as string, ...(wrapped?.args ?? [])],
    env: { ...getDefaultEnvironment(), MCP_REMOTE_CONFIG_DIR: authDir },
    stderr: 'pipe',
  });
  const output = { stderr: '' };
  transport.stderr?.on('data', (chunk: Buffer) => {
    output.stderr = (output.stderr + chunk.toString()).slice(-20_000);
  });
  return { client: new Client({ name: `${name}-header-proof`, version: '1' }), transport, output, authDir, wrapped };
}

async function filesHold(dir: string, text: string): Promise<boolean> {
  for (const file of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (file.isFile() && (await readFile(path.join(file.parentPath, file.name), 'utf8')).includes(text)) return true;
  }
  return false;
}

describe('the Render server through the real launcher and the real mcp-remote', () => {
  it('sends Authorization: Bearer <key> to the server, from the env var, and prints the key nowhere', async (context) => {
    if (!(await registryAnswers())) return context.skip();
    const server = await standIn('/mcp');
    open.push(server);

    const spec = CONNECTOR_SERVERS[ConnectorId.Render] as { target: string };
    const target = `${spec.target.replace('https://mcp.render.com/mcp', server.url)} --allow-http`;
    const { client, transport, output, authDir, wrapped } = await launched('render', target, `Bearer ${MARKER}`);
    // The env var reference reaches the launcher untouched: nothing before mcp-remote expands it.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: mcp-remote's own variable reference, not a template
    expect(wrapped?.args).toContain('Authorization:${RENDER_AUTH}');
    try {
      await client.connect(transport);
      expect(await client.listTools()).toEqual({ tools: [] });
    } finally {
      await client.close().catch(() => {});
    }

    // Every call to the MCP address, the first one included, carried the header with the env var's value. The
    // client's probe of the OAuth discovery document is not one and sends none.
    const calls = server.seen.filter((request) => request.url === '/mcp');
    expect(calls.map((request) => request.method)).toContain('POST');
    for (const request of calls) expect(request.authorization, request.method).toBe(`Bearer ${MARKER}`);
    // What mcp-remote prints for Claude Code, and keeps in its own folder, holds no key.
    expect(output.stderr).not.toContain(MARKER);
    expect(await filesHold(authDir, MARKER)).toBe(false);
  }, 240_000);
});

describe('the Jenkins server command', () => {
  it("reaches the plugin's streamable endpoint under the Jenkins path, with the header from its env var", () => {
    expect(jenkinsServer('https://ci.example.com/jenkins')).toEqual({
      name: 'jenkins',
      transport: McpTransport.Stdio,
      target:
        // biome-ignore lint/suspicious/noTemplateCurlyInString: mcp-remote's own variable reference, not a template
        'npx -y mcp-remote https://ci.example.com/jenkins/mcp-server/mcp --transport http-only --no-oauth --header Authorization:${JENKINS_AUTH}',
    });
    expect(jenkinsServer('https://ci.example.com').name).toBe(CONNECTOR_SERVERS[ConnectorId.Jenkins]?.name);
  });

  it('lets mcp-remote reach a plain http Jenkins, on this Mac or not, and an https one without the flag', () => {
    for (const url of ['http://localhost:8080', 'http://127.0.0.1:8080', 'http://ci.example.com']) {
      expect(splitCommand(jenkinsServer(url).target), url).toContain('--allow-http');
    }
    expect(splitCommand(jenkinsServer('https://ci.example.com').target)).not.toContain('--allow-http');
  });
});

describe('the Jenkins server through the real launcher and the real mcp-remote', () => {
  const TOKEN = 'jnk_header-proof-3Rt8Wq1Zp6Ys';
  const header = `Basic ${Buffer.from(`ops:${TOKEN}`).toString('base64')}`;

  it('sends Authorization: Basic to <url>/mcp-server/mcp over plain http, and prints the token nowhere', async (context) => {
    if (!(await registryAnswers())) return context.skip();
    const server = await standIn('/jenkins/mcp-server/mcp');
    open.push(server);
    const base = server.url.replace('/mcp-server/mcp', '');
    const { client, transport, output, authDir } = await launched('jenkins', jenkinsServer(base).target, header);
    try {
      await client.connect(transport);
      expect(await client.listTools()).toEqual({ tools: [] });
    } finally {
      await client.close().catch(() => {});
    }
    const calls = server.seen.filter((request) => request.url === '/jenkins/mcp-server/mcp');
    expect(calls.map((request) => request.method)).toContain('POST');
    for (const request of calls) expect(request.authorization, request.method).toBe(header);
    // With http-only and no OAuth, nothing else is asked: no SSE fallback, no OAuth discovery.
    expect(server.seen.every((request) => request.url === '/jenkins/mcp-server/mcp')).toBe(true);
    expect(output.stderr).not.toContain(TOKEN);
    expect(output.stderr).not.toContain(header);
    expect(await filesHold(authDir, TOKEN)).toBe(false);
  }, 240_000);

  it('ends the start with an error when Jenkins refuses the token, with no sign-in to wait on', async (context) => {
    if (!(await registryAnswers())) return context.skip();
    const server = await standIn('/mcp-server/mcp', true);
    open.push(server);
    const base = server.url.replace('/mcp-server/mcp', '');
    const { client, transport, output } = await launched('jenkins', jenkinsServer(base).target, header);
    try {
      await expect(client.connect(transport)).rejects.toThrow();
    } finally {
      await client.close().catch(() => {});
    }
    // The refusal is named on stderr, and no OAuth discovery started a sign-in.
    expect(output.stderr).toMatch(/401|unauthori[sz]ed/i);
    expect(output.stderr).not.toContain(TOKEN);
    expect(server.seen.some((request) => request.url.includes('.well-known'))).toBe(false);
  }, 240_000);
});
