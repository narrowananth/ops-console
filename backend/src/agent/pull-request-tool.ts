import { createSdkMcpServer, type McpSdkServerConfigWithInstance, tool } from '@anthropic-ai/claude-agent-sdk';
import {
  FindingSeverity,
  modelIdSchema,
  PrAction,
  ReplyVerdict,
  ReviewVerdict,
  SpawnRole,
  ThreadOutcome,
} from '@ops-console/shared';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import type { Store } from '../db/store';
import {
  delegationTools,
  type SessionDelegation,
  WAIT_DEFAULT_SECONDS,
  WAIT_MAX_SECONDS,
  waitNote,
} from './delegation-tools';
import { type FeedbackRecorder, sendFeedbackTool } from './feedback-tool';
import { type HtmlRenderTools, htmlRenderTools } from './html-render-tool';
import { type IntegrationRunner, integrationInputSchema } from './integration-cli';
import { type NewRelicQuery, newRelicQueryInputSchema, runNewRelicQuery } from './new-relic-tool';
import { type FileSaver, runSaveFile, saveFileInputSchema } from './output-files';
import { readSessionTool, type SessionReader } from './read-session-tool';
import { listSessionsTool } from './session-list-tool';
import { type BrowserTools, CONSOLE_TOOLS_SERVER, type ProcessTools, sessionTools } from './session-tools';
import { type SetupTools, setupSessionTools } from './setup-tools';
import { type ThemeTools, themeTools } from './theme-tools';

export { CONSOLE_TOOLS_SERVER };
export const OPEN_PULL_REQUEST_TOOL = `mcp__${CONSOLE_TOOLS_SERVER}__open_pull_request`;
export const JOIN_REPO_TOOL = `mcp__${CONSOLE_TOOLS_SERVER}__join_repo`;
export const SPAWN_SESSIONS_TOOL = `mcp__${CONSOLE_TOOLS_SERVER}__spawn_sessions`;
export const SAVE_FILE_TOOL = `mcp__${CONSOLE_TOOLS_SERVER}__save_file`;
export const RUN_INTEGRATION_TOOL = `mcp__${CONSOLE_TOOLS_SERVER}__run_integration`;
const SUBMIT_THREAD_RESULTS_TOOL = `mcp__${CONSOLE_TOOLS_SERVER}__submit_thread_results`;
const SUBMIT_REPLY_VERDICTS_TOOL = `mcp__${CONSOLE_TOOLS_SERVER}__submit_reply_verdicts`;
const SUBMIT_REVIEW_TOOL = `mcp__${CONSOLE_TOOLS_SERVER}__submit_review`;

/** The console tool that ends each kind of Round: the one call that posts its results to the Git host. */
export const PR_ACTION_TOOLS: Record<PrAction, string> = {
  [PrAction.AddressComments]: SUBMIT_THREAD_RESULTS_TOOL,
  [PrAction.CheckReplies]: SUBMIT_REPLY_VERDICTS_TOOL,
  [PrAction.Review]: SUBMIT_REVIEW_TOOL,
};

/**
 * Who commits in an Address comments Round. The `pr-comments-address` skill, the Round's opening prompt and the
 * `submit_thread_results` description all say it in these words.
 */
export const ADDRESS_COMMIT_RULE =
  "You may commit to run the repository's checks. Never push: the console keeps your commits, commits the rest of your changes in this folder, and pushes them to the pull request's branch without force.";

/** The kind of Round a console tool name ends; undefined for any other tool. */
export const prActionOfTool = (toolName: string): PrAction | undefined =>
  Object.values(PrAction).find((action) => PR_ACTION_TOOLS[action] === toolName);

export const submitThreadResultsInputSchema = z.object({
  threads: z.array(
    z.object({
      comment_id: z.string().min(1),
      outcome: z.enum([ThreadOutcome.Done, ThreadOutcome.AlreadyAddressed, ThreadOutcome.Declined]),
      reply: z.string().trim().min(1),
    }),
  ),
});

export const submitReplyVerdictsInputSchema = z.object({
  threads: z.array(
    z.object({
      comment_id: z.string().min(1),
      verdict: z.enum(ReplyVerdict),
      reply: z.string().trim().min(1),
    }),
  ),
});

/** What `submit_review` takes: the verdict, the findings the console posts on their lines, and the full report. */
export const submitReviewInputSchema = z.object({
  decision: z.enum(ReviewVerdict),
  verdict: z.string(),
  findings: z.array(
    z.object({
      severity: z.enum(FindingSeverity),
      file: z.string().nullish(),
      line: z.number().int().nullish(),
      text: z.string().min(1),
    }),
  ),
  report: z.string().default(''),
});

export type ReviewOutput = z.infer<typeof submitReviewInputSchema>;

/** What the agent's submit tools call. The Workspace provides it. */
export interface PrActionTools {
  /** Posts the Session's current Round to the Git host. `action` is the Round the tool called belongs to. Throws an `ApiError` that says why nothing, or not everything, was posted. */
  submit(sessionId: string, action: PrAction, input: unknown): Promise<string>;
}

/** The tool's answer to the agent: what was posted, or why not. */
async function runPrActionTool(
  tools: PrActionTools,
  sessionId: string,
  action: PrAction,
  input: unknown,
): Promise<{ content: { type: 'text'; text: string }[]; isError?: boolean }> {
  try {
    return { content: [{ type: 'text', text: await tools.submit(sessionId, action, input) }] };
  } catch (error) {
    const why = error instanceof ApiError ? error.message : 'nothing was posted';
    return { content: [{ type: 'text', text: why }], isError: true };
  }
}

export const joinRepoInputSchema = z.object({
  /** The Repo the operator means: its name, its path on this machine, or its Git URL or `owner/name`. */
  repo: z.string().trim().min(1),
});

export type JoinRepoInput = z.infer<typeof joinRepoInputSchema>;

/** What the agent's `join_repo` tool calls. The Workspace provides it. */
export interface RepoJoiner {
  /** Whether this run may join a Repo: an Anonymous Session with no Alert behind it. */
  offers(sessionId: string): boolean;
  /** Moves the Session into the Repo; returns where it works now. Throws an `ApiError` when no imported Repo matches. */
  join(sessionId: string, input: JoinRepoInput): Promise<{ repo: string; branch: string | null }>;
}

/** Most files one spawned Session gets. */
export const SPAWN_FILES_MAX = 20;

export const spawnSessionsInputSchema = z.object({
  /** One entry per Repo: the Repo's name, path or Git URL, and the task its Session starts with. */
  sessions: z
    .array(
      z.object({
        repo: z.string().trim().min(1),
        task: z.string().trim().min(1),
        /** A model the operator named with `@model:<id>`; this Session's model when left out. */
        model: modelIdSchema.optional(),
        /** The kind of work: implementation (the default) opens a pull request; research, review and test report back. */
        role: z.enum(SpawnRole).optional(),
        /**
         * Absolute paths of files the new Session gets attached to its first message: files attached to this Session or
         * written to its output folder.
         */
        files: z.array(z.string().trim().min(1)).max(SPAWN_FILES_MAX).optional(),
      }),
    )
    .min(1),
  /** Waits for the Sessions' results before the call returns, as `wait_for_sessions` does. */
  wait: z.boolean().optional(),
  timeout_seconds: z.number().int().min(1).max(WAIT_MAX_SECONDS).optional(),
});

export type SpawnSessionsInput = z.infer<typeof spawnSessionsInputSchema>;

/** The most Spawned Sessions of one Session that may work at once (t3code's launch limit). */
export const SPAWN_LIMIT = 8;

/** What became of one entry of a `spawn_sessions` call. */
export type SpawnedEntry = { repo: string; sessionId: string | null; error: string | null };

/** What the agent's `spawn_sessions` tool calls. The Workspace provides it. */
export interface SessionSpawner {
  /** Whether this run may spawn: a chat run the operator started, in a Session no other Session spawned. */
  offers(sessionId: string): boolean;
  /**
   * Makes a Session per entry and starts its run. A Session that cannot start is reported, and the others go on. Throws
   * an `ApiError` when an entry names no Repo, or a Repo twice.
   */
  spawn(sessionId: string, input: SpawnSessionsInput, callId: string): Promise<SpawnedEntry[]>;
}

export const openPullRequestInputSchema = z.object({
  title: z.string().trim().min(1),
  description: z.string(),
  /** The branch the pull request merges into; the Repo's default branch when left out. */
  base_branch: z.string().trim().min(1).optional(),
  /** The branch to push; the branch checked out in the Repo's folder when left out. */
  branch: z.string().trim().min(1).optional(),
});

export type OpenPullRequestInput = z.infer<typeof openPullRequestInputSchema>;

/** What the agent's `open_pull_request` tool calls. The Workspace provides it. */
export interface PullRequestOpener {
  /** Whether a run working in `dir` for this Session may open a pull request: a Session in a Repo, on a supported Git host. */
  offers(sessionId: string, dir: string): boolean;
  /** Pushes the branch and opens the pull request; an open one for the branch is returned. Throws an `ApiError` when none can open. */
  open(sessionId: string, input: OpenPullRequestInput): Promise<{ number: number; url: string }>;
}

/** The tool's answer to the agent: the link, or why nothing opened. */
export async function runOpenPullRequest(
  opener: PullRequestOpener,
  sessionId: string,
  input: OpenPullRequestInput,
): Promise<{ content: { type: 'text'; text: string }[]; isError?: boolean }> {
  try {
    const opened = await opener.open(sessionId, input);
    return { content: [{ type: 'text', text: `Opened pull request #${opened.number}: ${opened.url}` }] };
  } catch (error) {
    const why = error instanceof ApiError ? error.message : 'the pull request did not open';
    return { content: [{ type: 'text', text: `No pull request was opened: ${why}` }], isError: true };
  }
}

/** The tool's answer to the agent: where the Session works now, or why it did not move. */
export async function runJoinRepo(
  joiner: RepoJoiner,
  sessionId: string,
  input: JoinRepoInput,
): Promise<{ content: { type: 'text'; text: string }[]; isError?: boolean }> {
  try {
    const joined = await joiner.join(sessionId, input);
    return {
      content: [
        {
          type: 'text',
          text: `This Session now works in the Repo ${joined.repo}${joined.branch ? ` on branch ${joined.branch}` : ''}. Change nothing more in this empty folder. Reply with one short line that you are moving into the Repo: the console starts your next turn there, with the conversation so far. There you make a branch, commit, and ask for the pull request.`,
        },
      ],
    };
  } catch (error) {
    const why = error instanceof ApiError ? error.message : 'the Session did not move';
    return { content: [{ type: 'text', text: `The Session did not join the Repo: ${why}` }], isError: true };
  }
}

/** The tool's answer to the agent: one line per entry, or why nothing started. */
export async function runSpawnSessions(
  spawner: SessionSpawner,
  sessionId: string,
  input: SpawnSessionsInput,
  callId: string,
  delegation: SessionDelegation | null = null,
  signal?: AbortSignal,
): Promise<{ content: { type: 'text'; text: string }[]; isError?: boolean }> {
  try {
    const entries = await spawner.spawn(sessionId, input, callId);
    const lines = entries.map((entry) =>
      entry.sessionId === null
        ? `failed ${entry.repo}: ${entry.error ?? 'did not start'}`
        : `started ${entry.repo} as Session ${entry.sessionId}`,
    );
    const started = entries.flatMap((entry) => (entry.sessionId === null ? [] : [entry.sessionId]));
    if (input.wait && delegation !== null && started.length > 0) {
      const result = await delegation.wait(
        sessionId,
        started,
        (input.timeout_seconds ?? WAIT_DEFAULT_SECONDS) * 1000,
        signal,
      );
      const read = JSON.stringify({ ...result, next: waitNote(result) }, null, 2);
      return { content: [{ type: 'text', text: `${lines.join('\n')}\n${read}` }] };
    }
    return {
      content: [
        {
          type: 'text',
          text: `${lines.join('\n')}\nEach Session works alone; the console shows their progress under this turn. Each one's result reaches you as a message when it finishes, and so does a question it asks. Carry on with other work and end your turn when none is left; call wait_for_sessions only when this turn needs their results.`,
        },
      ],
    };
  } catch (error) {
    const why = error instanceof ApiError ? error.message : 'the Sessions did not start';
    return { content: [{ type: 'text', text: `No Sessions were started: ${why}` }], isError: true };
  }
}

/**
 * The tools annotated read only, beside the HTML render tools, which say it themselves: in plan mode Claude Code and
 * Codex ask before any other console tool. Claude Code runs such calls of one message side by side, so
 * `browser_wait_for` is left out: the read that follows it needs the wait to be over.
 */
const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'browser_console',
  'browser_network',
  'browser_screenshot',
  'browser_snapshot',
  'browser_status',
  'browser_tabs',
  'find_local_databases',
  'list_connections',
  'list_keychain_items',
  'list_local_folder',
  'list_mcp_servers',
  'list_sessions',
  'process_output',
  'query_new_relic',
  'read_local_file',
  'read_session',
  'read_theme',
  'session_status',
  'wait_for_sessions',
]);

/**
 * The console's tools for one run and their names as `mcp__ops-console__<tool>`. Each runs at once in every Access
 * mode; in plan mode the agent asks the operator before one that is not read only. The run's driver logs the calls.
 */
export function consoleToolsServer(
  tools: {
    opener: PullRequestOpener | null;
    /** A PR Session's three submit tools, one per kind of Round, and who posts. */
    prAction?: { tools: PrActionTools } | null;
    joiner: RepoJoiner | null;
    spawner?: SessionSpawner | null;
    /** The tool-use id of the `spawn_sessions` call being run, set by the PreToolUse hook. */
    spawnCallId?: () => string;
    saver: FileSaver | null;
    integrations?: IntegrationRunner | null;
    /** New Relic logs read with a User API key, which only the daemon holds. */
    newRelic?: NewRelicQuery | null;
    browser?: BrowserTools | null;
    processes?: ProcessTools | null;
    /** The Setup tools of the operator's chat. */
    setup?: SetupTools | null;
    /** Who reads the Session's conversation for `read_session`. */
    reader?: SessionReader | null;
    /** The store `list_sessions` reads, offered with `read_session`. */
    sessionList?: Store | null;
    /** Who follows the Sessions this one started and messages other Sessions. */
    delegation?: SessionDelegation | null;
    /** `html_preview` and `html_render`; `localImages` in Full access, `callId` the `html_render` call being run. */
    html?: { tools: HtmlRenderTools; localImages: boolean; callId: () => string } | null;
    /** `read_theme` and `set_theme`: the operator's chat restyles the console. */
    theme?: ThemeTools | null;
    /** `send_feedback`, while Feedback reports are not off. */
    feedback?: FeedbackRecorder | null;
    /** Aborts when the operator stops the run. */
    signal?: AbortSignal;
  },
  sessionId: string,
): { server: McpSdkServerConfigWithInstance; toolNames: string[] } {
  const {
    opener,
    prAction = null,
    joiner,
    spawner = null,
    spawnCallId = () => '',
    saver,
    integrations = null,
    newRelic = null,
    browser = null,
    processes = null,
    setup = null,
    reader = null,
    sessionList = null,
    delegation = null,
    html = null,
    theme = null,
    feedback = null,
    signal,
  } = tools;
  const config = {
    name: CONSOLE_TOOLS_SERVER,
    tools: [
      ...(opener
        ? [
            tool(
              'open_pull_request',
              "Pushes a branch and opens a pull request on the Repo's Git host. When the branch has a pull request already, it pushes the new commits and returns that pull request's link. A branch that moved on origin is rebased onto it first, never forced. Commit the work first. Never push or open one any other way.",
              openPullRequestInputSchema.shape,
              (args) => runOpenPullRequest(opener, sessionId, args),
            ),
          ]
        : []),
      ...(prAction ? Object.values(PrAction).map((action) => submitTool(action, prAction.tools, sessionId)) : []),
      ...(joiner
        ? [
            tool(
              'join_repo',
              "Moves this Session into a Repo the operator imported, so you work in the real checkout on a branch and can commit and open a pull request. Use it when the operator names a repository or says where the issue is. Give the Repo's name, its path on this machine, or its Git URL.",
              joinRepoInputSchema.shape,
              (args) => runJoinRepo(joiner, sessionId, args),
            ),
          ]
        : []),
      ...(spawner
        ? [
            tool(
              'spawn_sessions',
              `Starts a Session in each of several imported Repos at once, so the Repos' tasks run in parallel. Give one entry per Repo: the Repo's name, path or Git URL, the task for its Session, written so the agent there needs nothing else (it does not see this conversation), and its role: implementation (the default) works on its own branch and opens its own pull request; research, review and test change nothing and report back. To hand a Session files (a screenshot, a log, a spec), list their absolute paths in files: a file attached to this Session, or one you wrote to this Session's output folder (copy a file there first). Each Session's result reaches you as a message when it finishes; set wait for this call to return their results instead. At most ${SPAWN_LIMIT} of this Session's started Sessions work at once. Not for the Repo this Session works in: do that work here.`,
              spawnSessionsInputSchema.shape,
              (args) => runSpawnSessions(spawner, sessionId, args, spawnCallId(), delegation, signal),
            ),
          ]
        : []),
      ...(integrations
        ? [
            tool(
              'run_integration',
              'Runs an integration CLI (pup for Datadog, gh, glab, bkt, slashdocs) in the console, as the operator, and records it in the Action Log. Give cli and args: the command words first, then the flags, one argument per entry, no shell (for example gh with args pr, view, 12, --repo, owner/name).',
              integrationInputSchema.shape,
              async (args) => {
                const done = await integrations.run(args);
                return { content: [{ type: 'text' as const, text: done.text }], ...(done.ok ? {} : { isError: true }) };
              },
            ),
          ]
        : []),
      ...(newRelic
        ? [
            tool(
              'query_new_relic',
              "Runs one read-only NRQL query against the New Relic account the console reads logs from, with the console's own User API key, and returns the rows (at most 200). Give the NRQL text only: a SELECT or FROM query, or SHOW EVENT TYPES, with its own SINCE and LIMIT. The account and Region are fixed. Runs at once and is logged.",
              newRelicQueryInputSchema.shape,
              (args) => runNewRelicQuery(newRelic, args),
            ),
          ]
        : []),
      ...(saver
        ? [
            tool(
              'save_file',
              "Copies a file, or a whole folder with its files, from your output folder into a folder the operator names, such as ~/Downloads or ~/Documents. Give the name of the file or folder in your output folder and the destination folder's absolute path. A folder is copied as a new folder of that name inside the destination, so to make ~/Documents/sample-project, build sample-project in your output folder and save it to ~/Documents. A folder or file that is already there is never merged into; a file of the same name is replaced.",
              saveFileInputSchema.shape,
              (args) => runSaveFile(saver, sessionId, args),
            ),
          ]
        : []),
      ...(setup ? setupSessionTools(setup, sessionId, signal) : []),
      ...sessionTools(browser, processes, sessionId, signal),
      ...(reader ? [readSessionTool(reader, sessionId)] : []),
      ...(sessionList ? [listSessionsTool(sessionList)] : []),
      ...(delegation ? delegationTools(delegation, sessionId, signal) : []),
      ...(html ? htmlRenderTools(html.tools, sessionId, html.localImages, html.callId) : []),
      ...(theme ? themeTools(theme) : []),
      ...(feedback ? [sendFeedbackTool(feedback, sessionId)] : []),
    ].map((one) => (READ_ONLY_TOOLS.has(one.name) ? { ...one, annotations: { readOnlyHint: true } } : one)),
  };
  return {
    server: createSdkMcpServer(config),
    toolNames: config.tools.map(({ name }) => `mcp__${CONSOLE_TOOLS_SERVER}__${name}`),
  };
}

/** The tool that ends a Round of this action. */
function submitTool(action: PrAction, tools: PrActionTools, sessionId: string) {
  const run = (args: unknown) => runPrActionTool(tools, sessionId, action, args);
  switch (action) {
    case PrAction.AddressComments:
      return tool(
        'submit_thread_results',
        `Reports what you did with each thread the operator ticked, once your work is done. Give every ticked thread's comment_id exactly once, with outcome done, already_addressed or declined and a reply: what you changed (done), the code that already settles it (already_addressed), or why not (declined). Write the reply in plain words, without the outcome name and without commit hashes: the console adds the new commit to a done reply. The console then posts each reply in its thread and resolves the done and already_addressed ones. ${ADDRESS_COMMIT_RULE} A refused call says why; fix it and call again.`,
        submitThreadResultsInputSchema.shape,
        run,
      );
    case PrAction.CheckReplies:
      return tool(
        'submit_reply_verdicts',
        "Gives your verdict on each thread you checked, once you are done. Give every thread's comment_id exactly once, with verdict fixed, partly_fixed or not_fixed and a reply for the thread. The console posts each reply and resolves the fixed ones. Nothing you changed in this folder is kept. A refused call says why; fix it and call again.",
        submitReplyVerdictsInputSchema.shape,
        run,
      );
    case PrAction.Review:
      return tool(
        'submit_review',
        'Submits your review of the pull request once it is done: the decision, a one-sentence verdict, the findings and the full report. The console posts each finding on its line and the summary on the pull request. Nothing you changed in this folder is kept. A refused call says why; fix it and call again.',
        submitReviewInputSchema.shape,
        run,
      );
  }
}
