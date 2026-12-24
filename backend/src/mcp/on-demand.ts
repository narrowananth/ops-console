import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { z } from 'zod';

/**
 * On-demand stdio MCP servers. `mcp-exec` answers an agent's `initialize` and `tools/list` from the tools the server
 * listed last time, and starts the server only when a call needs it. A server on the Start with every Session list,
 * or one with no tools kept yet, starts at once, as before; its answers then fill the kept list. The list keeps tool
 * names, descriptions and schemas only: the command and its values stay out of it, under a hash of the argv.
 */

/** How long a server's kept tools answer for it; after that it starts at once and lists them anew. */
export const TOOLS_TTL_MS = 4 * 60 * 60 * 1000;

/** Set in a process's env to start every server at once, as the daemon's Probe does to see each one really start. */
export const START_NOW_ENV = 'OPS_CONSOLE_MCP_START_NOW';

const keptSchema = z.object({
  at: z.number(),
  argv: z.string(),
  initialize: z.record(z.string(), z.unknown()),
  tools: z.array(z.unknown()),
});
export type KeptTools = z.infer<typeof keptSchema>;

const startListSchema = z.object({ servers: z.array(z.string()) });

/** Where the kept tools and the Start with every Session list live: under the data folder, beside `mcp-files`. */
export type OnDemandPlaces = { toolsDir: string; startList: string };

export const onDemandPlaces = (dataDir: string): OnDemandPlaces => ({
  toolsDir: path.join(dataDir, 'mcp-tools'),
  startList: path.join(dataDir, 'mcp-start-with-session.json'),
});

/** A hash of the server's argv: kept tools answer only for the command they were listed by. */
export const argvHash = (argv: string[]): string => createHash('sha256').update(JSON.stringify(argv)).digest('hex');

const keptFile = (dir: string, name: string) => path.join(dir, `${encodeURIComponent(name)}.json`);

/** The server's kept tools, or null when there are none, they are older than `TOOLS_TTL_MS` or another argv listed them. */
export async function readKept(dir: string, name: string, argv: string, now = Date.now()): Promise<KeptTools | null> {
  const text = await readFile(keptFile(dir, name), 'utf8').catch(() => null);
  if (text === null) return null;
  const parsed = keptSchema.safeParse(safeJson(text));
  if (!parsed.success || parsed.data.argv !== argv || now - parsed.data.at > TOOLS_TTL_MS) return null;
  return parsed.data;
}

async function writeKept(dir: string, name: string, kept: KeptTools): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = keptFile(dir, name);
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(kept), { mode: 0o600 });
  await rename(temp, file);
}

/** The servers that start with every Session; a missing or unreadable list is none. */
export async function readStartList(file: string): Promise<string[]> {
  const parsed = startListSchema.safeParse(safeJson(await readFile(file, 'utf8').catch(() => '')));
  return parsed.success ? parsed.data.servers : [];
}

export async function writeStartList(file: string, servers: string[]): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ servers: [...new Set(servers)].sort() }));
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

type Message = { id?: string | number | null; method?: string; params?: unknown; result?: unknown; error?: unknown };

const parse = (line: string): Message | null => {
  const value = safeJson(line);
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Message) : null;
};

/**
 * Calls `each` for every whole line `stream` sends; MCP's stdio transport is one JSON message per line. Returns what
 * removes the listener, so a stream that outlives the server, such as the launcher's own stdin, keeps none.
 */
export function eachLine(stream: Readable, each: (line: string) => void): () => void {
  let held = '';
  const onData = (chunk: Buffer | string) => {
    held += chunk.toString();
    let at = held.indexOf('\n');
    while (at !== -1) {
      const line = held.slice(0, at).replace(/\r$/, '');
      held = held.slice(at + 1);
      if (line.trim() !== '') each(line);
      at = held.indexOf('\n');
    }
  };
  stream.on('data', onData);
  return () => stream.off('data', onData);
}

/** Calls `each` once `stream` ends; returns what removes the listener. */
function onEnd(stream: Readable, each: () => void): () => void {
  stream.once('end', each);
  return () => stream.off('end', each);
}

/** A started server: its stdin and stdout, its exit code once it ends, and what stops it. */
export type Started = { stdin: Writable; stdout: Readable; exited: Promise<number>; stop: () => void };

/**
 * Watches the agent's messages and the server's answers as they pass, and keeps the server's `initialize` answer and
 * its whole tool list (one page, no cursor) for the next start.
 */
export class ToolsWatch {
  private initializeId: Message['id'] | undefined;
  private listId: Message['id'] | undefined;
  private initialize: Record<string, unknown> | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(
    private readonly dir: string,
    private readonly name: string,
    private readonly argv: string,
  ) {}

  /** The server's `initialize` answer, when the launcher gave the agent the kept one. */
  seed(initialize: Record<string, unknown>): void {
    this.initialize = initialize;
  }

  fromAgent(message: Message | null): void {
    if (message?.method === 'initialize') this.initializeId = message.id;
    const cursor = (message?.params as { cursor?: unknown } | undefined)?.cursor;
    if (message?.method === 'tools/list' && cursor === undefined) this.listId = message.id;
  }

  async fromServer(message: Message | null): Promise<void> {
    if (message === null || message.id === undefined || message.result === undefined) return;
    if (message.id === this.initializeId) this.initialize = message.result as Record<string, unknown>;
    if (message.id !== this.listId) return;
    await this.keep(message.result);
  }

  /** Keeps a `tools/list` answer when it is the whole list. */
  async keep(result: unknown): Promise<void> {
    const list = result as { tools?: unknown; nextCursor?: unknown };
    if (!Array.isArray(list.tools) || list.nextCursor !== undefined || this.initialize === null) return;
    const kept = { at: Date.now(), argv: this.argv, initialize: this.initialize, tools: list.tools };
    this.writing = this.writing.then(() => writeKept(this.dir, this.name, kept)).catch(() => {});
    await this.writing;
  }

  /** Resolves once the list it is writing is on disk: the launcher's process ends right after its server. */
  written(): Promise<void> {
    return this.writing;
  }
}

type Agent = { stdin: Readable; stdout: Writable };

/** Passes every message both ways, watching them for the tool list. Resolves with the server's exit code. */
export async function passThrough(agent: Agent, server: Started, watch: ToolsWatch): Promise<number> {
  const detach = [
    eachLine(agent.stdin, (line) => {
      watch.fromAgent(parse(line));
      server.stdin.write(`${line}\n`);
    }),
    onEnd(agent.stdin, () => server.stdin.end()),
    eachLine(server.stdout, (line) => {
      agent.stdout.write(`${line}\n`);
      void watch.fromServer(parse(line));
    }),
  ];
  const code = await server.exited;
  for (const off of detach) off();
  agent.stdin.pause();
  return code;
}

/** The ids the launcher's own requests go under, which no agent uses. */
const OWN_INIT = 'ops-console-on-demand-initialize';
const OWN_LIST = 'ops-console-on-demand-tools';

/** How long a server gets to answer `initialize`: Claude Code's own `MCP_TIMEOUT`, else 30 seconds. */
export function startupMs(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env.MCP_TIMEOUT);
  return Number.isFinite(value) && value > 0 ? value : 30_000;
}

/**
 * Answers `initialize`, `tools/list` and `ping` from the kept tools, and starts the server with the first message that
 * needs it: it is initialized as the agent initialized the launcher, then gets that message and every one after.
 *
 * Once it answers, the launcher lists its tools itself; a list that differs from the kept one is kept and the agent
 * gets `notifications/tools/list_changed`, so a running Session sees the new tools. A server that exits, or does not
 * start, answers the waiting requests with an error; one that does not answer within `startupMs` is stopped and
 * started once more in the background, so the next call finds it ready. A server that exits between calls is started
 * again by the next one. Resolves once the agent ends, with the last server's exit code.
 */
export async function serveOnDemand(
  agent: Agent,
  kept: KeptTools,
  start: () => Started,
  watch: ToolsWatch,
  name: string,
  options: { startupMs?: number } = {},
): Promise<number> {
  const limit = options.startupMs ?? startupMs();
  let tools = kept.tools;
  watch.seed(kept.initialize);
  const send = (message: object) => agent.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  let agentInit: Message | null = null;
  type Instance = { started: Started; ready: boolean; detach: () => void };
  let current: Instance | null = null;
  let retryLeft = true;
  let lastCode = 0;
  const waiting: string[] = [];
  let ended = false;
  let finish: (code: number) => void = () => {};
  const done = new Promise<number>((resolve) => {
    finish = resolve;
  });

  const fail = (why: string) => {
    for (const line of waiting.splice(0)) {
      const message = parse(line);
      if (message?.id !== undefined && message.method !== undefined)
        send({ id: message.id, error: { code: -32603, message: `${name} did not start: ${why}` } });
    }
  };

  const startServer = () => {
    const started = start();
    const instance: Instance = { started, ready: false, detach: () => {} };
    current = instance;
    const timer = setTimeout(() => {
      if (instance.ready || current !== instance) return;
      current = null;
      started.stop();
      fail(`it did not answer within ${Math.round(limit / 1000)} s`);
      if (retryLeft && !ended) {
        retryLeft = false;
        startServer();
      }
    }, limit);
    timer.unref?.();
    instance.detach = eachLine(started.stdout, (line) => {
      const message = parse(line);
      if (!instance.ready && message?.id === OWN_INIT) {
        if (message.result === undefined) return;
        instance.ready = true;
        retryLeft = true;
        clearTimeout(timer);
        watch.seed(message.result as Record<string, unknown>);
        started.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
        started.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: OWN_LIST, method: 'tools/list', params: {} })}\n`);
        for (const one of waiting.splice(0)) started.stdin.write(`${one}\n`);
        if (ended) started.stdin.end();
        return;
      }
      if (message?.id === OWN_LIST) {
        const listed = (message.result as { tools?: unknown } | undefined)?.tools;
        if (Array.isArray(listed) && JSON.stringify(listed) !== JSON.stringify(tools)) {
          tools = listed;
          void watch.keep(message.result);
          send({ method: 'notifications/tools/list_changed' });
        }
        return;
      }
      agent.stdout.write(`${line}\n`);
      void watch.fromServer(message);
    });
    const params = (agentInit?.params as Record<string, unknown> | undefined) ?? {
      protocolVersion: kept.initialize.protocolVersion,
      capabilities: {},
      clientInfo: { name: 'ops-console', version: '1' },
    };
    started.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: OWN_INIT, method: 'initialize', params })}\n`);
    void started.exited.then((code) => {
      clearTimeout(timer);
      instance.detach();
      lastCode = code;
      if (current !== instance) {
        if (ended && current === null) finish(code);
        return;
      }
      current = null;
      if (!instance.ready) fail(`it exited with code ${code}`);
      if (ended) finish(code);
    });
  };

  const detachAgent = eachLine(agent.stdin, (line) => {
    const message = parse(line);
    const live: Instance | null = current;
    if (live !== null) {
      watch.fromAgent(message);
      if (live.ready) live.started.stdin.write(`${line}\n`);
      else waiting.push(line);
      return;
    }
    switch (message?.method) {
      case 'initialize':
        agentInit = message;
        send({ id: message.id, result: kept.initialize });
        return;
      case 'notifications/initialized':
        return;
      case 'tools/list':
        send({ id: message.id, result: { tools } });
        return;
      case 'ping':
        send({ id: message.id, result: {} });
        return;
      default:
        // A notification while no server runs (a cancel) has nothing to tell.
        if (message?.id === undefined) return;
        watch.fromAgent(message);
        waiting.push(line);
        startServer();
    }
  });
  const detachEnd = onEnd(agent.stdin, () => {
    ended = true;
    const live: Instance | null = current;
    if (live === null) finish(lastCode);
    else if (live.ready) live.started.stdin.end();
  });
  const code = await done;
  detachAgent();
  detachEnd();
  agent.stdin.pause();
  return code;
}
