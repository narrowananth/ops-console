import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AccessMode,
  ActionOutcome,
  Agent,
  type AgentModel,
  ApprovalKind,
  ApprovalStatus,
  agentOf,
  ErrorCode,
  GoalStatus,
  InteractionMode,
  type LogSource,
  type Message,
  type Part,
  RunPurpose,
  tokenizeCliArgs,
} from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { type AccountRow, AccountsService } from '../../accounts/accounts.service';
import { CliProxyService } from '../../accounts/cliproxy.service';
import { ConsoleRelay } from '../../accounts/console-relay';
import { AgentSignIns } from '../../accounts/sign-in/agent-sign-ins';
import type { UsageReading } from '../../accounts/usage-source';
import { ActionLogService } from '../../action-log/action-log.service';
import { classifyCall } from '../../action-log/classify';
import { redact } from '../../action-log/redact';
import { DATA_DIR, RUNTIME_FILE } from '../../common/data-dir';
import { ApiError } from '../../common/errors';
import { alerts } from '../../db/schema';
import { STORE, type Store } from '../../db/store';
import { defaultLauncher, helperArgv } from '../../mcp/launcher';
import { maskSecrets } from '../../secrets/secret-values';
import { AGENT_CONFIG, type AgentConfig } from '../agent-config';
import { ConnectionLookup } from '../connection-lookup';
import { CONSOLE_BRIDGE_COMMAND, CONSOLE_BRIDGE_ENV, CONSOLE_TOOLS_SERVER } from '../console-tools-bridge';
import { ConsoleToolsBridges } from '../console-tools-bridges';
import { codexGoalSchema, goalFromCodex, goalOf, goalRow } from '../goals';
import { HandoffSettings } from '../handoff-settings';
import { LocalToolsNote } from '../local-tools-note';
import { McpApps } from '../mcp-apps';
import { OutputFiles } from '../output-files';
import { commandSummary } from '../parts';
import { mergeLines, type UsageLine } from '../pricing';
import { systemAppend } from '../prompts';
import { ReachableConnections } from '../reachable-connections';
import { type McpSources, runMcpServers } from '../run-mcp-servers';
import { RunStepsLog } from '../run-steps';
import { type GoalControl, isOperatorChat, keepsNotes, type Run, RunRegistry } from '../runs';
import { SessionKinds } from '../session-kinds';
import { modelOptionsOf, type SessionRow, SessionsService } from '../sessions.service';
import { SETUP_INSTRUCTIONS } from '../setup-tools';
import {
  defaultSkillsFolder,
  removeSkillPlugin,
  skillRunsDir,
  writeDefaultSkills,
  writeSkillPlugin,
} from '../skill-plugin';
import { callSummary, isClassedTool } from '../tool-classes';
import { type AgentDriver, type AttemptResult, modelsOf, SUPPORTS } from './agent-driver';
import { CodexAppServer, CodexRpcError, codexHome, EPHEMERAL_AUTH, openSession } from './codex-app-server';
import {
  accessLines,
  type CodexItem,
  changedFiles,
  codexAppResourceUri,
  commandText,
  itemOf,
  itemParts,
  itemTool,
  mcpCallText,
  mcpToolName,
  threadMessages,
  threadReadSchema,
  todosOfPlan,
} from './codex-items';
import { codexAppHost } from './codex-mcp-apps';
import { CATALOG_WAIT_MS, type CodexModel, CodexModels, nearestEffort, readCatalog, within } from './codex-models';
import { ConsoleTools, type RunConsoleTools } from './console-tools';
import { OperatorWaits } from './operator-waits';
import { RunHost } from './run-host';

/** How long Codex lets one of the console's own tools run, as Claude Code does: a pull request push can take minutes. */
const CONSOLE_TOOL_TIMEOUT_SEC = 60 * 60;

/** After Stop, how long the turn has to end before the app-server is closed. */
const INTERRUPT_WAIT_MS = 3_000;
/** How long a run waits for an MCP App's page before it shows the call as a plain step. */
const APP_CAPTURE_TIMEOUT_MS = 20_000;
const asObject = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
/** Codex starts the next turn toward an active goal just after the last one completes (t3code's grace). */
const GOAL_CONTINUATION_MS = 5_000;
/** How long a goal or compact command waits for the turn Codex starts for it. */
const NATIVE_TURN_WAIT_MS = 30_000;
/** How long Codex has to delete the threads of deleted Sessions. */
const THREAD_DELETE_WAIT_MS = 30_000;
const goalNoteSchema = z.object({ threadId: z.string(), goal: codexGoalSchema });
const goalAnswerSchema = z.object({ goal: codexGoalSchema.nullable().optional() });

/** Codex answers this way when its goals feature is off, or when it has no goal methods at all. */
function goalsOff(error: unknown): boolean {
  return (
    error instanceof CodexRpcError &&
    (/goals feature is disabled|unknown method|unknown variant/i.test(error.message) || error.code === -32601)
  );
}
const GOALS_OFF =
  "Codex has goals turned off. Turn on its goals feature (features.goals = true in Codex's config.toml), then send /goal again.";

type ApprovalPolicy = 'untrusted' | 'on-request' | 'never';
type SandboxMode = 'workspace-write' | 'danger-full-access';

/**
 * Access modes on Codex (`agent-platform` Settled). Accept edits asks as Supervised does; the driver accepts each file
 * change at once, outside plan mode. In plan mode Codex asks as in Supervised in every Access mode (ADR 0006).
 */
const POLICIES: Record<AccessMode, { approvalPolicy: ApprovalPolicy; sandbox: SandboxMode }> = {
  [AccessMode.Supervised]: { approvalPolicy: 'untrusted', sandbox: 'workspace-write' },
  [AccessMode.AcceptEdits]: { approvalPolicy: 'untrusted', sandbox: 'workspace-write' },
  [AccessMode.Auto]: { approvalPolicy: 'on-request', sandbox: 'workspace-write' },
  [AccessMode.Full]: { approvalPolicy: 'never', sandbox: 'danger-full-access' },
};

/** Codex's error kinds, as the console's failure codes read them (`run-failure.ts`). */
const ERROR_CODES: Record<string, string> = {
  usageLimitExceeded: 'rate_limit',
  unauthorized: 'authentication_failed',
  serverOverloaded: 'overloaded',
  internalServerError: 'server_error',
  httpConnectionFailed: 'server_error',
  responseStreamConnectionFailed: 'server_error',
  responseStreamDisconnected: 'server_error',
  responseTooManyFailedAttempts: 'server_error',
  modelNotFound: 'model_not_found',
  badRequest: 'invalid_request',
};

/** The kind of a `codexErrorInfo`: a string, or the one key of an object variant. */
function errorKind(info: unknown): string | null {
  if (typeof info === 'string') return info;
  if (typeof info === 'object' && info !== null) return Object.keys(info)[0] ?? null;
  return null;
}

const turnErrorSchema = z.object({ message: z.string(), codexErrorInfo: z.unknown().optional() }).nullable();
const turnSchema = z.object({ id: z.string(), status: z.string(), error: turnErrorSchema.optional() });
const threadSchema = z.object({ thread: z.object({ id: z.string() }) });
const turnHolderSchema = z.object({ turn: turnSchema });
const itemNoteSchema = z.object({ item: z.unknown() });
const deltaSchema = z.object({ itemId: z.string(), delta: z.string() });
const windowSchema = z.object({ usedPercent: z.number(), resetsAt: z.number().nullable() }).nullable().optional();
export const rateLimitsSchema = z.object({ rateLimits: z.object({ primary: windowSchema, secondary: windowSchema }) });
const breakdownSchema = z.object({
  inputTokens: z.number(),
  cachedInputTokens: z.number(),
  cacheWriteInputTokens: z.number().optional(),
  outputTokens: z.number(),
});
const tokenUsageSchema = z.object({
  tokenUsage: z.object({ last: breakdownSchema, modelContextWindow: z.number().nullable().optional() }),
});
const errorNoteSchema = z.object({ error: turnErrorSchema, willRetry: z.boolean() });
const accessSchema = z.object({ network: z.unknown().optional(), fileSystem: z.unknown().optional() });
const commandApprovalSchema = z.object({
  itemId: z.string(),
  /** `writeStdin` for text sent to a command that already runs. */
  kind: z.string().optional(),
  /** Null when Codex asks about a host the running command reaches. */
  command: z.string().nullable().optional(),
  cwd: z.string().nullable().optional(),
  reason: z.string().nullable().optional(),
  networkApprovalContext: z.object({ host: z.string(), protocol: z.string() }).nullable().optional(),
  /** What the command gets past the sandbox. */
  additionalPermissions: accessSchema.nullable().optional(),
});
const fileApprovalSchema = z.object({
  itemId: z.string(),
  reason: z.string().nullable().optional(),
  /** A folder Codex asks to write under from now on. */
  grantRoot: z.string().nullable().optional(),
});
const permissionsSchema = z.object({
  itemId: z.string(),
  reason: z.string().nullable(),
  permissions: accessSchema,
});
const questionSchema = z.object({
  itemId: z.string(),
  questions: z.array(
    z.object({
      id: z.string(),
      header: z.string(),
      question: z.string(),
      /** The answer is a secret, such as a key: the panel asks for it in a Masked field. */
      isSecret: z.boolean().optional(),
      options: z.array(z.object({ label: z.string(), description: z.string() })).nullable(),
    }),
  ),
});
const elicitationSchema = z.object({
  serverName: z.string(),
  message: z.string().optional(),
  /** For an MCP tool call: its tool and input. Codex names no call. */
  _meta: z
    .object({
      codex_approval_kind: z.string().optional(),
      tool_name: z.string().optional(),
      tool_params: z.unknown().optional(),
    })
    .loose()
    .nullable()
    .optional(),
});

type Window = z.infer<typeof windowSchema>;
type TurnEnd = { status: string; error: z.infer<typeof turnErrorSchema> | undefined };

/** What one attempt keeps while its turn runs. */
type Attempt = {
  account: AccountRow;
  model: string;
  /** Items whose run step (and Action Log row) is open. */
  opened: Set<string>;
  /** Commands an Approval has asked about, so the next one for the same item does not take its Action Log row too. */
  asked: Set<string>;
  /** Items whose parts are on the run. */
  shown: Set<string>;
  /** The files each file change touches, for its Approval. */
  files: Map<string, string>;
  /** Each MCP tool call that has not ended and that Codex has not asked about, by item id. */
  mcpCalls: Map<string, { server: string; tool: string; input: Record<string, unknown> }>;
  /** The text part each agent message streams into. */
  texts: Map<string, number>;
  /** The last windows the app-server reported. */
  limits: { primary: Window; secondary: Window };
  usageCount: number;
  /** What the thread held at its last request, for the room a later handoff has. */
  context: number | null;
};

/** Seconds since the epoch, as Codex sends a reset, in ISO. */
const isoOf = (seconds: number) => new Date(seconds * 1000).toISOString();

export const usageWindow = (window: Window): UsageReading['fiveHour'] =>
  window ? { pct: window.usedPercent, resetsAt: window.resetsAt === null ? null : isoOf(window.resetsAt) } : null;

/** Writes `value` as a TOML value for a `-c` override: strings, numbers, lists and tables of them. */
function toml(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(toml).join(', ')}]`;
  if (typeof value === 'object' && value !== null) {
    return `{${Object.entries(value)
      .map(([key, one]) => `${JSON.stringify(key)} = ${toml(one)}`)
      .join(', ')}}`;
  }
  return JSON.stringify(value);
}

/** The model provider a Codex run uses through CLIProxy, and the variable that carries CLIProxy's key. */
const CLIPROXY_PROVIDER = 'cliproxy';
const CLIPROXY_KEY_ENV = 'OPS_CONSOLE_CLIPROXY_KEY';
/** The model provider a Codex run uses through the Console relay, and the variable that carries the run's relay key. */
const RELAY_PROVIDER = 'ops-console';
const RELAY_KEY_ENV = 'OPS_CONSOLE_RELAY_KEY';

/**
 * The Codex driver: runs each attempt on `codex app-server` (the pinned `@openai/codex`), one process per attempt with
 * one thread per Session, and turns its notifications and requests into the run's parts, steps, Approvals and usage.
 */
@Injectable()
export class CodexDriver implements AgentDriver {
  readonly agent = Agent.Codex;
  readonly supports = SUPPORTS[Agent.Codex];
  private readonly logger = new Logger('agent');
  /** The threads still to delete, and the app-server's work on them, so Sessions deleted together share one. */
  private readonly leaving = new Set<string>();
  private deleting: Promise<void> | null = null;

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(AgentSignIns) private readonly signIns: AgentSignIns,
    @Inject(ActionLogService) private readonly actionLog: ActionLogService,
    @Inject(SessionKinds) private readonly kinds: SessionKinds,
    @Inject(OutputFiles) private readonly outputs: OutputFiles,
    @Inject(ConnectionLookup) private readonly connections: ConnectionLookup,
    @Inject(ReachableConnections) private readonly reachable: ReachableConnections,
    @Inject(RunStepsLog) private readonly steps: RunStepsLog,
    @Inject(LocalToolsNote) private readonly localTools: LocalToolsNote,
    @Inject(ConsoleRelay) private readonly relay: ConsoleRelay,
    @Inject(RunHost) private readonly host: RunHost,
    @Inject(CliProxyService) private readonly cliProxy: CliProxyService,
    @Inject(OperatorWaits) private readonly waits: OperatorWaits,
    @Inject(CodexModels) private readonly catalog: CodexModels,
    @Inject(ConsoleTools) private readonly tools: ConsoleTools,
    @Inject(ConsoleToolsBridges) private readonly bridges: ConsoleToolsBridges,
    @Inject(AGENT_CONFIG) private readonly config: AgentConfig,
    @Inject(HandoffSettings) private readonly handoff: HandoffSettings,
    @Inject(McpApps) private readonly mcpApps: McpApps,
    @Inject(RunRegistry) private readonly runs: RunRegistry,
  ) {}

  models(): AgentModel[] {
    return modelsOf(Agent.Codex);
  }

  /** `thread/delete` for each thread, on a short-lived app-server. One Codex has no file of is passed over. */
  deleteThreads(ids: string[]): Promise<void> {
    if (ids.length === 0) return Promise.resolve();
    for (const id of ids) this.leaving.add(id);
    this.deleting ??= this.catalog
      .withServer(null, {}, THREAD_DELETE_WAIT_MS, async (server) => {
        for (const threadId of this.leaving) {
          this.leaving.delete(threadId);
          await server.request('thread/delete', { threadId }).catch((error: unknown) => {
            if (!(error instanceof CodexRpcError)) throw error;
          });
        }
      })
      .catch((error: unknown) => {
        this.leaving.clear();
        this.logger.warn(
          `Codex did not delete the threads of deleted Sessions: its database may keep their titles and first messages (${error instanceof Error ? error.message : error})`,
        );
      })
      .finally(() => {
        this.deleting = null;
      });
    return this.deleting;
  }

  /** The Session's thread as Codex keeps it, read by a short-lived app-server. A thread Codex cannot read shows nothing. */
  async messages(session: SessionRow, running: boolean): Promise<Message[]> {
    if (session.codexThreadId === null) return [];
    const server = CodexAppServer.start(this.catalog.launch(), await codexHome(this.dataDir), [EPHEMERAL_AUTH]);
    try {
      await openSession(server, null);
      const read = threadReadSchema.parse(
        await server.request('thread/read', { threadId: session.codexThreadId, includeTurns: true }),
      );
      return threadMessages(read.thread.turns, running, (name) => this.reachable.label(name));
    } catch (error) {
      if (error instanceof CodexRpcError) return [];
      throw error;
    } finally {
      server.close();
    }
  }

  /**
   * Rewinds the Session's thread to just before the prompt `messageId` (T3 Code's `revertCodexThread`): `thread/read`
   * finds the turn that holds the prompt, and `thread/revert` drops it and every later turn from Codex's history.
   * Codex leaves the files alone; the runtime puts them back from the Turn checkpoints.
   */
  async rewind(session: SessionRow, messageId: string): Promise<void> {
    const threadId = session.codexThreadId;
    if (threadId === null) throw new Error('the Session has no Codex thread to rewind');
    const server = CodexAppServer.start(this.catalog.launch(), await codexHome(this.dataDir), [EPHEMERAL_AUTH]);
    try {
      await openSession(server, null);
      const read = threadReadSchema.parse(await server.request('thread/read', { threadId, includeTurns: true }));
      const turn = read.thread.turns.find((one) =>
        one.items.some((value) => {
          const item = itemOf(value);
          return item?.type === 'userMessage' && item.id === messageId;
        }),
      );
      if (turn === undefined) throw new Error('Codex has no turn holding that prompt');
      // Revert works on a loaded thread, as T3 Code's adapter loads it first; its turns are not needed.
      await server.request('thread/resume', { threadId, excludeTurns: true });
      await server.request('thread/revert', { threadId, beforeTurnId: turn.id });
    } finally {
      server.close();
    }
  }

  /**
   * `/goal` with no run going: pauses, clears or reads the Session's goal with a short-lived app-server, and keeps what
   * Codex answers (docs/specs/composer-and-conversation.md).
   */
  async goal(session: SessionRow, op: GoalControl): Promise<void> {
    const threadId = session.codexThreadId;
    if (threadId === null) {
      if (op === 'show') return;
      this.sessions.write(session.id, { goal: null });
      return;
    }
    const server = CodexAppServer.start(this.catalog.launch(), await codexHome(this.dataDir), [EPHEMERAL_AUTH]);
    try {
      await openSession(server, null);
      try {
        await this.controlGoal(server, threadId, session.id, op);
      } catch (error) {
        if (!(error instanceof CodexRpcError) || goalsOff(error)) throw error;
        // A thread the app-server has not loaded takes the call once it is.
        await server.request('thread/resume', { threadId, excludeTurns: true });
        await this.controlGoal(server, threadId, session.id, op);
      }
    } catch (error) {
      if (goalsOff(error)) throw new ApiError(409, ErrorCode.InvalidState, GOALS_OFF);
      throw error;
    } finally {
      server.close();
    }
  }

  /** One goal call on `server` for the thread; what Codex answers becomes the Session's goal. */
  private async controlGoal(
    server: CodexAppServer,
    threadId: string,
    sessionId: string,
    op: GoalControl,
  ): Promise<void> {
    if (op === 'clear') {
      await server.request('thread/goal/clear', { threadId });
      this.sessions.write(sessionId, { goal: null });
      return;
    }
    const answer = goalAnswerSchema.safeParse(
      op === 'pause'
        ? await server.request('thread/goal/set', { threadId, status: 'paused' })
        : await server.request('thread/goal/get', { threadId }),
    ).data;
    this.sessions.write(sessionId, { goal: goalRow(answer?.goal ? goalFromCodex(answer.goal) : null) });
  }

  async attempt(run: Run, prompt: string, account: AccountRow): Promise<AttemptResult> {
    const session = this.sessions.get(run.sessionId);
    const kind = this.kinds.get(session.kind);
    if (kind?.prepare && run.workingDir === kind.workingDir(session)) {
      await kind.prepare(session).catch((error: unknown) => {
        run.failure = error instanceof Error && error.message ? error.message : 'the Session folder is not ready';
        throw error;
      });
    }
    if (kind?.refresh && run.workingDir === kind.workingDir(session)) await kind.refresh(session);
    if (session.accountId !== account.id) this.sessions.write(run.sessionId, { accountId: account.id });
    // A retry on another account starts clean: the error that ends the run is this attempt's.
    run.error = undefined;
    // Through CLIProxy, which picks the account by the model: no sign-in of the console's is used. Otherwise every model
    // request goes through the Console relay, which holds the account's sign-in or sends to its Custom endpoint
    // (docs/specs/agents-and-accounts.md). An account on a Custom endpoint goes through the relay whatever the hub.
    const agent = session.agent ?? agentOf(session.model);
    const onEndpoint = account.endpointBaseUrl !== null;
    const proxy = onEndpoint ? null : await this.cliProxy.target();
    if (proxy === null && agent === Agent.Codex && !onEndpoint) {
      const tokens = await this.signIns.read(Agent.Codex, account.id);
      if (tokens === null || tokens.account_id === null) {
        run.error = { message: `${account.label} has no ChatGPT sign-in`, code: 'authentication_failed' };
        return 'unauthorized';
      }
    }
    const relay = proxy === null ? this.relay.codexProvider(run.sessionId, agent, account.id) : null;
    if (proxy === null && relay === null && onEndpoint) {
      run.error = {
        message: `${account.label} sends to a Custom endpoint through the Console relay, which is not listening`,
        code: 'authentication_failed',
      };
      return 'unauthorized';
    }
    if (proxy === null && relay === null) {
      run.failure = 'Codex runs go through the Console relay, which is not running';
      return 'upstream_failed';
    }
    if (run.stopped) return 'stopped';

    const outputFolder = run.onFinish === null && !run.readOnly ? this.outputs.ensure(run.sessionId) : null;
    const logSource = this.logSourceOf(session);
    const consoleTools = this.tools.forRun(run, outputFolder, logSource);
    const folders = await this.writeSkills(run);
    const mcpServers = await this.mcpServers(run, logSource);
    const home = await codexHome(this.dataDir);
    // The console's own tools reach Codex through the Console tools bridge, with a key that lives as long as this attempt.
    const bridge = consoleTools.server === null ? null : await this.bridges.start(consoleTools.server);
    if (bridge !== null) mcpServers[CONSOLE_TOOLS_SERVER] = this.bridgeEntry();
    const config = [
      EPHEMERAL_AUTH,
      // A checkout of a pull request's code gives the run none of its own settings, hooks or AGENTS.md (ADR 0002).
      ...(run.projectSettings
        ? []
        : [`projects=${toml({ [run.workingDir]: { trust_level: 'untrusted' } })}`, 'project_doc_max_bytes=0']),
      // Memories are off unless a config file, a Repo's own included, turns them on. The Codex home is shared.
      ...(keepsNotes(run) ? [] : ['features.memories=false', 'memories.generate_memories=false']),
      ...(outputFolder === null ? [] : [`sandbox_workspace_write=${toml({ writable_roots: [outputFolder] })}`]),
      ...(proxy === null
        ? [
            `model_provider=${toml(RELAY_PROVIDER)}`,
            `model_providers.${RELAY_PROVIDER}=${toml({
              name: 'Ops Console relay',
              base_url: relay?.baseUrl ?? '',
              env_key: RELAY_KEY_ENV,
              wire_api: 'responses',
            })}`,
          ]
        : [
            `model_provider=${toml(CLIPROXY_PROVIDER)}`,
            `model_providers.${CLIPROXY_PROVIDER}=${toml({
              name: 'CLIProxy',
              base_url: `${proxy.baseUrl}/v1`,
              env_key: CLIPROXY_KEY_ENV,
              wire_api: 'responses',
            })}`,
          ]),
    ];
    const env = {
      // The account's own Environment, under the names the console sets for the run (docs/specs/agents-and-accounts.md).
      ...(await this.accounts.envFor(account)),
      ...(proxy === null ? {} : { [CLIPROXY_KEY_ENV]: proxy.key }),
      ...(relay === null ? {} : { [RELAY_KEY_ENV]: relay.key }),
      ...(bridge === null
        ? {}
        : {
            [CONSOLE_BRIDGE_ENV.key]: bridge.key,
            [CONSOLE_BRIDGE_ENV.runtime]: path.join(this.dataDir, RUNTIME_FILE),
          }),
    };
    const state: Attempt = {
      account,
      model: session.model,
      opened: new Set(),
      asked: new Set(),
      shown: new Set(),
      files: new Map(),
      mcpCalls: new Map(),
      texts: new Map(),
      limits: { primary: null, secondary: null },
      usageCount: 0,
      context: null,
    };
    // The account's own Program in place of the pinned Codex, and its Launch arguments after `app-server`.
    const launch = account.program === null ? this.catalog.launch() : { command: account.program, args: [] };
    const server = CodexAppServer.start(launch, home, config, env, tokenizeCliArgs(account.launchArgs));
    let settle: (end: TurnEnd) => void = () => {};
    const ended = new Promise<TurnEnd>((resolve) => {
      settle = resolve;
    });
    let threadId: string | null = null;
    let turnId: string | null = null;
    // A turn that ended while the goal is active may be followed by the next one Codex starts toward it; a goal or
    // compact command waits for the turn Codex starts for it.
    let pendingEnd: TurnEnd | null = null;
    let endTimer: ReturnType<typeof setTimeout> | null = null;
    const waitForTurn = (end: TurnEnd, ms: number) => {
      pendingEnd = end;
      if (endTimer) clearTimeout(endTimer);
      endTimer = setTimeout(() => {
        run.steerInto = null;
        settle(end);
      }, ms);
      endTimer.unref?.();
    };
    server.onNotification((method, params) => {
      run.lastMessageAt = Date.now();
      if (method === 'turn/started') {
        const turn = turnHolderSchema.safeParse(params).data?.turn;
        if (turn && pendingEnd !== null) {
          if (endTimer) clearTimeout(endTimer);
          endTimer = null;
          const continuing = turnId !== null;
          pendingEnd = null;
          turnId = turn.id;
          if (continuing) this.addPart(run, { kind: 'step', text: 'Working toward the goal' });
        }
        return;
      }
      if (method === 'turn/completed') {
        const turn = turnHolderSchema.safeParse(params).data?.turn;
        if (turn && (turnId === null || turn.id === turnId)) {
          const goal = goalOf(this.sessions.get(run.sessionId).goal);
          if (turn.status === 'completed' && goal?.status === GoalStatus.Active && !run.stopped) {
            waitForTurn({ status: turn.status, error: turn.error }, GOAL_CONTINUATION_MS);
            return;
          }
          run.steerInto = null;
          settle({ status: turn.status, error: turn.error });
        }
        return;
      }
      if (method === 'thread/goal/updated') {
        const note = goalNoteSchema.safeParse(params).data;
        if (note) this.sessions.write(run.sessionId, { goal: goalRow(goalFromCodex(note.goal)) });
        return;
      }
      if (method === 'thread/goal/cleared') {
        this.sessions.write(run.sessionId, { goal: null });
        return;
      }
      if (method === 'thread/compacted') {
        this.addPart(run, { kind: 'step', text: 'Compacted the conversation' });
        return;
      }
      this.notified(run, state, method, params);
    });
    server.onRequest((method, params) => this.requested(run, state, method, params));
    const stop = () => {
      if (threadId !== null && turnId !== null) {
        void server.request('turn/interrupt', { threadId, turnId }).catch(() => {});
        setTimeout(() => server.close(), INTERRUPT_WAIT_MS).unref();
      } else server.close();
    };
    run.abort.signal.addEventListener('abort', stop, { once: true });
    run.lastMessageAt = Date.now();
    const unwatch = this.host.watchSilence(run);
    let detachApps = () => {};
    try {
      // No sign-in: the relay or CLIProxy holds it.
      await openSession(server, null);
      if (folders.length > 0) {
        await server.request('skills/extraRoots/set', {
          extraRoots: folders.map((folder) => path.join(folder, 'skills')),
        });
      }
      // The app-server's catalog is the ChatGPT plan's: CLIProxy's, a Custom endpoint's and other agents' models go as
      // the Session names them.
      const model =
        proxy === null && agent === Agent.Codex && !onEndpoint
          ? await this.modelFor(run, server, session)
          : { id: session.model, name: session.model, efforts: [], isDefault: false };
      state.model = model.id;
      threadId = await this.thread(run, server, session, model.id, outputFolder, consoleTools, mcpServers);
      const effort = nearestEffort(session.effort, model.efforts);
      const thread = threadId;
      // MCP Apps reach their servers through this app-server while the run lasts.
      detachApps = this.mcpApps.attach(run.sessionId, codexAppHost(server, thread));
      // `/goal` pauses, clears or reads the goal through this app-server while the turn runs.
      run.goalControl = (op) => this.controlGoal(server, thread, run.sessionId, op);
      const command = run.nativeCommand;
      if (command !== null) {
        // The goal or the compaction starts a turn of Codex's own; the run follows it.
        waitForTurn({ status: 'completed', error: null }, NATIVE_TURN_WAIT_MS);
        try {
          if (command.kind === 'compact') await server.request('thread/compact/start', { threadId });
          else {
            const answer = goalAnswerSchema.safeParse(
              await server.request('thread/goal/set', {
                threadId,
                status: 'active',
                ...(command.objective === null ? {} : { objective: command.objective }),
              }),
            ).data;
            if (answer?.goal) this.sessions.write(run.sessionId, { goal: goalRow(goalFromCodex(answer.goal)) });
          }
        } catch (error) {
          if (command.kind === 'goal' && goalsOff(error)) {
            run.failure = GOALS_OFF;
            return 'upstream_failed';
          }
          throw error;
        }
      } else {
        const started = turnHolderSchema.parse(
          await server.request('turn/start', {
            threadId,
            input: [{ type: 'text', text: prompt, text_elements: [] }],
            model: model.id,
            effort,
            // Fast mode: Codex's fast service tier, for a Codex model on the Session's own ChatGPT account.
            ...(modelOptionsOf(session).fast && agent === Agent.Codex ? { serviceTier: 'fast' } : {}),
            // Codex keeps its own plan-mode instructions; every turn names its mode, so a `default` turn leaves plan.
            collaborationMode: { mode: run.interactionMode, settings: { model: model.id, reasoning_effort: effort } },
          }),
        );
        turnId = started.turn.id;
      }
      // A Steer joins the running turn; any error means the turn did not take it (it ended, or cannot be steered).
      const steerTurn = (text: string) =>
        turnId === null
          ? Promise.resolve(false)
          : server
              .request('turn/steer', {
                threadId: thread,
                expectedTurnId: turnId,
                input: [{ type: 'text', text, text_elements: [] }],
              })
              .then(
                () => true,
                () => false,
              );
      run.steerInto = steerTurn;
      // Steers sent while the run started join the turn now; one it refuses goes back to the queue.
      const early = run.startSteers ?? [];
      run.startSteers = null;
      for (const text of early) if (!(await steerTurn(text))) run.unreadSteers.push(text);
      if (run.abort.signal.aborted) stop();
      const end = await Promise.race([
        ended,
        server.exited.then((stderr) => {
          throw new Error(`the Codex app-server exited before its turn ended${stderr ? `: ${stderr.trim()}` : ''}`);
        }),
      ]);
      return this.resultOf(run, state, end);
    } catch (error) {
      if (run.stopped) return 'stopped';
      // The watchdog cut a silent turn: the runtime retries it.
      if (run.silent) return 'upstream_failed';
      throw error;
    } finally {
      detachApps();
      run.steerInto = null;
      run.goalControl = null;
      if (endTimer) clearTimeout(endTimer);
      unwatch();
      run.abort.signal.removeEventListener('abort', stop);
      server.close();
      await bridge?.close();
      if (state.context !== null) this.sessions.noteContext(run.sessionId, Agent.Codex, state.context);
      // Counted once, for the account that served most of the run's requests through the relay.
      this.steps.addUsage(
        run,
        0,
        this.takeUsage(run),
        0,
        this.relay.servedMost(run.sessionId) ?? account.id,
        run.purpose,
      );
      for (const row of run.toolRows.values()) {
        this.actionLog.finish(row, ActionOutcome.Failed, run.stopped ? 'stopped' : 'no result');
      }
      run.toolRows.clear();
      await Promise.all(folders.map(removeSkillPlugin));
    }
  }

  /**
   * The model the turn runs on: the Session's when the account's catalog offers it, else the catalog's default (or
   * first) model, which the Session then keeps, and the run says so. With no catalog read the Session's own is tried.
   */
  private async modelFor(run: Run, server: CodexAppServer, session: SessionRow): Promise<CodexModel> {
    const offered = (await within(readCatalog(server), CATALOG_WAIT_MS)) ?? [];
    const own = offered.find((one) => one.id === session.model);
    if (own || offered.length === 0)
      return own ?? { id: session.model, name: session.model, efforts: [], isDefault: false };
    const next = offered.find((one) => one.isDefault) ?? (offered[0] as CodexModel);
    this.sessions.write(run.sessionId, { model: next.id });
    this.addPart(run, {
      kind: 'step',
      text: `${session.model} is not offered on this ChatGPT plan; using ${next.name}`,
    });
    return next;
  }

  /** How the turn's end reads for the runtime; a usage limit keeps when it resets on the Session. */
  private resultOf(run: Run, state: Attempt, end: TurnEnd): AttemptResult {
    if (run.stopped) return 'stopped';
    if (end.status === 'completed') return 'done';
    const kind = errorKind(end.error?.codexErrorInfo);
    run.error = {
      message:
        kind === 'modelNotFound'
          ? `${state.model} is not a model ${state.account.label} can run; pick another model for this Session`
          : (end.error?.message ?? `the Codex turn ended ${end.status}`),
      code: kind === null ? null : (ERROR_CODES[kind] ?? kind),
    };
    if (kind === 'modelNotFound') run.failure = run.error.message;
    if (kind === 'usageLimitExceeded') {
      const spent = [state.limits.primary, state.limits.secondary].find(
        (window) => window && window.usedPercent >= 100,
      );
      this.noteLimit(run, spent?.resetsAt ?? null);
      return 'rate_limited';
    }
    if (kind === 'unauthorized') return 'unauthorized';
    return 'upstream_failed';
  }

  /**
   * The Session's thread: the one `codexThreadId` names, resumed with this run's settings, or a new one. A thread Codex
   * cannot resume starts over, and the run says so.
   */
  private async thread(
    run: Run,
    server: CodexAppServer,
    session: SessionRow,
    model: string,
    outputFolder: string | null,
    consoleTools: RunConsoleTools,
    mcpServers: Record<string, unknown>,
  ): Promise<string> {
    const kind = this.kinds.get(session.kind);
    const connectionsNote = run.purpose === RunPurpose.Chat ? (kind?.connectionsNote?.() ?? undefined) : undefined;
    const sessionNotes = run.purpose === RunPurpose.Chat ? this.kinds.notesFor(session) : undefined;
    const instructions = [
      kind?.instructions,
      connectionsNote,
      sessionNotes,
      consoleTools.setup ? SETUP_INSTRUCTIONS : undefined,
    ]
      .filter((part) => part !== undefined)
      .join('\n\n');
    const settings = {
      model,
      cwd: run.workingDir,
      ...POLICIES[run.accessMode],
      ...(run.interactionMode === InteractionMode.Plan
        ? { approvalPolicy: POLICIES[AccessMode.Supervised].approvalPolicy }
        : {}),
      config: { mcp_servers: mcpServers },
      developerInstructions: systemAppend(
        instructions || undefined,
        run.lines,
        outputFolder,
        [],
        this.localTools.text(isOperatorChat(run)),
      ),
    };
    let id: string | null = null;
    if (session.codexThreadId !== null) {
      try {
        id = threadSchema.parse(await server.request('thread/resume', { threadId: session.codexThreadId, ...settings }))
          .thread.id;
      } catch (error) {
        if (!(error instanceof CodexRpcError)) throw error;
        this.logger.warn(`thread of session ${run.sessionId} not resumed: ${error.message}`);
        this.addPart(run, { kind: 'step', text: 'Codex could not resume the conversation; it starts a new one' });
      }
    }
    id ??= threadSchema.parse(await server.request('thread/start', settings)).thread.id;
    if (id !== session.codexThreadId) this.sessions.write(run.sessionId, { codexThreadId: id });
    return id;
  }

  /**
   * The run's skills and the default ones for documents and diagrams, each in a folder of its own on Codex's skill
   * path; the folders go when the attempt ends.
   */
  private async writeSkills(run: Run): Promise<string[]> {
    const folders: string[] = [];
    try {
      if (run.skills.length > 0) {
        const folder = path.join(skillRunsDir(this.dataDir), crypto.randomUUID());
        folders.push(folder);
        await writeSkillPlugin(folder, run.skills);
      }
      if (run.prAction === null) {
        const folder = defaultSkillsFolder(this.dataDir, run.sessionId);
        folders.push(folder);
        await writeDefaultSkills(folder);
      }
    } catch (error) {
      await Promise.all(folders.map(removeSkillPlugin));
      run.failure = `could not hand the Skills to the run: ${error instanceof Error ? error.message : String(error)}`;
      throw error;
    }
    return folders;
  }

  /**
   * The run's MCP servers (`runMcpServers`) as Codex's `mcp_servers` table. It goes in the thread request: a server's
   * environment, headers and URL may hold secrets, and any process on this computer can read the app-server's arguments.
   */
  private async mcpServers(run: Run, logSource: LogSource | null): Promise<Record<string, unknown>> {
    const servers: Record<string, unknown> = {};
    for (const entry of await runMcpServers(this.mcpSources(), run, logSource)) {
      servers[entry.name] =
        entry.transport === 'stdio'
          ? {
              command: entry.command,
              args: entry.args,
              ...(Object.keys(entry.env).length > 0 ? { env: entry.env } : {}),
            }
          : { url: entry.url, ...(Object.keys(entry.headers).length > 0 ? { http_headers: entry.headers } : {}) };
    }
    return servers;
  }

  private mcpSources(): McpSources {
    return {
      store: this.store,
      dataDir: this.dataDir,
      folders: [this.relay.home, ...this.accounts.all().map((account) => account.configDir)],
      reachable: this.reachable,
    };
  }

  /** The Alert's log source, for a Session working on one. */
  private logSourceOf(session: SessionRow): LogSource | null {
    if (session.alertId === null) return null;
    return (
      this.store.db.select({ connector: alerts.connector }).from(alerts).where(eq(alerts.id, session.alertId)).get()
        ?.connector ?? null
    );
  }

  /**
   * The Console tools bridge as Codex starts it: the launcher's `console-mcp`, handed the run's key and the daemon's
   * runtime file by name from the app-server's environment.
   */
  private bridgeEntry(): Record<string, unknown> {
    const [command, args] = helperArgv(defaultLauncher(), CONSOLE_BRIDGE_COMMAND, []);
    const launch = this.config.consoleToolsBridge ?? { command, args };
    return {
      command: launch.command,
      args: launch.args,
      env_vars: [CONSOLE_BRIDGE_ENV.key, CONSOLE_BRIDGE_ENV.runtime],
      tool_timeout_sec: CONSOLE_TOOL_TIMEOUT_SEC,
    };
  }

  private addPart(run: Run, part: Part): number {
    const index = run.parts.push(part) - 1;
    this.host.output(run, index);
    return index;
  }

  /** The app-server's notifications: text as it streams, a step per item, usage and rate limits. */
  private notified(run: Run, state: Attempt, method: string, params: unknown): void {
    switch (method) {
      case 'item/started': {
        const item = itemOf(itemNoteSchema.safeParse(params).data?.item);
        if (item) this.itemStarted(run, state, item);
        return;
      }
      case 'item/completed': {
        const item = itemOf(itemNoteSchema.safeParse(params).data?.item);
        if (item) this.itemCompleted(run, state, item);
        return;
      }
      case 'turn/plan/updated': {
        // One list per turn, redrawn in place as Codex ticks its steps off.
        const todos = todosOfPlan(params);
        if (!todos) return;
        const index = run.parts.findLastIndex((part) => part.kind === 'todos');
        if (index < 0) this.addPart(run, todos);
        else {
          run.parts[index] = todos;
          this.host.output(run, index);
        }
        return;
      }
      case 'item/agentMessage/delta': {
        const delta = deltaSchema.safeParse(params).data;
        const index = delta ? state.texts.get(delta.itemId) : undefined;
        const part = index === undefined ? undefined : run.parts[index];
        if (delta && index !== undefined && part?.kind === 'text') {
          part.text += delta.delta;
          this.host.output(run, index);
        }
        return;
      }
      case 'account/rateLimits/updated': {
        const limits = rateLimitsSchema.safeParse(params).data?.rateLimits;
        if (!limits) return;
        state.limits = {
          primary: limits.primary ?? state.limits.primary,
          secondary: limits.secondary ?? state.limits.secondary,
        };
        this.accounts.recordWindows(state.account.id, {
          fiveHour: usageWindow(limits.primary),
          weekly: usageWindow(limits.secondary),
        });
        return;
      }
      case 'thread/tokenUsage/updated': {
        const usage = tokenUsageSchema.safeParse(params).data?.tokenUsage;
        const last = usage?.last;
        if (!last) return;
        if (usage?.modelContextWindow) this.handoff.noteWindow(state.model, usage.modelContextWindow);
        state.context = last.inputTokens + (last.cacheWriteInputTokens ?? 0);
        run.messageUsage.set(`codex-${++state.usageCount}`, {
          agentId: null,
          model: state.model,
          tokens: {
            input: last.inputTokens - last.cachedInputTokens,
            output: last.outputTokens,
            cache_read: last.cachedInputTokens,
            cache_write: last.cacheWriteInputTokens ?? 0,
          },
        });
        return;
      }
      case 'error': {
        const note = errorNoteSchema.safeParse(params).data;
        if (note?.error && !note.willRetry) {
          const kind = errorKind(note.error.codexErrorInfo);
          run.error = { message: note.error.message, code: kind === null ? null : (ERROR_CODES[kind] ?? kind) };
        }
        return;
      }
    }
  }

  private itemStarted(run: Run, state: Attempt, item: CodexItem): void {
    if (item.type === 'agentMessage') {
      state.texts.set(item.id, this.addPart(run, { kind: 'text', text: item.text }));
      return;
    }
    if (item.type === 'commandExecution') this.openCommand(run, state, item.id, item.command, item.cwd);
    else if (item.type === 'fileChange') {
      state.files.set(item.id, changedFiles(item));
      this.open(run, state, item.id, 'Edit', `Edit ${changedFiles(item)}`, null);
    } else if (item.type === 'mcpToolCall') this.openMcpCall(run, state, item);
    else return;
    this.show(run, state, item);
  }

  /** The step a command or tool call showed when it started gets its output and outcome. */
  private finishTool(run: Run, item: CodexItem): void {
    const tool = itemTool(item);
    const index = run.parts.findIndex((part) => part.kind === 'step' && part.tool?.id === item.id);
    const part = run.parts[index];
    if (tool === null || part?.kind !== 'step') return;
    run.parts[index] = { ...part, tool };
    this.host.output(run, index);
  }

  /** An item's parts, once. */
  private show(run: Run, state: Attempt, item: CodexItem): void {
    if (state.shown.has(item.id)) return;
    state.shown.add(item.id);
    for (const part of itemParts(item, run.serverLabel)) {
      this.addPart(run, part);
      run.onPart?.(part);
    }
  }

  private itemCompleted(run: Run, state: Attempt, item: CodexItem): void {
    switch (item.type) {
      case 'agentMessage': {
        run.said.push(item.text);
        const parts = itemParts(item);
        const at = state.texts.get(item.id);
        state.texts.delete(item.id);
        const from = at ?? run.parts.length;
        run.parts.splice(from, at === undefined ? 0 : 1, ...parts);
        // Text streaming after it moves along with the parts the finished one became.
        for (const [id, index] of state.texts) if (index > from) state.texts.set(id, index + parts.length - 1);
        for (let index = from; index < from + parts.length; index++) this.host.output(run, index);
        for (const part of parts) run.onPart?.(part);
        return;
      }
      case 'commandExecution': {
        this.openCommand(run, state, item.id, item.command, item.cwd);
        this.show(run, state, item);
        this.finishTool(run, item);
        const ok = item.status === 'completed' && (item.exitCode === null || item.exitCode === 0);
        const output = redact(maskSecrets((item.aggregatedOutput ?? '').trim())).slice(-500);
        this.close(
          run,
          item.id,
          item.status === 'declined'
            ? 'denied'
            : ok
              ? 'ok'
              : `exit ${item.exitCode ?? item.status}${output ? `: ${output}` : ''}`,
        );
        return;
      }
      case 'fileChange':
        this.open(run, state, item.id, 'Edit', `Edit ${changedFiles(item)}`, null);
        this.show(run, state, item);
        this.close(run, item.id, item.status === 'completed' ? 'ok' : item.status === 'declined' ? 'denied' : 'failed');
        return;
      case 'mcpToolCall': {
        this.openMcpCall(run, state, item);
        state.mcpCalls.delete(item.id);
        this.show(run, state, item);
        this.finishTool(run, item);
        const failed = item.status !== 'completed';
        if (failed) {
          const connection = this.connections.find(item.server);
          if (connection) this.connections.failed(connection.id);
        }
        this.close(run, item.id, failed ? (item.error?.message ?? item.status) : 'ok');
        if (!failed) void this.captureApp(run, item);
        return;
      }
      // The completed plan item is the whole plan; its deltas are not drawn.
      case 'reasoning':
      case 'plan':
        this.show(run, state, item);
        return;
      case 'userMessage':
        return;
    }
  }

  /** The MCP App of a finished call whose tool declares a `ui://` page, drawn after the call's step. */
  private async captureApp(run: Run, item: Extract<CodexItem, { type: 'mcpToolCall' }>): Promise<void> {
    const resourceUri = codexAppResourceUri(item);
    if (resourceUri === undefined || item.result === undefined || item.result === null) return;
    const part = await Promise.race([
      this.mcpApps.capture(
        run.sessionId,
        {
          callId: item.id,
          server: item.server,
          tool: item.tool,
          input: asObject(item.arguments),
          result: item.result,
        },
        resourceUri,
      ),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), APP_CAPTURE_TIMEOUT_MS).unref()),
    ]);
    if (part === null || this.runs.get(run.sessionId) !== run) return;
    this.addPart(run, part);
  }

  private openCommand(run: Run, state: Attempt, id: string, command: string, cwd: string): void {
    this.open(run, state, id, 'Bash', commandText(command), classifyCall('Bash', { command }, cwd));
  }

  private openMcpCall(run: Run, state: Attempt, item: Extract<CodexItem, { type: 'mcpToolCall' }>): void {
    const name = mcpToolName(item.server, item.tool);
    const input =
      typeof item.arguments === 'object' && item.arguments !== null && !Array.isArray(item.arguments)
        ? (item.arguments as Record<string, unknown>)
        : {};
    state.mcpCalls.set(item.id, { server: item.server, tool: item.tool, input });
    // The console's own tools are logged as a Claude run logs them.
    if (item.server === CONSOLE_TOOLS_SERVER) {
      const text = mcpCallText(item.server, item.tool, item.arguments, run.serverLabel);
      this.open(run, state, item.id, name, text, this.tools.loggedCall(run, name, input, item.id));
      return;
    }
    const call = classifyCall(name, input, run.workingDir);
    const connection = this.connections.find(item.server);
    this.open(
      run,
      state,
      item.id,
      name,
      mcpCallText(item.server, item.tool, item.arguments, run.serverLabel),
      call && {
        ...call,
        ...(isClassedTool(name) ? { command: callSummary(item.server, item.tool, input) } : {}),
        ...(connection ? { connectionId: connection.id } : {}),
      },
    );
  }

  /** Opens the item's run step and, for a call that leaves the console, its Action Log row, before it runs; once. */
  private open(
    run: Run,
    state: Attempt,
    id: string,
    tool: string,
    summary: string,
    call: ReturnType<typeof classifyCall> | (NonNullable<ReturnType<typeof classifyCall>> & { connectionId?: string }),
  ): void {
    if (state.opened.has(id)) return;
    state.opened.add(id);
    this.steps.start(run, { id, agentId: null, tool, summary });
    if (call) run.toolRows.set(id, this.actionLog.start({ sessionId: run.sessionId, ...call }));
  }

  /** Ends the item's step and Action Log row: `ok`, `denied` by the operator, or the error it failed with. */
  private close(run: Run, id: string, outcome: string): void {
    const row = run.toolRows.get(id);
    run.toolRows.delete(id);
    if (outcome === 'ok') {
      this.steps.finish(id, { ok: true });
      if (row) this.actionLog.finish(row, ActionOutcome.Ok);
    } else if (outcome === 'denied') {
      this.steps.finish(id, { ok: false, error: 'denied by the operator' });
      if (row) this.actionLog.finish(row, ActionOutcome.Denied);
    } else {
      this.steps.finish(id, { ok: false, error: outcome });
      if (row) this.actionLog.finish(row, ActionOutcome.Failed, redact(maskSecrets(outcome)).slice(0, 500));
    }
  }

  /** The app-server's own requests: Approvals in the Session's Access mode, the agent's questions, fresh tokens. */
  private async requested(run: Run, state: Attempt, method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case 'item/commandExecution/requestApproval': {
        const asked = commandApprovalSchema.parse(params);
        const { command, networkApprovalContext: host, additionalPermissions: access } = asked;
        const cwd = asked.cwd ?? run.workingDir;
        if (command) this.openCommand(run, state, asked.itemId, command, cwd);
        const again = state.asked.has(asked.itemId);
        state.asked.add(asked.itemId);
        const decision = await this.waits.ask(
          run,
          {
            actionLogId: again ? null : (run.toolRows.get(asked.itemId) ?? null),
            sessionId: run.sessionId,
            kind: ApprovalKind.Command,
            summary: [
              ...(asked.kind === 'writeStdin' ? ['Send input to a command that is already running'] : []),
              ...(command ? [`$ ${command}`] : []),
              ...(command && cwd !== run.workingDir ? [`In ${cwd}`] : []),
              ...(host ? [`Reach ${host.host} (${host.protocol})`] : []),
              ...(access ? accessLines(access) : []),
              ...(asked.reason ? [asked.reason] : []),
            ].join('\n'),
          },
          asked.itemId,
        );
        return { decision: decision === ApprovalStatus.Approved ? 'accept' : 'decline' };
      }
      case 'item/fileChange/requestApproval': {
        const asked = fileApprovalSchema.parse(params);
        if (run.accessMode === AccessMode.AcceptEdits && run.interactionMode !== InteractionMode.Plan)
          return { decision: 'accept' };
        const decision = await this.waits.ask(
          run,
          {
            actionLogId: null,
            sessionId: run.sessionId,
            kind: ApprovalKind.Edit,
            summary: [
              `Edit ${state.files.get(asked.itemId) ?? 'files'}`,
              ...(asked.grantRoot ? [`Write anything under ${asked.grantRoot} from now on`] : []),
              ...(asked.reason ? [asked.reason] : []),
            ].join('\n'),
          },
          asked.itemId,
        );
        return { decision: decision === ApprovalStatus.Approved ? 'accept' : 'decline' };
      }
      case 'item/permissions/requestApproval': {
        const asked = permissionsSchema.parse(params);
        const decision = await this.waits.ask(
          run,
          {
            actionLogId: null,
            sessionId: run.sessionId,
            kind: ApprovalKind.Command,
            summary: [
              `Allow Codex more access until its turn ends${asked.reason ? `: ${asked.reason}` : ''}`,
              ...accessLines(asked.permissions),
            ].join('\n'),
          },
          asked.itemId,
        );
        const granted = Object.fromEntries(
          Object.entries(asked.permissions).filter(([, value]) => value !== null && value !== undefined),
        );
        return { permissions: decision === ApprovalStatus.Approved ? granted : {}, scope: 'turn' };
      }
      case 'item/tool/requestUserInput': {
        const asked = questionSchema.parse(params);
        for (const question of asked.questions) {
          const part: Part = {
            kind: 'question',
            text: question.question,
            header: question.header,
            multi_select: false,
            options: question.options ?? [],
          };
          this.addPart(run, part);
          run.onPart?.(part);
        }
        const answers = await this.waits.question(
          run,
          asked.itemId,
          asked.questions.map((question) => ({
            id: question.id,
            header: question.header,
            text: question.question,
            multi_select: false,
            secret: question.isSecret ?? false,
            options: question.options ?? [],
          })),
        );
        // A dismissed question goes back with no answers, and Codex carries on without them.
        return {
          answers: Object.fromEntries(Object.entries(answers ?? {}).map(([id, values]) => [id, { answers: values }])),
        };
      }
      case 'mcpServer/elicitation/request': {
        const asked = elicitationSchema.parse(params);
        // Codex asks this way before an MCP tool call its approval policy holds back.
        if (asked._meta?.codex_approval_kind === 'mcp_tool_call') {
          // The console's own tools run at once in every Access mode. In plan mode Codex asks only about one that is
          // not annotated read only, and that question is the operator's, as on Claude Code.
          if (asked.serverName === CONSOLE_TOOLS_SERVER && run.interactionMode !== InteractionMode.Plan)
            return { action: 'accept', content: null, _meta: null };
          const tool = asked._meta.tool_name;
          const input = asObject(asked._meta.tool_params);
          // The request does not name its call: it is the open one with the same tool and input, or else the server's
          // only open one.
          const open = [...state.mcpCalls].filter(([, call]) => call.server === asked.serverName);
          const callId = (open.find(([, call]) => call.tool === tool && isDeepStrictEqual(call.input, input)) ??
            (open.length === 1 ? open[0] : undefined))?.[0];
          if (callId !== undefined) state.mcpCalls.delete(callId);
          const decision = await this.waits.ask(
            run,
            {
              actionLogId: callId === undefined ? null : (run.toolRows.get(callId) ?? null),
              sessionId: run.sessionId,
              kind: ApprovalKind.Command,
              summary:
                asked.serverName === CONSOLE_TOOLS_SERVER && tool !== undefined
                  ? commandSummary(mcpToolName(asked.serverName, tool), input)
                  : `${run.serverLabel?.(asked.serverName) ?? asked.serverName}: ${asked.message ?? 'run a tool'}`,
            },
            callId ?? crypto.randomUUID(),
          );
          return { action: decision === ApprovalStatus.Approved ? 'accept' : 'decline', content: null, _meta: null };
        }
        this.addPart(run, {
          kind: 'step',
          text: `${asked.serverName} asked for input the console cannot show; declined`,
        });
        return { action: 'decline', content: null, _meta: null };
      }
      default:
        throw new CodexRpcError(method, -32601, 'the console does not answer this request');
    }
  }

  /** The usage of the run's model calls since the last save; they are forgotten. */
  private takeUsage(run: Run): UsageLine[] {
    const lines = [...run.messageUsage.values()].map((one) => ({ agent_id: null, model: one.model, ...one.tokens }));
    run.messageUsage.clear();
    return mergeLines(lines);
  }

  /** The run hit the account's usage limit: when, and when the window resets. */
  private noteLimit(run: Run, resetsAtSeconds: number | null): void {
    run.limitSince ??= new Date().toISOString();
    this.sessions.write(run.sessionId, {
      runLimitSince: run.limitSince,
      ...(resetsAtSeconds === null ? {} : { runLimitResetsAt: isoOf(resetsAtSeconds) }),
    });
  }
}
