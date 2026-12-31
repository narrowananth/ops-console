import { z } from 'zod';

export enum McpScope {
  User = 'user',
  Project = 'project',
  Local = 'local',
}

export enum McpTransport {
  Stdio = 'stdio',
  Http = 'http',
  Sse = 'sse',
}

/** `off` only means disabled. A server's status is the worst across accounts: `fail`, then `auth`, then `ok`. */
export enum HealthStatus {
  Ok = 'ok',
  Auth = 'auth',
  Fail = 'fail',
  Off = 'off',
  /** An MCP Server no Probe has read yet; `connection.checked` follows. */
  Checking = 'checking',
}

export enum CheckTarget {
  McpServer = 'mcp_server',
  Connector = 'connector',
  Connection = 'connection',
  Server = 'server',
}

export enum McpAuth {
  None = 'none',
  Oauth = 'oauth',
  Headers = 'headers',
}

/** Who holds an http or sse server's OAuth sign-in. */
export enum SignInHolder {
  /** The Daemon sign-in: one sign-in every Claude account and CLIProxy use, through the Hosted bridge. */
  Console = 'console',
  /** Claude Code's own, kept in each Claude account. */
  PerAccount = 'per_account',
}

/** What the last Signed-in check found. */
export enum SignedInResult {
  /** A read-only call that needs the sign-in worked. */
  SignedIn = 'signed_in',
  /** The server refused the sign-in; `detail` holds its reason. */
  NeedsSignIn = 'needs_sign_in',
  /** It answered, and there is no safe call that checks the sign-in. */
  NotChecked = 'not_checked',
  /** The server answers with no token at all: it needs no sign-in. */
  NoSignIn = 'no_sign_in',
}

export const signedInCheckSchema = z.object({
  result: z.enum(SignedInResult),
  detail: z.string().nullable(),
  /** The Claude account it was checked for, by label; `null` for a sign-in every account uses. */
  account: z.string().nullable(),
  checked_at: z.string(),
});

export type SignedInCheck = z.infer<typeof signedInCheckSchema>;

const mcpSignInSchema = z.object({
  holder: z.enum(SignInHolder),
  /** Per account: the signed-in Claude accounts whose sign-in to it worked at the last check, by label. */
  accounts_signed_in: z.array(z.string()),
  /** Per account: the signed-in Claude accounts with no sign-in to it, or none read yet. */
  accounts_missing: z.array(z.string()),
  /** The console may sign in to it itself, for every account: the pane offers "Use for every account". */
  can_share: z.boolean(),
  /** Why the console cannot, when the server turned it away. */
  refused: z.string().nullable(),
});

export type McpSignIn = z.infer<typeof mcpSignInSchema>;

export const mcpServerSchema = z.object({
  name: z.string(),
  scope: z.enum(McpScope),
  /** Project scope: the Repo whose `.mcp.json` holds it. */
  repo_id: z.string().nullable(),
  transport: z.enum(McpTransport),
  /** Command or URL, without the launcher prefix. */
  target: z.string(),
  config_file: z.string(),
  auth: z.enum(McpAuth),
  status: z.enum(HealthStatus),
  status_detail: z.string().nullable(),
  /** Empty unless `ok`. */
  tools: z.array(z.string()),
  tool_count: z.number().int(),
  env_keys: z.array(z.string()),
  has_headers: z.boolean(),
  enabled: z.boolean(),
  /**
   * A stdio server the launcher starts: it may wait for a Session's first call to it, answering the tool list from the
   * one it gave last time. `false` for the rest, which start with every Session.
   */
  on_demand: z.boolean().default(false),
  /** Starts with every Session, not at its first call. Always `true` when `on_demand` is `false`. */
  start_with_session: z.boolean().default(true),
  registered: z.boolean(),
  /** Connector id. */
  used_by: z.string().nullable(),
  /** An http or sse server signed in with OAuth; `null` for the rest, and from a daemon that predates it. */
  sign_in: mcpSignInSchema.nullable().default(null),
  /** The last Signed-in check; `null` when none ran or none applies. */
  check: signedInCheckSchema.nullable().default(null),
});

export type McpServer = z.infer<typeof mcpServerSchema>;

export const mcpServerListSchema = z.object({
  data: z.array(mcpServerSchema),
  meta: z.object({ next_cursor: z.null(), connection_server_count: z.number().int() }),
});

const nameSchema = z.string().regex(/^[A-Za-z0-9_.-]+$/, 'letters, digits, dot, dash and underscore only');
/** Claude Code names a tool `mcp__<server>__<tool>`, so a new server or Connection name holds no `__`. */
export const NO_DOUBLE_UNDERSCORE = 'no two underscores in a row';
const valuesSchema = z.record(z.string().min(1), z.string());

export const createMcpServerSchema = z
  .object({
    name: nameSchema,
    transport: z.enum(McpTransport),
    /** Command line for stdio, URL for http and sse. */
    target: z.string().min(1),
    scope: z.enum(McpScope),
    repo_id: z.string().optional(),
    /** stdio only; values go to the Keychain. */
    env: valuesSchema.optional(),
    /** http and sse only. */
    headers: valuesSchema.optional(),
  })
  // Kept off `nameSchema`, which also reads the names of servers saved earlier.
  .refine((server) => !server.name.includes('__'), { path: ['name'], message: NO_DOUBLE_UNDERSCORE });

export type CreateMcpServer = z.infer<typeof createMcpServerSchema>;

export const updateMcpServerSchema = z.object({
  enabled: z.boolean().optional(),
  /** Only for a server with `on_demand`. */
  start_with_session: z.boolean().optional(),
  transport: z.enum(McpTransport).optional(),
  target: z.string().min(1).optional(),
  scope: z.enum(McpScope).optional(),
  env: valuesSchema.optional(),
  headers: valuesSchema.optional(),
});

export type UpdateMcpServer = z.infer<typeof updateMcpServerSchema>;
