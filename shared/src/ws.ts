import { z } from 'zod';
import { promptSuggestionSchema } from './agent-runtime';
import {
  ActionKind,
  ActionOutcome,
  ApprovalKind,
  ApprovalStatus,
  PrAction,
  partSchema,
  RunOutcome,
  SessionState,
  SwitchReason,
} from './agents';
import { backgroundActivitySchema } from './background-activity';
import { sessionProcessSchema } from './browser';
import { connectionTypeStateSchema, keychainWaitSchema } from './connections';
import { desktopAppSchema } from './desktop-app';
import { DelegatedTaskState, LinkRequestState, LinkState } from './environments';
import { gitActionProgressSchema, worktreeSetupSchema } from './git-actions';
import { gitHostAccountSchema } from './git-host-accounts';
import { HealthArea } from './health-watch';
import { localToolSchema } from './local-tools';
import { maintenanceSchema } from './maintenance';
import { CheckTarget, HealthStatus } from './mcp';
import { FixStage, FixStatus, ReviewDecision, ScanStatus, Severity } from './monitor';
import { PairedDeviceChange, PairedDeviceState, PairingCodeChange, remoteAccessSchema } from './remote-access';
import { cloneProgressSchema } from './repos';
import { UpdateStatus } from './updates';
import { PrActionState, prRefreshStatus } from './workspace';

/** First WebSocket subprotocol; the session token, or a Paired device's Socket ticket, is the second. */
export const WS_PROTOCOL = 'ops-console';
export const WS_PATH = '/ws';

const event = <E extends string, D extends z.ZodType>(name: E, data: D) =>
  z.object({ event: z.literal(name), at: z.string(), data });

export const wsEventSchema = z.discriminatedUnion('event', [
  event('repo.branches_changed', z.object({ repo_id: z.string() })),
  event('browser.tabs_changed', z.object({ session_id: z.string() })),
  event('browser.servers_changed', z.object({ session_id: z.string() })),
  /** The Browser panel saved a recording or a screenshot in the Session's Output files. */
  event('browser.file_saved', z.object({ session_id: z.string(), name: z.string() })),
  event('process.changed', z.object({ session_id: z.string(), process: sessionProcessSchema })),
  event('process.removed', z.object({ session_id: z.string(), process_id: z.string() })),
  /** A program in a terminal opened an address through `$BROWSER`: a page showing the Session opens it in its Browser panel. */
  event('process.url_opened', z.object({ session_id: z.string(), process_id: z.string(), url: z.string() })),
  event('settings.updated', z.object({ keys: z.array(z.string()) })),
  /** A Repo override was set or reset; read `GET /settings/repo-overrides` again. */
  event('repo_settings.updated', z.object({ repo_ids: z.array(z.string()), setting_ids: z.array(z.string()) })),
  /** `keybindings.json` changed, by a save on Settings › Keybindings or by hand; read `GET /keybindings` again. */
  event('keybindings.changed', z.object({})),
  /** A Published theme, a background beside one, or the Environment theme changed; read `GET /themes` again. */
  event('themes.changed', z.object({})),
  /** A program's row on On this Mac changed while Homebrew installs it: a new line, the end, the failure. */
  event('local_tool.changed', z.object({ tool: localToolSchema })),
  /** A resource level, the Keep awake hold or a reclaim changed. */
  event('maintenance.changed', maintenanceSchema),
  /** The Background activity setting, the machine's lock or power state, or the Repos fetched changed. */
  event('background_activity.changed', backgroundActivitySchema),
  /** A Storage cleanup sweep ended; read `GET /storage-cleanup` for its report. */
  event(
    'storage_cleanup.finished',
    z.object({
      trigger: z.enum(['automatic', 'manual']),
      removed: z.number().int(),
      failed: z.number().int(),
      freed_bytes: z.number().int(),
    }),
  ),
  event('update.changed', z.object({ status: z.enum(UpdateStatus) })),
  /** An agent CLI's version, latest version or Update moved. */
  event('agent_clis.changed', z.object({})),
  event('keychain.wait_changed', keychainWaitSchema),
  event('secret.requested', z.object({ session_id: z.string(), request_id: z.string(), label: z.string() })),
  event('secret.settled', z.object({ session_id: z.string(), request_id: z.string() })),
  /** An Agent question opened, or left: answered, dismissed, or its run ended. */
  event('question.asked', z.object({ session_id: z.string(), request_id: z.string() })),
  event('question.settled', z.object({ session_id: z.string(), request_id: z.string() })),
  event('keychain.handover_refused', z.object({ refused: z.literal(true), reason: z.string() })),
  event(
    'session.output',
    z.object({ session_id: z.string(), message_id: z.string(), part_index: z.number().int(), part: partSchema }),
  ),
  event(
    'session.finished',
    z.object({
      session_id: z.string(),
      message_id: z.string(),
      status: z.enum(['done', 'failed']),
      state: z.enum([SessionState.Idle, SessionState.Failed]),
      error_code: z.string().nullable(),
      /** `operator` for a run the operator's message started; `console` for one a job started, such as a Verify step. */
      started_by: z.enum(['operator', 'console']),
      /** How the run ended: what a notification says, and whether it says anything (a stopped run stays quiet). */
      outcome: z.enum(RunOutcome).nullable().default(null),
    }),
  ),
  /** Prompt suggestions: the next message predicted after the Session's last turn. */
  event('session.prompt_suggested', z.object({ session_id: z.string() }).extend(promptSuggestionSchema.shape)),
  /** A Git action's step, hook or install line, end or failure (docs/specs/git-actions.md). */
  event('git_action.progressed', gitActionProgressSchema),
  /** A Session's checkout may have new commits, a new branch or new counts against origin: read its status again. */
  event('session.git_changed', z.object({ session_id: z.string() })),
  /** A clone from the Repos page moved on: git's phase and its percentage. */
  event('repo.clone_progressed', cloneProgressSchema),
  /** A Git host account was added, checked, signed in or removed. */
  event('git_host_account.changed', z.object({ account: gitHostAccountSchema.nullable(), id: z.string() })),
  /** A Session worktree is being made, or its Setup script runs, ends or was cancelled. */
  event('worktree_setup.changed', worktreeSetupSchema),
  event(
    'session.updated',
    z.object({
      session_id: z.string(),
      title: z.string(),
      state: z.enum(SessionState),
      account_id: z.string().nullable(),
      branch: z.string().nullable(),
    }),
  ),
  /**
   * A page the agent published with `html_render`, or an MCP App captured under a tool call, is ready to draw: a
   * Session page that shows the call reads it again.
   */
  event(
    'agent_page.published',
    z.object({ session_id: z.string(), call_id: z.string(), kind: z.enum(['html_render', 'mcp_app']) }),
  ),
  /** A Session group was made, edited, moved or removed; its Sessions send `session.updated` for their own changes. */
  event('session_group.changed', z.object({ group_id: z.string() })),
  event(
    'approval.requested',
    z.object({
      approval_id: z.string(),
      session_id: z.string().nullable(),
      kind: z.enum(ApprovalKind),
      summary: z.string(),
    }),
  ),
  event(
    'approval.decided',
    z.object({
      approval_id: z.string(),
      decision: z.enum([ApprovalStatus.Approved, ApprovalStatus.Denied, ApprovalStatus.Expired]),
    }),
  ),
  event(
    'action.logged',
    z.object({
      id: z.string(),
      kind: z.enum(ActionKind),
      target: z.string(),
      outcome: z.enum(ActionOutcome),
    }),
  ),
  event(
    'account.updated',
    z.object({
      account_id: z.string(),
      signed_in: z.boolean(),
      enabled: z.boolean(),
      five_hour_pct: z.number().nullable(),
      weekly_pct: z.number().nullable(),
      usage_seen_at: z.string().nullable(),
    }),
  ),
  event(
    'account.removed',
    z.object({
      account_id: z.string(),
      /** Why a new account's sign-in failed, when that removed it: what the operator sees in its sign-in dialog. */
      reason: z.string().nullable().optional(),
    }),
  ),
  event(
    'health.changed',
    z.object({
      area: z.enum(HealthArea),
      target: z.enum(CheckTarget),
      id: z.string(),
      name: z.string(),
      status: z.enum(HealthStatus),
      detail: z.string().nullable(),
      /** When it began failing; null on a recovery. */
      since: z.string().nullable(),
      /** True when it answers again after failing. */
      recovered: z.boolean(),
    }),
  ),
  /** A Connection was deleted: a list that shows it reads again. */
  event('connection.removed', z.object({ id: z.string() })),
  /** A Connection type's server install moved on: a new line, the end, the failure. */
  event('connection_type.install', connectionTypeStateSchema),
  event(
    'connection.checked',
    z.object({
      target: z.enum(CheckTarget),
      id: z.string(),
      status: z.enum(HealthStatus),
      detail: z.string().nullable(),
      latency_ms: z.number().nullable(),
    }),
  ),
  event(
    'pull_request.refreshed',
    z.object({
      repo_id: z.string().nullable(),
      status: prRefreshStatus,
      changed: z.array(z.object({ repo_id: z.string(), number: z.number().int() })),
    }),
  ),
  event(
    'pull_request.commented',
    z.object({ repo_id: z.string(), number: z.number().int(), comment_id: z.string(), by_agent: z.boolean() }),
  ),
  event(
    'pull_request.reviewed',
    z.object({
      repo_id: z.string(),
      number: z.number().int(),
      agent_review_id: z.string(),
      status: z.enum(['ready', 'failed']),
      posted: z.number().int(),
      post_failed: z.number().int(),
    }),
  ),
  event(
    'pull_request.action_changed',
    z.object({
      repo_id: z.string(),
      number: z.number().int(),
      action: z.enum(PrAction),
      session_id: z.string(),
      state: z.enum(PrActionState),
    }),
  ),
  event('scan.started', z.object({ scan_id: z.string(), service_id: z.string().nullable() })),
  event(
    'scan.finished',
    z.object({ scan_id: z.string(), status: z.enum(ScanStatus), error_code: z.string().nullable() }),
  ),
  event(
    'alert.detected',
    z.object({
      alert_id: z.string(),
      severity: z.enum(Severity),
      route: z.object({ id: z.string(), method: z.string(), path: z.string() }).nullable(),
    }),
  ),
  event('alert.updated', z.object({ alert_id: z.string(), event_count: z.number().int(), last_seen_at: z.string() })),
  event('alert.regressed', z.object({ alert_id: z.string(), regression_count: z.number().int() })),
  event(
    'verification.stepped',
    z.object({
      report_id: z.string(),
      index: z.number().int(),
      step: z.object({ kind: z.string(), text: z.string() }),
    }),
  ),
  event(
    'alert.verified',
    z.object({ alert_id: z.string(), report_id: z.string(), status: z.enum(['ready', 'failed']) }),
  ),
  event(
    'alert.reviewed',
    z.object({
      alert_id: z.string(),
      decision: z.enum([ReviewDecision.Confirmed, ReviewDecision.Dismissed, 'undone']),
    }),
  ),
  event(
    'fix.advanced',
    z.object({
      fix_id: z.string(),
      alert_id: z.string(),
      stage: z.enum(FixStage),
      status: z.enum(FixStatus),
      pr_number: z.number().int().nullable(),
    }),
  ),
  event('skills.changed', z.object({})),
  event('alert.resolved', z.object({ alert_id: z.string() })),
  event(
    'account.switched',
    z.object({
      from: z.string(),
      to: z.string(),
      reason: z.enum(SwitchReason),
      five_hour_pct: z.number().nullable(),
    }),
  ),
  /** To every client; a Paired device's copy has no device count and no `device`. */
  event('remote_access.changed', remoteAccessSchema.omit({ device: true })),
  /** An MCP client signed in, a Client token was made, or either was revoked (docs/specs/mcp-policy.md). */
  event('mcp_clients.changed', z.object({})),
  /** To Loopback clients only. */
  event(
    'paired_device.changed',
    z.object({
      id: z.string(),
      state: z.union([z.enum(PairedDeviceState), z.literal('removed')]),
      change: z.enum(PairedDeviceChange),
      name: z.string(),
    }),
  ),
  /** To Loopback clients only. */
  event('pairing_code.changed', z.object({ id: z.string(), change: z.enum(PairingCodeChange) })),
  /** To Loopback clients only. */
  event('sign_in.changed', z.object({ id: z.string(), change: z.enum(['signed_in', 'signed_out']) })),
  /** To every client: the Desktop app on the console's machine reported a new update state, or went away. */
  event('desktop_app.changed', z.object({ app: desktopAppSchema.nullable() })),
  /** To Loopback clients only: a Linked environment was added, changed state, renamed or removed. */
  event('environment.changed', z.object({ id: z.string(), state: z.union([z.enum(LinkState), z.literal('removed')]) })),
  /** This console's own Environment label changed. */
  event('environment.renamed', z.object({ id: z.string(), label: z.string() })),
  event('link_request.changed', z.object({ id: z.string(), session_id: z.string(), state: z.enum(LinkRequestState) })),
  event(
    'delegated_task.changed',
    z.object({ id: z.string(), session_id: z.string(), state: z.enum(DelegatedTaskState) }),
  ),
  /** To Loopback clients only: a guest proposed a message, or one was sent or dismissed. */
  event('guest_proposal.changed', z.object({ id: z.string(), session_id: z.string() })),
]);

export type WsEvent = z.infer<typeof wsEventSchema>;
export type WsEventName = WsEvent['event'];
export type WsEventData<E extends WsEventName> = Extract<WsEvent, { event: E }>['data'];
