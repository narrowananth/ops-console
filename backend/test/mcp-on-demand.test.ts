import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HANDOVER_FLAG } from '../src/keychain/handover';
import { runMcpExec } from '../src/mcp/launcher';
import { NpmPackages } from '../src/mcp/npm-packages';
import { argvHash, onDemandPlaces, readKept, TOOLS_TTL_MS, writeStartList } from '../src/mcp/on-demand';
import { FakeKeychain } from './fakes/keychain';
import { tempDir } from './helpers';

// A slow disk: a launcher that ends before the tools it keeps are written loses them for the next Session.
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  const rename: typeof fs.rename = async (...args) => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    await fs.rename(...args);
  };
  return { ...fs, rename };
});

const SERVER = path.join(import.meta.dirname, 'fakes', 'mcp-stdio-server.mjs');
const tool = (name: string) => ({ name, description: `${name} tool`, inputSchema: { type: 'object' } });

type Reply = { id?: unknown; method?: string; result?: Record<string, unknown>; error?: { message: string } };

/** Claude Code's side of the launcher: it writes requests to its stdin and reads the lines it prints. */
class FakeAgent {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly got: Reply[] = [];
  private next = 1;
  private held = '';
  private readonly waits = new Map<unknown, (reply: Reply) => void>();

  constructor() {
    this.stdout.on('data', (chunk: Buffer) => {
      this.held += chunk.toString();
      for (let at = this.held.indexOf('\n'); at !== -1; at = this.held.indexOf('\n')) {
        const reply = JSON.parse(this.held.slice(0, at)) as Reply;
        this.held = this.held.slice(at + 1);
        this.got.push(reply);
        this.waits.get(reply.id)?.(reply);
      }
    });
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<Reply> {
    const id = this.next++;
    const answered = new Promise<Reply>((resolve) => this.waits.set(id, resolve));
    this.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return answered;
  }

  async handshake(): Promise<Reply> {
    const init = await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'claude-code', version: '1' },
    });
    this.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    return init;
  }
}

let dir: string;
let places: ReturnType<typeof onDemandPlaces>;
let log: string;
let toolsFile: string;
let slowFile: string;
let argv: string[];

beforeEach(async () => {
  dir = await tempDir();
  places = onDemandPlaces(dir);
  log = path.join(dir, 'starts.log');
  toolsFile = path.join(dir, 'tools.json');
  slowFile = path.join(dir, 'slow');
  argv = [process.execPath, SERVER, log, toolsFile, slowFile];
  await writeFile(log, '');
  await writeFile(toolsFile, JSON.stringify([tool('query')]));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const starts = async () => (await readFile(log, 'utf8')).split('\n').filter(Boolean).length;

/** One agent session through the launcher; `talk` runs while it is up, then the agent ends its stdin. */
async function session(talk: (agent: FakeAgent) => Promise<void>): Promise<{ code: number; agent: FakeAgent }> {
  const agent = new FakeAgent();
  const running = runMcpExec(
    ['pg', '--', ...argv],
    new FakeKeychain(),
    path.join(dir, 'files'),
    path.join(dir, HANDOVER_FLAG),
    new NpmPackages(path.join(dir, 'packages')),
    { places, io: agent },
  );
  await talk(agent);
  agent.stdin.end();
  return { code: await running, agent };
}

describe('on-demand MCP servers', () => {
  it('starts a server it has no tools for, and keeps its tools without its command', async () => {
    await session(async (agent) => {
      await agent.handshake();
      expect((await agent.request('tools/list')).result?.tools).toEqual([tool('query')]);
    });
    expect(await starts()).toBe(1);
    const kept = await readKept(places.toolsDir, 'pg', argvHash(argv));
    expect(kept?.tools).toEqual([tool('query')]);
    const file = await readFile(path.join(places.toolsDir, 'pg.json'), 'utf8');
    expect(file).not.toContain(toolsFile);
  });

  it('answers from the kept tools without starting the server, and starts it for the first call', async () => {
    await session((agent) =>
      agent
        .handshake()
        .then(() => agent.request('tools/list'))
        .then(() => {}),
    );
    await session(async (agent) => {
      expect((await agent.handshake()).result?.serverInfo).toEqual({ name: 'fake', version: '1' });
      expect((await agent.request('tools/list')).result?.tools).toEqual([tool('query')]);
      expect(await starts()).toBe(1);
      const called = await agent.request('tools/call', { name: 'query', arguments: {} });
      expect(called.result?.content).toEqual([{ type: 'text', text: 'called query' }]);
      expect(await starts()).toBe(2);
    });
  });

  it('starts a server on the Start with every Session list at once', async () => {
    await session((agent) =>
      agent
        .handshake()
        .then(() => agent.request('tools/list'))
        .then(() => {}),
    );
    await writeStartList(places.startList, ['pg']);
    await session((agent) => agent.handshake().then(() => {}));
    expect(await starts()).toBe(2);
  });

  it('tells a running Session when the server lists other tools than the kept ones', async () => {
    await session((agent) =>
      agent
        .handshake()
        .then(() => agent.request('tools/list'))
        .then(() => {}),
    );
    await writeFile(toolsFile, JSON.stringify([tool('query'), tool('explain')]));
    await session(async (agent) => {
      await agent.handshake();
      await agent.request('tools/call', { name: 'query', arguments: {} });
      await vi.waitFor(() => expect(agent.got.map((one) => one.method)).toContain('notifications/tools/list_changed'));
      expect((await agent.request('tools/list')).result?.tools).toEqual([tool('query'), tool('explain')]);
    });
    expect((await readKept(places.toolsDir, 'pg', argvHash(argv)))?.tools).toEqual([tool('query'), tool('explain')]);
  });

  it('answers a call with an error when the server does not start in time, and starts it again in the background', async () => {
    vi.stubEnv('MCP_TIMEOUT', '700');
    await session((agent) =>
      agent
        .handshake()
        .then(() => agent.request('tools/list'))
        .then(() => {}),
    );
    await writeFile(slowFile, '');
    await session(async (agent) => {
      await agent.handshake();
      const call = agent.request('tools/call', { name: 'query', arguments: {} });
      await vi.waitFor(async () => expect(await starts()).toBe(2));
      await rm(slowFile);
      expect((await call).error?.message).toBe('pg did not start: it did not answer within 1 s');
      await vi.waitFor(async () => expect(await starts()).toBe(3));
      const again = await agent.request('tools/call', { name: 'query', arguments: {} });
      expect(again.result?.content).toEqual([{ type: 'text', text: 'called query' }]);
      expect(await starts()).toBe(3);
    });
  });

  it('starts a server that exited between calls again with the next call', async () => {
    await session((agent) =>
      agent
        .handshake()
        .then(() => agent.request('tools/list'))
        .then(() => {}),
    );
    const { code } = await session(async (agent) => {
      await agent.handshake();
      void agent.request('tools/call', { name: 'crash', arguments: {} });
      await vi.waitFor(async () => expect(await starts()).toBe(2));
      await new Promise((resolve) => setTimeout(resolve, 200));
      const called = await agent.request('tools/call', { name: 'query', arguments: {} });
      expect(called.result?.content).toEqual([{ type: 'text', text: 'called query' }]);
      expect(await starts()).toBe(3);
    });
    expect(code).toBe(0);
  });

  it('leaves no listener on the agent stdin once it ends', async () => {
    await session((agent) =>
      agent
        .handshake()
        .then(() => agent.request('tools/list'))
        .then(() => {}),
    );
    for (const _ of [1, 2]) {
      const { agent } = await session(async (one) => {
        await one.handshake();
        await one.request('tools/call', { name: 'query', arguments: {} });
      });
      expect(agent.stdin.listenerCount('data')).toBe(0);
      expect(agent.stdin.listenerCount('end')).toBe(0);
    }
  });

  it('lists the tools anew once the kept ones are older than four hours, or another command listed them', async () => {
    await session((agent) =>
      agent
        .handshake()
        .then(() => agent.request('tools/list'))
        .then(() => {}),
    );
    const hash = argvHash(argv);
    expect(await readKept(places.toolsDir, 'pg', hash, Date.now() + TOOLS_TTL_MS + 1)).toBeNull();
    expect(await readKept(places.toolsDir, 'pg', argvHash([...argv, 'more']))).toBeNull();
  });
});
