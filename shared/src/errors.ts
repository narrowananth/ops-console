import { z } from 'zod';

export enum ErrorCode {
  ValidationFailed = 'validation_failed',
  Unauthorized = 'unauthorized',
  NotFound = 'not_found',
  InvalidState = 'invalid_state',
  Duplicate = 'duplicate',
  RateLimited = 'rate_limited',
  UpstreamFailed = 'upstream_failed',
  Internal = 'internal',
  SessionBusy = 'session_busy',
  /** The message and its attachments alone pass what the Session's model can take. */
  MessageTooLarge = 'message_too_large',
  ConnectorNotConnected = 'connector_not_connected',
  NotARepo = 'not_a_repo',
  RepoHasSessions = 'repo_has_sessions',
  ServiceUnlinked = 'service_unlinked',
  ConnectionNoAccess = 'connection_no_access',
  KeychainTimeout = 'keychain_timeout',
  KeychainUnavailable = 'keychain_unavailable',
  BranchMoved = 'branch_moved',
  SkillNotFound = 'skill_not_found',
  ReadOnly = 'read_only',
  BrowserNotAvailable = 'browser_not_available',
  UrlNotAllowed = 'url_not_allowed',
  ChromeMissing = 'chrome_missing',
  ChromeUpdateWaiting = 'chrome_update_waiting',
  NothingLoaded = 'nothing_loaded',
  /** The operator took the tab from the agent; the agent's tools leave it alone until handed back. */
  TabControlled = 'tab_controlled',
  /** The page shows a dialog that waits for an answer. */
  DialogOpen = 'dialog_open',
  FolderNotFound = 'folder_not_found',
  ToolMissing = 'tool_missing',
  LogGroupNotFound = 'log_group_not_found',
  DuplicateService = 'duplicate_service',
  /** A Connector signed in sees several accounts or data sources and none is picked. */
  PickRequired = 'pick_required',
  /** The loopback port a browser sign-in needs is taken by another sign-in. */
  PortBusy = 'port_busy',
  /** The agent's sign-in needs its OAuth client secret, entered once per Mac, and none is saved. */
  ClientSecretMissing = 'client_secret_missing',
  /** A path a client named is one of the daemon's own state files. */
  ServerInternalFile = 'server_internal_file',
  /** No Desktop app on the console's machine reported in the last 15 seconds. */
  DesktopAppAbsent = 'desktop_app_absent',
  /** A request to the daemon's own port whose `Host` does not name this machine, as after DNS rebinding. */
  HostNotAllowed = 'host_not_allowed',
  /** A browser request another site started. */
  CrossSite = 'cross_site',
  /** An account's Program is not an absolute path to a file that runs, or its agent takes none. */
  InvalidProgram = 'invalid_program',
  /** An account's Environment names a variable the console sets itself. */
  ReservedVariable = 'reserved_variable',
  /** A Custom model id that is already one of the agent's models. */
  ModelExists = 'model_exists',
  /** A signal to the daemon itself, or to a process the daemon did not start. */
  NotConsoleProcess = 'not_console_process',
  /** A Repo's `ops-console.json` cannot be read; the message names the first error. */
  ProjectFileInvalid = 'project_file_invalid',
  /** An MCP App asked for its server while the Session's agent is not running: a message starts it. */
  AgentNotRunning = 'agent_not_running',
  /** An MCP App asked for a tool its server hides from apps, or does not have. */
  ToolNotCallable = 'tool_not_callable',
  /** A Git action named the branch it expected and the checkout is on another one. */
  BranchChanged = 'branch_changed',
  /** A push would run a `pre-push` hook the operator has not approved as it is now. */
  PushHooksUnapproved = 'push_hooks_unapproved',
  /** A pull request write named the head commit the operator read, and the pull request has moved past it. */
  HeadMoved = 'head_moved',
  /** The Repo's Git host does not offer this pull request action. */
  UnsupportedByHost = 'unsupported_by_host',
  /** A Repo hook, or the package install it needs, refused a Git action; the message holds its last lines. */
  HookFailed = 'hook_failed',
  /** The Session's Access mode allows more than the Managed policy's Access ceiling. */
  AccessModeAboveCeiling = 'access_mode_above_ceiling',
  /** The Managed policy does not allow this; the message names the organization and what. */
  PolicyDenied = 'policy_denied',
  /** A setting or field the Managed policy locks. */
  SettingLocked = 'setting_locked',
  /** The Session's agent has no signed-in, enabled account to run on; the message names the agent. */
  NoAccount = 'no_account',
  /** A file save named a version the file on disk no longer has: someone, or the agent, changed it since. */
  FileChanged = 'file_changed',
  /** The Server's Access Level does not let the agent do this. */
  ServerAccess = 'server_access',
  /** Connections go through the Server being deleted; the message names them. */
  ServerInUse = 'server_in_use',
  /** The Server's fingerprint waits for Trust. */
  HostKeyUntrusted = 'host_key_untrusted',
  /** The machine shows another host key than the trusted one. */
  HostKeyChanged = 'host_key_changed',
  /** SSH could not reach the Server, or the line dropped. */
  ServerUnreachable = 'server_unreachable',
  /** The Server refused the sign-in, or its key cannot be used. */
  ServerAuthFailed = 'server_auth_failed',
  /** A command on the Server ended with an error; the message holds its own words. */
  CommandFailed = 'command_failed',
}

export const errorBodySchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});

export type ErrorBody = z.infer<typeof errorBodySchema>;
