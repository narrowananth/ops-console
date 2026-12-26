import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import {
  ActionKind,
  ActionOutcome,
  ErrorCode,
  injectMcpAppCsp,
  MCP_APP_MAX_HTML_BYTES,
  MCP_APP_MIME_TYPE,
  MCP_APP_MODEL_CONTEXT_MAX_BYTES,
  MCP_APP_RESOURCE_SCHEME,
  type McpApp,
  type McpAppPermission,
  type McpAppToolInfo,
  type McpCallToolResult,
  type Message,
  mcpAppNote,
  mcpAppToolCallableByApp,
  mcpCallToolResultSchema,
  type Part,
  readMcpAppCsp,
  readMcpAppPermissions,
  withMcpAppNotes,
} from '@ops-console/shared';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { AccountsService } from '../accounts/accounts.service';
import { ConsoleRelay } from '../accounts/console-relay';
import { ActionLogService } from '../action-log/action-log.service';
import { classifyCall } from '../action-log/classify';
import { DATA_DIR } from '../common/data-dir';
import { ApiError } from '../common/errors';
import { mcpApps } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { readRegistered } from '../mcp/claude-config';
import { ConnectionLookup } from './connection-lookup';
import { CONSOLE_TOOLS_SERVER } from './console-tools-bridge';
import { resultText } from './parts';
import { keptError } from './run-failure';
import { SessionsService } from './sessions.service';
import { callSummary, isClassedTool } from './tool-classes';

/** One MCP server tool as a host lists it: its name, annotations and `_meta`. */
export type McpAppHostTool = {
  name: string;
  title?: string;
  annotations?: unknown;
  _meta?: unknown;
  [key: string]: unknown;
};

/**
 * Where an app's requests go: the Session's running agent, which already holds the server (Claude Code's control
 * requests, Codex's app-server), or else the console's own client of the registered server.
 */
export interface McpAppHost {
  listTools(server: string): Promise<McpAppHostTool[]>;
  callTool(server: string, tool: string, args: Record<string, unknown>): Promise<McpCallToolResult>;
  readResource(server: string, uri: string): Promise<{ contents: unknown[] }>;
}

/** How long the console's own client of a server stays open after an app's last request. */
const STANDALONE_IDLE_MS = 10 * 60_000;
/** A captured result the app gets as `tool-result`; a bigger one is kept without its content. */
const MAX_KEPT_RESULT_CHARS = 2 * 1024 * 1024;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The HTML document of a `resources/read` answer: the first `text/html;profile=mcp-app` item of `uri`. `null` when that
 * item is over `MCP_APP_MAX_HTML_BYTES`, undefined when there is none.
 */
export function readMcpAppDocument(
  contents: readonly unknown[],
  uri: string,
): { html: string; meta: unknown } | null | undefined {
  for (const content of contents) {
    if (!isObject(content)) continue;
    if (content.uri !== undefined && content.uri !== uri) continue;
    const mimeType = typeof content.mimeType === 'string' ? content.mimeType : '';
    if (mimeType.replace(/\s+/g, '').toLowerCase() !== MCP_APP_MIME_TYPE) continue;
    let html: string | undefined;
    if (typeof content.text === 'string') {
      if (content.text.length > MCP_APP_MAX_HTML_BYTES) return null;
      html = content.text;
    } else if (typeof content.blob === 'string') {
      if (content.blob.length > Math.ceil(MCP_APP_MAX_HTML_BYTES / 3) * 4) return null;
      html = Buffer.from(content.blob, 'base64').toString('utf8');
    }
    if (html === undefined || html.trim() === '') continue;
    if (Buffer.byteLength(html) > MCP_APP_MAX_HTML_BYTES) return null;
    return { html, meta: isObject(content._meta) ? content._meta.ui : undefined };
  }
  return undefined;
}

/** A tool annotated `readOnlyHint`; a Claude Code run's host sets it only where no ask or deny rule may cover it. */
const readOnly = (tool: McpAppHostTool) => isObject(tool.annotations) && tool.annotations.readOnlyHint === true;

const toolTitle = (tool: McpAppHostTool) =>
  typeof tool.title === 'string'
    ? tool.title
    : isObject(tool.annotations) && typeof tool.annotations.title === 'string'
      ? tool.annotations.title
      : null;

const rowToApp = (row: typeof mcpApps.$inferSelect): McpApp => ({
  call_id: row.callId,
  server: row.server,
  tool: row.tool,
  resource_uri: row.resourceUri,
  csp: row.csp === null ? null : (JSON.parse(row.csp) as McpApp['csp']),
  permissions: JSON.parse(row.permissions) as McpAppPermission[],
  prefers_border: row.prefersBorder,
  tool_input: JSON.parse(row.toolInput) as Record<string, unknown>,
  tool_result: row.toolResult === null ? null : (JSON.parse(row.toolResult) as unknown),
  created_at: row.createdAt,
});

/** Model context blocks: text only, as MCP Apps' hosts take them. */
const contentBlocks = z.array(z.object({ type: z.literal('text'), text: z.string() }));

/**
 * Inserts an `mcp_app` part after each MCP tool step whose call has a captured app, where the message does not hold
 * one for it yet. The transcript's messages are shared between reads, so a changed message is a copy.
 */
export function withMcpApps(
  messages: Message[],
  apps: ReadonlyMap<string, { server: string; tool: string }>,
): Message[] {
  if (apps.size === 0) return messages;
  return messages.map((message) => {
    if (message.role !== 'agent') return message;
    const shown = new Set(message.parts.flatMap((part) => (part.kind === 'mcp_app' ? [part.call_id] : [])));
    let changed = false;
    const parts = message.parts.flatMap((part): Part[] => {
      const app = part.kind === 'step' && part.call_id !== undefined ? apps.get(part.call_id) : undefined;
      if (part.kind !== 'step' || part.call_id === undefined || app === undefined || shown.has(part.call_id))
        return [part];
      changed = true;
      return [part, { kind: 'mcp_app', call_id: part.call_id, server: app.server, tool: app.tool }];
    });
    return changed ? { ...message, parts } : message;
  });
}

/** The console's own MCP client of a registered server, for apps while no agent of the Session runs. */
type Standalone = { client: Client; timer: NodeJS.Timeout };

/**
 * MCP Apps: a tool whose definition names a `ui://` page gets that page captured as its call ends, and drawn under the
 * call in a sandboxed frame. The app's requests (tool calls, resource reads, what it tells the agent) come here.
 */
@Injectable()
export class McpApps implements OnModuleDestroy {
  private readonly logger = new Logger('mcp-apps');
  /** Each Session's running agent, while its run can reach its MCP servers. */
  private readonly live = new Map<string, McpAppHost>();
  private readonly standalone = new Map<string, Promise<Standalone>>();
  /** Makes the console's own client of a registered server; tests replace it. */
  connect: (server: string) => Promise<Client> = (server) => this.connectRegistered(server);

  constructor(
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(STORE) private readonly store: Store,
    @Inject(SessionsService) sessions: SessionsService,
    @Inject(ConsoleRelay) private readonly relay: ConsoleRelay,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(ActionLogService) private readonly actionLog: ActionLogService,
    @Inject(ConnectionLookup) private readonly connections: ConnectionLookup,
  ) {
    sessions.onRemoved((id) => {
      this.live.delete(id);
      return rm(this.folder(id), { recursive: true, force: true });
    });
  }

  async onModuleDestroy(): Promise<void> {
    const open = [...this.standalone.values()];
    this.standalone.clear();
    await Promise.all(
      open.map((pending) =>
        pending.then(
          ({ client, timer }) => {
            clearTimeout(timer);
            return client.close();
          },
          () => undefined,
        ),
      ),
    );
  }

  private folder(sessionId: string): string {
    return path.join(this.dataDir, 'mcp-apps', sessionId);
  }

  private file(sessionId: string, callId: string): string {
    return path.join(this.folder(sessionId), `${callId.replace(/[^\w-]/g, '_')}.html`);
  }

  /** The Session's run can reach its servers through `host` until `detach`. */
  attach(sessionId: string, host: McpAppHost): () => void {
    this.live.set(sessionId, host);
    return () => {
      if (this.live.get(sessionId) === host) this.live.delete(sessionId);
    };
  }

  /**
   * Captures the app of the call `callId`, whose tool names the `ui://` page `resourceUri` (from its definition's
   * `_meta.ui`, or as Codex reports it on the call): the page is read through the Session's running agent and kept with
   * its policy. Answers the part to show, or null when there is no app or it could not be read.
   */
  async capture(
    sessionId: string,
    call: { callId: string; server: string; tool: string; input: Record<string, unknown>; result: unknown },
    resourceUri: string | undefined,
  ): Promise<Extract<Part, { kind: 'mcp_app' }> | null> {
    if (call.server === CONSOLE_TOOLS_SERVER) return null;
    const host = this.live.get(sessionId);
    if (resourceUri === undefined || !resourceUri.startsWith(MCP_APP_RESOURCE_SCHEME) || host === undefined)
      return null;
    try {
      const { contents } = await host.readResource(call.server, resourceUri);
      const document = readMcpAppDocument(contents, resourceUri);
      if (document === null) {
        this.logger.warn(`the ${call.server} app at ${resourceUri} is over the size limit; showing the plain call`);
        return null;
      }
      if (document === undefined) return null;
      const ui = isObject(document.meta) ? document.meta : {};
      const csp = readMcpAppCsp(ui.csp);
      const file = this.file(sessionId, call.callId);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, injectMcpAppCsp(document.html, csp));
      const result = JSON.stringify(call.result ?? null);
      const row = {
        callId: call.callId,
        sessionId,
        server: call.server,
        tool: call.tool,
        resourceUri,
        csp: csp === null ? null : JSON.stringify(csp),
        permissions: JSON.stringify(readMcpAppPermissions(ui.permissions)),
        prefersBorder: typeof ui.prefersBorder === 'boolean' ? ui.prefersBorder : null,
        toolInput: JSON.stringify(call.input),
        toolResult: result.length > MAX_KEPT_RESULT_CHARS ? null : result,
      };
      this.store.db.insert(mcpApps).values(row).onConflictDoUpdate({ target: mcpApps.callId, set: row }).run();
      this.store.emit('agent_page.published', { session_id: sessionId, call_id: call.callId, kind: 'mcp_app' });
      return { kind: 'mcp_app', call_id: call.callId, server: call.server, tool: call.tool };
    } catch (error) {
      // The call shows as a plain step, as t3code shows a capture that failed.
      this.logger.warn(
        `could not capture the ${call.server} app: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  list(sessionId: string): McpApp[] {
    return this.store.db
      .select()
      .from(mcpApps)
      .where(eq(mcpApps.sessionId, sessionId))
      .orderBy(asc(mcpApps.createdAt))
      .all()
      .map(rowToApp);
  }

  /** The Session's apps by call, for the transcript. */
  byCall(sessionId: string): Map<string, { server: string; tool: string }> {
    return new Map(
      this.store.db
        .select({ callId: mcpApps.callId, server: mcpApps.server, tool: mcpApps.tool })
        .from(mcpApps)
        .where(eq(mcpApps.sessionId, sessionId))
        .all()
        .map((row) => [row.callId, { server: row.server, tool: row.tool }]),
    );
  }

  private row(sessionId: string, callId: string): typeof mcpApps.$inferSelect {
    const row = this.store.db
      .select()
      .from(mcpApps)
      .where(and(eq(mcpApps.sessionId, sessionId), eq(mcpApps.callId, callId)))
      .get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'No such app');
    return row;
  }

  /** The app's HTML, its policy first. */
  async document(sessionId: string, callId: string): Promise<string> {
    this.row(sessionId, callId);
    return readFile(this.file(sessionId, callId), 'utf8').catch(() => {
      throw new ApiError(404, ErrorCode.NotFound, 'No such app');
    });
  }

  /** The Session's running agent, else the console's own client of the app's server. */
  private hostOf(sessionId: string): McpAppHost {
    return this.live.get(sessionId) ?? this.standaloneHost();
  }

  async toolInfo(sessionId: string, callId: string, name: string): Promise<McpAppToolInfo> {
    const app = this.row(sessionId, callId);
    const tool = (await this.tools(sessionId, app.server)).find((one) => one.name === name);
    return {
      callable: tool !== undefined && mcpAppToolCallableByApp(tool._meta),
      read_only: tool !== undefined && readOnly(tool),
      title: tool === undefined ? null : toolTitle(tool),
      tool: tool ?? null,
    };
  }

  /**
   * Runs a tool for the app, with an Action Log row before it as for the agent's own MCP calls. A tool the server hides
   * from apps is refused here, whatever the page asked.
   */
  async callTool(
    sessionId: string,
    callId: string,
    name: string,
    args: Record<string, unknown>,
  ): Promise<McpCallToolResult> {
    const app = this.row(sessionId, callId);
    const tool = (await this.tools(sessionId, app.server)).find((one) => one.name === name);
    if (tool === undefined || !mcpAppToolCallableByApp(tool._meta)) {
      throw new ApiError(403, ErrorCode.ToolNotCallable, 'This app cannot call that tool.');
    }
    const row = this.logCall(sessionId, app.server, name, args);
    try {
      const result = await this.relayed(() => this.hostOf(sessionId).callTool(app.server, name, args));
      if (result.isError) this.actionLog.finish(row, ActionOutcome.Failed, keptError(resultText(result.content)));
      else this.actionLog.finish(row, ActionOutcome.Ok);
      return result;
    } catch (error) {
      this.actionLog.finish(row, ActionOutcome.Failed, keptError((error as Error).message));
      throw error;
    }
  }

  private logCall(sessionId: string, server: string, tool: string, args: Record<string, unknown>): string {
    const name = `mcp__${server}__${tool}`;
    const command = callSummary(server, tool, args);
    const connection = this.connections.find(server);
    return this.actionLog.start({
      sessionId,
      ...(classifyCall(name, args, '', (known) => known === server) ?? {
        kind: ActionKind.Query,
        target: server,
        command,
      }),
      ...(isClassedTool(name) ? { command } : {}),
      ...(connection ? { connectionId: connection.id } : {}),
    });
  }

  async readResource(sessionId: string, callId: string, uri: string): Promise<{ contents: unknown[] }> {
    const app = this.row(sessionId, callId);
    return this.relayed(() => this.hostOf(sessionId).readResource(app.server, uri));
  }

  private async tools(sessionId: string, server: string): Promise<McpAppHostTool[]> {
    return this.relayed(() => this.hostOf(sessionId).listTools(server));
  }

  /** A server's own refusal reaches the app as it is. */
  private async relayed<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(
        502,
        ErrorCode.UpstreamFailed,
        error instanceof Error && error.message ? error.message : 'Request failed.',
      );
    }
  }

  /**
   * What the app tells the agent with `ui/update-model-context`: text blocks and structured content, at most 16 KiB.
   * Empty content clears it. The agent gets it with the Session's next message.
   */
  setModelContext(
    sessionId: string,
    callId: string,
    context: { content?: unknown[]; structured_content?: Record<string, unknown> },
  ): void {
    this.row(sessionId, callId);
    const blocks = contentBlocks.safeParse(context.content ?? []);
    if (!blocks.success) throw new ApiError(400, ErrorCode.ValidationFailed, 'Model context takes text blocks only.');
    const texts = blocks.data.map((block) => block.text);
    if (context.structured_content !== undefined) texts.push(JSON.stringify(context.structured_content));
    const text = texts.join('\n');
    if (Buffer.byteLength(text) > MCP_APP_MODEL_CONTEXT_MAX_BYTES) {
      throw new ApiError(400, ErrorCode.ValidationFailed, 'Model context is too large.');
    }
    this.store.db
      .update(mcpApps)
      .set(
        text.trim() === ''
          ? { modelContext: null, modelContextAt: null }
          : { modelContext: text, modelContextAt: new Date().toISOString() },
      )
      .where(and(eq(mcpApps.sessionId, sessionId), eq(mcpApps.callId, callId)))
      .run();
  }

  /**
   * The app notes the agent has not had yet, as quoted outside input to go before the next prompt or Steer: the notes
   * are app-written, so they never read as the operator's words. `delivered` marks them sent, once the agent took them.
   * Null when there are none.
   */
  pendingNotes(sessionId: string): { text: string; delivered: () => void } | null {
    const rows = this.store.db
      .select()
      .from(mcpApps)
      .where(eq(mcpApps.sessionId, sessionId))
      .orderBy(asc(mcpApps.modelContextAt), asc(mcpApps.callId))
      .all()
      .filter((row) => row.modelContext !== null && row.modelContext !== row.deliveredContext);
    if (rows.length === 0) return null;
    return {
      text: rows.map((row) => mcpAppNote(row.callId, row.modelContext ?? '', row.modelContextAt)).join('\n'),
      delivered: () => {
        for (const row of rows) {
          this.store.db
            .update(mcpApps)
            .set({ deliveredContext: row.modelContext })
            .where(eq(mcpApps.callId, row.callId))
            .run();
        }
      },
    };
  }

  /** `prompt` with the pending notes before it, marked sent; a slash command goes as it is and its notes wait. */
  withNotes(sessionId: string, prompt: string): string {
    if (/^\s*[/$][A-Za-z0-9:-]+/.test(prompt)) return prompt;
    const notes = this.pendingNotes(sessionId);
    notes?.delivered();
    return withMcpAppNotes(notes?.text ?? null, prompt);
  }

  /** The console's own clients, opened per server on first use and closed after a quiet spell. */
  private standaloneHost(): McpAppHost {
    const client = async (server: string): Promise<Client> => {
      let pending = this.standalone.get(server);
      if (pending === undefined) {
        pending = this.connect(server).then((opened) => ({
          client: opened,
          timer: setTimeout(() => this.closeStandalone(server), STANDALONE_IDLE_MS).unref(),
        }));
        this.standalone.set(server, pending);
        pending.catch(() => this.standalone.delete(server));
      }
      const open = await pending;
      open.timer.refresh();
      return open.client;
    };
    return {
      listTools: async (server) => (await (await client(server)).listTools()).tools as McpAppHostTool[],
      callTool: async (server, tool, args) =>
        mcpCallToolResultSchema.parse(await (await client(server)).callTool({ name: tool, arguments: args })),
      readResource: async (server, uri) => {
        if (!uri.startsWith(MCP_APP_RESOURCE_SCHEME)) throw new Error('Only ui:// resources can be read.');
        return { contents: (await (await client(server)).readResource({ uri })).contents };
      },
    };
  }

  private closeStandalone(server: string): void {
    const pending = this.standalone.get(server);
    this.standalone.delete(server);
    void pending?.then(({ client }) => client.close()).catch(() => undefined);
  }

  /** Dials a server the console registered, as a Codex run starts it: its launcher reads its secrets as it starts. */
  private async connectRegistered(server: string): Promise<Client> {
    const local = path.join(this.dataDir, 'mcp-local');
    await mkdir(local, { recursive: true });
    const localDir = await realpath(local);
    const folders = [this.relay.home, ...this.accounts.all().map((account) => account.configDir)];
    for (const folder of folders) {
      const entry = (await readRegistered(folder, localDir).catch(() => [])).find((one) => one.name === server);
      if (entry === undefined) continue;
      const client = new Client({ name: 'ops-console', version: '1.0.0' });
      if (entry.transport === 'stdio') {
        await client.connect(
          new StdioClientTransport({
            command: entry.command,
            args: entry.args,
            env: { ...(process.env as Record<string, string>), ...(entry.env ?? {}) },
            stderr: 'ignore',
          }),
        );
      } else if (entry.url !== null) {
        await client.connect(
          new StreamableHTTPClientTransport(new URL(entry.url), { requestInit: { headers: entry.headers } }),
        );
      } else continue;
      return client;
    }
    throw new ApiError(
      409,
      ErrorCode.AgentNotRunning,
      `${server} is not a server the console registered. Send a message so the agent starts, then use the app.`,
    );
  }
}
