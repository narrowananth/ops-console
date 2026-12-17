import { readFile } from 'node:fs/promises';
import type { Readable, Writable } from 'node:stream';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  CallToolResultSchema,
  ErrorCode,
  ListToolsRequestSchema,
  ListToolsResultSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import { runtimeSchema } from '@ops-console/shared';
import { z } from 'zod';

/** The console's own MCP server: in process for Claude Code, through this bridge for an agent without in-process tools. */
export const CONSOLE_TOOLS_SERVER = 'ops-console';

/** The launcher command that starts the bridge: `ops-console console-mcp`. */
export const CONSOLE_BRIDGE_COMMAND = 'console-mcp';

/** What the bridge gets from its environment, never its arguments: the agent forwards these two by name. */
export const CONSOLE_BRIDGE_ENV = {
  /** The run's key: made by the daemon for one run, held in its memory, refused once the run ends. */
  key: 'OPS_CONSOLE_TOOLS_KEY',
  /** The daemon's `runtime.json`, which names its port and session token. */
  runtime: 'OPS_CONSOLE_RUNTIME',
} as const;

const dataAnswer = z.object({ data: z.unknown() });
const errorAnswer = z.object({ error: z.object({ message: z.string() }) });

/**
 * `ops-console console-mcp`: the Console tools bridge, a stdio MCP server that lists and calls the console's own tools
 * of one run. The daemon runs each call with the same handlers a Claude run's in-process server has; the bridge only
 * carries it over 127.0.0.1 with the run's key. Stdout carries only the protocol. Ends when stdin does; resolves with
 * the exit code.
 */
export async function runConsoleToolsBridge(
  env: Record<string, string | undefined>,
  input: Readable,
  output: Writable,
  log: Writable = process.stderr,
): Promise<number> {
  const key = env[CONSOLE_BRIDGE_ENV.key];
  const runtimeFile = env[CONSOLE_BRIDGE_ENV.runtime];
  if (!key || !runtimeFile) {
    log.write(`${CONSOLE_BRIDGE_COMMAND}: starts only for an Ops Console run\n`);
    return 2;
  }

  /** The daemon's answer to one request for this run's tools. */
  async function ask(route: 'tools' | 'call', body: object, signal: AbortSignal): Promise<unknown> {
    let runtime: z.infer<typeof runtimeSchema>;
    try {
      runtime = runtimeSchema.parse(JSON.parse(await readFile(runtimeFile as string, 'utf8')));
    } catch {
      throw new McpError(ErrorCode.InternalError, 'Ops Console is not running');
    }
    const answer = await fetch(`http://127.0.0.1:${runtime.port}/api/console-tools/${route}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${runtime.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ key, ...body }),
      signal,
    }).catch(() => {
      throw new McpError(ErrorCode.InternalError, 'Ops Console did not answer');
    });
    const parsed: unknown = await answer.json().catch(() => null);
    const given = dataAnswer.safeParse(parsed);
    if (answer.ok && given.success) return given.data.data;
    const failed = errorAnswer.safeParse(parsed);
    throw new McpError(
      ErrorCode.InvalidRequest,
      failed.success ? failed.data.error.message : `Ops Console answered ${answer.status}`,
    );
  }

  const server = new Server({ name: CONSOLE_TOOLS_SERVER, version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async (_request, extra) =>
    ListToolsResultSchema.parse(await ask('tools', {}, extra.signal)),
  );
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) =>
    CallToolResultSchema.parse(
      await ask('call', { name: request.params.name, arguments: request.params.arguments ?? {} }, extra.signal),
    ),
  );

  const closed = new Promise<void>((resolve) => {
    server.onclose = () => resolve();
  });
  input.once('end', () => void server.close());
  await server.connect(new StdioServerTransport(input, output));
  await closed;
  return 0;
}
