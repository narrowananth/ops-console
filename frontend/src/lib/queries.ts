import {
  type AccountEndpointPut,
  type AdminAccessChange,
  AGENT_CLI_AUTO_UPDATE,
  AGENT_CLI_UPDATE_CHECKS,
  type Agent,
  type AgentAccountsSetting,
  type AgentCliId,
  type AgentRuntimeSetting,
  type AnswerAttachments,
  ApprovalStatus,
  type AwsSsoProfile,
  accessCeilingViewSchema,
  accessModeLimitSchema,
  accountListSchema,
  accountUsageSchema,
  addedAccountSchema,
  adminAccessSchema,
  agentAccountsSettingSchema,
  agentClisSchema,
  agentModelSchema,
  agentRunSchema,
  agentRuntimeSettingSchema,
  alertDetailSchema,
  alertEventSchema,
  alertOverviewSchema,
  alertPageSchema,
  alertSummarySchema,
  approvalSchema,
  awsProfileListSchema,
  type BrowserState,
  branchSchema,
  browserStateSchema,
  type CliProxySetting,
  type CompactMonitor,
  type ConnectBody,
  ConnectorId,
  type CreateProcessBody,
  type CreateScan,
  type CreateSkill,
  type CreateTabBody,
  checkoutResultSchema,
  claudeAccountSchema,
  cleanedLeftoversSchema,
  cleanedWorktreesSchema,
  cliProxySchema,
  committedSessionSchema,
  compactedMonitorSchema,
  connectionListSchema,
  connectorListSchema,
  connectorSchema,
  consoleRelaySchema,
  type DeleteSessions,
  DiffSource,
  deletedPromptSchema,
  deletedSessionsSchema,
  diffCommitsSchema,
  diffRefsSchema,
  diskAccessSchema,
  type EditorId,
  type Effort,
  ErrorCode,
  editedMessageSchema,
  FolderTarget,
  fileMenuSchema,
  findCodeResultSchema,
  fixSchema,
  folderImportSchema,
  followUpSchema,
  foundDatabaseListSchema,
  HEALTH_CHECKS_DEFAULT,
  type HealthArea,
  type HealthChecksSetting,
  type HealthInterval,
  healthChecksSettingSchema,
  healthOverviewSchema,
  healthSchema,
  type InstallUpdate,
  isClearCommand,
  isCompactCommand,
  type KeybindingRule,
  type KeybindingSave,
  keybindingsStateSchema,
  keychainHandoverSchema,
  keychainWaitSchema,
  type LocalTool,
  type LocalToolInstall,
  type LogSetup,
  type LogSource,
  localServersSchema,
  localToolListSchema,
  logGroupListSchema,
  type MergePullRequest,
  type Message,
  type ModelPreferences,
  mcpServerListSchema,
  mcpServerSchema,
  messageSchema,
  modelPreferencesSchema,
  type OpenPullRequest,
  type OpenTerminalFileBody,
  openedPullRequestSchema,
  outputFileSchema,
  PAGE_LIMIT_MAX,
  type Part,
  type PatchTabBody,
  type PendingComment,
  type PrivacySetting,
  PrMergeMethod,
  ProcessState,
  type PrReviewEvent,
  PrState,
  parseGoalCommand,
  pastedSecretSchema,
  pickableListSchema,
  pickFolderSchema,
  policySummarySchema,
  prCommentSchema,
  prFileContentSchema,
  pullRequestDetailSchema,
  pullRequestDraftSchema,
  pullRequestListSchema,
  pushedSessionSchema,
  type QuestionAnswers,
  questionRequestSchema,
  queuedMessageSchema,
  type ReleaseChannel,
  RemovedRepoSessions,
  type Repo,
  type RepoSessionDefaults,
  type ReposSetting,
  ResetCreditOutcome,
  type ReviewAlert,
  repoListSchema,
  reportSchema,
  repoSchema,
  repoSessionDefaultsSchema,
  reposSettingSchema,
  reviewSchema,
  rewoundMessageSchema,
  runDetailSchema,
  runFailureSchema,
  runInsightsSchema,
  type ScanWindow,
  type Session,
  type SessionDefaults,
  type SessionPatch,
  SessionState,
  type Severity,
  SignInVia,
  type SkillPatch,
  type SkillRef,
  type StartPrAction,
  type StopWorktreeProcesses,
  scanSchema,
  scriptsSchema,
  secretRequestSchema,
  serviceSchema,
  sessionCheckpointsSchema,
  sessionDefaultsSchema,
  sessionDiffSchema,
  sessionProcessSchema,
  sessionPullRequestSchema,
  sessionSchema,
  skillListSchema,
  skillMenuSchema,
  skillPackListSchema,
  skillPackSchema,
  skillSchema,
  stagedFileSchema,
  startAtLoginSchema,
  statusCodeCountSchema,
  stoppedWorktreeProcessesSchema,
  storageReportSchema,
  type Tab,
  tabSchema,
  type UpdateMcpServer,
  type UpdateWhen,
  updateStateSchema,
  usageReadSchema,
  type WorkspaceMode,
  worktreeListSchema,
} from '@ops-console/shared';
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { z } from 'zod';
import { ApiError, apiCommand, apiGet, apiGetTrustedList, apiSend, apiUpload } from './api';
import { PREFERRED_EDITOR } from './editors';
import { randomId } from './random-id';
import { readStored } from './remember';
import { sessionToken } from './session';
import { forgetSessions } from './session-storage';

export const queryKeys = {
  health: ['health'] as const,
  settings: ['settings'] as const,
  keybindings: ['keybindings'] as const,
  accounts: ['agent-accounts'] as const,
  /** Why a new account's sign-in failed, as `account.removed` told it; never fetched, only set by the live socket. */
  signInFailure: (accountId: string) => ['sign-in-failure', accountId] as const,
  accountUsage: ['account-usage'] as const,
  /** Not under `sessions`: a step does not refetch them; opening the view or its range does. */
  runFailures: ['run-failures'] as const,
  runInsights: ['run-insights'] as const,
  healthWatch: ['health-watch'] as const,
  cliProxy: ['cliproxy'] as const,
  relay: ['relay'] as const,
  approvals: ['approvals'] as const,
  accessCeiling: ['access-ceiling'] as const,
  policy: ['policy'] as const,
  accessLimits: (sessionId: string) => ['sessions', sessionId, 'access-limits'] as const,
  repoSessionDefaults: (repoId: string) => ['repos', repoId, 'session-defaults'] as const,
  mcpServers: ['mcp-servers'] as const,
  connectors: ['connectors'] as const,
  connections: ['connections'] as const,
  servers: ['servers'] as const,
  serverTerminals: (id: string) => ['server-terminals', id] as const,
  repos: ['repos'] as const,
  sessions: ['sessions'] as const,
  agentRuns: ['sessions', 'runs'] as const,
  privacyStorage: ['privacy', 'storage'] as const,
  privacyWorktrees: ['privacy', 'worktrees'] as const,
  branches: (repoId: string) => ['branches', repoId] as const,
  pulls: ['pull-requests'] as const,
  pullRequest: (repoId: string, number: number) => ['pull-requests', 'detail', repoId, number] as const,
  pullRequestDetails: ['pull-requests', 'detail'] as const,
  pullRequestLists: ['pull-requests', 'list'] as const,
  pullRequestRepoLists: ['pull-requests', 'repo'] as const,
  monitor: ['monitor'] as const,
  /** Log source reads for the Services pane: a monitor event does not refresh them, since each one reads the source. */
  logSource: ['log-source'] as const,
  /** The log groups the CloudWatch picker lists for a profile and region. */
  logGroups: (profile: string, region: string) => ['log-groups', profile, region] as const,
  /** The Loki data sources or New Relic accounts a signed-in Connector offers. */
  connectorPicks: (id: string) => ['connector-picks', id] as const,
  awsProfiles: ['aws-profiles'] as const,
  alert: (id: string) => ['monitor', 'alert', id] as const,
  messages: (id: string) => ['messages', id] as const,
  subagentMessages: (id: string, agentId: string) => ['messages', id, 'subagent', agentId] as const,
  outputs: (id: string) => ['outputs', id] as const,
  sessionDiff: (id: string) => ['session-diff', id] as const,
  browser: (id: string) => ['session-browser', id] as const,
  localServers: (id: string) => ['local-servers', id] as const,
  processes: (id: string) => ['session-processes', id] as const,
  scripts: (id: string) => ['session-scripts', id] as const,
  sessionPullRequest: (id: string) => ['session-pull-request', id] as const,
  diskAccess: ['disk-access'] as const,
  startAtLogin: ['start-at-login'] as const,
  adminAccess: ['admin-access'] as const,
  localTools: ['local-tools'] as const,
  foundDatabases: ['found-databases'] as const,
  keychainWait: ['keychain-wait'] as const,
  keychainHandover: ['keychain-handover'] as const,
  secretRequests: (id: string) => ['secret-requests', id] as const,
  questions: (id: string) => ['questions', id] as const,
  skills: ['skills'] as const,
  skillPacks: ['skill-packs'] as const,
  skillMenu: ['skill-menu'] as const,
  updates: ['updates'] as const,
  agentClis: ['updates', 'agent-clis'] as const,
  desktopApp: ['desktop-app'] as const,
  maintenance: ['maintenance'] as const,
  backgroundActivity: ['background-activity'] as const,
};

/** `poll`: asks every second and a half, while the console restarts on a new version. */
export function useHealth(poll = false) {
  return useQuery({
    queryKey: queryKeys.health,
    queryFn: () => apiGet('/health', z.object({ data: healthSchema })),
    enabled: sessionToken() !== null,
    retry: false,
    refetchInterval: poll ? 1500 : false,
  });
}

const updatesBody = z.object({ data: updateStateSchema });

/** The installed version against the newest release on GitHub. */
export function useUpdates() {
  return useQuery({
    queryKey: queryKeys.updates,
    queryFn: () => apiGet('/updates', updatesBody),
    enabled: sessionToken() !== null,
    retry: false,
  });
}

/** Check now: asks for the newest release of the console's track, and of `channel` too for Update track. */
export function useCheckUpdates() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (channel?: ReleaseChannel) =>
      apiSend('POST', '/updates/checks', channel ? { channel } : {}, updatesBody),
    onSuccess: (state) => client.setQueryData(queryKeys.updates, state),
  });
}

/**
 * Installs now (the runs going stop and carry on after the restart), or once no agent run is going: the track's newest,
 * another track's, or an exact version; the console then restarts on it.
 */
export function useInstallUpdate() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (asked: UpdateWhen | InstallUpdate) =>
      apiSend('POST', '/updates', typeof asked === 'string' ? { when: asked } : asked, updatesBody),
    onSuccess: (state) => client.setQueryData(queryKeys.updates, state),
  });
}

/** Settings › Storage & privacy › Maintenance › Carry on runs after a restart. */
export function useContinueAfterRestart() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (on: boolean) => apiSend('PATCH', '/settings', { continue_after_restart: on }, z.unknown()),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.updates }),
  });
}

const agentClisBody = z.object({ data: agentClisSchema });

/** The agents' CLIs: versions, the newest ones, how each updates. */
export function useAgentClis() {
  return useQuery({
    queryKey: queryKeys.agentClis,
    queryFn: () => apiGet('/updates/agent-clis', agentClisBody).then((body) => body.data),
    enabled: sessionToken() !== null,
    retry: false,
  });
}

export function useCheckAgentClis() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiSend('POST', '/updates/agent-clis/checks', {}, agentClisBody).then((body) => body.data),
    onSuccess: (state) => client.setQueryData(queryKeys.agentClis, state),
  });
}

/** Starts one CLI's Update; its outcome arrives with `agent_clis.changed`. */
export function useUpdateAgentCli() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: AgentCliId) => apiSend('POST', `/updates/agent-clis/${id}`, {}, agentClisBody).then((b) => b.data),
    onSuccess: (state) => client.setQueryData(queryKeys.agentClis, state),
  });
}

/** Remove: takes the CLI off the machine with the package manager that installed it. */
export function useRemoveAgentCli() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: AgentCliId) =>
      apiSend('DELETE', `/updates/agent-clis/${id}`, undefined, agentClisBody).then((b) => b.data),
    onSuccess: (state) => client.setQueryData(queryKeys.agentClis, state),
  });
}

/** Settings › Accounts › Update agent CLIs automatically. */
export function useAgentCliAutoUpdate() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (on: boolean) => apiSend('PATCH', '/settings', { [AGENT_CLI_AUTO_UPDATE]: on }, z.unknown()),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.agentClis }),
  });
}

/** The Check for newer agent CLIs switch. */
export function useAgentCliUpdateChecks() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (on: boolean) => apiSend('PATCH', '/settings', { [AGENT_CLI_UPDATE_CHECKS]: on }, z.unknown()),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.agentClis }),
  });
}

/** The Update automatically switch. */
export function useAutoUpdate() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (auto_update: boolean) => apiSend('PATCH', '/settings', { updates: { auto_update } }, z.unknown()),
    onMutate: (auto_update) => {
      const previous = client.getQueryData<z.infer<typeof updatesBody>>(queryKeys.updates);
      if (previous) client.setQueryData(queryKeys.updates, { data: { ...previous.data, auto_update } });
      return { previous };
    },
    onError: (_error, _value, context) => {
      if (context?.previous) client.setQueryData(queryKeys.updates, context.previous);
    },
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.updates }),
  });
}

/** The keys this spec owns; other keys pass through untouched. */
const agentSettingsSchema = z.object({
  data: z
    .object({
      session_defaults: sessionDefaultsSchema,
      agent_accounts: agentAccountsSettingSchema,
      /** Optional so a daemon that does not send it yet still parses. */
      health_checks: healthChecksSettingSchema.optional(),
      /** Handoff size, in tokens; optional so a daemon that does not send it yet still parses. */
      handoff_tokens: z.number().optional(),
      agent_runtime: agentRuntimeSettingSchema.optional(),
      model_preferences: modelPreferencesSchema.optional(),
      merge_method: z.enum(PrMergeMethod).nullable().optional(),
    })
    .loose(),
});

export function useAgentSettings() {
  return useQuery({ queryKey: queryKeys.settings, queryFn: () => apiGet('/settings', agentSettingsSchema) });
}

const PATCH_SETTINGS = ['patch-settings'] as const;

/**
 * A change shows at once and saves in order, one request at a time. Each request carries a whole setting, so a
 * second click built from the state before the first save returned would write the first click away.
 */
export function usePatchSettings() {
  const client = useQueryClient();
  type Cached = z.infer<typeof agentSettingsSchema>;
  return useMutation({
    mutationKey: PATCH_SETTINGS,
    scope: { id: 'patch-settings' },
    mutationFn: (patch: {
      session_defaults?: SessionDefaults;
      agent_accounts?: AgentAccountsSetting;
      cliproxy?: CliProxySetting;
      health_checks?: HealthChecksSetting;
      repos?: ReposSetting;
      privacy?: PrivacySetting;
      handoff_tokens?: number;
      agent_runtime?: AgentRuntimeSetting;
      model_preferences?: ModelPreferences;
      merge_method?: PrMergeMethod | null;
    }) => apiSend('PATCH', '/settings', patch, agentSettingsSchema),
    onMutate: async (patch) => {
      await client.cancelQueries({ queryKey: queryKeys.settings });
      const previous = client.getQueryData<Cached>(queryKeys.settings);
      if (previous) {
        client.setQueryData<Cached>(queryKeys.settings, { data: { ...previous.data, ...patch } });
      }
      return { previous };
    },
    onError: (_error, _patch, context) => {
      if (context?.previous) client.setQueryData(queryKeys.settings, context.previous);
    },
    onSuccess: (settings) => {
      // A later click is still waiting to save: its own answer will carry the whole state.
      if (client.isMutating({ mutationKey: PATCH_SETTINGS }) <= 1) client.setQueryData(queryKeys.settings, settings);
    },
    // Turning CLIProxy on or off, or moving it, changes what `/cliproxy` answers.
    onSettled: (_settings, _error, patch) => {
      if (patch.cliproxy) void client.invalidateQueries({ queryKey: queryKeys.cliProxy });
      if (patch.cliproxy) void client.invalidateQueries({ queryKey: queryKeys.relay });
    },
  });
}

const HEALTH_POLL_MS = 2000;

/**
 * The automatic health checks of Connections and Integrations (not the daemon's own `useHealth`): every item's status and history, and where each area's
 * run stands. It polls every 2 seconds while a run goes; `connection.checked` and `health.changed` refetch it. A daemon
 * that does not answer leaves no data: the pages show no banner and no strip, never an error.
 */
export function useHealthWatch() {
  return useQuery({
    queryKey: queryKeys.healthWatch,
    queryFn: () => apiGet('/health-watch', z.object({ data: healthOverviewSchema })).then((body) => body.data),
    retry: false,
    refetchInterval: (query) => {
      const areas = query.state.data?.areas;
      return areas && Object.values(areas).some((area) => area.checking !== null) ? HEALTH_POLL_MS : false;
    },
  });
}

/** How often each area checks itself: the `health_checks` setting, with the defaults before the daemon sends it. */
export function useHealthChecksSetting() {
  const client = useQueryClient();
  const settings = useAgentSettings();
  const patch = usePatchSettings();
  const current = settings.data?.data.health_checks ?? HEALTH_CHECKS_DEFAULT;
  return {
    current,
    set: (area: HealthArea, interval: HealthInterval) =>
      patch.mutate(
        { health_checks: { ...current, [area]: interval } },
        { onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.healthWatch }) },
      ),
    error: patch.error,
  };
}

/** Check now: starts a run of the area at once; progress comes from `useHealthWatch`. */
export function useCheckArea(area: HealthArea) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiSend('POST', `/health-watch/${area}/checks`, undefined, z.unknown()),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.healthWatch }),
  });
}

/** The Accounts page reads this often; the other pages only follow `/ws` events and ask now and then. */
const ACCOUNTS_POLL_MS = 10_000;
const ACCOUNTS_IDLE_MS = 60_000;

const cliProxyResponse = z.object({ data: cliProxySchema });

/**
 * CLIProxy, which can sign Claude Code runs in instead of the console's own accounts: on or off, its address, whether a key is saved, and how it last answered. `poll`:
 * the page that shows it.
 */
export function useCliProxy(poll = false) {
  return useQuery({
    queryKey: queryKeys.cliProxy,
    queryFn: () => apiGet('/cliproxy', cliProxyResponse),
    refetchInterval: poll ? ACCOUNTS_POLL_MS : ACCOUNTS_IDLE_MS,
  });
}

/** The Console relay: its self-check and the accounts it skips. */
export function useConsoleRelay() {
  return useQuery({
    queryKey: queryKeys.relay,
    queryFn: () => apiGet('/relay', z.object({ data: consoleRelaySchema })),
  });
}

/** Try relay again: every account goes back to the relay, and it checks itself anew. */
export function useRetryRelay() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiSend('POST', '/relay/retry', undefined, z.object({ data: consoleRelaySchema })),
    onSuccess: (answer) => client.setQueryData(queryKeys.relay, answer),
  });
}

/** Saves the key to the Keychain, removes it, or asks CLIProxy again; each answers with the hub as it is now. */
export function useCliProxyAction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (action: { kind: 'save'; key: string } | { kind: 'remove' } | { kind: 'check' }) =>
      action.kind === 'save'
        ? apiSend('PUT', '/cliproxy/key', { key: action.key }, cliProxyResponse)
        : action.kind === 'remove'
          ? apiSend('DELETE', '/cliproxy/key', undefined, cliProxyResponse)
          : apiSend('POST', '/cliproxy/checks', undefined, cliProxyResponse),
    onSuccess: (body) => client.setQueryData(queryKeys.cliProxy, body),
  });
}

/**
 * Windows that reset and usage from runs show without a reload: `poll`, on the Accounts page, reads every 10 seconds;
 * anywhere else `/ws` events bring the changes and a read every minute catches a reset.
 */
export function useAgentAccounts(poll = false) {
  return useQuery({
    queryKey: queryKeys.accounts,
    queryFn: () => apiGet('/agent-accounts', accountListSchema),
    refetchInterval: poll ? ACCOUNTS_POLL_MS : ACCOUNTS_IDLE_MS,
  });
}

const accountResponse = z.object({ data: claudeAccountSchema });

/**
 * The models a Session may pick now: each agent's, for agents with a signed-in account. Under `accounts`, so a sign-in
 * or a removal that refetches the list refetches these too.
 */
export function useAgentModels() {
  return useQuery({
    queryKey: [...queryKeys.accounts, 'models'],
    queryFn: () => apiGet('/agent-accounts/models', z.object({ data: z.array(agentModelSchema) })),
    staleTime: ACCOUNTS_IDLE_MS,
  });
}

/** Adding sends no event, so the list refetches here; checks and switches arrive over `/ws`. */
export function useAddAccount() {
  const client = useQueryClient();
  return useMutation({
    /** An agent, or one with the Display name the new account shows by from the start. */
    mutationFn: (input: Agent | { agent: Agent; display_name: string }) =>
      apiSend(
        'POST',
        '/agent-accounts',
        typeof input === 'string' ? { agent: input } : input,
        z.object({ data: addedAccountSchema }),
      ),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.accounts }),
  });
}

/**
 * Refresh: reads one account's usage from Anthropic, or every signed-in account's with no id. The numbers arrive over
 * `/ws`; the answer says when they were read, and a read inside the last 30 seconds returns the last one.
 */
export function useReadUsage() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id?: string) =>
      apiSend(
        'POST',
        id === undefined ? '/agent-accounts/usage-reads' : `/agent-accounts/${id}/usage-reads`,
        undefined,
        z.object({ data: usageReadSchema }),
      ),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.accounts }),
  });
}

/** Claims one of a Claude account's reset credits. The account's usage and credits arrive again over `/ws`. */
export function useClaimResetCredit() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, creditId }: { id: string; creditId: string }) =>
      apiSend(
        'POST',
        `/agent-accounts/${id}/reset-credits`,
        { credit_id: creditId },
        z.object({ data: z.object({ outcome: z.enum(ResetCreditOutcome) }) }),
      ),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.accounts }),
  });
}

/**
 * Starts the account's sign-in: in a browser tab on this machine, or by a link to open in any browser. `account.updated`
 * arrives over `/ws` when the link is ready and when the account is checked.
 */
export function useStartLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      via = SignInVia.Browser,
      apiKey,
      clientSecret,
    }: {
      id: string;
      via?: SignInVia;
      apiKey?: string;
      clientSecret?: string;
    }) =>
      apiSend(
        'POST',
        `/agent-accounts/${id}/logins`,
        {
          via,
          ...(apiKey === undefined ? {} : { api_key: apiKey }),
          ...(clientSecret === undefined ? {} : { client_secret: clientSecret }),
        },
        accountResponse,
      ),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.accounts }),
  });
}

/** Hands over the code Anthropic showed after a sign-in by link; a code turned down comes back with a new link. */
export function useSubmitSignInCode() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, code }: { id: string; code: string }) =>
      apiSend('POST', `/agent-accounts/${id}/logins/code`, { code }, accountResponse),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.accounts }),
  });
}

export function useCancelLogin() {
  const client = useQueryClient();
  return useMutation({
    /** `keep` is Skip for now: the new account stays, not signed in. */
    mutationFn: (input: string | { id: string; keep: boolean }) =>
      typeof input === 'string'
        ? apiSend('DELETE', `/agent-accounts/${input}/logins`, undefined, z.undefined())
        : apiSend('DELETE', `/agent-accounts/${input.id}/logins?keep=${input.keep}`, undefined, z.undefined()),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.accounts }),
  });
}

/** Check all: every signed-in account's sign-in, one after another; Claude Code's usage is read after it. */
export function useCheckAllAccounts() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiSend('POST', '/agent-accounts/checks', undefined, z.object({ data: z.array(claudeAccountSchema) })),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.accounts }),
  });
}

/** Signs the account out; the response is the account after the check, and `account.updated` follows over `/ws`. */
export function useLogout() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiSend('POST', `/agent-accounts/${id}/logout`, undefined, accountResponse),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.accounts }),
  });
}

export function useRemoveAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiSend('DELETE', `/agent-accounts/${id}`, undefined, z.undefined()),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.accounts }),
  });
}

/** Use: makes the account its agent's active one; another agent's active account is unaffected. */
export function useActivateAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiSend('POST', `/agent-accounts/${id}/activate`, undefined, accountResponse),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.accounts }),
  });
}

/** Refresh for an agent the console signs in itself: reads the sign-in again, refreshing its tokens when due. */
export function useCheckAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiSend('POST', `/agent-accounts/${id}/checks`, undefined, accountResponse),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.accounts }),
  });
}

/**
 * Enable or Disable an account. The switch moves at once in the cached list; the reply, or a refetch after a failure,
 * settles it. Disabling the active account moves the active role, which `account.switched` brings over `/ws`.
 */
export function useSetAccountEnabled(id: string) {
  const client = useQueryClient();
  const apply = (enabled: boolean) =>
    client.setQueryData<z.infer<typeof accountListSchema>>(queryKeys.accounts, (list) =>
      list ? { ...list, data: list.data.map((one) => (one.id === id ? { ...one, enabled } : one)) } : list,
    );
  return useMutation({
    mutationFn: (enabled: boolean) => apiSend('PATCH', `/agent-accounts/${id}`, { enabled }, accountResponse),
    onMutate: async (enabled) => {
      await client.cancelQueries({ queryKey: queryKeys.accounts });
      apply(enabled);
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.accounts });
      void client.invalidateQueries({ queryKey: queryKeys.accountUsage });
    },
  });
}

/**
 * One account's Account settings (docs/specs/agents-and-accounts.md): `program` and `timeout` PATCH the account, `variable`
 * and `deleteVariable` one Environment variable, `models` the whole list of Custom models. Each answers the account, and
 * the list and the model picker refetch.
 */
export function useAccountSettings(id: string) {
  const client = useQueryClient();
  const settled = () => void client.invalidateQueries({ queryKey: queryKeys.accounts });
  const path = `/agent-accounts/${id}`;
  return {
    program: useMutation({
      mutationFn: (program: string | null) => apiSend('PATCH', path, { program }, accountResponse),
      onSettled: settled,
    }),
    timeout: useMutation({
      mutationFn: (seconds: number | null) => apiSend('PATCH', path, { check_timeout_s: seconds }, accountResponse),
      onSettled: settled,
    }),
    variable: useMutation({
      mutationFn: ({ name, value, secret }: { name: string; value: string; secret: boolean }) =>
        apiSend('PUT', `${path}/variables/${encodeURIComponent(name)}`, { value, secret }, accountResponse),
      onSettled: settled,
    }),
    deleteVariable: useMutation({
      mutationFn: (name: string) =>
        apiSend('DELETE', `${path}/variables/${encodeURIComponent(name)}`, undefined, z.undefined()),
      onSettled: settled,
    }),
    models: useMutation({
      mutationFn: (models: { id: string; name: string | null; efforts: Effort[] | null }[]) =>
        apiSend('PUT', `${path}/models`, { models }, accountResponse),
      onSettled: settled,
    }),
    /** Display name, Accent colour or Launch arguments; null clears one. */
    identity: useMutation({
      mutationFn: (change: {
        display_name?: string | null;
        accent_color?: string | null;
        launch_args?: string | null;
      }) => apiSend('PATCH', path, change, accountResponse),
      onSettled: settled,
    }),
    /** Off, the console never reads the account's usage from its provider. */
    readUsage: useMutation({
      mutationFn: (on: boolean) => apiSend('PATCH', path, { read_usage: on }, accountResponse),
      onSettled: settled,
    }),
    /** Reset to defaults: every Account setting back to none. */
    reset: useMutation({
      mutationFn: () => apiSend('DELETE', `${path}/settings`, undefined, accountResponse),
      // The cleared account goes in the list at once, so the panel's fields redraw empty, not with the old values.
      onSuccess: ({ data }) =>
        client.setQueryData<z.infer<typeof accountListSchema>>(queryKeys.accounts, (list) =>
          list ? { ...list, data: list.data.map((one) => (one.id === id ? data : one)) } : list,
        ),
      onSettled: settled,
    }),
    endpoint: useMutation({
      mutationFn: (input: AccountEndpointPut | null) =>
        input === null
          ? apiSend('DELETE', `${path}/endpoint`, undefined, accountResponse)
          : apiSend('PUT', `${path}/endpoint`, input, accountResponse),
      onSettled: settled,
    }),
  };
}

/** What the console recorded for the accounts in a range; `account` is an id, `none`, or absent for every account. */
export function useAccountUsage(range: string, account: string | null) {
  return useQuery({
    queryKey: [...queryKeys.accountUsage, range, account],
    // The page has Try again; a slow read of a local daemon is not worth three quiet retries first.
    retry: false,
    queryFn: () =>
      apiGet(
        `/agent-accounts/usage?${new URLSearchParams({ range, ...(account === null ? {} : { account }) })}`,
        z.object({ data: accountUsageSchema }),
      ).then((body) => body.data),
  });
}

const isSession = (value: unknown): value is Session =>
  typeof value === 'object' && value !== null && 'id' in value && 'kind' in value && 'state' in value;

/**
 * The Session composer chips: model, effort and access apply from the next run. Every cached Session list shows the
 * change at once; the reply, or a refetch after a failure, settles it. Other queries share the `sessions` key prefix
 * (a run's detail and usage are objects, the run list holds runs), and those are left to the refetch.
 */
export function useUpdateSession(id: string) {
  const client = useQueryClient();
  const apply = (change: (session: Session) => Session) =>
    client.setQueriesData({ queryKey: queryKeys.sessions }, (cached: unknown) =>
      Array.isArray(cached) ? cached.map((item) => (isSession(item) && item.id === id ? change(item) : item)) : cached,
    );
  return useMutation({
    mutationFn: (patch: SessionPatch) =>
      apiSend('PATCH', `/sessions/${id}`, patch, z.object({ data: sessionSchema })).then((body) => body.data),
    onMutate: async (patch) => {
      await client.cancelQueries({ queryKey: queryKeys.sessions });
      apply((session) => ({
        ...session,
        ...patch,
        model_options: { ...session.model_options, ...patch.model_options },
      }));
    },
    onSuccess: (saved) => apply(() => saved),
    onError: () => void client.invalidateQueries({ queryKey: queryKeys.sessions }),
  });
}

export function usePendingApprovals() {
  return useQuery({
    queryKey: queryKeys.approvals,
    queryFn: () =>
      apiGet('/approvals?status=pending', z.object({ data: z.array(approvalSchema) })).then((body) => body.data),
  });
}

/** Yes or no on an Approval; a no may cancel the turn. */
export function useDecideApproval() {
  return useMutation({
    mutationFn: ({
      id,
      ...body
    }: {
      id: string;
      decision: ApprovalStatus.Approved | ApprovalStatus.Denied;
      cancel?: boolean;
    }) => apiCommand(`/approvals/${id}/decision`, body, z.object({ data: approvalSchema })),
  });
}

/** A Repo's own model and effort for new Sessions; both null inherit the Session defaults. */
export function useRepoSessionDefaults(repoId: string) {
  return useQuery({
    queryKey: queryKeys.repoSessionDefaults(repoId),
    queryFn: () =>
      apiGet(`/repos/${repoId}/session-defaults`, z.object({ data: repoSessionDefaultsSchema })).then(
        (body) => body.data,
      ),
  });
}

export function useSetRepoSessionDefaults(repoId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (defaults: RepoSessionDefaults) =>
      apiSend('PUT', `/repos/${repoId}/session-defaults`, defaults, z.object({ data: repoSessionDefaultsSchema })).then(
        (body) => body.data,
      ),
    onSuccess: (saved) => client.setQueryData(queryKeys.repoSessionDefaults(repoId), saved),
  });
}

/** The Managed policy's Access ceiling: the Access modes above it are greyed out in the pickers. */
export function useAccessCeiling() {
  return useQuery({
    queryKey: queryKeys.accessCeiling,
    queryFn: () => apiGet('/access-ceiling', z.object({ data: accessCeilingViewSchema })).then((body) => body.data),
    staleTime: 60_000,
  });
}

/**
 * The Managed policy the daemon started with: what it locks and limits. It changes only with a restart, so it is read
 * once per page load.
 */
export function usePolicy() {
  return useQuery({
    queryKey: queryKeys.policy,
    queryFn: () => apiGet('/policy', z.object({ data: policySummarySchema })).then((body) => body.data),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** The Access modes the Session's agent's own settings turn off, read when its Access picker opens. */
export function useAccessLimits(sessionId: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.accessLimits(sessionId),
    queryFn: () =>
      apiGet(`/sessions/${sessionId}/access-limits`, z.object({ data: z.array(accessModeLimitSchema) })).then(
        (body) => body.data,
      ),
    enabled,
    staleTime: 10_000,
  });
}

/** The list across every agent account; `connection.checked` over `/ws` refreshes it after each check. */
export function useMcpServers() {
  return useQuery({
    queryKey: queryKeys.mcpServers,
    queryFn: () => apiGet('/mcp-servers', mcpServerListSchema),
  });
}

const mcpServerResponse = z.object({ data: mcpServerSchema });

function useMcpMutation<V>(send: (variables: V) => Promise<unknown>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: send,
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.mcpServers }),
  });
}

export function useUpdateMcpServer() {
  return useMcpMutation(({ name, body }: { name: string; body: UpdateMcpServer }) =>
    apiSend('PATCH', `/mcp-servers/${encodeURIComponent(name)}`, body, mcpServerResponse),
  );
}

/** Reconnect: a new Probe in every account. */
export function useReconnectMcpServer() {
  return useMcpMutation((name: string) =>
    apiSend('POST', `/mcp-servers/${encodeURIComponent(name)}/checks`, undefined, mcpServerResponse),
  );
}

/** Opens the server's sign-in in the browser; the result arrives as `connection.checked`. */
export function useAuthenticateMcpServer() {
  return useMcpMutation((name: string) =>
    apiSend('POST', `/mcp-servers/${encodeURIComponent(name)}/auth`, undefined, z.undefined()),
  );
}

/** Use for every account: the console signs in to the server once, for every agent account. */
export function useShareMcpServer() {
  return useMcpMutation((name: string) =>
    apiSend('POST', `/mcp-servers/${encodeURIComponent(name)}/share`, undefined, z.undefined()),
  );
}

/** Sign in for the other accounts: Claude Code's sign-in in each Claude account that has none. */
export function useSignInOtherAccounts() {
  return useMcpMutation((name: string) =>
    apiSend('POST', `/mcp-servers/${encodeURIComponent(name)}/sign-ins`, undefined, z.undefined()),
  );
}

/** The Integrations page opened: the server runs the Signed-in checks that are due; `connection.checked` follows. */
export function useSignedInChecks() {
  return useMutation({
    mutationFn: () => apiSend('POST', '/mcp-servers/signed-in-checks', undefined, z.undefined()),
  });
}

export function useRemoveMcpServer() {
  return useMcpMutation((name: string) =>
    apiSend('DELETE', `/mcp-servers/${encodeURIComponent(name)}/credentials`, undefined, mcpServerResponse),
  );
}

/** Delete: the server leaves every folder and the list, with everything the console kept for it. Answers once done. */
export function useDeleteMcpServer() {
  return useMcpMutation((name: string) =>
    apiSend('DELETE', `/mcp-servers/${encodeURIComponent(name)}`, undefined, z.undefined()),
  );
}

/** Refreshed by `connection.checked` over `/ws`; the list also re-checks connected Connectors that are 10 minutes stale. */
export function useConnectors() {
  return useQuery({ queryKey: queryKeys.connectors, queryFn: () => apiGet('/connectors', connectorListSchema) });
}

function useConnectorMutation<V>(send: (variables: V) => Promise<unknown>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: send,
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.connectors }),
  });
}

/**
 * Starts the sign-in with the choices the pane made, if any; the result arrives as `connection.checked`. The daemon
 * refuses a missing tool, a pick it cannot read and a repeated Service (`tool_missing`, `validation_failed`,
 * `pick_required`, `invalid_state`, `log_group_not_found`, `duplicate_service`, `folder_not_found`).
 */
export function useConnectConnector() {
  return useConnectorMutation(({ id, body }: { id: ConnectorId; body?: ConnectBody }) =>
    apiSend('POST', `/connectors/${id}/connect`, body ?? {}, z.undefined()),
  );
}

/**
 * Makes Local or Prod the setup Loki logs or OpenTelemetry logs read. The answer is the Connector with that setup's own
 * fields, and replaces it in the list at once; the check of the new setup arrives as `connection.checked`. The daemon
 * refuses with `invalid_state` while a Scan of that source runs.
 */
export function useSwitchLogSetup() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, setup }: { id: ConnectorId.LokiLogs | ConnectorId.OtelLogs; setup: LogSetup }) =>
      apiSend('POST', `/connectors/${id}/setup`, { setup }, z.object({ data: connectorSchema })),
    onSuccess: ({ data }) => {
      client.setQueryData<z.infer<typeof connectorListSchema>>(
        queryKeys.connectors,
        (list) => list && { ...list, data: list.data.map((item) => (item.id === data.id ? data : item)) },
      );
      void client.invalidateQueries({ queryKey: queryKeys.connectors });
    },
  });
}

/** Opens the OS's folder dialog for the Log folder. The path is not stored; Connect sends it. Null when cancelled. */
export function usePickLogFolder() {
  return useMutation({
    mutationFn: () =>
      apiSend(
        'POST',
        `/connectors/${ConnectorId.OtelLogs}/pick-folder`,
        undefined,
        z.object({ data: z.object({ path: z.string().nullable() }) }),
      ).then((body) => body.data.path),
  });
}

/**
 * What a signed-in Connector can read, for its picker: Loki data sources or New Relic accounts. `setup` names the Loki
 * setup whose Grafana is asked.
 */
export function usePickables(id: ConnectorId.LokiLogs | ConnectorId.NewRelicLogs, setup?: LogSetup) {
  const path = id === ConnectorId.LokiLogs ? 'datasources' : 'accounts';
  const query = setup ? `?setup=${setup}` : '';
  return useQuery({
    queryKey: [...queryKeys.connectorPicks(id), setup ?? null],
    queryFn: () => apiGet(`/connectors/${id}/${path}${query}`, pickableListSchema).then((body) => body.data),
    retry: false,
    gcTime: 0,
  });
}

/** The AWS profiles on this machine, for CloudWatch's picker. */
export function useAwsProfiles() {
  return useQuery({
    queryKey: queryKeys.awsProfiles,
    queryFn: () =>
      apiGet(`/connectors/${ConnectorId.CloudWatchLogs}/profiles`, awsProfileListSchema).then((body) => body.data),
    retry: false,
  });
}

/** Adds an IAM Identity Center profile to the AWS config; the profile lists read it at once. */
export function useAddAwsSsoProfile() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (profile: AwsSsoProfile) =>
      apiSend(
        'POST',
        `/connectors/${ConnectorId.CloudWatchLogs}/profiles`,
        profile,
        z.object({ data: awsProfileListSchema.shape.data.element }),
      ).then((body) => body.data),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.awsProfiles }),
  });
}

/** The log groups of a profile and region, read with the AWS CLI once asked for: each read is an AWS call. */
export function useLogGroups(asked: { profile: string; region: string } | null) {
  const profile = asked?.profile ?? '';
  const region = asked?.region ?? '';
  return useQuery({
    queryKey: queryKeys.logGroups(profile, region),
    queryFn: () =>
      apiGet(
        `/connectors/${ConnectorId.CloudWatchLogs}/log-groups?profile=${encodeURIComponent(profile)}&region=${encodeURIComponent(region)}`,
        logGroupListSchema,
      ).then((b) => b.data.map((group) => group.name)),
    enabled: asked !== null,
    retry: false,
    gcTime: 0,
  });
}

/** Saves a Connector's settings, such as the slashdocs server, then starts its sign-in. */
export function useConnectConnectorWith() {
  return useConnectorMutation(async ({ id, config }: { id: ConnectorId; config: Record<string, unknown> }) => {
    await apiSend('PATCH', `/connectors/${id}`, { config }, z.object({ data: connectorSchema }));
    return apiSend('POST', `/connectors/${id}/connect`, {}, z.undefined());
  });
}

/** Stops a sign-in still waiting on the browser; the Connector keeps the status it had. */
export function useCancelConnectorSignIn() {
  return useConnectorMutation((id: ConnectorId) =>
    apiSend('DELETE', `/connectors/${id}/sign-in`, undefined, z.object({ data: connectorSchema })),
  );
}

export function useDisconnectConnector() {
  return useConnectorMutation((id: ConnectorId) =>
    apiSend('DELETE', `/connectors/${id}/credentials`, undefined, z.object({ data: connectorSchema })),
  );
}

/** Delete: answers with the Connector off and back to its defaults; its MCP server left MCP servers too. */
export function useDeleteConnector() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: ConnectorId) =>
      apiSend('DELETE', `/connectors/${id}`, undefined, z.object({ data: connectorSchema })),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.connectors });
      void client.invalidateQueries({ queryKey: queryKeys.mcpServers });
    },
  });
}

/** Refreshed by `connection.checked` over `/ws`. */
export function useConnections() {
  return useQuery({ queryKey: queryKeys.connections, queryFn: () => apiGet('/connections', connectionListSchema) });
}

/** Checked again whenever the window comes back into focus, as it does on the way back from System Settings. */
export function useDiskAccess() {
  return useQuery({
    queryKey: queryKeys.diskAccess,
    queryFn: () => apiGet('/terminals/disk-access', z.object({ data: diskAccessSchema })).then((r) => r.data),
    refetchOnWindowFocus: 'always',
  });
}

export function useOpenDiskAccessSettings() {
  return useMutation({
    mutationFn: () => apiSend('POST', '/terminals/disk-access/settings', undefined, z.undefined()),
  });
}

export function useStartAtLogin() {
  return useQuery({
    queryKey: queryKeys.startAtLogin,
    queryFn: () => apiGet('/terminals/start-at-login', z.object({ data: startAtLoginSchema })).then((r) => r.data),
    refetchOnWindowFocus: 'always',
  });
}

/** Turns starting at login on or off on Linux and Windows; the answer is the new state. */
export function useSetStartAtLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (on: boolean) =>
      apiSend('PUT', '/terminals/start-at-login', { on }, z.object({ data: startAtLoginSchema })).then((r) => r.data),
    onSuccess: (state) => client.setQueryData(queryKeys.startAtLogin, state),
  });
}

/** Administrator access: on or off, how this OS gives it, and what is wrong with it. */
export function useAdminAccess() {
  return useQuery({
    queryKey: queryKeys.adminAccess,
    queryFn: () => apiGet('/machine/admin', z.object({ data: adminAccessSchema })).then((r) => r.data),
  });
}

/** Turns Administrator access on (with the sudo password on Linux and macOS) or off; the answer is the new state. */
export function useSetAdminAccess() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (change: AdminAccessChange) =>
      apiSend('PUT', '/machine/admin', change, z.object({ data: adminAccessSchema })).then((r) => r.data),
    onSuccess: (state) => client.setQueryData(queryKeys.adminAccess, state),
  });
}

export function useOpenLoginItemsSettings() {
  return useMutation({
    mutationFn: () => apiSend('POST', '/terminals/start-at-login/settings', undefined, z.undefined()),
  });
}

const LOCAL_TOOLS_INSTALL_POLL_MS = 3000;

/** The command line tools this machine has set up, found on the login PATH; read again every 3 seconds while one installs. */
export function useLocalTools() {
  return useQuery({
    queryKey: queryKeys.localTools,
    queryFn: () => apiGet('/machine/local-tools', localToolListSchema).then((r) => r.data),
    refetchInterval: (query) =>
      query.state.data?.some((tool) => tool.installing || tool.queued) ? LOCAL_TOOLS_INSTALL_POLL_MS : false,
  });
}

/** Sync: runs the check again and keeps its answer as the list. */
export function useRefreshLocalTools() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiSend('POST', '/machine/local-tools/refresh', undefined, localToolListSchema),
    onSuccess: (list) => client.setQueryData(queryKeys.localTools, list.data),
  });
}

/** Puts a program's row from `local_tool.changed` into the cached list: Homebrew's newest lines, the end, the failure. */
export function patchLocalTool(client: ReturnType<typeof useQueryClient>, tool: LocalTool): void {
  client.setQueryData<LocalTool[]>(queryKeys.localTools, (list) =>
    list?.map((one) => (one.id === tool.id ? tool : one)),
  );
}

/** Install: the console installs the tools one at a time in the background; the answer is the list with the first installing and the rest queued. */
export function useInstallLocalTools() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: LocalToolInstall) => apiSend('POST', '/machine/local-tools/install', body, localToolListSchema),
    onSuccess: (list) => client.setQueryData(queryKeys.localTools, list.data),
  });
}

/** The databases found on this machine that are not Connections yet, ignored ones included (each says so). Read once. */
export function useFoundDatabases() {
  return useQuery({
    queryKey: queryKeys.foundDatabases,
    queryFn: () => apiGet('/machine/local-databases', foundDatabaseListSchema),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** Pending Keychain calls past 10 seconds; `/ws` sends `keychain.wait_changed` on each change. */
export function useKeychainWait() {
  return useQuery({
    queryKey: queryKeys.keychainWait,
    queryFn: () => apiGet('/terminals/keychain-wait', z.object({ data: keychainWaitSchema })).then((r) => r.data),
  });
}

/** Whether this start refused the Keychain handover; `/ws` sends `keychain.handover_refused` when it does. */
export function useKeychainHandover() {
  return useQuery({
    queryKey: queryKeys.keychainHandover,
    queryFn: () =>
      apiGet('/terminals/keychain-handover', z.object({ data: keychainHandoverSchema })).then((r) => r.data),
  });
}

/** The Agent questions a Session's run waits on, oldest first; `/ws` sends `question.asked` and `question.settled`. */
export function useQuestions(sessionId: string) {
  return useQuery({
    queryKey: queryKeys.questions(sessionId),
    queryFn: () =>
      apiGet(`/sessions/${sessionId}/questions`, z.object({ data: z.array(questionRequestSchema) })).then(
        (response) => response.data,
      ),
  });
}

/** Answers one Agent question, one answer per question, or dismisses it with `answers` null. */
export function useAnswerQuestion(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      requestId,
      answers,
      attachments,
    }: {
      requestId: string;
      answers: QuestionAnswers | null;
      /** Files attached to answers, by question id. */
      attachments?: AnswerAttachments;
    }) =>
      answers === null
        ? apiSend('DELETE', `/sessions/${sessionId}/questions/${requestId}`, undefined, z.undefined())
        : apiCommand(
            `/sessions/${sessionId}/questions/${requestId}`,
            attachments ? { answers, attachments } : { answers },
            z.undefined(),
          ),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.questions(sessionId) }),
  });
}

/** The masked fields a Session's agent waits on; `/ws` sends `secret.requested` and `secret.settled`. */
export function useSecretRequests(sessionId: string) {
  return useQuery({
    queryKey: queryKeys.secretRequests(sessionId),
    queryFn: () =>
      apiGet(`/sessions/${sessionId}/secret-requests`, z.object({ data: z.array(secretRequestSchema) })).then(
        (response) => response.data,
      ),
  });
}

/** The value goes to the daemon only: it is not kept in the query cache or returned. */
export function useAnswerSecretRequest(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ requestId, value }: { requestId: string; value: string }) =>
      apiSend('POST', `/sessions/${sessionId}/secret-requests/${requestId}`, { value }, z.undefined()),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.secretRequests(sessionId) }),
  });
}

/**
 * Hands a secret pasted into the composer to the daemon, which keeps it for the Session, and gives back the Secret
 * placeholder the message carries instead. Not a query: the value is never cached.
 */
export const keepPastedSecret = (sessionId: string, value: string) =>
  apiSend('POST', `/sessions/${sessionId}/pasted-secrets`, { value }, z.object({ data: pastedSecretSchema })).then(
    (response) => response.data.placeholder,
  );

/** Branch and dirty state are read from git on every fetch. */
export function useRepos() {
  return useQuery({ queryKey: queryKeys.repos, queryFn: () => apiGet('/repos', repoListSchema) });
}

/** What importing several folders did: the Repos made, and each folder the console refused with its reason. */
export type ImportedRepos = {
  imported: Repo[];
  failed: { path: string; message: string }[];
  /** Repositories a picked folder's `ops-console.json` leaves out, relative to it. */
  ignored: string[];
};

/** Imports the folders one after another; one refused folder does not stop the rest. */
export function useImportRepo() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (paths: string[]): Promise<ImportedRepos> => {
      const out: ImportedRepos = { imported: [], failed: [], ignored: [] };
      for (const path of paths) {
        try {
          out.imported.push((await apiSend('POST', '/repos', { path }, z.object({ data: repoSchema }))).data);
        } catch (error) {
          // A folder that is no repository brings in the repositories inside it.
          if (error instanceof ApiError && error.code === ErrorCode.NotARepo) {
            try {
              const found = await apiSend(
                'POST',
                '/repos/folder-imports',
                { path },
                z.object({ data: folderImportSchema }),
              );
              out.imported.push(...found.data.imported);
              out.ignored.push(...found.data.ignored);
              continue;
            } catch (inner) {
              out.failed.push({ path, message: inner instanceof Error ? inner.message : 'import failed' });
              continue;
            }
          }
          out.failed.push({ path, message: error instanceof Error ? error.message : 'import failed' });
        }
      }
      return out;
    },
    // A Repo removed with its Sessions kept brings them back.
    onSuccess: () => {
      client.invalidateQueries({ queryKey: queryKeys.repos });
      client.invalidateQueries({ queryKey: queryKeys.sessions });
    },
  });
}

/**
 * Opens the Finder folder dialog on this machine: git repositories to import, or with `options` one folder and its own
 * prompt. Empty when the operator closes it.
 */
export function usePickFolder() {
  return useMutation({
    mutationFn: (options?: z.infer<typeof pickFolderSchema>) =>
      apiSend('POST', '/repos/pick-folder', options, z.object({ data: z.object({ paths: z.array(z.string()) }) })).then(
        (body) => body.data.paths,
      ),
  });
}

/** Clones a repository into the saved clone folder and imports it. `signal` stops the clone. */
export function useCloneRepo() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      url,
      name,
      clone_id,
      signal,
    }: {
      url: string;
      name?: string;
      /** `repo.clone_progressed` carries it, and Cancel names it. */
      clone_id?: string;
      signal?: AbortSignal;
    }) =>
      apiSend(
        'POST',
        '/repos/clone',
        { url, ...(name ? { name } : {}), ...(clone_id ? { clone_id } : {}) },
        z.object({ data: repoSchema }),
        signal,
      ).then((body) => body.data),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: queryKeys.repos });
      client.invalidateQueries({ queryKey: queryKeys.sessions });
    },
  });
}

/** The folder every clone goes into, kept by the daemon; null until the operator chooses one. */
export function useCloneFolder(): string | null {
  const settings = useAgentSettings();
  const parsed = reposSettingSchema.safeParse(settings.data?.data.repos);
  return parsed.success ? parsed.data.clone_folder : null;
}

export function useRemoveRepo() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, sessions }: { id: string; sessions?: RemovedRepoSessions }) => {
      const remove = () =>
        apiSend('DELETE', `/repos/${id}${sessions ? `?sessions=${sessions}` : ''}`, undefined, z.undefined());
      // Sessions kept with the Repo come back with it, so only deleted ones are forgotten.
      return sessions === RemovedRepoSessions.Delete ? forgettingDeleted(remove) : remove();
    },
    onSuccess: () => {
      client.invalidateQueries({ queryKey: queryKeys.repos });
      client.invalidateQueries({ queryKey: queryKeys.sessions });
    },
  });
}

/** The Sessions in a Repo, the anonymous ones and the earlier Dev tools ones, most recently active first. */
async function readRepoSessions(): Promise<Session[]> {
  const read = (kind: string) =>
    apiGet(`/sessions?kind=${kind}&limit=100`, z.object({ data: z.array(sessionSchema) })).then((b) => b.data);
  const kinds = await Promise.all([read('repo'), read('anonymous'), read('devtools')]);
  return kinds.flat().sort((a, b) => b.last_active_at.localeCompare(a.last_active_at));
}

/** Every Session the workspace shows, side chats included. */
export function useRepoSessions() {
  return useQuery({ queryKey: queryKeys.sessions, queryFn: readRepoSessions });
}

/** The Sessions the inbox lists: every one but side chats, which list under their Session (docs/specs/composer-and-conversation.md). */
const inbox = (all: Session[]) => all.filter((session) => session.side_chat_of === null);

export function useInboxSessions() {
  return useQuery({ queryKey: queryKeys.sessions, queryFn: readRepoSessions, select: inbox });
}

/** How many Sessions wait on the operator: an answer or an Approval. */
export function useNeedsYouCount(): number {
  const needing = [SessionState.WaitingInput, SessionState.WaitingApproval];
  return (useInboxSessions().data ?? []).filter((session) => needing.includes(session.state)).length;
}

const RUNS_IDLE_MS = 30_000;

/** The Running tray and the Agent runs page: runs going now, and runs that ended unfinished until dismissed. */
export function useAgentRuns() {
  return useQuery({
    queryKey: queryKeys.agentRuns,
    queryFn: () => apiGet('/agent-runs', z.object({ data: z.array(agentRunSchema) })).then((b) => b.data),
    // `session.updated` and `session.output` bring the changes. A run turns slow with no event, so one that goes is
    // read now and then.
    refetchInterval: (query) => (query.state.data?.some((run) => run.running) ? RUNS_IDLE_MS : false),
  });
}

/** One run with its steps, where the time went, and why it is slow or failed. */
export function useRunDetail(sessionId: string | null) {
  return useQuery({
    queryKey: [...queryKeys.sessions, 'runs', sessionId, 'detail'],
    queryFn: () => apiGet(`/agent-runs/${sessionId}`, z.object({ data: runDetailSchema })).then((b) => b.data),
    enabled: sessionId !== null,
    refetchInterval: (query) => (query.state.data?.run.running ? 5000 : false),
  });
}

/** The filters of the Agent runs page's Failures table; an absent one lets everything through. */
export type FailureFilters = {
  range: string;
  /** An account id, `cliproxy` or `none`. */
  account: string | null;
  /** Failure classes, comma separated. */
  classes: string | null;
  agentType: string | null;
  source: string | null;
};

/** Runs that ended failed and subagents that failed, newest first, a page at a time. */
export function useRunFailures(filters: FailureFilters) {
  const query = new URLSearchParams({ range: filters.range, limit: '25' });
  if (filters.account) query.set('account', filters.account);
  if (filters.classes) query.set('class', filters.classes);
  if (filters.agentType) query.set('agent_type', filters.agentType);
  if (filters.source) query.set('source', filters.source);
  return useInfiniteQuery({
    queryKey: [...queryKeys.runFailures, query.toString()],
    queryFn: ({ pageParam }) =>
      apiGet(
        `/agent-runs/failures?${query}${pageParam === null ? '' : `&cursor=${encodeURIComponent(pageParam)}`}`,
        z.object({ data: z.array(runFailureSchema), meta: z.object({ next_cursor: z.string().nullable() }) }),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.meta.next_cursor,
    retry: false,
    // No event says a run failed; a failure shows within half a minute.
    refetchInterval: 30_000,
  });
}

/** What the runs that ended in a range add up to, and the same split by account, model, Repo, tool and subagent type. */
export function useRunInsights(range: string, filters: Record<string, string> = {}) {
  const query = new URLSearchParams({ range, ...filters });
  return useQuery({
    queryKey: [...queryKeys.runInsights, query.toString()],
    queryFn: () => apiGet(`/agent-runs/insights?${query}`, z.object({ data: runInsightsSchema })).then((b) => b.data),
    retry: false,
    refetchInterval: 30_000,
    // A new range or filter keeps the panels drawn until the new numbers arrive.
    placeholderData: keepPreviousData,
  });
}

/** What runs that ended today cost together. */
export function useAgentUsage() {
  return useQuery({
    queryKey: [...queryKeys.sessions, 'runs', 'usage'],
    queryFn: () =>
      apiGet(
        '/agent-runs/usage',
        z.object({ data: z.object({ cost_usd: z.number(), tokens: z.number(), runs: z.number() }) }),
      ).then((b) => b.data),
  });
}

/** Stop all runs going, and dismiss all ended runs. */
export function useBulkRunControls() {
  const client = useQueryClient();
  const settled = () => void client.invalidateQueries({ queryKey: queryKeys.sessions });
  return {
    stopAll: useMutation({
      mutationFn: () =>
        apiSend('POST', '/agent-runs/stop-all', undefined, z.object({ data: z.object({ stopped: z.number() }) })),
      onSettled: settled,
    }),
    dismissEnded: useMutation({
      mutationFn: () =>
        apiSend('DELETE', '/agent-runs', undefined, z.object({ data: z.object({ dismissed: z.number() }) })),
      onSettled: settled,
    }),
  };
}

/** Retry several ended runs at once. A run that cannot start again does not stop the others. */
export function useRetryRuns() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (sessionIds: string[]) =>
      Promise.allSettled(
        sessionIds.map((id) =>
          apiCommand(`/sessions/${id}/resume`, undefined, z.object({ data: z.object({ message_id: z.string() }) })),
        ),
      ),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.sessions }),
  });
}

/** A message to send; `typed` is what the operator wrote, for one whose `text` holds more. */
type OperatorText = { text: string; typed?: string };

/** The message queued behind a Session's run: queue it, take it back, or send it now. */
export function useRunQueue(sessionId: string) {
  const client = useQueryClient();
  const settled = () => {
    void client.invalidateQueries({ queryKey: queryKeys.sessions });
    void client.invalidateQueries({ queryKey: queryKeys.messages(sessionId) });
  };
  const followUp = z.object({ data: followUpSchema });
  return {
    /** Queue: the message waits at the end of the Session's queue; with no run going the oldest starts. */
    queue: useMutation({
      mutationFn: (message: string | OperatorText) =>
        apiCommand(`/sessions/${sessionId}/queue`, typeof message === 'string' ? { text: message } : message, followUp),
      onSettled: settled,
    }),
    /** Steer: into the running turn, or queued with the reason when the turn cannot take it. */
    steer: useMutation({
      mutationFn: (message: string | OperatorText) =>
        apiCommand(`/sessions/${sessionId}/steer`, typeof message === 'string' ? { text: message } : message, followUp),
      onSettled: settled,
    }),
    /** Send now on one Queued message: steered into the running turn, or started when no run goes. */
    sendNow: useMutation({
      mutationFn: (messageId: string) =>
        apiCommand(`/sessions/${sessionId}/queue/${messageId}/send`, undefined, followUp),
      onSettled: settled,
    }),
    /** Removes one Queued message. */
    takeBack: useMutation({
      mutationFn: (messageId: string) =>
        apiSend('DELETE', `/sessions/${sessionId}/queue/${messageId}`, undefined, z.undefined()),
      onSettled: settled,
    }),
    edit: useMutation({
      mutationFn: ({ messageId, ...message }: OperatorText & { messageId: string }) =>
        apiSend('PATCH', `/sessions/${sessionId}/queue/${messageId}`, message, z.object({ data: queuedMessageSchema })),
      onSettled: settled,
    }),
    /** Moves a Queued message before another, or to the end with `beforeId` null. */
    move: useMutation({
      mutationFn: ({ messageId, beforeId }: { messageId: string; beforeId: string | null }) =>
        apiSend('POST', `/sessions/${sessionId}/queue/${messageId}/move`, { before_id: beforeId }, z.undefined()),
      onSettled: settled,
    }),
    /** Resume on a held queue: the oldest Queued message starts. */
    resume: useMutation({
      mutationFn: () => apiSend('POST', `/sessions/${sessionId}/queue/resume`, undefined, z.undefined()),
      onSettled: settled,
    }),
  };
}

/** Pause, Play, Retry and Dismiss on one Running tray entry. */
export function useRunControls(sessionId: string) {
  const client = useQueryClient();
  const settled = () => void client.invalidateQueries({ queryKey: queryKeys.sessions });
  return {
    pause: useMutation({
      mutationFn: () => apiSend('POST', `/sessions/${sessionId}/pause`, undefined, z.undefined()),
      onSettled: settled,
    }),
    resume: useMutation({
      mutationFn: () =>
        apiCommand(
          `/sessions/${sessionId}/resume`,
          undefined,
          z.object({ data: z.object({ message_id: z.string() }) }),
        ),
      onSettled: () => {
        settled();
        void client.invalidateQueries({ queryKey: queryKeys.messages(sessionId) });
      },
    }),
    dismiss: useMutation({
      mutationFn: () => apiSend('DELETE', `/agent-runs/${sessionId}`, undefined, z.undefined()),
      onSettled: settled,
    }),
    /** Resume on one interrupted subagent: the agent resumes it by its id. */
    resumeSubagent: useMutation({
      mutationFn: (taskId: string) =>
        apiSend(
          'POST',
          `/sessions/${sessionId}/subagents/${encodeURIComponent(taskId)}/resume`,
          undefined,
          z.object({ data: z.object({ message_id: z.string() }) }),
        ),
      onSettled: settled,
    }),
    /** Don't resume: the run waiting for an account to free up stays ended. */
    cancelResume: useMutation({
      mutationFn: () => apiSend('DELETE', `/agent-runs/${sessionId}/resume`, undefined, z.undefined()),
      onSettled: settled,
    }),
  };
}

/** A Session the operator just made shows in the list at once; the read behind it confirms it. */
export function addSession(client: ReturnType<typeof useQueryClient>, session: Session): void {
  client.setQueryData<Session[]>(queryKeys.sessions, (list) =>
    list === undefined || list.some((kept) => kept.id === session.id) ? list : [session, ...list],
  );
  void client.invalidateQueries({ queryKey: queryKeys.sessions });
}

/** Fork from this response: a new Session holding the conversation up to the end of that agent response. */
export function useForkSession() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ sessionId, messageId }: { sessionId: string; messageId: string }) =>
      apiSend(
        'POST',
        `/sessions/${sessionId}/messages/${messageId}/fork`,
        undefined,
        z.object({ data: sessionSchema }),
      ).then((body) => body.data),
    onSuccess: (session) => addSession(client, session),
  });
}

/** A side chat of the Session, sending `text` when given (docs/specs/composer-and-conversation.md). */
export function useStartSideChat(parentId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (text?: string) =>
      apiSend(
        'POST',
        `/sessions/${parentId}/side-chats`,
        text === undefined ? {} : { text },
        z.object({ data: sessionSchema }),
      ).then((body) => body.data),
    onSuccess: (session) => addSession(client, session),
  });
}

export function useCreateAnonymousSession() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { title?: string } = {}) =>
      apiSend('POST', '/sessions', { kind: 'anonymous', ...input }, z.object({ data: sessionSchema })).then(
        (body) => body.data,
      ),
    onSuccess: (session) => addSession(client, session),
  });
}

export function useCreateRepoSession() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      repo_id: string;
      branch: string;
      from_origin?: boolean;
      new_branch?: boolean;
      workspace_mode?: WorkspaceMode;
    }) => apiSend('POST', '/sessions', input, z.object({ data: sessionSchema })).then((body) => body.data),
    onSuccess: (session) => addSession(client, session),
  });
}

export function useDeleteSession() {
  const client = useQueryClient();
  return useMutation({
    // What this browser kept for the Session goes with it: its Draft, files, picks and edits.
    // `worktree` answers whether the worktree goes too; left out, the daemon follows the Repo's cleanup rules.
    mutationFn: ({ id, worktree }: { id: string; worktree?: 'remove' | 'keep' }) =>
      apiSend('DELETE', `/sessions/${id}${worktree ? `?worktree=${worktree}` : ''}`, undefined, z.undefined()).then(
        () => forgetSessions((one) => one === id),
      ),
    onSuccess: (_none, { id }) => {
      // The Archive's pages share the key but are not a list; the read after this redraws them.
      client.setQueriesData<unknown>({ queryKey: queryKeys.sessions }, (list: unknown) =>
        Array.isArray(list) ? list.filter((session: Session) => session.id !== id) : list,
      );
      void client.invalidateQueries({ queryKey: queryKeys.sessions });
    },
  });
}

/** Ends the Session's run; `session.updated` and `session.finished` bring the new state. */
export function useStopSession(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiSend('POST', `/sessions/${id}/stop`, undefined, z.undefined()),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.sessions }),
  });
}

/** Files the agent wrote for the operator in this Session's output folder. */
export function useOutputFiles(sessionId: string) {
  return useQuery({
    queryKey: queryKeys.outputs(sessionId),
    queryFn: () =>
      apiGet(`/sessions/${sessionId}/outputs`, z.object({ data: z.array(outputFileSchema) })).then((b) => b.data),
    enabled: sessionId !== '',
  });
}

/** Save on a plan card: the plan as a Markdown file in the Session's output folder, listed with its other files. */
export function useSavePlan(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (markdown: string) =>
      apiSend('POST', `/sessions/${sessionId}/plan/save`, { markdown }, z.object({ data: outputFileSchema })).then(
        (body) => body.data,
      ),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.outputs(sessionId) }),
  });
}

/** Approve on a plan card: the Session leaves plan mode and the agent carries the plan out. */
export function useApprovePlan(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (markdown: string) =>
      apiCommand(
        `/sessions/${sessionId}/plan/approve`,
        { markdown },
        z.object({ data: z.object({ message_id: z.string() }) }),
      ),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.sessions });
      void client.invalidateQueries({ queryKey: queryKeys.messages(sessionId) });
    },
  });
}

/**
 * Messages the operator sent that the transcript on disk may not hold yet: the agent writes the line a moment after the
 * run starts, so a read right after the send would take the message off the page. Each waits for the user messages
 * on the server to outnumber those there were at the send.
 */
type PendingSend = { users: number; at: number; message: Message };
const pendingSends = new Map<string, PendingSend[]>();
const PENDING_SEND_MS = 20_000;

/**
 * An edit whose run has not written its prompt yet: while the transcript still holds the old prompt, or no prompt more
 * than there were before it, a read shows the edited prompt there and not the old one with its reply.
 */
type PendingEdit = { replaced: string; users: number; at: number; message: Message };
const pendingEdits = new Map<string, PendingEdit>();

const usersIn = (list: Message[]) => list.filter((message) => message.role === 'user').length;

/** The transcript's messages, and apart from them the run's in-flight message, which the daemon puts last. */
function apartFromRunning(list: Message[]): { written: Message[]; running: Message[] } {
  const at = list.at(-1)?.status === 'streaming' ? list.length - 1 : list.length;
  return { written: list.slice(0, at), running: list.slice(at) };
}

function withPendingEdit(sessionId: string, list: Message[]): Message[] {
  const pending = pendingEdits.get(sessionId);
  if (pending === undefined) return list;
  const { written, running } = apartFromRunning(list);
  const old = written.findIndex((message) => message.id === pending.replaced);
  const waiting = Date.now() - pending.at < PENDING_SEND_MS && (old >= 0 || usersIn(written) <= pending.users);
  if (!waiting) {
    pendingEdits.delete(sessionId);
    return list;
  }
  return [...(old >= 0 ? written.slice(0, old) : written), pending.message, ...running];
}

/** The server's transcript with the sends it does not hold yet, before the run's in-flight message. */
function withPendingSends(sessionId: string, list: Message[]): Message[] {
  const users = usersIn(list);
  const now = Date.now();
  const waiting = (pendingSends.get(sessionId) ?? []).filter(
    (one) => users <= one.users && now - one.at < PENDING_SEND_MS,
  );
  if (waiting.length === 0) pendingSends.delete(sessionId);
  else pendingSends.set(sessionId, waiting);
  if (waiting.length === 0) return list;
  const { written, running } = apartFromRunning(list);
  return [...written, ...waiting.map((one) => one.message), ...running];
}

export function useMessages(sessionId: string) {
  return useQuery({
    queryKey: queryKeys.messages(sessionId),
    queryFn: () =>
      apiGet(`/sessions/${sessionId}/messages`, z.object({ data: z.array(messageSchema) })).then((b) =>
        withPendingSends(sessionId, withPendingEdit(sessionId, b.data)),
      ),
  });
}

/** A subagent's own transcript; read again while it works. */
export function useSubagentMessages(sessionId: string, agentId: string, working: boolean) {
  return useQuery({
    queryKey: queryKeys.subagentMessages(sessionId, agentId),
    queryFn: () =>
      apiGet(
        `/sessions/${sessionId}/subagents/${encodeURIComponent(agentId)}/messages`,
        z.object({ data: z.array(messageSchema) }),
      ).then((b) => b.data),
    refetchInterval: working ? 2000 : false,
  });
}

/**
 * Puts one streamed part into the cached transcript, so a run's output needs no read of the whole file. False when the
 * part cannot be placed (a part before it is missing): the caller reads the transcript instead.
 */
export function patchTranscript(
  client: ReturnType<typeof useQueryClient>,
  output: { session_id: string; message_id: string; part_index: number; part: Part },
): boolean {
  const key = queryKeys.messages(output.session_id);
  const list = client.getQueryData<Message[]>(key);
  // Nothing on a page shows it, so there is nothing to keep fresh.
  if (list === undefined) return true;
  const at = list.findIndex((message) => message.id === output.message_id);
  const known = list[at];
  if (known === undefined) {
    if (output.part_index !== 0) return false;
    const started: Message = {
      id: output.message_id,
      role: 'agent',
      status: 'streaming',
      parts: [output.part],
      created_at: new Date().toISOString(),
    };
    client.setQueryData<Message[]>(key, [...list, started]);
    return true;
  }
  if (output.part_index > known.parts.length) return false;
  const parts = [...known.parts];
  parts[output.part_index] = output.part;
  client.setQueryData<Message[]>(
    key,
    list.map((message, index) => (index === at ? { ...message, parts } : message)),
  );
  return true;
}

export function useSendMessage(sessionId: string) {
  const client = useQueryClient();
  const key = queryKeys.messages(sessionId);
  return useMutation({
    mutationFn: (message: string | (OperatorText & { skill?: SkillRef })) =>
      apiCommand(
        `/sessions/${sessionId}/messages`,
        typeof message === 'string' ? { text: message } : message,
        z.object({ data: z.object({ message_id: z.string() }) }),
      ),
    // The message shows in the conversation at once; the read after the send brings the transcript's own copy.
    onMutate: async (message) => {
      await client.cancelQueries({ queryKey: key });
      const list = client.getQueryData<Message[]>(key);
      // An answer to the agent's question is no message of the conversation, so it has nothing to show.
      const asked = client
        .getQueryData<Session[]>(queryKeys.sessions)
        ?.some((session) => session.id === sessionId && session.state === SessionState.WaitingInput);
      // A conversation command shows what it did (a goal, a New session line), not the command itself.
      const said = typeof message === 'string' ? message : message.text;
      const command = isClearCommand(said) || isCompactCommand(said) || parseGoalCommand(said) !== null;
      if (list === undefined || asked || command) return undefined;
      const sent: PendingSend = {
        users: usersIn(list),
        at: Date.now(),
        message: {
          id: `sending-${randomId()}`,
          role: 'user',
          status: 'done',
          parts: [{ kind: 'text', text: typeof message === 'string' ? message : message.text }],
          created_at: new Date().toISOString(),
          skill: typeof message === 'string' ? null : (message.skill ?? null),
        },
      };
      pendingSends.set(sessionId, [...(pendingSends.get(sessionId) ?? []), sent]);
      client.setQueryData<Message[]>(key, withPendingSends(sessionId, list));
      return sent;
    },
    onError: (_error, _message, sent) => {
      if (!sent) return;
      pendingSends.set(
        sessionId,
        (pendingSends.get(sessionId) ?? []).filter((one) => one !== sent),
      );
      client.setQueryData<Message[]>(key, (list) => list?.filter((message) => message.id !== sent.message.id));
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: key });
      void client.invalidateQueries({ queryKey: queryKeys.sessions });
    },
  });
}

/**
 * A new Repo Session's first message to several models: this Session runs the first, each other model a Session of its
 * own on the same branch (docs/specs/sessions.md).
 */
export function useFanOut(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: OperatorText & { models: string[]; skill?: SkillRef }) =>
      apiCommand(
        `/sessions/${sessionId}/fan-out`,
        input,
        z.object({
          data: z.object({
            started: z.array(
              z.object({ model: z.string(), session_id: z.string().nullable(), error: z.string().nullable() }),
            ),
          }),
        }),
      ).then((body) => body.data),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.messages(sessionId) });
      void client.invalidateQueries({ queryKey: queryKeys.sessions });
    },
  });
}

/** Restart agent session: the next message starts a new agent process (docs/specs/composer-and-conversation.md). */
export function useRestartAgent(sessionId: string) {
  return useMutation({
    mutationFn: () => apiSend('POST', `/sessions/${sessionId}/agent/restart`, undefined, z.undefined()),
  });
}

/**
 * Edits the Session's last message and runs it again, with its files and skill; the files the agent edited since it go
 * back first. The edited prompt shows at once in place of the old one and its reply, and holds until the transcript has
 * it; a refused edit puts both back.
 */
export function useEditMessage(sessionId: string) {
  const client = useQueryClient();
  const key = queryKeys.messages(sessionId);
  return useMutation({
    mutationFn: ({ messageId, text, skill }: { messageId: string; text: string; skill?: SkillRef }) =>
      apiCommand(
        `/sessions/${sessionId}/messages/${messageId}/edit`,
        { text, ...(skill ? { skill } : {}) },
        z.object({ data: editedMessageSchema }),
      ).then((body) => body.data),
    onMutate: async ({ messageId, text, skill }) => {
      await client.cancelQueries({ queryKey: key });
      const before = client.getQueryData<Message[]>(key);
      const at = before?.findIndex((message) => message.id === messageId) ?? -1;
      if (before === undefined || at < 0) return { before };
      const pending: PendingEdit = {
        replaced: messageId,
        users: usersIn(before.slice(0, at)),
        at: Date.now(),
        message: { ...(before[at] as Message), parts: [{ kind: 'text', text }], skill: skill ?? null },
      };
      pendingEdits.set(sessionId, pending);
      client.setQueryData<Message[]>(key, [...before.slice(0, at), pending.message]);
      return { before };
    },
    onError: (_error, _input, context) => {
      pendingEdits.delete(sessionId);
      if (context?.before) client.setQueryData<Message[]>(key, context.before);
    },
    onSuccess: () => void client.invalidateQueries({ queryKey: key }),
  });
}

/** Deletes the Session's last prompt and the reply after it, putting back the files the agent edited since; no run starts. */
export function useDeletePrompt(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ messageId, restoreFiles }: { messageId: string; restoreFiles?: boolean }) =>
      apiSend(
        'DELETE',
        `/sessions/${sessionId}/messages/${messageId}${restoreFiles === undefined ? '' : `?restore_files=${restoreFiles}`}`,
        undefined,
        z.object({ data: deletedPromptSchema }),
      ).then((body) => body.data),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.messages(sessionId) });
      void client.invalidateQueries({ queryKey: queryKeys.sessions });
      void client.invalidateQueries({ queryKey: queryKeys.sessionDiff(sessionId) });
    },
  });
}

const WARM_EVERY_MS = 60_000;
const warmedAt = new Map<string, number>();

/**
 * Asks the daemon to start the Session's agent before the first message, so the message does not wait for the start-up.
 * At most once a minute per Session, and never an error to show: a daemon without the call answers 404.
 */
export function warmSession(sessionId: string): void {
  const now = Date.now();
  if (now - (warmedAt.get(sessionId) ?? 0) < WARM_EVERY_MS) return;
  warmedAt.set(sessionId, now);
  apiSend('POST', `/sessions/${sessionId}/warm`, undefined, z.unknown()).catch(() => undefined);
}

/**
 * What a repo Session's branch changes, read from the Repo folder. `session.updated` (at most every 1.5 s) and the end
 * of a run read it again, so edits show as the agent makes them.
 */
export function useSessionDiff(sessionId: string, enabled: boolean, query: DiffRequest = {}) {
  const params = diffParams(query);
  return useQuery({
    queryKey: params === '' ? queryKeys.sessionDiff(sessionId) : [...queryKeys.sessionDiff(sessionId), params],
    queryFn: () =>
      apiGet(
        `/sessions/${sessionId}/diff${params === '' ? '' : `?${params}`}`,
        z.object({ data: sessionDiffSchema }),
      ).then((d) => d.data),
    enabled,
    // The panel keeps the last diff on screen while the next source or option reads.
    placeholderData: (previous) => previous,
  });
}

/** Which changes the Diff panel asks for (T3 Code's diff sources); left out, Changes against the automatic base. */
export type DiffRequest = {
  source?: DiffSource;
  repo_id?: string | null;
  base?: string | null;
  commit?: string | null;
  turn?: number | null;
  /** The first turn of a range ending at `turn`; left out, `turn` alone. */
  from_turn?: number | null;
  ignore_whitespace?: boolean;
};

function diffParams(query: DiffRequest): string {
  const params = new URLSearchParams();
  if (query.source && query.source !== DiffSource.Branch) params.set('source', query.source);
  if (query.repo_id) params.set('repo_id', query.repo_id);
  if (query.base) params.set('base', query.base);
  if (query.commit) params.set('commit', query.commit);
  if (query.turn !== undefined && query.turn !== null) params.set('turn', String(query.turn));
  if (query.from_turn !== undefined && query.from_turn !== null) params.set('from_turn', String(query.from_turn));
  if (query.ignore_whitespace) params.set('ignore_whitespace', 'true');
  return params.toString();
}

/** The branch's own commits since it forked from `base`, newest first, at most 100: the Commits source's list. */
export function useDiffCommits(sessionId: string, repoId: string | null, base: string | null, enabled: boolean) {
  const params = new URLSearchParams({ ...(repoId ? { repo_id: repoId } : {}), ...(base ? { base } : {}) }).toString();
  return useQuery({
    queryKey: [...queryKeys.sessionDiff(sessionId), 'commits', params],
    queryFn: () =>
      apiGet(`/sessions/${sessionId}/diff/commits?${params}`, z.object({ data: diffCommitsSchema })).then(
        (d) => d.data,
      ),
    enabled,
  });
}

/** The branches Changes can compare with, and the one it picks itself. */
export function useDiffRefs(sessionId: string, repoId: string | null, enabled: boolean) {
  const params = repoId ? `?repo_id=${encodeURIComponent(repoId)}` : '';
  return useQuery({
    queryKey: [...queryKeys.sessionDiff(sessionId), 'refs', repoId],
    queryFn: () =>
      apiGet(`/sessions/${sessionId}/diff/refs${params}`, z.object({ data: diffRefsSchema })).then((d) => d.data),
    enabled,
  });
}

/**
 * The Session's Turn checkpoints, oldest first, and why Revert files too is refused in it. Under the diff's key: what
 * reads the diff again after a turn reads these too.
 */
export function useCheckpoints(sessionId: string, enabled: boolean) {
  return useQuery({
    queryKey: [...queryKeys.sessionDiff(sessionId), 'checkpoints'],
    queryFn: () => apiGet(`/sessions/${sessionId}/checkpoints`, sessionCheckpointsSchema),
    enabled,
  });
}

/**
 * Edit from here: rewinds the conversation to just before `messageId`, with the files too on `restoreFiles`. The
 * prompt goes back to the composer; no run starts.
 */
export function useRewindMessage(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ messageId, restoreFiles }: { messageId: string; restoreFiles: boolean }) =>
      apiSend(
        'POST',
        `/sessions/${sessionId}/messages/${messageId}/rewind`,
        { restore_files: restoreFiles },
        z.object({ data: rewoundMessageSchema }),
      ).then((body) => body.data),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.messages(sessionId) });
      void client.invalidateQueries({ queryKey: queryKeys.sessions });
      void client.invalidateQueries({ queryKey: queryKeys.sessionDiff(sessionId) });
    },
  });
}

/**
 * Opens a file of the Session's folder, or of an Opened Repo, in the editor of the machine the daemon runs on: the one
 * picked in the Open in menu, at `line` when given.
 */
export function useOpenFile(sessionId: string) {
  return useMutation({
    mutationFn: ({ path, repoId, line }: { path: string; repoId: string | null; line?: number }) => {
      const editor = readStored(PREFERRED_EDITOR.key, PREFERRED_EDITOR.schema, PREFERRED_EDITOR.fallback);
      return apiSend(
        'POST',
        `/sessions/${sessionId}/open-folder`,
        {
          target: FolderTarget.Editor,
          path,
          ...(repoId ? { repo_id: repoId } : {}),
          ...(editor ? { editor } : {}),
          ...(line ? { line } : {}),
        },
        z.undefined(),
      );
    },
  });
}

/** Whether the Session's branch can open a pull request, and the one already open for it. */
export function useSessionPullRequest(sessionId: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.sessionPullRequest(sessionId),
    queryFn: () =>
      apiGet(`/sessions/${sessionId}/pull-request`, z.object({ data: sessionPullRequestSchema })).then((d) => d.data),
    enabled,
  });
}

/** The agent's title and description for the pull request; the turn takes as long as the agent does. */
export function useDraftPullRequest(sessionId: string) {
  return useMutation({
    mutationFn: (baseBranch: string) =>
      apiSend(
        'POST',
        `/sessions/${sessionId}/pull-request-draft`,
        { base_branch: baseBranch },
        z.object({ data: pullRequestDraftSchema }),
      ).then((body) => body.data),
  });
}

/** The console pushes the branch and opens the pull request. */
export function useOpenPullRequest(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: OpenPullRequest) =>
      apiSend('POST', `/sessions/${sessionId}/pull-request`, input, z.object({ data: openedPullRequestSchema })).then(
        (body) => body.data,
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.sessionPullRequest(sessionId) });
      void client.invalidateQueries({ queryKey: queryKeys.pulls });
    },
  });
}

/** Commits every change in the Session's worktree; a blank message is written by the daemon from the files. */
export function useCommitSession(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { message: string; new_branch: boolean }) =>
      apiSend('POST', `/sessions/${sessionId}/commit`, input, z.object({ data: committedSessionSchema })).then(
        (body) => body.data,
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.sessions });
      void client.invalidateQueries({ queryKey: queryKeys.sessionDiff(sessionId) });
      void client.invalidateQueries({ queryKey: queryKeys.sessionPullRequest(sessionId) });
    },
  });
}

/** Pushes the Session's branch to origin; no pull request opens. */
export function usePushSession(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiSend('POST', `/sessions/${sessionId}/push`, {}, z.object({ data: pushedSessionSchema })).then(
        (body) => body.data,
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.sessionPullRequest(sessionId) });
      void client.invalidateQueries({ queryKey: queryKeys.pulls });
    },
  });
}

/** Opens the Session's worktree in the editor or the file manager of the machine the daemon runs on. */
/** Opens the Session's folder in the file manager, or in the picked editor (`editor` names another for this once). */
export function useOpenFolder(sessionId: string) {
  return useMutation({
    mutationFn: (input: FolderTarget | { target: FolderTarget; editor: EditorId }) => {
      const target = typeof input === 'string' ? input : input.target;
      const editor =
        typeof input === 'string'
          ? readStored(PREFERRED_EDITOR.key, PREFERRED_EDITOR.schema, PREFERRED_EDITOR.fallback)
          : input.editor;
      return apiSend(
        'POST',
        `/sessions/${sessionId}/open-folder`,
        { target, ...(target === FolderTarget.Editor && editor ? { editor } : {}) },
        z.undefined(),
      );
    },
  });
}

export function useBranches(repoId: string) {
  return useQuery({
    queryKey: queryKeys.branches(repoId),
    queryFn: () => apiGet(`/repos/${repoId}/branches`, z.object({ data: z.array(branchSchema) })).then((b) => b.data),
    // `repo.branches_changed` brings a newer list when the daemon's own read of origin finishes.
    staleTime: 60_000,
  });
}

export function useCheckout(sessionId: string, repoId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { branch: string; create: boolean }) =>
      apiSend('POST', `/sessions/${sessionId}/checkout`, input, z.object({ data: checkoutResultSchema })).then(
        (body) => body.data,
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.sessions });
      void client.invalidateQueries({ queryKey: queryKeys.branches(repoId) });
      void client.invalidateQueries({ queryKey: queryKeys.repos });
    },
  });
}

export type PullRequestFilter = { mine: boolean; q: string };

/** The Git host's open pull requests across every Repo, read every 30 minutes by the daemon. A number is asked of the host. */
function pullRequestsQuery(filter: PullRequestFilter) {
  const params = new URLSearchParams();
  if (filter.mine) params.set('mine', 'true');
  if (filter.q) params.set('q', filter.q);
  return {
    queryKey: [...queryKeys.pulls, 'list', filter],
    queryFn: () => apiGet(`/pull-requests?${params}`, pullRequestListSchema),
  };
}

/** The previous list stays up while a new search is read, so typing does not blank it. */
export function usePullRequests(filter: PullRequestFilter) {
  return useQuery({ ...pullRequestsQuery(filter), placeholderData: keepPreviousData });
}

/**
 * One Repo's pull requests in one state, from the same daemon cache as the list; read when `repoId` is set and `enabled`.
 * The open list is the default; merged and closed are read only by a caller that needs them.
 */
export function useRepoPullRequests(repoId: string | null, state: PrState = PrState.Open, enabled = true) {
  return useQuery({
    queryKey:
      state === PrState.Open ? [...queryKeys.pulls, 'repo', repoId] : [...queryKeys.pulls, 'repo', repoId, state],
    queryFn: () => apiGet(`/pull-requests?repo_id=${repoId}&state=${state}`, pullRequestListSchema),
    enabled: repoId !== null && enabled,
  });
}

/**
 * Reads the first pull request list as the app opens. The daemon's first read of every host repository
 * takes seconds; started here, it is in memory by the time the operator opens the Pull requests page.
 */
export function usePrefetchPullRequests() {
  const client = useQueryClient();
  useEffect(() => {
    void client.prefetchQuery(pullRequestsQuery({ mine: true, q: '' }));
  }, [client]);
}

export function useRefreshPullRequests() {
  return useMutation({ mutationFn: () => apiSend('POST', '/pull-requests/refresh', {}, z.unknown()) });
}

export function usePullRequest(repoId: string, number: number) {
  return useQuery({
    queryKey: queryKeys.pullRequest(repoId, number),
    queryFn: () =>
      apiGet(`/repos/${repoId}/pull-requests/${number}`, z.object({ data: pullRequestDetailSchema })).then(
        (b) => b.data,
      ),
  });
}

/** One file of the pull request at `ref`, read when `enabled`. A commit's file never changes, so it is kept. */
export function usePrFile(repoId: string, number: number, path: string, ref: string, enabled: boolean) {
  return useQuery({
    queryKey: [...queryKeys.pulls, 'file', repoId, number, ref, path],
    queryFn: () =>
      apiGet(
        `/repos/${repoId}/pull-requests/${number}/file?${new URLSearchParams({ path, ref })}`,
        z.object({ data: prFileContentSchema }),
      ).then((b) => b.data),
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function usePostComment(repoId: string, number: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { body: string; parent_id?: string; file_path?: string; line?: number }) =>
      apiSend('POST', `/repos/${repoId}/pull-requests/${number}/comments`, input, z.object({ data: prCommentSchema })),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.pulls }),
  });
}

export function useResolveComment(repoId: string, number: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { comment_id: string; resolved: boolean }) =>
      apiSend(
        'PATCH',
        `/repos/${repoId}/pull-requests/${number}/comments/${input.comment_id}`,
        { resolved: input.resolved },
        z.object({ data: prCommentSchema }),
      ),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.pulls }),
  });
}

export function useDeleteComment(repoId: string, number: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (commentId: string) =>
      apiSend('DELETE', `/repos/${repoId}/pull-requests/${number}/comments/${commentId}`, undefined, z.undefined()),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.pulls }),
  });
}

export function useReviewPullRequest(repoId: string, number: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      event: PrReviewEvent;
      body?: string;
      expected_head_sha?: string;
      comments?: PendingComment[];
    }) => apiSend('POST', `/repos/${repoId}/pull-requests/${number}/reviews`, input, z.unknown()),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.pulls }),
  });
}

export function useMergePullRequest(repoId: string, number: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: MergePullRequest) =>
      apiSend('POST', `/repos/${repoId}/pull-requests/${number}/merge`, input, z.unknown()),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.pulls });
      void client.invalidateQueries({ queryKey: ['branches'] });
    },
  });
}

/** Starts a PR action Session: Address comments, Check replies or Review with agent. Returns the new Session. */
export function useStartPrAction(repoId: string, number: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: StartPrAction) =>
      apiSend(
        'POST',
        `/repos/${repoId}/pull-requests/${number}/action-sessions`,
        input,
        z.object({ data: sessionSchema }),
      ).then((body) => body.data),
    onSuccess: (session) => {
      addSession(client, session);
      void client.invalidateQueries({ queryKey: queryKeys.pullRequest(repoId, number) });
    },
  });
}

const listOf = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item) });

export function useServices() {
  return useQuery({
    queryKey: [...queryKeys.monitor, 'services'],
    queryFn: () => apiGetTrustedList('/services', serviceSchema).then((b) => b.data),
  });
}

export function useScans() {
  return useQuery({
    queryKey: [...queryKeys.monitor, 'scans'],
    queryFn: () => apiGet('/scans', listOf(scanSchema)).then((b) => b.data),
  });
}

/** The open count behind the sidebar badge: a number, not the Alert list. */
export function useAlertSummary() {
  return useQuery({
    queryKey: [...queryKeys.monitor, 'alert-summary'],
    queryFn: () => apiGet('/alerts/summary', z.object({ data: alertSummarySchema })).then((b) => b.data),
  });
}

export type AlertFilters = {
  source: LogSource | null;
  /** Empty for every severity. */
  severities: Severity[];
  /** HTTP status codes; empty for every code and none. */
  codes: number[];
  suspicious: boolean;
  /** Resolved and dismissed Alerts too. */
  closed: boolean;
  words: string;
};

/** Alerts, highest severity first and newest sighting first within one, a page at a time, with counts of the whole list. */
export function useAlerts(filters: AlertFilters, pageSize: number) {
  const query = new URLSearchParams({ limit: String(pageSize) });
  if (filters.source) query.set('connector', filters.source);
  if (filters.severities.length > 0) query.set('severity', filters.severities.join(','));
  if (filters.codes.length > 0) query.set('codes', filters.codes.join(','));
  if (filters.suspicious) query.set('suspicious', 'true');
  if (filters.closed) query.set('scope', 'all');
  if (filters.words !== '') query.set('q', filters.words);
  return useInfiniteQuery({
    queryKey: [...queryKeys.monitor, 'alerts', query.toString()],
    queryFn: ({ pageParam }) =>
      apiGet(
        `/alerts?${query}${pageParam === null ? '' : `&cursor=${encodeURIComponent(pageParam)}`}`,
        alertPageSchema,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.meta.next_cursor,
    placeholderData: keepPreviousData,
  });
}

/** Per log source that holds an open Alert: how many it has of these codes, and its Services no Scan has read lately. */
export function useAlertsOverview(codes: number[]) {
  const query = codes.length > 0 ? `?codes=${codes.join(',')}` : '';
  return useQuery({
    queryKey: [...queryKeys.monitor, 'alerts-overview', query],
    queryFn: () => apiGet(`/alerts/overview${query}`, listOf(alertOverviewSchema)).then((b) => b.data),
    placeholderData: keepPreviousData,
  });
}

export function useAlert(id: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.alert(id),
    queryFn: () => apiGet(`/alerts/${id}`, z.object({ data: alertDetailSchema })).then((b) => b.data),
    enabled,
  });
}

export function useAlertEvents(id: string) {
  return useQuery({
    queryKey: [...queryKeys.alert(id), 'events'],
    queryFn: () => apiGet(`/alerts/${id}/events`, listOf(alertEventSchema)).then((b) => b.data),
  });
}

export function useAlertReports(id: string) {
  return useQuery({
    queryKey: [...queryKeys.alert(id), 'reports'],
    queryFn: () => apiGet(`/alerts/${id}/reports`, listOf(reportSchema)).then((b) => b.data),
  });
}

const refreshMonitor = (client: ReturnType<typeof useQueryClient>) =>
  void client.invalidateQueries({ queryKey: queryKeys.monitor });

export function useStartScan() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateScan) => apiSend('POST', '/scans', input, z.object({ data: scanSchema })),
    onSuccess: () => refreshMonitor(client),
  });
}

/** Stops a running Scan: the read ends and nothing it read is kept. */
export function useCancelScan() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiSend('POST', `/scans/${id}/cancel`, undefined, z.undefined()),
    onSettled: () => refreshMonitor(client),
  });
}

/** The HTTP status codes from 400 up a log source has requests for in the range, busiest first. */
export function useStatusCodes(connector: LogSource, window: ScanWindow, enabled: boolean) {
  return useQuery({
    queryKey: [...queryKeys.logSource, connector, 'status-codes', window],
    queryFn: () =>
      apiGet(`/monitor/status-codes?connector=${connector}&window=${window}`, listOf(statusCodeCountSchema)).then(
        (b) => b.data,
      ),
    enabled,
    staleTime: 2 * 60_000,
    placeholderData: (previous) => previous,
  });
}

export function usePatchService() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      id: string;
      repo_id?: string | null;
      repo_url?: string | null;
      check_interval?: string | null;
    }) => {
      const { id, ...body } = input;
      return apiSend('PATCH', `/services/${id}`, body, z.object({ data: serviceSchema }));
    },
    onSuccess: () => refreshMonitor(client),
  });
}

/** Looks for a Service's code: same-name Repo, a folder next to the Repos, then the Git hosts. */
export function useFindCode() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (serviceId: string) =>
      apiSend('POST', `/services/${serviceId}/code`, undefined, z.object({ data: findCodeResultSchema })).then(
        (body) => body.data,
      ),
    onSuccess: (result) => {
      if (result.found) void refreshMonitor(client);
    },
  });
}

export function useVerifyAlert(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiSend('POST', `/alerts/${id}/verifications`, undefined, z.object({ data: reportSchema })),
    onSuccess: () => refreshMonitor(client),
  });
}

export function useReviewAlert(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: ReviewAlert) =>
      apiSend(
        'POST',
        `/alerts/${id}/review`,
        input,
        z.object({ data: reviewSchema.extend({ fix: fixSchema.nullable() }) }),
      ),
    onSuccess: () => refreshMonitor(client),
  });
}

export function useUndoDismissal(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiSend('DELETE', `/alerts/${id}/review`, undefined, z.undefined()),
    onSuccess: () => refreshMonitor(client),
  });
}

/** Runs a failed Fix's stage again and carries on from there. */
export function useRetryFix(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiSend('POST', `/fixes/${id}/retry`, undefined, z.object({ data: fixSchema })),
    onSuccess: () => refreshMonitor(client),
  });
}

/** Stops a Fix, undoes its branch and takes the Alert back to `verified`. */
export function useCancelFix(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiSend('POST', `/fixes/${id}/cancel`, undefined, z.object({ data: fixSchema })),
    onSuccess: () => refreshMonitor(client),
  });
}

/** The installed packs' Built-in skills and the operator's Custom Skills, A to Z. */
export function useSkills() {
  return useQuery({
    queryKey: queryKeys.skills,
    queryFn: () => apiGet('/skills', z.object({ data: skillListSchema })).then((b) => b.data),
  });
}

function useSkillMutation<V, R>(send: (variables: V) => Promise<R>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: send,
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.skills });
    },
  });
}

const skillResponse = z.object({ data: skillSchema });

export function useCreateSkill() {
  return useSkillMutation((body: CreateSkill) => apiSend('POST', '/skills', body, skillResponse).then((b) => b.data));
}

export function useSaveSkill() {
  return useSkillMutation(({ id, patch }: { id: string; patch: SkillPatch }) =>
    apiSend('PATCH', `/skills/${id}`, patch, skillResponse).then((b) => b.data),
  );
}

export function useDeleteSkill() {
  return useSkillMutation((id: string) => apiSend('DELETE', `/skills/${id}`, undefined, z.undefined()));
}

/** Every Skill pack in the catalog, with whether it is installed. */
export function useSkillPacks() {
  return useQuery({
    queryKey: queryKeys.skillPacks,
    queryFn: () => apiGet('/skill-packs', z.object({ data: skillPackListSchema })).then((b) => b.data),
  });
}

/** Installing or uninstalling a pack changes the Skills; a menu reads when it opens. */
function usePackMutation<V>(send: (variables: V) => Promise<unknown>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: send,
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.skillPacks });
      void client.invalidateQueries({ queryKey: queryKeys.skills });
    },
  });
}

export function useInstallPack() {
  return usePackMutation((id: string) =>
    apiSend('POST', `/skill-packs/${id}/install`, undefined, z.object({ data: skillPackSchema })),
  );
}

export function useUninstallPack() {
  return usePackMutation((id: string) => apiSend('DELETE', `/skill-packs/${id}/install`, undefined, z.undefined()));
}

/** The files the `@` menu lists for a Session, narrowed by `q`, the text after the `@`. */
export function useFileMenu(sessionId: string, q: string, enabled: boolean, own = false) {
  return useQuery({
    queryKey: ['file-menu', sessionId, q, own],
    enabled,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    placeholderData: (previous) => previous,
    queryFn: () =>
      apiGet(
        `/file-menu?session_id=${encodeURIComponent(sessionId)}&q=${encodeURIComponent(q)}${own ? '&own=true' : ''}`,
        z.object({ data: fileMenuSchema }),
      ).then((b) => b.data),
  });
}

/**
 * The skills a Session's composer may call, read each time the menu opens so one installed or added to the Repo shows
 * at once. `q` is what follows the `$`.
 */
export function useSkillMenu(sessionId: string, q: string, enabled: boolean) {
  return useQuery({
    queryKey: [...queryKeys.skillMenu, sessionId, q],
    enabled,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    placeholderData: (previous) => previous,
    queryFn: () =>
      apiGet(
        `/skill-menu?session_id=${encodeURIComponent(sessionId)}&q=${encodeURIComponent(q)}`,
        z.object({ data: skillMenuSchema }),
      ).then((b) => b.data),
  });
}

/** A slow check on the servers while the panel is open; `browser.servers_changed` is what normally refreshes them. */
const SERVERS_POLL_MS = 30_000;

const browserStateQuery = (sessionId: string) => ({
  queryKey: queryKeys.browser(sessionId),
  queryFn: () => apiGet(`/sessions/${sessionId}/browser`, z.object({ data: browserStateSchema })).then((b) => b.data),
});

/** The Session's tabs and whether Chrome is there. `browser.tabs_changed` refetches it. */
export function useBrowserState(sessionId: string, enabled: boolean) {
  return useQuery({ ...browserStateQuery(sessionId), enabled });
}

/** How many tabs the Session has. A tab that only loads leaves the count, and so the caller, alone. */
export function useBrowserTabCount(sessionId: string, enabled: boolean): number | undefined {
  return useQuery({ ...browserStateQuery(sessionId), enabled, select: (state) => state.tabs.length }).data;
}

/** Puts a tab the page stream reported into the cached list, so the strip follows a load without a refetch. */
export function useStoreTab(sessionId: string) {
  const client = useQueryClient();
  return (tab: Tab) =>
    client.setQueryData<BrowserState>(
      queryKeys.browser(sessionId),
      (state) => state && { ...state, tabs: state.tabs.map((one) => (one.id === tab.id ? tab : one)) },
    );
}

const tabResponse = z.object({ data: tabSchema });

export function useCreateTab(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateTabBody) =>
      apiSend('POST', `/sessions/${sessionId}/browser/tabs`, body, tabResponse).then((b) => b.data),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.browser(sessionId) }),
  });
}

/** The last zoom asked for each tab, until the daemon answers it. */
const zoomAsked = new Map<string, PatchTabBody>();

/** The zoom a step starts from: the one just asked for, so two quick presses take two steps. */
export const latestZoom = (tab: Tab): number => zoomAsked.get(tab.id)?.zoom ?? tab.zoom;

/** An address, an action (back, forward, reload, stop), a zoom or a viewport for one tab. */
export function usePatchTab(sessionId: string) {
  const client = useQueryClient();
  const storeTab = useStoreTab(sessionId);
  const cachedTab = (tabId: string) =>
    client.getQueryData<BrowserState>(queryKeys.browser(sessionId))?.tabs.find((tab) => tab.id === tabId);
  const { mutate } = useMutation({
    mutationFn: ({ tabId, body }: { tabId: string; body: PatchTabBody }) =>
      apiSend('PATCH', `/browser/tabs/${tabId}`, body, tabResponse).then((b) => b.data),
    onMutate: ({ tabId }) => ({ before: cachedTab(tabId) }),
    // The answer is the tab as the change began. News the page stream brought since then is newer.
    onSuccess: (tab, { tabId }, { before }) => {
      if (cachedTab(tabId) === before) storeTab(tab);
    },
    onSettled: (_tab, _error, { tabId, body }) => {
      if (zoomAsked.get(tabId) === body) zoomAsked.delete(tabId);
    },
  });
  const patch: typeof mutate = (change, options) => {
    if (change.body.zoom !== undefined) zoomAsked.set(change.tabId, change.body);
    mutate(change, options);
  };
  return { mutate: patch };
}

export function useCloseTab(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (tabId: string) => apiSend('DELETE', `/browser/tabs/${tabId}`, undefined, z.undefined()),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.browser(sessionId) }),
  });
}

/** Opens the tab's address in the operator's own browser, through the daemon. */
export function useOpenExternal() {
  return useMutation({
    mutationFn: (tabId: string) => apiSend('POST', `/browser/tabs/${tabId}/external`, undefined, z.undefined()),
  });
}

/** Gives the page's open file picker the files the operator chose; none cancels it. */
export function useChooseFiles() {
  return useMutation({
    mutationFn: async ({ tabId, files }: { tabId: string; files: File[] }) => {
      const ids: string[] = [];
      for (const file of files) {
        const staged = await apiUpload(
          `/browser/tabs/${tabId}/files?name=${encodeURIComponent(file.name)}`,
          file,
          z.object({ data: stagedFileSchema }),
        );
        ids.push(staged.data.id);
      }
      await apiSend('POST', `/browser/tabs/${tabId}/files/choose`, { ids }, z.undefined());
    },
  });
}

/** Clears the Session's cookies and storage. */
export function useClearBrowserData(sessionId: string) {
  return useMutation({
    mutationFn: () => apiSend('POST', `/sessions/${sessionId}/browser/clear`, undefined, z.undefined()),
  });
}

/**
 * The servers listening on a loopback port. `browser.servers_changed` refetches it; `poll` adds a check every 30 seconds
 * as well, for a server a shell started on its own.
 */
export function useLocalServers(sessionId: string, enabled: boolean, poll: boolean) {
  return useQuery({
    queryKey: queryKeys.localServers(sessionId),
    queryFn: () =>
      apiGet(`/sessions/${sessionId}/local-servers`, z.object({ data: localServersSchema })).then(
        (b) => b.data.servers,
      ),
    enabled,
    refetchInterval: poll ? SERVERS_POLL_MS : false,
  });
}

/** Stops a server of this Session that no Session process owns, such as one left running by `nohup`. */
export function useStopServer(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (port: number) =>
      apiSend('POST', `/sessions/${sessionId}/local-servers/${port}/stop`, undefined, z.undefined()),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.localServers(sessionId) }),
  });
}

const processesQuery = (sessionId: string) => ({
  queryKey: queryKeys.processes(sessionId),
  queryFn: () =>
    apiGet(`/sessions/${sessionId}/processes`, z.object({ data: z.array(sessionProcessSchema) })).then((b) => b.data),
});

/** The Session's processes; `process.changed` and `process.removed` refetch it. */
export function useProcesses(sessionId: string, enabled: boolean) {
  return useQuery({ ...processesQuery(sessionId), enabled });
}

/** How many of the Session's processes run. */
export function useRunningProcessCount(sessionId: string, enabled: boolean): number {
  return (
    useQuery({
      ...processesQuery(sessionId),
      enabled,
      select: (processes) => processes.filter((process) => process.state === ProcessState.Running).length,
    }).data ?? 0
  );
}

/** The scripts of the worktree's `package.json`, and the runner its lockfile names. */
export function useScripts(sessionId: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.scripts(sessionId),
    queryFn: () => apiGet(`/sessions/${sessionId}/scripts`, z.object({ data: scriptsSchema })).then((b) => b.data),
    enabled,
  });
}

const processResponse = z.object({ data: sessionProcessSchema });

/** Starts a script, a command or a shell; the new process arrives with `process.changed`. */
export function useStartProcess(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateProcessBody) =>
      apiSend('POST', `/sessions/${sessionId}/processes`, body, processResponse).then((b) => b.data),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.processes(sessionId) }),
  });
}

/** Stop and Restart end or restart a process; Close removes an exited one. */
export function useProcessAction(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'stop' | 'restart' | 'close' }) =>
      action === 'close'
        ? apiSend('DELETE', `/processes/${id}`, undefined, z.undefined())
        : apiSend('POST', `/processes/${id}/${action}`, undefined, processResponse),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.processes(sessionId) }),
  });
}

/**
 * Opens a file a terminal printed in the operator's editor at its line: the daemon reads each reading in turn from the
 * folder the terminal's shell is in now, and opens the first that is a file.
 */
export function useOpenTerminalFile() {
  return useMutation({
    mutationFn: ({ processId, candidates }: { processId: string; candidates: OpenTerminalFileBody['candidates'] }) =>
      apiSend('POST', `/processes/${processId}/open-file`, { candidates }, z.undefined()),
  });
}

/** What the console keeps on this machine, measured when asked: the Privacy tab reads it when it opens and after each cleanup. */
export function useStorage() {
  return useQuery({
    queryKey: queryKeys.privacyStorage,
    queryFn: () => apiGet('/privacy/storage', z.object({ data: storageReportSchema })).then((body) => body.data),
    staleTime: 0,
  });
}

/** After a cleanup the Sessions, their runs and the sizes all change. */
/** The ids of every Session the daemon lists: not those kept hidden with a removed Repo. */
async function listedSessionIds(): Promise<Set<string>> {
  const ids = new Set<string>();
  let cursor: string | null = null;
  do {
    const page: { data: { id: string }[]; meta: { next_cursor: string | null } } = await apiGet(
      `/sessions?limit=${PAGE_LIMIT_MAX}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      z.object({
        data: z.array(z.object({ id: z.string() })),
        meta: z.object({ next_cursor: z.string().nullable() }),
      }),
    );
    for (const one of page.data) ids.add(one.id);
    cursor = page.meta.next_cursor;
  } while (cursor !== null);
  return ids;
}

/** Runs a delete of many Sessions, then forgets what this browser kept for each one listed before and gone after. */
async function forgettingDeleted<T>(remove: () => Promise<T>): Promise<T> {
  const before = await listedSessionIds();
  const result = await remove();
  const after = await listedSessionIds();
  forgetSessions((id) => before.has(id) && !after.has(id));
  return result;
}

function useAfterCleanup() {
  const client = useQueryClient();
  return () => {
    client.invalidateQueries({ queryKey: queryKeys.privacyStorage });
    client.invalidateQueries({ queryKey: queryKeys.sessions });
    client.invalidateQueries({ queryKey: queryKeys.agentRuns });
    client.invalidateQueries({ queryKey: queryKeys.monitor });
  };
}

/** Deletes Sessions with their files: `ended` leaves any with a run going, `all` stops those first. */
export function useDeleteSessions() {
  const after = useAfterCleanup();
  return useMutation({
    mutationFn: (body: DeleteSessions) =>
      forgettingDeleted(() =>
        apiSend('POST', '/privacy/sessions/delete', body, z.object({ data: deletedSessionsSchema })).then(
          (result) => result.data,
        ),
      ),
    onSuccess: after,
  });
}

/** Deletes the attached files, agent files and Session folders that belong to no Session. */
export function useCleanLeftovers() {
  const after = useAfterCleanup();
  return useMutation({
    mutationFn: () =>
      apiSend('POST', '/privacy/leftovers/clean', undefined, z.object({ data: cleanedLeftoversSchema })).then(
        (result) => result.data,
      ),
    onSuccess: after,
  });
}

/** Clears the sample log lines of resolved Alerts last seen more than `older_than_days` days ago. */
export function useCompactMonitor() {
  const after = useAfterCleanup();
  return useMutation({
    mutationFn: (body: CompactMonitor) =>
      apiSend('POST', '/privacy/monitor/compact', body, z.object({ data: compactedMonitorSchema })).then(
        (result) => result.data,
      ),
    onSuccess: after,
  });
}

/** Each Session and Subagent worktree with what Clean up now would do with it: remove it, or keep it and why. */
export function useWorktrees() {
  return useQuery({
    queryKey: queryKeys.privacyWorktrees,
    queryFn: () => apiGet('/privacy/worktrees', z.object({ data: worktreeListSchema })).then((body) => body.data),
    staleTime: 0,
  });
}

/** After a worktree cleanup the list and the sizes change. */
function useAfterWorktrees() {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: queryKeys.privacyWorktrees });
    void client.invalidateQueries({ queryKey: queryKeys.privacyStorage });
  };
}

/** Removes the worktrees nothing needs: those production holds and those of merged pull requests. */
export function useCleanWorktrees() {
  const after = useAfterWorktrees();
  return useMutation({
    mutationFn: () =>
      apiSend('POST', '/privacy/worktrees/clean', undefined, z.object({ data: cleanedWorktreesSchema })).then(
        (result) => result.data,
      ),
    onSuccess: after,
  });
}

/** Stops the processes working inside a worktree, so a later cleanup can remove it. */
export function useStopWorktreeProcesses() {
  const after = useAfterWorktrees();
  return useMutation({
    mutationFn: (body: StopWorktreeProcesses) =>
      apiSend(
        'POST',
        '/privacy/worktrees/stop-processes',
        body,
        z.object({ data: stoppedWorktreeProcessesSchema }),
      ).then((result) => result.data),
    onSuccess: after,
  });
}

const keybindingsBody = z.object({ data: keybindingsStateSchema });

/** The keybindings in force: the defaults `keybindings.json` leaves alone, then its rules. */
export function useKeybindings() {
  return useQuery({ queryKey: queryKeys.keybindings, queryFn: () => apiGet('/keybindings', keybindingsBody) });
}

/** Saves a rule to `keybindings.json`, in place of `replace` when given. */
export function useSaveKeybinding() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (save: KeybindingSave) => apiSend('POST', '/keybindings', save, keybindingsBody),
    onSuccess: (state) => client.setQueryData(queryKeys.keybindings, state),
  });
}

/** Takes a rule the operator added out of `keybindings.json`. */
export function useRemoveKeybinding() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (rule: KeybindingRule) => apiSend('POST', '/keybindings/removals', rule, keybindingsBody),
    onSuccess: (state) => client.setQueryData(queryKeys.keybindings, state),
  });
}
