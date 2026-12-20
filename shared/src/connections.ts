import { z } from 'zod';
import { AccessLevel, CONNECTION_CATALOG, type ConnectionType, connectionTypeSchema } from './connection-catalog';
import { HealthStatus } from './mcp';

export * from './connection-catalog';

/** Each type's config schema, by type id. */
export const connectionConfigSchemas = Object.fromEntries(
  CONNECTION_CATALOG.map((entry) => [entry.id, entry.config]),
) as Record<ConnectionType, z.ZodType<Record<string, unknown>>>;

/** Whether a Connection type's server package is on this Mac; `none` for a type with no server. */
export enum ServerInstall {
  Installed = 'installed',
  Missing = 'missing',
  Installing = 'installing',
  Failed = 'failed',
  None = 'none',
}

/** `GET /connection-types` and `connection_type.install`: a type's Server install state. */
export const connectionTypeStateSchema = z.object({
  id: connectionTypeSchema,
  server: z.object({ runner: z.enum(['npx', 'uvx']), package: z.string() }).nullable(),
  install: z.enum(ServerInstall),
  /** Why the last install failed; null otherwise. */
  detail: z.string().nullable(),
  /** The installer's last lines while it installs and after it failed; empty otherwise. */
  output: z.array(z.string()),
});

export type ConnectionTypeState = z.infer<typeof connectionTypeStateSchema>;

export const connectionTypeListSchema = z.object({ data: z.array(connectionTypeStateSchema) });

export const connectionSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: connectionTypeSchema,
  access: z.enum(AccessLevel),
  config: z.record(z.string(), z.unknown()),
  status: z.enum(HealthStatus),
  status_detail: z.string().nullable(),
  latency_ms: z.number().nullable(),
  last_checked_at: z.string().nullable(),
  created_at: z.string(),
  secret_stored: z.boolean(),
});

export type Connection = z.infer<typeof connectionSchema>;

export const connectionListSchema = z.object({
  data: z.array(connectionSchema),
  meta: z.object({ next_cursor: z.null() }),
});

const nameSchema = z.string().regex(/^[A-Za-z0-9_.-]+$/, 'letters, digits, dot, dash and underscore only');

export const createConnectionSchema = z.object({
  name: nameSchema,
  type: connectionTypeSchema,
  access: z.enum(AccessLevel).optional(),
  config: z.record(z.string(), z.unknown()),
  secret: z.string().min(1).optional(),
});

export type CreateConnection = z.infer<typeof createConnectionSchema>;

export const updateConnectionSchema = z.object({
  name: nameSchema.optional(),
  access: z.enum(AccessLevel).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  secret: z.string().min(1).optional(),
});

export type UpdateConnection = z.infer<typeof updateConnectionSchema>;

export const testConnectionSchema = z.object({
  type: connectionTypeSchema,
  config: z.record(z.string(), z.unknown()),
  secret: z.string().min(1).optional(),
});

export const connectionTestResultSchema = z.object({
  status: z.enum(HealthStatus),
  latency_ms: z.number().nullable(),
  detail: z.string().nullable(),
});

export type ConnectionTestResult = z.infer<typeof connectionTestResultSchema>;

export const connectionCheckSchema = z.object({
  status: z.enum(HealthStatus),
  status_detail: z.string().nullable(),
  latency_ms: z.number().nullable(),
  last_checked_at: z.string(),
});

/** A masked field the agent of an Anonymous Session asked for: the label says what the secret is, never its value. */
export const secretRequestSchema = z.object({ request_id: z.string(), label: z.string() });

export type SecretRequest = z.infer<typeof secretRequestSchema>;

/** `POST /sessions/:id/secret-requests/:request_id`: the operator's answer, which only the daemon reads. */
export const answerSecretRequestSchema = z.object({ value: z.string().min(1) });

/**
 * Whether the daemon has macOS Full Disk Access, so an Anonymous Session's agent can read every folder on the machine.
 * `granted` is null off macOS. `app_path` is the `Ops Console.app` the daemon runs as, which the operator adds in
 * System Settings; null when it runs any other way, as under `pnpm dev`.
 */
export const diskAccessSchema = z.object({ granted: z.boolean().nullable(), app_path: z.string().nullable() });

export type DiskAccess = z.infer<typeof diskAccessSchema>;

/**
 * Whether the daemon starts when the operator logs in: launchd's agent for the installed app, which macOS lists under
 * App Background Activity. `on` is null off macOS; a dev build never starts at login.
 */
export const startAtLoginSchema = z.object({ on: z.boolean().nullable(), dev_build: z.boolean() });

export type StartAtLogin = z.infer<typeof startAtLoginSchema>;

/** The Keychain wait: `waiting` once a call has been pending past 10 seconds; `since` is when the oldest began. */
export const keychainWaitSchema = z.object({
  waiting: z.boolean(),
  since: z.string().nullable(),
  pending: z.number().int(),
});

export type KeychainWait = z.infer<typeof keychainWaitSchema>;

/** Whether this start refused the Keychain handover from the previous app, and why. `reason` holds no secret. */
export const keychainHandoverSchema = z.object({ refused: z.boolean(), reason: z.string().nullable() });

export type KeychainHandover = z.infer<typeof keychainHandoverSchema>;

/** What Settings › Accounts says when the handover was refused; the reason follows it. */
export const KEYCHAIN_HANDOVER_MESSAGE = 'Handover refused: previous app failed its check';

/** What the Keychain wait banner says. */
export const KEYCHAIN_WAIT_MESSAGE = "Keychain is waiting for the Mac's password prompt";
