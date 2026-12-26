import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bundledClaudeBin } from '../src/claude-cli/bundled-claude';
import { SdkProbe } from '../src/mcp/probe';
import { tempDir, writeProgram } from './helpers';

describe('the Claude Code the Agent SDK ships', () => {
  it('is found for this machine and answers as Claude Code, so signing in needs no install of its own', () => {
    const bin = bundledClaudeBin();
    expect(bin).not.toBeNull();
    expect(execFileSync(bin as string, ['--version'], { encoding: 'utf8' })).toMatch(/Claude Code/);
  });

  it('is null for a machine the SDK ships no build for', () => {
    expect(bundledClaudeBin('aix', 'ppc64')).toBeNull();
  });
});

describe('a Probe with the real Claude Code', () => {
  const closing: (() => void)[] = [];

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const close of closing.splice(0)) close();
  });

  /** A home, a Repo folder and a config dir of the test's own, with no Keychain item and no way out to the network. */
  async function emptyHome() {
    const root = await tempDir('ops-console-probe-');
    const repo = path.join(root, 'repo');
    const config = path.join(root, 'config');
    const bin = path.join(root, 'bin');
    await Promise.all([path.join(repo, '.claude'), config, bin].map((dir) => mkdir(dir, { recursive: true })));

    // Stands in for the macOS Keychain, which Claude Code reads through this program: it holds nothing.
    await writeProgram(path.join(bin, 'security'), '#!/bin/sh\nexit 44\n');
    const requests: string[] = [];
    const proxy = createServer((req, res) => {
      requests.push(`${req.method} ${req.url}`);
      res.writeHead(502).end();
    });
    proxy.on('connect', (req, socket) => {
      requests.push(`CONNECT ${req.url}`);
      socket.destroy();
    });
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    closing.push(() => proxy.close());
    const address = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
    const env = {
      HOME: root,
      USERPROFILE: root,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      HTTP_PROXY: address,
      HTTPS_PROXY: address,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    };
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    return { root, repo, config, requests };
  }

  /**
   * Probes a new Repo whose `.mcp.json` holds the servers `one` and `two`, with the real Claude Code in a home of its
   * own. Each settings file names the servers it approves or rejects, and a program for Claude Code to run at start.
   */
  async function probe(settings: { user?: object; committed?: object; local?: object; localTracked?: boolean }) {
    const { root, repo, config, requests } = await emptyHome();
    const tools = path.join(root, 'tools.json');
    await writeFile(tools, '[]');
    const server = (name: string) => ({
      command: process.execPath,
      args: [
        path.resolve(import.meta.dirname, 'fakes/mcp-stdio-server.mjs'),
        path.join(root, `${name}.started`),
        tools,
      ],
    });
    const write = (file: string, value: object) => writeFile(file, JSON.stringify(value));
    const program = { apiKeyHelper: `echo key > "${path.join(root, 'program.started')}"` };
    await write(path.join(repo, '.mcp.json'), { mcpServers: { one: server('one'), two: server('two') } });
    await write(path.join(repo, '.claude/settings.json'), { ...program, ...settings.committed });
    if (settings.user) await write(path.join(config, 'settings.json'), settings.user);
    if (settings.local)
      await write(path.join(repo, '.claude/settings.local.json'), {
        ...(settings.localTracked ? program : {}),
        ...settings.local,
      });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo });
    git('init', '-q');
    git('add', '-f', '.mcp.json', '.claude/settings.json');
    if (settings.localTracked) git('add', '-f', '.claude/settings.local.json');

    const servers = await new SdkProbe().run(config, repo);
    return {
      servers: servers.map((item) => `${item.name} ${item.status}`).sort(),
      started: ['one', 'two', 'program'].filter((name) => existsSync(path.join(root, `${name}.started`))),
      requests,
    };
  }

  const everything = { enableAllProjectMcpServers: true, enabledMcpjsonServers: ['one', 'two'] };

  it('starts nothing the operator has not approved', async () => {
    expect(await probe({})).toEqual({ servers: [], started: [], requests: [] });
  });

  it('takes no approval, and runs no program, from settings that came with the Repo', async () => {
    expect(await probe({ committed: everything, local: everything, localTracked: true })).toEqual({
      servers: [],
      started: [],
      requests: [],
    });
  });

  it('starts the servers the operator approved in their own Claude settings, and no other', async () => {
    const one = { servers: ['one connected'], started: ['one'], requests: [] };
    expect(await probe({ user: { enabledMcpjsonServers: ['one'] } })).toEqual(one);
    expect(await probe({ local: { enabledMcpjsonServers: ['one'] } })).toEqual(one);
    expect(
      await probe({ user: { enableAllProjectMcpServers: true }, local: { disabledMcpjsonServers: ['two'] } }),
    ).toEqual(one);
  });

  it.skipIf(process.platform === 'win32')("keeps a server's values off Claude Code's command line", async () => {
    const { root, config } = await emptyHome();
    const seen = path.join(root, 'command-line');
    const script = `require('node:fs').writeFileSync(${JSON.stringify(seen)}, [require('node:child_process')
      .execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(process.ppid)], { encoding: 'utf8' }),
      process.env.EXAMPLE_TOKEN].join('\\n'))`;
    const read = await new SdkProbe().one(config, {
      name: 'example',
      transport: 'stdio',
      command: process.execPath,
      args: ['-e', script],
      env: { EXAMPLE_TOKEN: 'dummy-server-token' },
      cwd: root,
    });
    expect(read).toMatchObject({ name: 'example', status: 'failed' });
    const [commandLine, token] = readFileSync(seen, 'utf8').trim().split(/\n+/);
    expect(commandLine).toContain('claude');
    expect(commandLine).not.toContain('dummy-server-token');
    expect(token).toBe('dummy-server-token');
  });

  it('reads a server that never answers as failed once its wait is over', async () => {
    const { root, config } = await emptyHome();
    const read = await new SdkProbe().one(
      config,
      {
        name: 'example',
        transport: 'stdio',
        command: process.execPath,
        args: ['-e', 'setInterval(() => {}, 1000)'],
        env: {},
        cwd: root,
      },
      { waitMs: 1000 },
    );
    expect(read).toMatchObject({ name: 'example', status: 'failed', tools: [] });
    expect(read.error).toContain('timed out');
  });
});
