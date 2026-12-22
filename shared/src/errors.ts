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
  PairingCodeInvalid = 'pairing_code_invalid',
  /** A Paired device lacks the route's Scope; the message names it. */
  ScopeMissing = 'scope_missing',
  /** A Paired device called a route only a Loopback client may call. */
  LoopbackOnly = 'loopback_only',
  RemoteAccessOff = 'remote_access_off',
  /** A Paired device waits for approval on the console's machine and may do nothing else yet. */
  ApprovalPending = 'approval_pending',
  PortInUse = 'port_in_use',
  TailscaleUnavailable = 'tailscale_unavailable',
  /** A Masked field sent from a Paired device over plain HTTP. */
  SecretNeedsHttps = 'secret_needs_https',
  /** A request to the daemon's own port whose `Host` does not name this machine, as after DNS rebinding. */
  HostNotAllowed = 'host_not_allowed',
  /** A browser request another site started. */
  CrossSite = 'cross_site',
  /** A request on the `lan` Remote port from an address outside the private networks. */
  NotPrivateNetwork = 'not_private_network',
  /** A Paired device whose Device key is on file sent no proof, or one that does not check out. */
  ProofInvalid = 'proof_invalid',
  /** An account's Program is not an absolute path to a file that runs, or its agent takes none. */
  InvalidProgram = 'invalid_program',
  /** An account's Environment names a variable the console sets itself. */
  ReservedVariable = 'reserved_variable',
  /** A Custom model id that is already one of the agent's models. */
  ModelExists = 'model_exists',
  /** A signal to the daemon itself, or to a process the daemon did not start. */
  NotConsoleProcess = 'not_console_process',
  /** A Repo's `worktreeLayout` command waits for the operator to approve its exact text. */
  LayoutApprovalRequired = 'layout_approval_required',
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
  /** A Repo hook, or the package install it needs, refused a Git action; the message holds its last lines. */
  HookFailed = 'hook_failed',
  /** The Session's Access mode allows more than the Managed policy's Access ceiling. */
  AccessModeAboveCeiling = 'access_mode_above_ceiling',
  /** The Session's agent has no signed-in, enabled account to run on; the message names the agent. */
  NoAccount = 'no_account',
  /** A Linked environment did not answer through its link; the message says what the console last saw. */
  EnvironmentUnreachable = 'environment_unreachable',
  /** A forwarded call asked for more than the calling Session's Access mode allows there. */
  AccessAboveLimit = 'access_above_limit',
  /** A Guest link that is wrong, expired or revoked. */
  GuestLinkInvalid = 'guest_link_invalid',
  /** A guest's attachment that is not a PNG, JPEG, GIF or WebP image, or too large. */
  AttachmentRefused = 'attachment_refused',
}

export const errorBodySchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});

export type ErrorBody = z.infer<typeof errorBodySchema>;
