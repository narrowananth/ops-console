import { z } from 'zod';
import { HealthStatus } from './mcp';

export enum ConnectionType {
  Postgres = 'postgres',
  Mongodb = 'mongodb',
  Redis = 'redis',
  Clickhouse = 'clickhouse',
  Firebase = 'firebase',
  Kafka = 'kafka',
}

export enum AccessLevel {
  None = 'none',
  Read = 'read',
  Write = 'write',
}

const port = z.number().int().min(1).max(65535);

/** The Firebase products a Firebase Connection reaches. */
export enum FirebaseService {
  RealtimeDatabase = 'realtime_database',
  Firestore = 'firestore',
  Auth = 'auth',
  Storage = 'storage',
}

/** Names the agent or the operator may write for each product. */
const FIREBASE_NAMES: Record<string, FirebaseService> = {
  realtime_database: FirebaseService.RealtimeDatabase,
  realtimedatabase: FirebaseService.RealtimeDatabase,
  rtdb: FirebaseService.RealtimeDatabase,
  database: FirebaseService.RealtimeDatabase,
  firestore: FirebaseService.Firestore,
  auth: FirebaseService.Auth,
  authentication: FirebaseService.Auth,
  storage: FirebaseService.Storage,
};

/** A product's name, read loosely (`realtime-database`, `Realtime Database`), as a `FirebaseService`. */
const firebaseService = z.string().transform((name, ctx) => {
  const service =
    FIREBASE_NAMES[
      name
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, '_')
    ];
  if (service) return service;
  ctx.addIssue({ code: 'custom', message: `one of ${Object.values(FirebaseService).join(', ')}` });
  return z.NEVER;
});

export const connectionConfigSchemas = {
  [ConnectionType.Postgres]: z.strictObject({
    host: z.string().min(1),
    port,
    database: z.string().min(1),
    user: z.string().min(1),
  }),
  [ConnectionType.Mongodb]: z.strictObject({ database: z.string() }),
  [ConnectionType.Redis]: z.strictObject({ host: z.string().min(1), port, db_index: z.number().int().min(0) }),
  [ConnectionType.Clickhouse]: z.strictObject({
    host: z.string().min(1),
    http_port: port,
    database: z.string().min(1),
    user: z.string().min(1),
  }),
  [ConnectionType.Firebase]: z.strictObject({
    project_id: z.string().min(1),
    services: z.array(firebaseService).min(1),
    /** The Realtime Database's own address, when it is not the project's default one. */
    database_url: z.url().optional(),
  }),
  [ConnectionType.Kafka]: z.strictObject({
    bootstrap_servers: z.string().min(1),
    sasl_mechanism: z.string(),
    schema_registry_url: z.string(),
    kafbat_url: z.string(),
  }),
} satisfies Record<ConnectionType, z.ZodType>;

/** Types with an MCP Server picked for them. The others can be saved with Access Level `none` only. */
export const SERVER_TYPES: ConnectionType[] = [
  ConnectionType.Postgres,
  ConnectionType.Mongodb,
  ConnectionType.Redis,
  ConnectionType.Clickhouse,
  ConnectionType.Firebase,
];

/** Types whose server enforces read-only at launch (a flag, a read-only transaction, or only the read tools loaded). */
export const READ_ONLY_TYPES: ConnectionType[] = [
  ConnectionType.Postgres,
  ConnectionType.Mongodb,
  ConnectionType.Clickhouse,
  ConnectionType.Firebase,
];

/** Types whose secret is required. */
export const SECRET_REQUIRED: ConnectionType[] = [
  ConnectionType.Postgres,
  ConnectionType.Mongodb,
  ConnectionType.Firebase,
];

export const connectionSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.enum(ConnectionType),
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
  type: z.enum(ConnectionType),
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
  type: z.enum(ConnectionType),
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
 * Whether the daemon starts when the operator logs in, from its service manager: launchd's agent for the installed app on
 * macOS, which macOS lists under App Background Activity; the systemd user unit on Linux; the scheduled task on Windows.
 * `on` is null where none is set up yet; a dev build never starts at login. `os` is the OS the daemon runs on, which
 * decides what Settings shows for it.
 */
export const startAtLoginSchema = z.object({
  on: z.boolean().nullable(),
  dev_build: z.boolean(),
  os: z.enum(['darwin', 'linux', 'win32']),
});

export type StartAtLogin = z.infer<typeof startAtLoginSchema>;

/** Turns starting at login on or off, on Linux and Windows. */
export const startAtLoginChangeSchema = z.object({ on: z.boolean() });

export type StartAtLoginChange = z.infer<typeof startAtLoginChangeSchema>;

/**
 * Where Administrator access stands. It is on unless the operator turned it off (`off`); until it works it waits for the
 * sudo password (`waiting_for_password`, Linux and macOS) or the UAC approval (`waiting_for_approval`, Windows), and a
 * stored password sudo no longer takes reads `not_working`.
 */
export const adminStateSchema = z.enum(['on', 'off', 'waiting_for_password', 'waiting_for_approval', 'not_working']);

export type AdminState = z.infer<typeof adminStateSchema>;

/**
 * Administrator access: the console's power to run commands as the machine's administrator. `on` is whether it works
 * now. `mechanism` is how: the console's own `sudo` on Linux and macOS, an elevated daemon on Windows. `problem` says
 * why it does not work, such as a stored password sudo no longer accepts; null when nothing is wrong.
 */
export const adminAccessSchema = z.object({
  on: z.boolean(),
  state: adminStateSchema,
  os: z.enum(['darwin', 'linux', 'win32']),
  mechanism: z.enum(['sudo', 'elevated_task']),
  problem: z.string().nullable(),
});

export type AdminAccess = z.infer<typeof adminAccessSchema>;

/**
 * Turns Administrator access on or off, and keeps the choice. On Linux and macOS `password` is the sudo password to
 * store. On Windows the daemon raises UAC itself, unless `record_only` says the CLI already did: then only the choice
 * is kept.
 */
export const adminAccessChangeSchema = z.object({
  on: z.boolean(),
  password: z.string().min(1).max(1024).optional(),
  record_only: z.boolean().optional(),
});

export type AdminAccessChange = z.infer<typeof adminAccessChangeSchema>;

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
export const KEYCHAIN_WAIT_MESSAGE = 'Keychain is waiting for its password prompt';
