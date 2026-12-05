import { readFile } from 'node:fs/promises';
import type { Readable, Writable } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  CallToolRequestSchema,
  CompleteRequestSchema,
  ErrorCode,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  PromptListChangedNotificationSchema,
  ReadResourceRequestSchema,
  ResourceListChangedNotificationSchema,
  ToolListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { runtimeSchema } from '@ops-console/shared';
import { z } from 'zod';

/** What the bridge gets from the Keychain through `mcp-exec`, as the Google bridge gets its sign-in. */
export const BRIDGE_ENV = {
  /** Proves to the daemon that the caller is this server's bridge: only the launcher can read it. */
  key: 'OPS_CONSOLE_BRIDGE_KEY',
  /** The daemon's `runtime.json`, which names its port and session token. */
  runtime: 'OPS_CONSOLE_RUNTIME',
} as const;

export const BRIDGE_COMMAND = 'hosted-mcp';

/** The command line a hosted server's bridge is registered with, before the launcher wraps it. */
export const bridgeTarget = (name: string, transport: 'http' | 'sse', url: string): string =>
  `ops-console ${BRIDGE_COMMAND} ${name} ${transport} ${url}`;

/** The hosted server a registered command bridges to; `null` for any other command. */
export function bridgedServer(args: string[]): { transport: 'http' | 'sse'; url: string } | null {
  const [command, , transport, url] = args;
  if (command !== BRIDGE_COMMAND || (transport !== 'http' && transport !== 'sse') || url === undefined) return null;
  return { transport, url };
}

/** A tool call may run as long as Claude Code lets it; this only ends one the server never answers. */
const CALL_TIMEOUT_MS = 10 * 60_000;

const tokenAnswer = z.object({ data: z.object({ access_token: z.string() }) });
const errorAnswer = z.object({ error: z.object({ message: z.string() }) });

/**
 * `ops-console hosted-mcp <name> <http|sse> <url>`: a stdio MCP server that relays tools, resources and prompts to a
 * hosted server with the console's own sign-in. It holds no refresh token: it asks the daemon for an access token, and
 * again when the server refuses one, so the daemon stays the only one that refreshes. Stdout carries only the protocol.
 * Ends when stdin does; resolves with the exit code.
 */
export async function runHostedBridge(
  argv: string[],
  env: Record<string, string | undefined>,
  input: Readable,
  output: Writable,
  log: Writable = process.stderr,
): Promise<number> {
  const [name, transport, url] = argv;
  const key = env[BRIDGE_ENV.key];
  const runtimeFile = env[BRIDGE_ENV.runtime];
  if (!name || (transport !== 'http' && transport !== 'sse') || !url) {
    log.write('hosted-mcp: usage: hosted-mcp <name> <http|sse> <url>\n');
    return 2;
  }
  if (!key || !runtimeFile) {
    log.write(`hosted-mcp: ${name} needs the console's sign-in; sign in again in Ops Console\n`);
    return 2;
  }

  /** An access token from the daemon; `refused` is one the server just turned away. */
  async function token(refused?: string): Promise<string> {
    let runtime: z.infer<typeof runtimeSchema>;
    try {
      runtime = runtimeSchema.parse(JSON.parse(await readFile(runtimeFile as string, 'utf8')));
    } catch {
      throw new Error('Ops Console is not running: start it, then try again');
    }
    const answer = await fetch(
      `http://127.0.0.1:${runtime.port}/api/mcp-servers/${encodeURIComponent(name as string)}/bridge-token`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${runtime.token}`, 'content-type': 'application/json' },
        // The daemon hands a token only to a bridge for the address the sign-in was made for.
        body: JSON.stringify({ key, url, ...(refused === undefined ? {} : { refused }) }),
        signal: AbortSignal.timeout(60_000),
      },
    ).catch(() => {
      throw new Error('Ops Console did not answer: start it, then try again');
    });
    const body: unknown = await answer.json().catch(() => null);
    const given = tokenAnswer.safeParse(body);
    if (answer.ok && given.success) return given.data.data.access_token;
    const failed = errorAnswer.safeParse(body);
    throw new Error(failed.success ? failed.data.error.message : `Ops Console answered ${answer.status}`);
  }

  let current: string | null = null;
  /** Every request carries the token; a 401 gets one new token from the daemon and goes once more. */
  const signed: FetchLike = async (address, init) => {
    const send = (bearer: string) => {
      const headers = new Headers(init?.headers);
      headers.set('authorization', `Bearer ${bearer}`);
      return fetch(address, { ...init, headers });
    };
    current ??= await token();
    // Another request may swap `current` meanwhile: the daemon is told the token this one sent.
    const used = current;
    let response = await send(used);
    if (response.status === 401) {
      current = await token(used);
      response = await send(current);
    }
    return response;
  };

  const client = new Client({ name: 'ops-console', version: '1.0.0' });
  const upstream =
    transport === 'sse'
      ? new SSEClientTransport(new URL(url), { fetch: signed })
      : new StreamableHTTPClientTransport(new URL(url), { fetch: signed });
  try {
    await client.connect(upstream, { timeout: 60_000 });
  } catch (error) {
    log.write(`hosted-mcp: ${name}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  const capabilities = client.getServerCapabilities() ?? {};
  const server = new Server(
    { name: client.getServerVersion()?.name ?? name, version: client.getServerVersion()?.version ?? '1' },
    {
      capabilities: {
        ...(capabilities.tools ? { tools: { listChanged: true } } : {}),
        ...(capabilities.resources ? { resources: { listChanged: true } } : {}),
        ...(capabilities.prompts ? { prompts: { listChanged: true } } : {}),
        ...(capabilities.completions ? { completions: {} } : {}),
      },
      ...(client.getInstructions() ? { instructions: client.getInstructions() } : {}),
    },
  );

  /** The server's own error passes through as it is; anything else is the bridge failing to reach it. */
  const relay =
    <P, R>(call: (params: P, options: { signal: AbortSignal; timeout: number }) => Promise<R>) =>
    async (request: { params?: P }, extra: { signal: AbortSignal }): Promise<R> => {
      try {
        return await call(request.params as P, { signal: extra.signal, timeout: CALL_TIMEOUT_MS });
      } catch (error) {
        if (error instanceof McpError) throw error;
        throw new McpError(ErrorCode.InternalError, error instanceof Error ? error.message : String(error));
      }
    };

  if (capabilities.tools) {
    server.setRequestHandler(
      ListToolsRequestSchema,
      relay((params, options) => client.listTools(params, options)),
    );
    server.setRequestHandler(
      CallToolRequestSchema,
      relay((params, options) => client.callTool(params, undefined, options)),
    );
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => server.sendToolListChanged());
  }
  if (capabilities.resources) {
    server.setRequestHandler(
      ListResourcesRequestSchema,
      relay((params, options) => client.listResources(params, options)),
    );
    server.setRequestHandler(
      ListResourceTemplatesRequestSchema,
      relay((params, options) => client.listResourceTemplates(params, options)),
    );
    server.setRequestHandler(
      ReadResourceRequestSchema,
      relay((params, options) => client.readResource(params, options)),
    );
    client.setNotificationHandler(ResourceListChangedNotificationSchema, () => server.sendResourceListChanged());
  }
  if (capabilities.prompts) {
    server.setRequestHandler(
      ListPromptsRequestSchema,
      relay((params, options) => client.listPrompts(params, options)),
    );
    server.setRequestHandler(
      GetPromptRequestSchema,
      relay((params, options) => client.getPrompt(params, options)),
    );
    client.setNotificationHandler(PromptListChangedNotificationSchema, () => server.sendPromptListChanged());
  }
  if (capabilities.completions) {
    server.setRequestHandler(
      CompleteRequestSchema,
      relay((params, options) => client.complete(params, options)),
    );
  }

  const closed = new Promise<void>((resolve) => {
    server.onclose = () => resolve();
  });
  input.once('end', () => void server.close());
  await server.connect(new StdioServerTransport(input, output));
  await closed;
  await client.close().catch(() => {});
  return 0;
}
