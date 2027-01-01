import { createHash } from 'node:crypto';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import {
  AccessMode,
  ActionOutcome,
  Agent,
  type AgentModel,
  ApprovalKind,
  ApprovalStatus,
  InteractionMode,
  type LogSource,
  type Message,
  type Part,
  partSchema,
  RunPurpose,
  tokenizeCliArgs,
} from '@ops-console/shared';
import { and, asc, eq, gte } from 'drizzle-orm';
import { z } from 'zod';
import { runnable } from '../../accounts/account-settings';
import { type AccountRow, AccountsService } from '../../accounts/accounts.service';
import { ConsoleRelay } from '../../accounts/console-relay';
import { ActionLogService } from '../../action-log/action-log.service';
import { classifyCall } from '../../action-log/classify';
import { DATA_DIR, RUNTIME_FILE } from '../../common/data-dir';
import { alerts, cursorTurns } from '../../db/schema';
import { STORE, type Store } from '../../db/store';
import { defaultLauncher, helperArgv } from '../../mcp/launcher';
import { AGENT_CONFIG, type AgentConfig } from '../agent-config';
import { CONSOLE_BRIDGE_COMMAND, CONSOLE_BRIDGE_ENV, CONSOLE_TOOLS_SERVER } from '../console-tools-bridge';
import { type CallRecorder, ConsoleToolsBridges } from '../console-tools-bridges';
import { handoffText } from '../handoff';
import { HandoffSettings } from '../handoff-settings';
import { LocalToolsNote } from '../local-tools-note';
import { OutputFiles } from '../output-files';
import { commandSummary } from '../parts';
import { SAFETY_LINES, systemAppend } from '../prompts';
import { ReachableConnections } from '../reachable-connections';
import { runMcpServers } from '../run-mcp-servers';
import { RunStepsLog } from '../run-steps';
import { isOperatorChat, type Run } from '../runs';
import { SessionKinds } from '../session-kinds';
import { START_PROCESS_TOOL } from '../session-tools';
import { type SessionRow, SessionsService } from '../sessions.service';
import { SETUP_INSTRUCTIONS } from '../setup-tools';
import { type AgentDriver, type AttemptResult, modelsOf, SUPPORTS } from './agent-driver';
import { ConsoleTools } from './console-tools';
import { cursorRunEnv, findCursorAgent } from './cursor-cli';
import { OperatorWaits } from './operator-waits';
import { RunHost } from './run-host';
import { RpcError, StdioRpc } from './stdio-rpc';

/** A stopped turn gets this long to end on its own before its process is ended. */
const CANCEL_WAIT_MS = 3_000;

/** An ACP `session/update` the console reads; others pass by. */
const updateSchema = z.object({
  update: z.looseObject({
    sessionUpdate: z.string(),
    content: z.unknown().optional(),
    toolCallId: z.string().optional(),
    title: z.string().optional(),
    kind: z.string().optional(),
    status: z.string().optional(),
    rawInput: z.unknown().optional(),
  }),
});

/** ACP's `session/request_permission`: the tool call it is for and the answers it offers. */
const permissionSchema = z.object({
  toolCall: z.looseObject({
    toolCallId: z.string(),
    title: z.string().optional(),
    kind: z.string().optional(),
    content: z.array(z.unknown()).optional().catch(undefined),
    rawInput: z.unknown().optional(),
  }),
  options: z.array(z.object({ optionId: z.string(), kind: z.string() })),
});

/** The content block of a tool call that writes a file; `oldText` is null for a new one. */
const diffSchema = z.object({
  type: z.literal('diff'),
  path: z.string(),
  oldText: z.string().nullish(),
  newText: z.string(),
});

/** A tool call's input when it calls an MCP Server's tool. */
const mcpInputSchema = z.object({
  providerIdentifier: z.string(),
  toolName: z.string(),
  args: z.record(z.string(), z.unknown()).optional(),
});

const sessionIdSchema = z.object({ sessionId: z.string() });
const promptEndSchema = z.object({ stopReason: z.string() });
const partsSchema = z.array(partSchema);

/** A recorded turn's parts; null for a row that does not read as parts. */
function partsOf(text: string): Part[] | null {
  try {
    return partsSchema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}

/** What `initialize` says Cursor can do: load a session, and take HTTP MCP servers. */
const capabilitiesSchema = z.object({
  agentCapabilities: z
    .looseObject({
      loadSession: z.boolean().optional(),
      mcpCapabilities: z.looseObject({ http: z.boolean().optional() }).optional(),
    })
    .optional(),
});

/** A tool call's kinds that change nothing: they run in every Access mode. */
const READ_KINDS = new Set(['read', 'search', 'think', 'fetch']);

/** What Cursor's CLI answers when an account is out of its usage, or signed out. */
const LIMITED = /usage limit|rate[ _-]?limit|resource_exhausted|usage_pricing_required|\b429\b|quota/i;
const SIGNED_OUT = /not (logged|signed) in|unauthori[sz]ed|authenticat|log ?in again|\b401\b/i;

/** Text of an ACP content block: a text block's words; nothing for an image or a resource. */
function textOf(content: unknown): string {
  if (typeof content !== 'object' || content === null) return '';
  const block = content as { type?: unknown; text?: unknown };
  return block.type === 'text' && typeof block.text === 'string' ? block.text : '';
}

/** A tool call's command line, for a call that runs one. */
function commandOf(rawInput: unknown): string | null {
  if (typeof rawInput !== 'object' || rawInput === null) return null;
  const command = (rawInput as { command?: unknown }).command;
  if (typeof command === 'string') return command;
  return Array.isArray(command) ? command.filter((one) => typeof one === 'string').join(' ') : null;
}

/** The whole command a permission request is for: Cursor writes it as the title, between backticks. */
function askedCommand(toolCall: { title?: string; kind?: string }): string | null {
  const title = toolCall.kind === 'execute' ? /^`([\s\S]*)`$/.exec(toolCall.title ?? '') : null;
  return title?.[1]?.replaceAll('\\`', '`') ?? null;
}

/** Whether a tool call's input is a theme with Custom CSS, whose line in the card's JSON is easy to miss. */
const carriesThemeCss = (rawInput: unknown): boolean =>
  Boolean((rawInput as { theme?: { css?: unknown } | null } | null)?.theme?.css);

/** What one attempt tracks: the text part streaming now, and the steps it opened. */
type Attempt = {
  account: AccountRow;
  text: number | null;
  opened: Set<string>;
  /** The last input Cursor gave for each call, by the call's id: its permission requests come without one. */
  inputs: Map<string, unknown>;
  /** The command of each call that ran one or asked to, by the call's id. */
  commands: Map<string, string>;
  /** The commands of the `start_process` calls the bridge is running and has a row for. */
  starting: Set<string>;
  replaying: boolean;
};

const isHttp = (server: unknown): boolean =>
  typeof server === 'object' && server !== null && (server as { type?: unknown }).type === 'http';

/** Cursor runs a command only from a prompt that is the command alone, so nothing may go before or after it. */
const isCommand = (prompt: string): boolean => /^\/[\w:-]+(\s|$)/.test(prompt);

/** ACP has no field for a system prompt, so the console's rules open the prompt. */
const withInstructions = (instructions: string, prompt: string): string =>
  `<instructions>\n${instructions}\n</instructions>\n\n${prompt}`;

/**
 * The Cursor driver: runs each attempt on `cursor-agent acp`, Cursor's Agent Client Protocol server, in the account's
 * own folder, one Cursor session per Session (docs/specs/agents-and-accounts.md). The console records each turn as it ends,
 * since Cursor replays a session with no times.
 */
@Injectable()
export class CursorDriver implements AgentDriver {
  readonly agent = Agent.Cursor;
  readonly supports = SUPPORTS[Agent.Cursor];
  /** By Cursor session, a hash of the instructions it last took: a later prompt repeats them only when they changed. */
  private readonly instructed = new Map<string, string>();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(ActionLogService) private readonly actionLog: ActionLogService,
    @Inject(SessionKinds) private readonly kinds: SessionKinds,
    @Inject(OutputFiles) private readonly outputs: OutputFiles,
    @Inject(ReachableConnections) private readonly reachable: ReachableConnections,
    @Inject(RunStepsLog) private readonly steps: RunStepsLog,
    @Inject(ConsoleRelay) private readonly relay: ConsoleRelay,
    @Inject(RunHost) private readonly host: RunHost,
    @Inject(OperatorWaits) private readonly waits: OperatorWaits,
    @Inject(ConsoleTools) private readonly tools: ConsoleTools,
    @Inject(ConsoleToolsBridges) private readonly bridges: ConsoleToolsBridges,
    @Inject(HandoffSettings) private readonly handoff: HandoffSettings,
    @Inject(AGENT_CONFIG) private readonly config: AgentConfig,
    @Inject(LocalToolsNote) private readonly localTools: LocalToolsNote,
  ) {}

  models(): AgentModel[] {
    return modelsOf(Agent.Cursor);
  }

  /** The Session's Cursor turns, as the console recorded them. */
  async messages(session: SessionRow): Promise<Message[]> {
    return this.store.db
      .select()
      .from(cursorTurns)
      .where(eq(cursorTurns.sessionId, session.id))
      .orderBy(asc(cursorTurns.createdAt))
      .all()
      .flatMap((row) => {
        const parts = partsOf(row.parts);
        return parts === null
          ? []
          : [{ id: row.id, role: row.role, status: 'done' as const, parts, created_at: row.createdAt }];
      });
  }

  /**
   * ACP has no rewind (T3 Code's ACP checkpoints): the recorded turns from the prompt on go, and the Cursor session is
   * dropped, so the next turn starts a new one with the kept turns handed over.
   */
  async rewind(session: SessionRow, messageId: string): Promise<void> {
    const prompt = this.store.db
      .select({ createdAt: cursorTurns.createdAt })
      .from(cursorTurns)
      .where(and(eq(cursorTurns.sessionId, session.id), eq(cursorTurns.id, messageId), eq(cursorTurns.role, 'user')))
      .get();
    if (!prompt) throw new Error('no such prompt in the Cursor conversation');
    this.store.write((tx) =>
      tx
        .delete(cursorTurns)
        .where(and(eq(cursorTurns.sessionId, session.id), gte(cursorTurns.createdAt, prompt.createdAt)))
        .run(),
    );
    this.sessions.write(session.id, { cursorSessionId: null });
  }

  async attempt(run: Run, prompt: string, account: AccountRow): Promise<AttemptResult> {
    // ACP has no plan mode: the run works as usual (`PLAN_MODE_UNAVAILABLE`).
    run.interactionMode = InteractionMode.Default;
    const session = this.sessions.get(run.sessionId);
    const kind = this.kinds.get(session.kind);
    if (kind?.prepare && run.workingDir === kind.workingDir(session)) await kind.prepare(session);
    if (kind?.refresh && run.workingDir === kind.workingDir(session)) await kind.refresh(session);
    if (session.accountId !== account.id) this.sessions.write(run.sessionId, { accountId: account.id });
    run.error = undefined;
    // The account's own Program first (docs/specs/agents-and-accounts.md), else the one on the login PATH.
    if (account.program !== null && !(await runnable(account.program))) {
      run.failure = `${account.label}'s Program, ${account.program}, is not there or does not run: fix it in the account's settings`;
      return 'upstream_failed';
    }
    const cli =
      account.program !== null
        ? { command: account.program, args: [] }
        : (this.config.cursor ?? (await findCursorAgent()));
    if (cli === null) {
      run.failure =
        "Cursor's CLI, cursor-agent, is not installed: install it from the Cursor card in Settings › Accounts";
      return 'upstream_failed';
    }
    if (account.configDir === null) {
      run.error = { message: `${account.label} has no folder for its Cursor sign-in`, code: 'authentication_failed' };
      return 'unauthorized';
    }
    if (run.stopped) return 'stopped';

    const startedAt = new Date().toISOString();
    const firstPart = run.parts.length;
    const outputFolder = run.onFinish === null && !run.readOnly ? this.outputs.ensure(run.sessionId) : null;
    const logSource = this.logSourceOf(session);
    const consoleTools = this.tools.forRun(run, outputFolder, logSource);
    const state: Attempt = {
      account,
      text: null,
      opened: new Set(),
      inputs: new Map(),
      commands: new Map(),
      starting: new Set(),
      replaying: false,
    };
    const bridge =
      consoleTools.server === null
        ? null
        : await this.bridges.start(consoleTools.server, this.consoleCallRecorder(run, state));
    const servers = await this.mcpServers(run, bridge?.key ?? null, logSource);
    // Not started in the run's folder: Cursor loads the rules, MCP servers and permissions of the folder it starts in,
    // and those of a pull request's code are other people's.
    const server = StdioRpc.spawn(
      cli.command,
      [...cli.args, ...tokenizeCliArgs(account.launchArgs), 'acp'],
      await cursorRunEnv(account.configDir, await this.accounts.envFor(account)),
      "Cursor's ACP server",
      true,
    );
    let sessionId: string | null = null;
    server.onNotification((method, params) => {
      run.lastMessageAt = Date.now();
      // `session/load` replays the earlier turns as updates first: they are history, not this run's output.
      if (method === 'session/update' && !state.replaying) this.updated(run, state, params);
    });
    server.onRequest((method, params) => this.requested(run, state, method, params));
    const stop = () => {
      if (sessionId !== null) server.notify('session/cancel', { sessionId });
      setTimeout(() => server.close(), CANCEL_WAIT_MS).unref();
    };
    run.abort.signal.addEventListener('abort', stop, { once: true });
    run.lastMessageAt = Date.now();
    const unwatch = this.host.watchSilence(run);
    try {
      const capabilities = capabilitiesSchema.safeParse(
        await server.request('initialize', {
          protocolVersion: 1,
          // The console lends no file system or terminal: Cursor uses its own tools.
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        }),
      ).data?.agentCapabilities;
      // An HTTP server goes only to a Cursor that takes them; one that does not gets the stdio servers alone.
      const offered = capabilities?.mcpCapabilities?.http === true ? servers : servers.filter((one) => !isHttp(one));
      if (offered.length < servers.length) {
        this.addPart(run, { kind: 'step', text: 'Cursor takes no HTTP MCP servers: they are left out of this run' });
      }
      const opened = await this.session(run, server, session, offered, state, capabilities?.loadSession !== false);
      sessionId = opened.id;
      if (!(await this.useModel(run, server, sessionId, session.model))) return 'upstream_failed';
      if (run.stopped) return 'stopped';
      const instructions = this.instructions(run, session, outputFolder, consoleTools.setup);
      const hash = createHash('sha256').update(instructions).digest('hex');
      const told = this.instructed.get(sessionId) === hash;
      // A session the console opened has the rules already; the next prompt that is no command brings any that changed.
      const bare = !opened.fresh && isCommand(prompt);
      const text = bare
        ? prompt
        : withInstructions(
            told ? [run.lines, SAFETY_LINES].filter(Boolean).join('\n\n') : instructions,
            opened.fresh ? await this.withEarlier(session, prompt) : prompt,
          );
      const ended = await Promise.race([
        server.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }),
        server.exited.then((stderr) => {
          throw new Error(`Cursor's ACP server exited before its turn ended${stderr ? `: ${stderr.trim()}` : ''}`);
        }),
      ]);
      if (!bare) this.instructed.set(sessionId, hash);
      const stopReason = promptEndSchema.safeParse(ended).data?.stopReason ?? 'end_turn';
      if (run.stopped || stopReason === 'cancelled') return 'stopped';
      if (stopReason === 'refusal') {
        run.error = { message: 'Cursor refused the request', code: 'invalid_request' };
        return 'upstream_failed';
      }
      return 'done';
    } catch (error) {
      if (run.stopped) return 'stopped';
      if (run.silent) return 'upstream_failed';
      const message = error instanceof Error ? error.message : String(error);
      // Only Cursor's own answer is read for a limit or a sign-in: an exit carries everything the CLI wrote to stderr.
      if (!(error instanceof RpcError)) throw error;
      if (LIMITED.test(message)) {
        run.error = { message, code: 'rate_limit' };
        run.limitSince ??= new Date().toISOString();
        this.sessions.write(run.sessionId, { runLimitSince: run.limitSince });
        return 'rate_limited';
      }
      if (SIGNED_OUT.test(message)) {
        run.error = { message, code: 'authentication_failed' };
        return 'unauthorized';
      }
      run.error = { message, code: null };
      return 'upstream_failed';
    } finally {
      // The operator's prompt, and what the run showed, stay in the Session's history whatever the turn's end.
      if (sessionId !== null) this.record(run, prompt, startedAt, firstPart);
      unwatch();
      run.abort.signal.removeEventListener('abort', stop);
      server.close();
      await bridge?.close();
      for (const row of run.toolRows.values()) {
        this.actionLog.finish(row, ActionOutcome.Failed, run.stopped ? 'stopped' : 'no result');
      }
      run.toolRows.clear();
    }
  }

  /**
   * The Session's Cursor session: the one `cursorSessionId` names, loaded with this run's folder and servers, or a new
   * one. A session Cursor cannot load (another Cursor account's, or one it lost) starts over with the recorded turns
   * handed over, and the run says so.
   */
  private async session(
    run: Run,
    server: StdioRpc,
    session: SessionRow,
    mcpServers: unknown[],
    state: Attempt,
    loads: boolean,
  ): Promise<{ id: string; fresh: boolean }> {
    const given = { cwd: run.workingDir, mcpServers };
    if (session.cursorSessionId !== null && loads) {
      state.replaying = true;
      try {
        await server.request('session/load', { sessionId: session.cursorSessionId, ...given });
        return { id: session.cursorSessionId, fresh: false };
      } catch (error) {
        if (!(error instanceof RpcError)) throw error;
        this.addPart(run, { kind: 'step', text: 'Cursor could not load its earlier session; a new one starts' });
      } finally {
        state.replaying = false;
      }
    }
    const created = sessionIdSchema.parse(await server.request('session/new', given));
    this.sessions.write(run.sessionId, { cursorSessionId: created.sessionId });
    return { id: created.sessionId, fresh: true };
  }

  /**
   * Picks the Session's model; `cursor-auto` leaves Cursor's own pick. A model Cursor refuses is said and passed by,
   * except a Custom model: the operator asked for that one, so the run fails with Cursor's words.
   */
  private async useModel(run: Run, server: StdioRpc, sessionId: string, model: string): Promise<boolean> {
    const modelId = model.replace(/^cursor-/, '');
    if (modelId === 'auto') return true;
    try {
      await server.request('session/set_model', { sessionId, modelId });
    } catch (error) {
      if (!(error instanceof RpcError)) throw error;
      if (this.accounts.isCustomModel(model)) {
        // Cursor's own words, in the run's output and its Run outcome (docs/specs/agents-and-accounts.md).
        this.addPart(run, { kind: 'step', text: `Cursor refused the Custom model ${modelId}: ${error.message}` });
        run.error = { message: error.message, code: 'model_not_found' };
        return false;
      }
      this.addPart(run, { kind: 'step', text: `Cursor did not take ${modelId}; it picks the model` });
    }
    return true;
  }

  /** A new Cursor session's first prompt, after the Session's earlier Cursor turns when this one is not its first. */
  private async withEarlier(session: SessionRow, prompt: string): Promise<string> {
    const earlier = await this.messages(session);
    const handoff = earlier.length === 0 ? null : handoffText(Agent.Cursor, Agent.Cursor, earlier, this.handoff.cap());
    return handoff === null ? prompt : `${handoff}\n\n${prompt}`;
  }

  /** What a Claude run gets as its system prompt. */
  private instructions(run: Run, session: SessionRow, outputFolder: string | null, setup: boolean): string {
    const kind = this.kinds.get(session.kind);
    const connectionsNote = run.purpose === RunPurpose.Chat ? (kind?.connectionsNote?.() ?? undefined) : undefined;
    const sessionNotes = run.purpose === RunPurpose.Chat ? this.kinds.notesFor(session) : undefined;
    const own = [kind?.instructions, connectionsNote, sessionNotes, setup ? SETUP_INSTRUCTIONS : undefined]
      .filter((part) => part !== undefined)
      .join('\n\n');
    return systemAppend(own || undefined, run.lines, outputFolder, [], this.localTools.text(isOperatorChat(run)));
  }

  /**
   * The run's MCP servers as ACP takes them, the Console tools bridge first with the run's key: secrets go in the
   * request, over the server's stdin, never on an argument list.
   */
  private async mcpServers(run: Run, bridgeKey: string | null, logSource: LogSource | null): Promise<unknown[]> {
    const env = (values: Record<string, string>) => Object.entries(values).map(([name, value]) => ({ name, value }));
    const [command, args] = helperArgv(defaultLauncher(), CONSOLE_BRIDGE_COMMAND, []);
    const launch = this.config.consoleToolsBridge ?? { command, args };
    const bridge =
      bridgeKey === null
        ? []
        : [
            {
              name: CONSOLE_TOOLS_SERVER,
              command: launch.command,
              args: launch.args,
              env: env({
                [CONSOLE_BRIDGE_ENV.key]: bridgeKey,
                [CONSOLE_BRIDGE_ENV.runtime]: path.join(this.dataDir, RUNTIME_FILE),
              }),
            },
          ];
    const folders = [this.relay.home, ...this.accounts.all().map((account) => account.configDir)];
    const registered = await runMcpServers(
      { store: this.store, dataDir: this.dataDir, folders, reachable: this.reachable },
      run,
      logSource,
    );
    return [
      ...bridge,
      ...registered.map((entry) =>
        entry.transport === 'stdio'
          ? { name: entry.name, command: entry.command, args: entry.args, env: env(entry.env) }
          : { type: 'http', name: entry.name, url: entry.url, headers: env(entry.headers) },
      ),
    ];
  }

  /** A `session/update`: text streams into one part, each tool call is a step, the rest passes by. */
  private updated(run: Run, state: Attempt, params: unknown): void {
    const update = updateSchema.safeParse(params).data?.update;
    if (!update) return;
    switch (update.sessionUpdate) {
      case 'agent_message_chunk': {
        const text = textOf(update.content);
        if (text === '') return;
        const part = state.text === null ? undefined : run.parts[state.text];
        if (state.text !== null && part?.kind === 'text') {
          part.text += text;
          this.host.output(run, state.text);
        } else {
          state.text = this.addPart(run, { kind: 'text', text });
        }
        return;
      }
      case 'tool_call': {
        state.text = null;
        if (update.toolCallId) this.open(run, state, update.toolCallId, update.title, update.kind, update.rawInput);
        return;
      }
      case 'tool_call_update': {
        if (!update.toolCallId) return;
        // Cursor may name the call, and its command, only in an update.
        if (update.title || update.rawInput) {
          this.open(run, state, update.toolCallId, update.title, update.kind, update.rawInput);
        }
        if (update.status !== undefined && update.status !== 'pending') this.logCommand(run, state, update.toolCallId);
        if (update.status === 'completed') this.close(run, update.toolCallId, 'ok');
        else if (update.status === 'failed') this.close(run, update.toolCallId, 'failed');
        return;
      }
    }
  }

  /**
   * Keeps the Action Log rows of the console's own tools, each from where its call reaches the console. A
   * `start_process` call whose command Cursor also names has one row.
   */
  private consoleCallRecorder(run: Run, state: Attempt): CallRecorder {
    return (name, args) => {
      const id = crypto.randomUUID();
      const toolName = `mcp__${CONSOLE_TOOLS_SERVER}__${name}`;
      const call = this.tools.loggedCall(run, toolName, args, id);
      const command = toolName === START_PROCESS_TOOL ? call?.command : undefined;
      const named = [...state.commands].some(([callId, one]) => one === command && run.toolRows.has(callId));
      if (call === null || named) return () => {};
      if (command !== undefined) state.starting.add(command);
      run.toolRows.set(id, this.actionLog.start({ sessionId: run.sessionId, ...call }));
      return (error) => {
        if (command !== undefined) state.starting.delete(command);
        const row = run.toolRows.get(id);
        run.toolRows.delete(id);
        if (!row) return;
        if (error === null) this.actionLog.finish(row, ActionOutcome.Ok);
        else this.actionLog.finish(row, ActionOutcome.Failed, error.slice(0, 500));
      };
    };
  }

  /** Opens a tool call's run step, once, and keeps the input Cursor gives with each message. */
  private open(
    run: Run,
    state: Attempt,
    id: string,
    title: string | undefined,
    kind: string | undefined,
    rawInput: unknown,
  ): void {
    if (rawInput !== undefined) state.inputs.set(id, rawInput);
    if (state.opened.has(id)) return;
    state.opened.add(id);
    const tool = kind === 'execute' ? 'Bash' : kind === 'edit' ? 'Edit' : (title ?? kind ?? 'Tool');
    this.steps.start(run, { id, agentId: null, tool, summary: title ?? commandOf(rawInput) ?? tool });
  }

  /**
   * Opens the Action Log row of a call's command, once, as the call runs or asks to: until then Cursor may still be
   * writing the command, and names a part of it.
   */
  private logCommand(run: Run, state: Attempt, id: string): void {
    const command = commandOf(state.inputs.get(id));
    if (command === null || state.commands.has(id)) return;
    state.commands.set(id, command.trim());
    const call = state.starting.has(command.trim()) ? null : classifyCall('Bash', { command }, run.workingDir);
    if (call) run.toolRows.set(id, this.actionLog.start({ sessionId: run.sessionId, ...call }));
  }

  private close(run: Run, id: string, outcome: 'ok' | 'denied' | 'failed'): void {
    const row = run.toolRows.get(id);
    run.toolRows.delete(id);
    if (outcome === 'ok') {
      this.steps.finish(id, { ok: true });
      if (row) this.actionLog.finish(row, ActionOutcome.Ok);
      return;
    }
    const error = outcome === 'denied' ? 'denied by the operator' : 'failed';
    this.steps.finish(id, { ok: false, error });
    if (row) this.actionLog.finish(row, outcome === 'denied' ? ActionOutcome.Denied : ActionOutcome.Failed, error);
  }

  /** The row of a console tool call the operator declined, which never reaches the console. */
  private logDeclined(run: Run, id: string, input: unknown): void {
    const call = mcpInputSchema.safeParse(input).data;
    if (call?.providerIdentifier !== CONSOLE_TOOLS_SERVER || run.toolRows.has(id)) return;
    const toolName = `mcp__${CONSOLE_TOOLS_SERVER}__${call.toolName}`;
    // The call never runs, so its id must not wait in the run's lists for a tool to take it.
    const logged = this.tools.loggedCall(
      { ...run, spawnCallIds: [], renderCallIds: [] },
      toolName,
      call.args ?? {},
      id,
    );
    if (logged) run.toolRows.set(id, this.actionLog.start({ sessionId: run.sessionId, ...logged }));
  }

  /**
   * ACP's own requests: a permission is answered by the Session's Access mode (Full access allows all; Auto-accept edits
   * allows edits; reads run in every mode) or asked as an Approval, the console's own tools included. A call that
   * carries a command is that command, whatever kind Cursor gives it. The console offers no file system or terminal.
   */
  private async requested(run: Run, state: Attempt, method: string, params: unknown): Promise<unknown> {
    if (method !== 'session/request_permission') throw new RpcError(method, -32601, 'not offered by the console');
    const asked = permissionSchema.parse(params);
    const { toolCall } = asked;
    const allow =
      asked.options.find((one) => one.kind === 'allow_once') ??
      asked.options.find((one) => one.kind.startsWith('allow'));
    const reject =
      asked.options.find((one) => one.kind === 'reject_once') ??
      asked.options.find((one) => one.kind.startsWith('reject'));
    const answer = (yes: boolean) => {
      const picked = yes ? allow : reject;
      return picked
        ? { outcome: { outcome: 'selected', optionId: picked.optionId } }
        : { outcome: { outcome: 'cancelled' } };
    };
    const kind = toolCall.kind ?? 'other';
    // A turn the operator stopped answers no permission: ACP takes `cancelled` after `session/cancel`.
    if (run.stopped) return { outcome: { outcome: 'cancelled' } };
    const whole = askedCommand(toolCall);
    const rawInput = whole === null ? toolCall.rawInput : { command: whole };
    this.open(run, state, toolCall.toolCallId, toolCall.title, toolCall.kind, rawInput);
    this.logCommand(run, state, toolCall.toolCallId);
    const input = state.inputs.get(toolCall.toolCallId);
    const command = commandOf(input);
    const edits = command === null && kind === 'edit';
    if (
      run.accessMode === AccessMode.Full ||
      (command === null && READ_KINDS.has(kind)) ||
      (edits && run.accessMode === AccessMode.AcceptEdits)
    ) {
      return answer(true);
    }
    const mcp = mcpInputSchema.safeParse(input).data;
    // Another MCP Server's input is left out: it may hold a secret the console does not know.
    const shown = mcp === undefined ? input : mcp.providerIdentifier === CONSOLE_TOOLS_SERVER ? mcp.args : undefined;
    const name = mcp
      ? `${run.serverLabel?.(mcp.providerIdentifier) ?? mcp.providerIdentifier}: ${mcp.toolName}`
      : (toolCall.title ?? `Cursor asks to ${kind}`);
    const changes = (toolCall.content ?? []).flatMap((block) => {
      const diff = diffSchema.safeParse(block).data;
      return diff ? [{ path: diff.path, before: diff.oldText ?? null, after: diff.newText }] : [];
    });
    const decision = await this.waits.ask(
      run,
      {
        actionLogId: run.toolRows.get(toolCall.toolCallId) ?? null,
        sessionId: run.sessionId,
        kind: edits ? ApprovalKind.Edit : ApprovalKind.Command,
        // The title is text the agent writes, so the change or the input stands beside it.
        summary:
          command !== null && kind === 'execute'
            ? commandSummary('Bash', { command })
            : (edits && changes.length > 0) || shown === undefined
              ? name
              : `${name}\n${carriesThemeCss(shown) ? 'This theme carries Custom CSS, which can restyle any part of the page.\n' : ''}${JSON.stringify(shown)}`,
        changes,
      },
      toolCall.toolCallId,
    );
    if (decision !== ApprovalStatus.Approved) {
      this.logDeclined(run, toolCall.toolCallId, input);
      this.close(run, toolCall.toolCallId, 'denied');
    }
    return answer(decision === ApprovalStatus.Approved);
  }

  /** Keeps the attempt's turn: the operator's prompt as sent, and what the run showed since `from`. */
  private record(run: Run, prompt: string, at: string, from: number): void {
    const parts = run.parts.slice(from).filter((part) => part.kind === 'text' || part.kind === 'step');
    const done = new Date(Math.max(Date.now(), Date.parse(at) + 1)).toISOString();
    this.store.db
      .insert(cursorTurns)
      .values([
        {
          id: crypto.randomUUID(),
          sessionId: run.sessionId,
          role: 'user',
          parts: JSON.stringify([{ kind: 'text', text: prompt }]),
          createdAt: at,
        },
        ...(parts.length === 0
          ? []
          : [
              {
                id: crypto.randomUUID(),
                sessionId: run.sessionId,
                role: 'agent' as const,
                parts: JSON.stringify(parts),
                createdAt: done,
              },
            ]),
      ])
      .run();
  }

  /** The Alert's log source, for a Session working on one. */
  private logSourceOf(session: SessionRow): LogSource | null {
    if (session.alertId === null) return null;
    return (
      this.store.db.select({ connector: alerts.connector }).from(alerts).where(eq(alerts.id, session.alertId)).get()
        ?.connector ?? null
    );
  }

  private addPart(run: Run, part: Part): number {
    const index = run.parts.push(part) - 1;
    this.host.output(run, index);
    return index;
  }
}
