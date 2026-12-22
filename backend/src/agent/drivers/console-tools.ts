import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { Inject, Injectable } from '@nestjs/common';
import { AccessMode, ActionKind, FeedbackMode, type LogSource, RunPurpose } from '@ops-console/shared';
import { redact } from '../../action-log/redact';
import { STORE, type Store } from '../../db/store';
import {
  ANSWER_SESSION_QUESTION_TOOL,
  CANCEL_SESSIONS_TOOL,
  SEND_TO_SESSION_TOOL,
  type SessionDelegation,
  sendToSessionInputSchema,
} from '../delegation-tools';
import { DEVICE_TOOL_NAMES, type DeviceTools } from '../device-tools';
import { type EnvironmentAgentTools, environmentToolWrites } from '../environment-tools';
import type { FeedbackRecorder } from '../feedback-tool';
import { HTML_RENDER_TOOL_NAME } from '../html-render-tool';
import { HtmlRenders } from '../html-renders';
import { type IntegrationInput, integrationInputSchema, runCli } from '../integration-cli';
import { offersNewRelicQuery } from '../mcp-scope';
import { NEW_RELIC_QUERY_TOOL, type NewRelicQuery } from '../new-relic-tool';
import { OutputFiles, saveFileInputSchema } from '../output-files';
import { stepText } from '../parts';
import {
  consoleToolsServer,
  JOIN_REPO_TOOL,
  joinRepoInputSchema,
  type PrActionTools,
  type PullRequestOpener,
  prActionOfTool,
  type RepoJoiner,
  RUN_INTEGRATION_TOOL,
  SAVE_FILE_TOOL,
  type SessionSpawner,
  SPAWN_SESSIONS_TOOL,
  spawnSessionsInputSchema,
} from '../pull-request-tool';
import type { SessionReader } from '../read-session-tool';
import { isOperatorChat, type Run } from '../runs';
import { SESSION_GROUP_WRITE_TOOLS } from '../session-group-tools';
import { SessionGroups } from '../session-groups';
import {
  BROWSER_EVALUATE_TOOL,
  BROWSER_QUIET_TOOLS,
  type BrowserTools,
  browserEvaluateInputSchema,
  PROCESS_OUTPUT_TOOL,
  type ProcessTools,
  START_PROCESS_TOOL,
  STOP_PROCESS_TOOL,
  startProcessInputSchema,
} from '../session-tools';
import { parseSetupCall, type SetupTools, setupToolOf } from '../setup-tools';
import { SET_THEME_TOOL, setThemeInputSchema, type ThemeTools } from '../theme-tools';

/** The console's own tools one run gets, whichever agent runs it. */
export type RunConsoleTools = {
  /** The tool groups offered, for a run's options key. */
  names: string[];
  /** Whether the Setup tools are among them, so the run is told about them. */
  setup: boolean;
  /** The `ops-console` MCP server with those tools; null when the run gets none. */
  server: McpSdkServerConfigWithInstance | null;
};

/** What the Action Log records for a call to one of the console's own tools, before it runs. */
export type ConsoleToolCall = { kind: ActionKind; target: string; command: string };

/**
 * Who runs the console's own tools. Other modules set them once through `AgentRuntime`, which this module does not
 * import; the drivers offer them to their runs: the Claude driver in process, the Codex driver through the Console tools
 * bridge.
 */
@Injectable()
export class ConsoleTools {
  /** Who opens a pull request when the agent asks. Set once by the Workspace. */
  opener: PullRequestOpener | null = null;
  /** Who posts a PR action Session's results when its agent calls the submit tool. Set once by the Workspace. */
  prActionTools: PrActionTools | null = null;
  /** Who moves an Anonymous Session into a Repo when the agent asks. Set once by the Workspace. */
  joiner: RepoJoiner | null = null;
  /** Who starts Sessions in several Repos when the agent asks. Set once by the Workspace. */
  spawner: SessionSpawner | null = null;
  /** Who runs the browser tools. Set once by the Browser module. */
  browserTools: BrowserTools | null = null;
  /** Who runs the New Relic query tool, with the User API key only the daemon holds. Set once by the Monitor module. */
  newRelicQuery: NewRelicQuery | null = null;
  /** Who runs the setup tools of an Anonymous Session. Set once by the Anonymous tools module. */
  setupTools: SetupTools | null = null;
  /** Who runs the process tools. Set once by the Processes module. */
  processTools: ProcessTools | null = null;
  /** Who reads a Session's conversation for `read_session`. Set once by the runtime. */
  sessionReader: SessionReader | null = null;
  /** Who reads and sets the Environment theme. Set once by the Themes module. */
  themeTools: ThemeTools | null = null;
  /** Who runs the device tools. Set once by the Devices module. */
  deviceTools: DeviceTools | null = null;
  /** Who follows Spawned Sessions and messages other Sessions. Set once by the Workspace. */
  delegation: SessionDelegation | null = null;
  /** Who keeps the agent's Feedback reports. Set once by the Feedback module. */
  feedback: FeedbackRecorder | null = null;
  /** Who runs the Environment tools. Set once by the Environments module. */
  environmentTools: EnvironmentAgentTools | null = null;

  constructor(
    @Inject(OutputFiles) private readonly outputs: OutputFiles,
    @Inject(SessionGroups) private readonly sessionGroups: SessionGroups,
    @Inject(STORE) private readonly store: Store,
    @Inject(HtmlRenders) private readonly htmlRenders: HtmlRenders,
  ) {}

  /**
   * The tools a run gets, by what it is: the operator's chat or a job, a pull request Round, a run with an output
   * folder or a read-only one. `outputFolder` is the run's, null when it has none; `logSource` is its Alert's.
   */
  forRun(run: Run, outputFolder: string | null, logSource: LogSource | null): RunConsoleTools {
    const operatorChat = isOperatorChat(run);
    // The Setup tools: the operator's chat in any Session, never a job or a pull request Round.
    const setup = operatorChat && this.setupTools?.offers(run.sessionId) ? this.setupTools : null;
    const opener = run.prAction === null && this.opener?.offers(run.sessionId, run.workingDir) ? this.opener : null;
    // A PR Session's tools: the calls that end each kind of Round.
    const prAction = run.prAction !== null && this.prActionTools ? { tools: this.prActionTools } : null;
    // Only a run the operator started: a job's run or a Verification in an Anonymous Session stays where it is.
    const repoJoiner = run.onFinish === null && this.joiner?.offers(run.sessionId) ? this.joiner : null;
    const joiner: RepoJoiner | null = repoJoiner && {
      offers: (sessionId) => repoJoiner.offers(sessionId),
      // Once the Session moved, the run's next turn starts in the Repo's folder.
      join: async (sessionId, input) => {
        const joined = await repoJoiner.join(sessionId, input);
        run.joinedRepo = true;
        return joined;
      },
    };
    // A chat the operator started, in a Session no other Session spawned.
    const spawner =
      run.onFinish === null &&
      run.purpose === RunPurpose.Chat &&
      run.prAction === null &&
      this.spawner?.offers(run.sessionId)
        ? this.spawner
        : null;
    // The browser and the Session's processes: only a chat the operator started, never a job (ADR 0007).
    const browser = operatorChat && this.browserTools?.offers(run.sessionId) ? this.browserTools : null;
    const processes = operatorChat && this.processTools?.offers(run.sessionId) ? this.processTools : null;
    const saver = outputFolder === null ? null : this.outputs;
    // The integration CLIs run in the daemon, as the operator, in the Session's output folder.
    const integrations =
      outputFolder === null ? null : { run: (input: IntegrationInput) => runCli(input.cli, input.args, outputFolder) };
    // New Relic read with a User API key has no MCP server: the daemon runs the query with the key.
    const newRelic =
      offersNewRelicQuery(run.purpose, logSource) && this.newRelicQuery?.offers() ? this.newRelicQuery : null;
    // The operator's chat, and any run that opened with a handoff, reads its own Session's conversation.
    const reader = operatorChat || run.handedOver ? this.sessionReader : null;
    // `list_sessions`, with `read_session`: the operator's chat finds a Session, archived ones too, and reads it.
    const sessionList = operatorChat && reader ? this.store : null;
    // The Session group tools: the operator's chat, while groups are on (docs/specs/session-groups.md).
    const groups =
      operatorChat && this.sessionGroups.enabled() ? { groups: this.sessionGroups, store: this.store } : null;
    // The Environment tools: the operator's chat (docs/specs/environments.md).
    const environments =
      operatorChat && this.environmentTools ? { tools: this.environmentTools, access: run.accessMode } : null;
    // HTML renders: the operator's chat. A Session in Full access may have the daemon read a page file and local images.
    const html = operatorChat
      ? {
          tools: this.htmlRenders,
          localImages: run.accessMode === AccessMode.Full,
          callId: () => run.renderCallIds.shift() ?? '',
        }
      : null;
    // The theme tools: the operator's chat, which restyles the console when asked.
    const theme = operatorChat ? this.themeTools : null;
    // Simulators and emulators: the operator's chat, while Agent device access is on.
    const devices = operatorChat && this.deviceTools?.offers() ? this.deviceTools : null;
    // Following Spawned Sessions and messaging other Sessions: the operator's chat, a Spawned Session's included.
    const delegation = operatorChat ? this.delegation : null;
    // Feedback reports: the operator's chat, unless they are off (docs/specs/server-remaining.md).
    const feedback =
      operatorChat && this.feedback && this.feedback.setting().mode !== FeedbackMode.Off ? this.feedback : null;
    const offered = {
      devices,
      opener,
      prAction,
      joiner,
      spawner,
      saver,
      integrations,
      newRelic,
      browser,
      processes,
      setup,
      reader,
      sessionList,
      delegation,
      groups,
      environments,
      html,
      theme,
      feedback,
    };
    const names = Object.entries(offered)
      .filter(([, one]) => one)
      .map(([name]) => name);
    return {
      names,
      setup: setup !== null,
      server:
        names.length === 0
          ? null
          : consoleToolsServer(
              { ...offered, spawnCallId: () => run.spawnCallIds.shift() ?? '', signal: run.abort.signal },
              run.sessionId,
            ),
    };
  }

  /**
   * What the Action Log records for a call to one of the console's own tools (`toolName` as `mcp__ops-console__<tool>`);
   * null for a call it does not record here: opening a pull request (the opener records its push), joining a Repo,
   * spawning Sessions, saving a file, and a call whose input the tool refuses. `stepId` is the call's step, which the
   * Sessions a `spawn_sessions` call starts are tied to.
   */
  loggedCall(run: Run, toolName: string, toolInput: Record<string, unknown>, stepId: string): ConsoleToolCall | null {
    if (toolName === SPAWN_SESSIONS_TOOL) {
      const parsed = spawnSessionsInputSchema.safeParse(toolInput);
      if (!parsed.success) return null;
      // The tool reads its call id from here, to tie each Session it starts to this step.
      run.spawnCallIds.push(stepId);
      const repos = parsed.data.sessions.map((entry) => entry.repo);
      return { kind: ActionKind.Query, target: repos.join(', '), command: `spawn_sessions ${repos.join(', ')}` };
    }
    if (toolName === SEND_TO_SESSION_TOOL) {
      const parsed = sendToSessionInputSchema.safeParse(toolInput);
      return parsed.success
        ? {
            kind: ActionKind.Message,
            target: `session ${parsed.data.session_id}`,
            command: `send_to_session ${parsed.data.session_id}: ${redact(parsed.data.text).slice(0, 500)}`,
          }
        : null;
    }
    if (toolName === CANCEL_SESSIONS_TOOL || toolName === ANSWER_SESSION_QUESTION_TOOL) {
      return { kind: ActionKind.Query, target: 'spawned sessions', command: stepText(toolName, toolInput) };
    }
    if (toolName === HTML_RENDER_TOOL_NAME) {
      // The tool reads its call id from here: the page is kept under it, and the Session page finds it by it.
      run.renderCallIds.push(stepId);
      return null;
    }
    if (toolName === SET_THEME_TOOL) {
      const parsed = setThemeInputSchema.safeParse(toolInput);
      if (!parsed.success) return null;
      const { theme_id, theme, appearance } = parsed.data;
      const parts = [
        theme_id === undefined ? null : `${theme ? 'publish and use' : 'use'} theme ${theme_id}`,
        appearance === undefined ? null : `mode ${appearance}`,
      ].filter((part) => part !== null);
      return { kind: ActionKind.Query, target: 'theme', command: `set_theme ${parts.join(', ')}` };
    }
    const environmentWrite = environmentToolWrites(toolName, toolInput);
    if (environmentWrite !== null) {
      return { kind: ActionKind.Query, target: 'environments', command: environmentWrite };
    }
    if (SESSION_GROUP_WRITE_TOOLS.has(toolName)) {
      return { kind: ActionKind.Query, target: 'session groups', command: stepText(toolName, toolInput) };
    }
    if (toolName === JOIN_REPO_TOOL) {
      const parsed = joinRepoInputSchema.safeParse(toolInput);
      return parsed.success
        ? { kind: ActionKind.Query, target: parsed.data.repo, command: `join_repo ${parsed.data.repo}` }
        : null;
    }
    if (toolName === SAVE_FILE_TOOL) {
      const parsed = saveFileInputSchema.safeParse(toolInput);
      return parsed.success
        ? {
            kind: ActionKind.Shell,
            target: parsed.data.folder,
            command: `save_file ${parsed.data.name} to ${parsed.data.folder}`,
          }
        : null;
    }
    const round = run.prAction === null ? undefined : prActionOfTool(toolName);
    if (round !== undefined) {
      return {
        kind: ActionKind.Query,
        target: 'pull request',
        command: `submit the results of ${round.replace('_', ' ')}`,
      };
    }
    const setupTool = setupToolOf(toolName);
    if (setupTool) {
      const parsed = parseSetupCall(setupTool, toolInput);
      if ('error' in parsed || !this.setupTools) return null;
      try {
        const { target, command } = this.setupTools.plan(run.sessionId, parsed.call);
        return { kind: ActionKind.Query, target, command };
      } catch {
        // The call cannot run: the tool answers why, and nothing leaves the console.
        return null;
      }
    }
    if (toolName === RUN_INTEGRATION_TOOL) {
      const parsed = integrationInputSchema.safeParse(toolInput);
      if (!parsed.success) return null;
      const { cli, args } = parsed.data;
      // The CLI runs in the output folder: make sure it is still there.
      this.outputs.ensure(run.sessionId);
      const command = redact(`${cli} ${args.map((arg) => (/[\s"']/.test(arg) ? JSON.stringify(arg) : arg)).join(' ')}`);
      return { kind: ActionKind.Shell, target: cli, command: `in the console: ${command}` };
    }
    if (toolName === START_PROCESS_TOOL) {
      const parsed = startProcessInputSchema.safeParse(toolInput);
      return parsed.success
        ? { kind: ActionKind.Shell, target: 'session process', command: parsed.data.command }
        : null;
    }
    if (toolName === BROWSER_EVALUATE_TOOL) {
      const parsed = browserEvaluateInputSchema.safeParse(toolInput);
      return parsed.success
        ? {
            kind: ActionKind.Query,
            target: 'session browser',
            command: `browser_evaluate ${parsed.data.script.slice(0, 500)}`,
          }
        : null;
    }
    if (toolName === NEW_RELIC_QUERY_TOOL) {
      return { kind: ActionKind.Query, target: 'New Relic', command: `NRQL ${redact(String(toolInput.nrql ?? ''))}` };
    }
    if (DEVICE_TOOL_NAMES.has(toolName)) {
      return { kind: ActionKind.Shell, target: 'device', command: stepText(toolName, toolInput) };
    }
    if (BROWSER_QUIET_TOOLS.has(toolName) || toolName === PROCESS_OUTPUT_TOOL || toolName === STOP_PROCESS_TOOL) {
      return { kind: ActionKind.Query, target: 'session browser', command: stepText(toolName, toolInput) };
    }
    return null;
  }
}
