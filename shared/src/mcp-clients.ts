import { z } from 'zod';

/** Outside MCP clients (docs/specs/mcp-policy.md): the endpoint they call, outside `/api`. */
export const MCP_PATH = '/mcp';

/** `/mcp?tools=deferred` lists only `tool_search`; a client finds the other tools through it. */
export const MCP_DEFERRED_QUERY = 'tools=deferred';

/** How long an approval request waits for the operator's Allow or Deny. */
export const MCP_APPROVAL_WAIT_MS = 10 * 60_000;
/** An access token's life; its refresh token makes the next pair. */
export const MCP_ACCESS_TOKEN_MS = 60 * 60_000;
/** A refresh token unused this long is refused, and the client signs in again. */
export const MCP_REFRESH_IDLE_MS = 30 * 24 * 60 * 60_000;

/** The MCP URL on the daemon's own port, as Settings and `ops-console mcp url` show it. */
export const mcpUrl = (port: number): string => `http://127.0.0.1:${port}${MCP_PATH}`;

export enum McpClientKind {
  /** Signed in through the console's OAuth server and the operator's Allow. */
  OAuth = 'oauth',
  /** A Client token made in Settings. */
  Token = 'token',
}

export const mcpClientSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(McpClientKind),
  /** Where an OAuth client sends the browser back; null for a Client token. */
  redirect_host: z.string().nullable(),
  created_at: z.string(),
  last_used_at: z.string().nullable(),
});
export type McpClient = z.infer<typeof mcpClientSchema>;

/** `GET /mcp-clients`. */
export const mcpClientListSchema = z.object({
  data: z.array(mcpClientSchema),
  meta: z.object({
    url: z.string(),
    /** False when the Managed policy turned outside MCP clients off; `message` says so. */
    allowed: z.boolean(),
    message: z.string().nullable(),
  }),
});
export type McpClientList = z.infer<typeof mcpClientListSchema>;

export const createClientTokenSchema = z.strictObject({ name: z.string().trim().min(1).max(100) });

/** `POST /mcp-clients/tokens`: the token appears here and nowhere else. */
export const createdClientTokenSchema = z.object({ client: mcpClientSchema, token: z.string() });
export type CreatedClientToken = z.infer<typeof createdClientTokenSchema>;

/** `GET /mcp-clients/requests/:id`: what the approval page shows. */
export const mcpApprovalRequestSchema = z.object({
  id: z.string(),
  client_name: z.string(),
  redirect_uri: z.string(),
  expires_at: z.string(),
});
export type McpApprovalRequest = z.infer<typeof mcpApprovalRequestSchema>;

/** Allow or Deny: where the approval page sends the browser. */
export const mcpApprovalAnswerSchema = z.object({ redirect_url: z.string() });
export type McpApprovalAnswer = z.infer<typeof mcpApprovalAnswerSchema>;

export enum MilestoneKind {
  /** A Session's run ended. */
  Ended = 'ended',
  /** A Session waits for the operator: an Approval, an Agent question or a Masked field. */
  NeedsInput = 'needs_input',
}

export const milestoneSchema = z.object({
  cursor: z.string(),
  kind: z.enum(MilestoneKind),
  session_id: z.string(),
  at: z.string(),
  /** How a run ended (`done`, `failed`, `stopped`, `rate_limited`, …) or what it waits for (`approval`, `question`, `secret`). */
  detail: z.string(),
});
export type Milestone = z.infer<typeof milestoneSchema>;

export const MILESTONE_PAGE_MAX = 200;

export const milestoneQuerySchema = z.object({
  after: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(MILESTONE_PAGE_MAX).default(50),
});

/** `GET /milestones`. `reset` says the cursor was from an earlier start or older than the oldest kept. */
export const milestonePageSchema = z.object({
  data: z.array(milestoneSchema),
  meta: z.object({ next_cursor: z.string().nullable(), reset: z.boolean() }),
});
export type MilestonePage = z.infer<typeof milestonePageSchema>;
