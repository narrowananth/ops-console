import { z } from 'zod';
import { AccessLevel, type ConnectionType, catalogEntry, connectionTypeSchema } from './connection-catalog';
import { connectionTestResultSchema } from './connections';
import { HealthStatus } from './mcp';

/** The Server sign-in: how the console signs in to a Server. */
export enum ServerAuth {
  /** What `ssh` does by itself: the SSH config, the SSH agent, the default keys. */
  Agent = 'agent',
  /** A private key file on this machine, by path. */
  KeyFile = 'key_file',
  /** A pasted private key, kept in the Keychain. */
  Key = 'key',
  Password = 'password',
}

export enum ContainerEngine {
  Docker = 'docker',
  Podman = 'podman',
  /** Neither program is on the Server. */
  None = 'none',
  /** The Server's user may not use the engine. */
  Denied = 'denied',
  /** The program is there and its daemon does not answer. */
  Stopped = 'stopped',
}

/** What a container, a `systemd` service or a PM2 app can be told. */
export enum ContainerAction {
  Start = 'start',
  Stop = 'stop',
  Restart = 'restart',
}

export enum ServerPlatform {
  Linux = 'linux',
  Mac = 'mac',
  Windows = 'windows',
  /** Another system with a POSIX shell, such as FreeBSD. */
  Other = 'other',
}

const amountSchema = z.object({ total: z.number(), used: z.number() });

export const serverContainerSchema = z.object({
  id: z.string(),
  name: z.string(),
  image: z.string(),
  /** The engine's own word: `running`, `exited`, `paused`, `restarting`. */
  state: z.string(),
  /** The engine's line, such as `Up 3 hours (healthy)`. */
  status: z.string(),
  ports: z.string(),
  cpu_percent: z.number().nullable(),
  /** Bytes. */
  memory: z.number().nullable(),
  /** The Connection type its image runs, when that type can go through a Server. */
  database: connectionTypeSchema.nullable(),
  /** The Compose project it belongs to. */
  project: z.string().nullable(),
});

export type ServerContainer = z.infer<typeof serverContainerSchema>;

/** One program of the Server, all its processes together. */
const programSchema = z.object({
  name: z.string(),
  processes: z.number(),
  /** Its share of the whole machine. */
  cpu_percent: z.number(),
  memory: z.number(),
});

export type ServerProgram = z.infer<typeof programSchema>;

export enum MachineKind {
  Desktop = 'desktop',
  Laptop = 'laptop',
  /** A machine built to be a server, in a rack or as a blade. */
  Server = 'server',
  /** A single-board computer, such as a Raspberry Pi. */
  Board = 'board',
  Virtual = 'virtual',
  /** The Server is itself a container. */
  Container = 'container',
}

export enum DriveKind {
  Nvme = 'nvme',
  Ssd = 'ssd',
  Hdd = 'hdd',
  /** A memory card. */
  Card = 'card',
  Virtual = 'virtual',
}

/** `high` is where its maker calls it high. */
const heatSchema = z.object({ celsius: z.number(), high: z.number().nullable() });

export type Heat = z.infer<typeof heatSchema>;

/** What the machine is made of. A value it does not say is null, a part it does not list is left out. */
const specificationSchema = z.object({
  host: z.string().nullable(),
  /** With its system's name: `Linux 6.8.0-45-generic`. */
  kernel: z.string().nullable(),
  architecture: z.string().nullable(),
  /** Its maker and model, or its board's. */
  model: z.string().nullable(),
  kind: z.enum(MachineKind).nullable(),
  firmware: z.string().nullable(),
  processor: z
    .object({
      model: z.string().nullable(),
      sockets: z.number().nullable(),
      /** Over all sockets. The overview's `cpus` counts threads. */
      cores: z.number().nullable(),
      max_mhz: z.number().nullable(),
    })
    .nullable(),
  /** Of the processor. */
  heat: heatSchema.nullable(),
  memory_slots: z.number().nullable(),
  memory_modules: z.array(
    z.object({
      size: z.number(),
      type: z.string().nullable(),
      /** Megatransfers a second, as in DDR4-2400. */
      speed: z.number().nullable(),
    }),
  ),
  graphics: z.array(z.string()),
  drives: z.array(
    z.object({
      name: z.string(),
      model: z.string().nullable(),
      size: z.number(),
      kind: z.enum(DriveKind),
      heat: heatSchema.nullable(),
    }),
  ),
  /** The network cards that are hardware, or a virtual machine's. */
  cards: z.array(
    z.object({
      name: z.string(),
      model: z.string().nullable(),
      wireless: z.boolean(),
      up: z.boolean(),
      speed_mbps: z.number().nullable(),
      address: z.string().nullable(),
    }),
  ),
});

export type ServerSpecification = z.infer<typeof specificationSchema>;

/** What one check read. A value the machine does not say is null. Sizes are bytes. */
export const serverOverviewSchema = z.object({
  /** Null on a machine with neither a POSIX shell nor PowerShell, and until the first check by this version. */
  platform: z.enum(ServerPlatform).nullable().default(null),
  system: z.string().nullable(),
  uptime_s: z.number().nullable(),
  /** Threads, as the system counts its processors. */
  cpus: z.number().nullable(),
  cpu_percent: z.number().nullable(),
  /** Over 1, 5 and 15 minutes. */
  load: z.array(z.number()).nullable(),
  memory: amountSchema.nullable(),
  /** Null on a machine with no swap. */
  swap: amountSchema.nullable(),
  /** Bytes a second through its network cards. */
  network: z.object({ received: z.number(), sent: z.number() }).nullable(),
  /** The programs that use the most CPU and the ones that use the most memory. */
  programs: z.array(programSchema),
  disks: z.array(amountSchema.extend({ mount: z.string() })),
  /** Package and system updates waiting. */
  updates: z.number().nullable(),
  /** When `updates` was counted: at most once an hour. */
  updates_at: z.string().nullable(),
  restart_needed: z.boolean().nullable(),
  /** The `systemd` services that failed. */
  failed_services: z.array(z.string()),
  engine: z.enum(ContainerEngine),
  containers: z.array(serverContainerSchema),
  specification: specificationSchema.nullable(),
});

export type ServerOverview = z.infer<typeof serverOverviewSchema>;

export const serverSchema = z.object({
  id: z.string(),
  name: z.string(),
  address: z.string(),
  port: z.number().nullable(),
  user: z.string().nullable(),
  auth: z.enum(ServerAuth),
  key_path: z.string().nullable(),
  access: z.enum(AccessLevel),
  status: z.enum(HealthStatus),
  status_detail: z.string().nullable(),
  latency_ms: z.number().nullable(),
  last_checked_at: z.string().nullable(),
  secret_stored: z.boolean(),
  passphrase_stored: z.boolean(),
  admin_password_stored: z.boolean(),
  /** When a restart was asked for, until the machine is back. */
  restarting_since: z.string().nullable(),
  /** The one the operator trusts. */
  fingerprint: z.string().nullable(),
  /** One the machine showed that waits for Trust. */
  seen_fingerprint: z.string().nullable(),
  /** The last one read; kept while the Server is offline. */
  overview: serverOverviewSchema.nullable(),
  overview_at: z.string().nullable(),
  created_at: z.string(),
});

export type Server = z.infer<typeof serverSchema>;

export const serverListSchema = z.object({ data: z.array(serverSchema) });

/** How far back a Server's trends go. */
export enum ServerRange {
  Hour = '1h',
  Day = '24h',
  Week = '7d',
  Month = '30d',
}

export const serverHistoryQuerySchema = z.object({ range: z.enum(ServerRange).default(ServerRange.Day) });

/** The checks of one stretch of the range, averaged. */
export const serverSampleSchema = z.object({
  at: z.string(),
  cpu_percent: z.number().nullable(),
  memory_percent: z.number().nullable(),
  /** Of the fullest disk. */
  disk_percent: z.number().nullable(),
  load: z.number().nullable(),
  received: z.number().nullable(),
  sent: z.number().nullable(),
});

export type ServerSample = z.infer<typeof serverSampleSchema>;

export const serverHistorySchema = z.object({ data: z.array(serverSampleSchema) });

export enum KubernetesKind {
  Deployment = 'deployment',
  StatefulSet = 'statefulset',
  DaemonSet = 'daemonset',
}

/** What runs on a Server beside its containers. A part the Server does not have is null. */
export const serverWorkloadsSchema = z.object({
  kubernetes: z
    .object({
      /** `kubectl`'s own words when no cluster answered it. */
      problem: z.string().nullable(),
      nodes: z.array(z.object({ name: z.string(), ready: z.boolean(), version: z.string() })),
      workloads: z.array(
        z.object({
          kind: z.enum(KubernetesKind),
          namespace: z.string(),
          name: z.string(),
          ready: z.number(),
          wanted: z.number(),
          images: z.array(z.string()),
        }),
      ),
      pods: z.array(
        z.object({
          namespace: z.string(),
          name: z.string(),
          /** Its phase, or why it waits, such as `CrashLoopBackOff`. */
          status: z.string(),
          ready: z.number(),
          containers: z.number(),
          restarts: z.number(),
          node: z.string().nullable(),
        }),
      ),
    })
    .nullable(),
  terraform: z
    .object({
      /** `Terraform v1.9.0`, one line per program. */
      programs: z.array(z.string()),
      folders: z.array(
        z.object({
          path: z.string(),
          /** Null when the state is not in the folder, or may not be read. */
          resources: z.number().nullable(),
          version: z.string().nullable(),
          /** Where the state is kept: `local`, `s3`, `gcs`. */
          backend: z.string(),
          workspaces: z.array(z.string()),
          changed_at: z.string().nullable(),
        }),
      ),
    })
    .nullable(),
  services: z
    .array(
      z.object({
        name: z.string(),
        description: z.string(),
        /** The `systemd` active state: `active`, `failed`, `inactive`. */
        active: z.string(),
        /** The finer one: `running`, `exited`, `dead`. */
        state: z.string(),
        /** Bytes, while it runs and `systemd` counts them. */
        memory: z.number().nullable(),
        /** Its unit was put on the machine by hand, not by a package. */
        own: z.boolean(),
      }),
    )
    .nullable(),
  pm2: z
    .array(
      z.object({
        id: z.number(),
        name: z.string(),
        status: z.string(),
        cpu_percent: z.number().nullable(),
        memory: z.number().nullable(),
        restarts: z.number(),
      }),
    )
    .nullable(),
  ports: z.array(
    z.object({
      port: z.number(),
      /** Reached from this machine only, not from the network. */
      local: z.boolean(),
      /** The program that listens, when the Server's user may see it. */
      program: z.string().nullable(),
    }),
  ),
  /** Programs of note that are installed, such as `nginx` and `ansible`. */
  tools: z.array(z.string()),
});

export type ServerWorkloads = z.infer<typeof serverWorkloadsSchema>;

const serviceNameSchema = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9:_.@\\-]*$/, 'the name of a service');
const kubernetesNameSchema = z.string().regex(/^[a-z0-9][a-z0-9.-]*$/, 'a Kubernetes name');

/** `POST /servers/:id/workloads/actions`. */
export const workloadActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('service'), name: serviceNameSchema, action: z.enum(ContainerAction) }),
  z.object({ kind: z.literal('pm2'), id: z.number().int().min(0), action: z.enum(ContainerAction) }),
  /** A rolling restart, which is all one of these can be told. */
  z.object({ kind: z.enum(KubernetesKind), namespace: kubernetesNameSchema, name: kubernetesNameSchema }),
]);

export type WorkloadAction = z.infer<typeof workloadActionSchema>;

const nameSchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[A-Za-z0-9][A-Za-z0-9 _.-]*$/, 'letters, digits, space, dot, dash and underscore only');

/** `ssh` reads an address that starts with a dash as an option, and spaces or an `@` as something else again. */
const addressSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9[_][A-Za-z0-9_.:%[\]-]*$/, 'a host name, an IP address or a Host from ~/.ssh/config');

const userSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_][A-Za-z0-9_.@\\-]*$/, 'a user name');

const fields = {
  name: nameSchema,
  address: addressSchema,
  port: z.number().int().min(1).max(65_535).nullable(),
  user: userSchema.nullable(),
  auth: z.enum(ServerAuth),
  /** Absolute or from `~/`; only for `key_file`. */
  key_path: z
    .string()
    .trim()
    .regex(/^(~\/|\/|[A-Za-z]:[\\/])[^"\r\n]+$/, 'an absolute path or one from ~/')
    .nullable(),
  /** The password, or the pasted private key. */
  secret: z.string().min(1).max(32_768),
  passphrase: z.string().min(1).max(1024),
  /** What `sudo` asks the Server's user for; one line, as `sudo` reads it. */
  admin_password: z
    .string()
    .min(1)
    .max(1024)
    .regex(/^[^\r\n]+$/, 'one line'),
  access: z.enum(AccessLevel),
};

export const createServerSchema = z.object({
  name: fields.name,
  address: fields.address,
  port: fields.port.optional(),
  user: fields.user.optional(),
  auth: fields.auth.default(ServerAuth.Agent),
  key_path: fields.key_path.optional(),
  secret: fields.secret.optional(),
  passphrase: fields.passphrase.optional(),
  admin_password: fields.admin_password.optional(),
  access: fields.access.default(AccessLevel.Write),
});

export type CreateServer = z.input<typeof createServerSchema>;

/** A null `admin_password` forgets the saved one. */
export const updateServerSchema = z.object({ ...fields, admin_password: fields.admin_password.nullable() }).partial();

export type UpdateServer = z.infer<typeof updateServerSchema>;

export const trustServerSchema = z.object({ fingerprint: z.string().min(1) });

/** How the Server's user does what takes an administrator. */
export enum AdminKind {
  /** The user is `root`, or an administrator of a Windows machine. */
  Root = 'root',
  /** `sudo` asks for no password. */
  Sudo = 'sudo',
  /** `sudo` takes the password the console has. */
  Password = 'password',
  /** Not at all; `detail` says why. */
  None = 'none',
}

/** `GET /servers/:id/admin`. */
export const serverAdminSchema = z.object({ kind: z.enum(AdminKind), detail: z.string().nullable() });

export type ServerAdmin = z.infer<typeof serverAdminSchema>;

export enum UpdateKind {
  Kernel = 'kernel',
  /** An update of macOS or Windows itself. */
  System = 'system',
  Package = 'package',
}

const serverUpdateSchema = z.object({
  name: z.string(),
  /** Null for one that is not installed yet, and where the package manager does not say. */
  current: z.string().nullable(),
  version: z.string().nullable(),
  kind: z.enum(UpdateKind),
});

export type ServerUpdate = z.infer<typeof serverUpdateSchema>;

export enum UpdateAction {
  /** Has the package manager read its sources again. */
  Refresh = 'refresh',
  Install = 'install',
}

export enum UpdateRunState {
  Running = 'running',
  Done = 'done',
  Failed = 'failed',
  /** It ended with no exit code, as when the machine went down during it. */
  Interrupted = 'interrupted',
}

/** The last refresh or install the console started on a Server. */
export const serverUpdateRunSchema = z.object({
  action: z.enum(UpdateAction),
  state: z.enum(UpdateRunState),
  exit_code: z.number().nullable(),
  started_at: z.string(),
  ended_at: z.string().nullable(),
  /** The end of what the package manager printed. */
  log: z.string(),
});

export type ServerUpdateRun = z.infer<typeof serverUpdateRunSchema>;

/** `GET /servers/:id/updates`. */
export const serverUpdatesSchema = z.object({
  /** Such as `apt` or `Windows Update`; null when the machine has none the console knows. */
  manager: z.string().nullable(),
  /** Null when the package manager could not list them. */
  packages: z.array(serverUpdateSchema).nullable(),
  restart_needed: z.boolean().nullable(),
  run: serverUpdateRunSchema.nullable(),
});

export type ServerUpdates = z.infer<typeof serverUpdatesSchema>;

/** `POST /servers/:id/updates`. */
export const startServerUpdateSchema = z.object({ action: z.enum(UpdateAction) });

export const containerActionSchema = z.object({ action: z.enum(ContainerAction) });

/** A database found in one of a Server's containers. */
export const serverDatabaseSchema = z.object({
  container: z.string(),
  type: connectionTypeSchema,
  image: z.string(),
  running: z.boolean(),
  /** The port the database listens on in its container. */
  port: z.number(),
  user: z.string().nullable(),
  database: z.string().nullable(),
  /** The container's settings hold its password. The value stays in the daemon. */
  password_found: z.boolean(),
  /** The Connection that already reaches it, by name. */
  connection: z.string().nullable(),
});

export type ServerDatabase = z.infer<typeof serverDatabaseSchema>;

export const serverDatabaseListSchema = z.object({ data: z.array(serverDatabaseSchema) });

/** `POST /servers/:id/connections`. With a container, what is left out comes from the container's own settings. */
export const connectServerDatabaseSchema = z.object({
  type: connectionTypeSchema,
  name: z.string().min(1),
  container: z.string().min(1).optional(),
  config: z.record(z.string(), z.unknown()).default({}),
  secret: z.string().min(1).optional(),
  access: z.enum(AccessLevel).optional(),
});

export type ConnectServerDatabase = z.input<typeof connectServerDatabaseSchema>;

export enum ServerTerminalKind {
  Shell = 'shell',
  Logs = 'logs',
}

/** `sh` runs the name between quotes, so what ends them or is replaced inside them is refused. */
const folderSchema = z.string().regex(/^\/[^"'$`\\!\r\n]*$/, 'a folder of the Server');

const targets = {
  container: z.object({ kind: z.literal('container'), name: z.string().min(1) }),
  service: z.object({ kind: z.literal('service'), name: serviceNameSchema }),
  pod: z.object({ kind: z.literal('pod'), namespace: kubernetesNameSchema, name: kubernetesNameSchema }),
  folder: z.object({ kind: z.literal('folder'), path: folderSchema }),
};

/** What on a Server a terminal is in or follows. */
export const terminalTargetSchema = z.discriminatedUnion('kind', [
  targets.container,
  targets.service,
  targets.pod,
  targets.folder,
]);

export type TerminalTarget = z.infer<typeof terminalTargetSchema>;

export const serverTerminalSchema = z.object({
  id: z.string(),
  server_id: z.string(),
  kind: z.enum(ServerTerminalKind),
  /** Null for a shell on the Server itself. */
  target: terminalTargetSchema.nullable(),
  running: z.boolean(),
  exit_code: z.number().nullable(),
  created_at: z.string(),
});

export type ServerTerminal = z.infer<typeof serverTerminalSchema>;

export const serverTerminalListSchema = z.object({ data: z.array(serverTerminalSchema) });

export const createServerTerminalSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal(ServerTerminalKind.Shell),
    target: z.discriminatedUnion('kind', [targets.container, targets.pod, targets.folder]).optional(),
  }),
  z.object({
    kind: z.literal(ServerTerminalKind.Logs),
    target: z.discriminatedUnion('kind', [targets.container, targets.service, targets.pod]),
  }),
]);

export type CreateServerTerminal = z.infer<typeof createServerTerminalSchema>;

/** `server.checked`: how a check ended. */
export const serverCheckedSchema = connectionTestResultSchema.extend({ id: z.string() });

/** The config key that holds a type's port; null for a type whose address is not a host and port. */
export function portField(type: ConnectionType): 'port' | 'http_port' | null {
  const keys = catalogEntry(type).fields.map((field) => field.key);
  if (!keys.includes('host')) return null;
  return keys.includes('port') ? 'port' : keys.includes('http_port') ? 'http_port' : null;
}

/** Whether a Connection of the type can go through a Server. */
export const throughServer = (type: ConnectionType): boolean =>
  catalogEntry(type).server !== null && portField(type) !== null;
