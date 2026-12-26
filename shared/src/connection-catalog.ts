import { z } from 'zod';

/**
 * The Connection type catalog: every Connection type the console knows, one entry each. The Setup tools, the REST
 * routes, the local database scan and the daemon's launch all read it. A new engine is one entry here and one Recipe in
 * the daemon (`backend/src/connections/launch.ts`).
 */

export enum AccessLevel {
  None = 'none',
  Read = 'read',
  Write = 'write',
}

/** The group a Connection type sits in, such as Relational or Analytics. */
export enum ConnectionCategory {
  Relational = 'relational',
  Files = 'files',
  Cloud = 'cloud',
  Analytics = 'analytics',
  KeyValueDocument = 'key_value_document',
  Other = 'other',
}

export const CATEGORY_LABELS: Record<ConnectionCategory, string> = {
  [ConnectionCategory.Relational]: 'Relational',
  [ConnectionCategory.Files]: 'Files',
  [ConnectionCategory.Cloud]: 'Cloud',
  [ConnectionCategory.Analytics]: 'Analytics',
  [ConnectionCategory.KeyValueDocument]: 'Key-Value and Document',
  [ConnectionCategory.Other]: 'Other',
};

/** One field of a type's config: `list` is comma separated text that saves as an array. */
export type ConfigField = { key: string; label: string; kind: 'text' | 'number' | 'list'; placeholder?: string };

/** What a type's secret holds, and whether a Connection of the type needs one; `none` when it takes no secret. */
export type SecretKind = {
  holds: 'password' | 'connection_string' | 'key_file' | 'none';
  label: string;
  required: boolean;
  /** Pasted as several lines, as a key file is. */
  multiline?: boolean;
};

/** The package a type's MCP Server starts from: `npx` runs an npm package, `uvx` a Python one. */
export type ServerPackage = { runner: 'npx' | 'uvx'; package: string };

/** A connection URL split into its parts; user, password and path are already decoded. */
export type ParsedUrl = {
  scheme: string;
  user: string;
  password: string;
  hosts: { host: string; port: number | null }[];
  /** The path without its leading slash. */
  path: string;
  /** The query's parameters, decoded; the first of a repeated one. */
  params: Record<string, string>;
  /** The text as it was pasted. */
  raw: string;
};

/** What a URL fills in: the config and, when the URL carries one, the secret. */
export type UrlFill = { config: Record<string, unknown>; secret?: string };

/** What finds a type on this Mac: words in a container's image, its usual container ports (first preferred), its program. */
export type LocalSigns = { image: RegExp; ports: number[]; program: RegExp };

export type CatalogEntry<Id extends string = string> = {
  id: Id;
  category: ConnectionCategory;
  name: string;
  description: string;
  /** The brand mark's slug in the browser's icon set. */
  icon: string;
  /** The config fields, in the order the agent's instructions list them. */
  fields: ConfigField[];
  /** What a saved config must be. */
  config: z.ZodType<Record<string, unknown>>;
  secret: SecretKind;
  /** The server package; null when no MCP Server is picked for the type yet. */
  server: ServerPackage | null;
  /** `read` only when the server enforces read-only at launch; `none` alone when there is no server. */
  access: readonly AccessLevel[];
  /** Why a level is missing from `access`; null when all three are there. */
  accessNote: string | null;
  /** The connection URL schemes it reads, and how. */
  url?: { schemes: string[]; read(url: ParsedUrl): UrlFill };
  local?: LocalSigns;
  /** What the agent is told about the type beyond its fields and secret. */
  agentNote?: string;
};

const port = z.number().int().min(1).max(65535);
const ALL_LEVELS = [AccessLevel.None, AccessLevel.Read, AccessLevel.Write] as const;
const NO_READ_ONLY = [AccessLevel.None, AccessLevel.Write] as const;

/** The first host's name and port, its port defaulting to the type's usual one. */
const firstHost = (url: ParsedUrl, usual: number) => ({
  host: url.hosts[0]?.host ?? '',
  port: url.hosts[0]?.port ?? usual,
});

const withSecret = (config: Record<string, unknown>, secret: string): UrlFill =>
  secret === '' ? { config } : { config, secret };

/** How a network database's driver is told to use TLS; the names follow libpq's `sslmode`. */
export const TLS_MODES = ['disable', 'require', 'verify-full'] as const;
export type TlsMode = (typeof TLS_MODES)[number];
const TLS_FIELD: ConfigField = {
  key: 'tls',
  label: 'TLS (optional)',
  kind: 'text',
  placeholder: TLS_MODES.join(', '),
};

/** The SQL a Spanner database speaks, fixed when it was made. */
export const SPANNER_DIALECTS = ['googlesql', 'postgresql'] as const;

/** The InfluxDB 3 products a database token reaches. */
export const INFLUX_PRODUCTS = ['core', 'enterprise', 'cloud-serverless'] as const;

const LIBSQL_NO_READ =
  "@database-mcp/libsql's read check lets a WITH … INSERT through, which a libSQL server runs, so the agent gets read and write or nothing.";

/** A Trino or Presto coordinator: host, port, user, catalog and schema, and https by `tls`. */
const TRINO_FIELDS: ConfigField[] = [
  { key: 'host', label: 'Host', kind: 'text', placeholder: 'trino.example.com' },
  { key: 'port', label: 'Port', kind: 'number', placeholder: '8080' },
  { key: 'user', label: 'User', kind: 'text', placeholder: 'analyst' },
  { key: 'catalog', label: 'Catalog (optional)', kind: 'text', placeholder: 'hive' },
  { key: 'schema', label: 'Schema (optional)', kind: 'text', placeholder: 'default' },
  TLS_FIELD,
];

const trinoConfig = z.strictObject({
  host: z.string().min(1),
  port,
  user: z.string().min(1),
  catalog: z.string().optional(),
  schema: z.string().optional(),
  tls: z.enum(TLS_MODES).optional(),
});

/** `trino://user@host:8080/catalog/schema`, the form the Trino and Presto clients take. */
function readTrinoUrl(url: ParsedUrl): UrlFill {
  const [catalog, schema] = url.path.split('/');
  return withSecret(
    {
      ...firstHost(url, 8080),
      user: url.user || 'trino',
      ...(catalog ? { catalog } : {}),
      ...(schema ? { schema } : {}),
    },
    url.password,
  );
}

const NO_SECRET: SecretKind = { holds: 'none', label: 'No secret', required: false };
const PASSWORD: SecretKind = { holds: 'password', label: 'Password', required: false };
/** A Google Cloud service-account key; without one the server signs in as `gcloud auth application-default login` did. */
const GOOGLE_KEY: SecretKind = {
  holds: 'key_file',
  label: 'Service account key (optional; JSON or base64)',
  required: false,
  multiline: true,
};
const GOOGLE_SIGN_IN =
  'Without a secret it signs in with Application Default Credentials (gcloud auth application-default login); a secret is a service-account key, as JSON or base64.';

/**
 * The fields of a SQL database reached over the network: host, port, database, user and TLS. `database` and `user` are
 * the engine's usual ones, shown as placeholders.
 */
function networkFields(usual: { port: number; database: string; user: string }): ConfigField[] {
  return [
    { key: 'host', label: 'Host', kind: 'text', placeholder: 'db.example.com' },
    { key: 'port', label: 'Port', kind: 'number', placeholder: String(usual.port) },
    { key: 'database', label: 'Database', kind: 'text', placeholder: usual.database },
    { key: 'user', label: 'User', kind: 'text', placeholder: usual.user },
    TLS_FIELD,
  ];
}

const networkConfig = z.strictObject({
  host: z.string().min(1),
  port,
  database: z.string().min(1),
  user: z.string().min(1),
  tls: z.enum(TLS_MODES).optional(),
});

/** The `tls` a SQL database's URL asks for in its `sslmode`. */
function urlTls(url: ParsedUrl): { tls?: TlsMode } {
  const tls = TLS_MODES.find((mode) => mode === (url.params.sslmode ?? url.params['ssl-mode'])?.toLowerCase());
  return tls ? { tls } : {};
}

/** A network database's URL as its config: the engine's usual port, database and user fill what the URL leaves out. */
function readNetworkUrl(url: ParsedUrl, usual: { port: number; database: string; user: string }): UrlFill {
  return withSecret(
    {
      ...firstHost(url, usual.port),
      database: url.path || usual.database,
      user: url.user || usual.user,
      ...urlTls(url),
    },
    url.password,
  );
}

/** A file path the daemon can open from any folder: absolute, from the home folder (`~/`), or a Windows drive. */
const filePath = z
  .string()
  .regex(/^(\/|~[\\/]|[A-Za-z]:[\\/])/, 'an absolute path, such as /Users/me/app.db or ~/app.db');

/** The part of a `sqlite:` URL after the scheme: `sqlite:///abs.db`, `sqlite:/abs.db` and `sqlite://~/app.db` alike. */
function sqlitePath(raw: string): string {
  const body = raw.replace(/^[a-z0-9]+:/i, '').replace(/[?#].*$/, '');
  const path = body.startsWith('//') ? body.slice(2) : body;
  return decode(/^\/(~|[A-Za-z]:)[\\/]/.test(path) ? path.slice(1) : path);
}

/** The region of an AWS host name, such as `us-east-1` in `wg.123.us-east-1.redshift-serverless.amazonaws.com`. */
const awsRegion = (host: string): string => /\.([a-z]{2}(?:-[a-z]+)+-\d)\.redshift/.exec(host)?.[1] ?? '';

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

/** Infers each entry's id as a literal, so the catalog's ids make the `ConnectionType` union. */
const entry = <const Id extends string>(value: CatalogEntry<Id>): CatalogEntry<Id> => value;

export const CONNECTION_CATALOG = [
  entry({
    id: 'postgres',
    category: ConnectionCategory.Relational,
    name: 'Postgres',
    description: 'Relational SQL database',
    icon: 'postgresql',
    fields: [
      { key: 'host', label: 'Host', kind: 'text', placeholder: 'db.example.com' },
      { key: 'port', label: 'Port', kind: 'number', placeholder: '5432' },
      { key: 'database', label: 'Database', kind: 'text' },
      { key: 'user', label: 'User', kind: 'text' },
      TLS_FIELD,
    ],
    config: networkConfig,
    secret: { holds: 'password', label: 'Password', required: true },
    server: { runner: 'npx', package: '@bytebase/dbhub' },
    access: ALL_LEVELS,
    accessNote: null,
    url: {
      schemes: ['postgres', 'postgresql'],
      read: (url) =>
        withSecret({ ...firstHost(url, 5432), database: url.path, user: url.user, ...urlTls(url) }, url.password),
    },
    local: { image: /postgres|postgis|timescale/, ports: [5432], program: /^postgres/ },
    agentNote: 'It connects without TLS unless tls is set.',
  }),
  entry({
    id: 'mongodb',
    category: ConnectionCategory.KeyValueDocument,
    name: 'MongoDB',
    description: 'Document database',
    icon: 'mongodb',
    fields: [{ key: 'database', label: 'Database (optional)', kind: 'text' }],
    config: z.strictObject({ database: z.string() }),
    secret: { holds: 'connection_string', label: 'Connection string', required: true },
    server: { runner: 'npx', package: 'mongodb-mcp-server' },
    access: ALL_LEVELS,
    accessNote: null,
    // The address and login live in the connection string, which is the secret.
    url: { schemes: ['mongodb', 'mongodb+srv'], read: (url) => ({ config: { database: url.path }, secret: url.raw }) },
    local: { image: /mongo/, ports: [27017], program: /^mongod/ },
    agentNote: 'The secret is the whole connection string.',
  }),
  entry({
    id: 'redis',
    category: ConnectionCategory.KeyValueDocument,
    name: 'Redis',
    description: 'Key-value store and cache',
    icon: 'redis',
    fields: [
      { key: 'host', label: 'Host', kind: 'text' },
      { key: 'port', label: 'Port', kind: 'number', placeholder: '6379' },
      { key: 'db_index', label: 'DB index', kind: 'number', placeholder: '0' },
      TLS_FIELD,
    ],
    config: z.strictObject({
      host: z.string().min(1),
      port,
      db_index: z.number().int().min(0),
      tls: z.enum(TLS_MODES).optional(),
    }),
    secret: { holds: 'password', label: 'Password', required: false },
    server: { runner: 'uvx', package: 'redis-mcp-server' },
    access: NO_READ_ONLY,
    accessNote: 'redis-mcp-server has no read-only mode, so the agent gets read and write or nothing.',
    url: {
      schemes: ['redis', 'rediss'],
      read: (url) =>
        withSecret(
          {
            ...firstHost(url, 6379),
            db_index: Number(url.path) || 0,
            ...(url.scheme === 'rediss' ? { tls: 'verify-full' } : {}),
          },
          url.password,
        ),
    },
    local: { image: /redis|valkey/, ports: [6379], program: /^(redis|valkey)-server/ },
    agentNote: 'It connects without TLS unless tls is set; a rediss:// URL needs tls verify-full.',
  }),
  entry({
    id: 'clickhouse',
    category: ConnectionCategory.Analytics,
    name: 'ClickHouse',
    description: 'Columnar analytics database',
    icon: 'clickhouse',
    fields: [
      { key: 'host', label: 'Host', kind: 'text' },
      { key: 'http_port', label: 'HTTP port', kind: 'number', placeholder: '8123' },
      { key: 'database', label: 'Database', kind: 'text', placeholder: 'default' },
      { key: 'user', label: 'User', kind: 'text', placeholder: 'default' },
      TLS_FIELD,
    ],
    config: z.strictObject({
      host: z.string().min(1),
      http_port: port,
      database: z.string().min(1),
      user: z.string().min(1),
      tls: z.enum(TLS_MODES).optional(),
    }),
    secret: { holds: 'password', label: 'Password', required: false },
    server: { runner: 'uvx', package: 'mcp-clickhouse' },
    access: ALL_LEVELS,
    accessNote: null,
    url: {
      schemes: ['clickhouse'],
      read: (url) => {
        const secure = url.params.secure === 'true';
        const { host, port: httpPort } = firstHost(url, secure ? 8443 : 8123);
        return withSecret(
          {
            host,
            http_port: httpPort,
            database: url.path || 'default',
            user: url.user || 'default',
            ...(secure ? { tls: 'verify-full' } : {}),
          },
          url.password,
        );
      },
    },
    local: { image: /clickhouse/, ports: [8123, 9000], program: /^clickhouse/ },
    agentNote:
      'The port is its http_port. It connects without TLS unless tls is set; over TLS that port is usually 8443.',
  }),
  entry({
    id: 'firebase',
    category: ConnectionCategory.Cloud,
    name: 'Firebase',
    description: 'Project services via a service account',
    icon: 'firebase',
    fields: [
      { key: 'project_id', label: 'Project id', kind: 'text', placeholder: 'my-project-123' },
      {
        key: 'services',
        label: 'Services (comma separated)',
        kind: 'list',
        placeholder: 'realtime_database, firestore, auth, storage',
      },
      {
        key: 'database_url',
        label: 'Realtime Database URL (optional)',
        kind: 'text',
        placeholder: 'https://my-project-default-rtdb.firebaseio.com',
      },
    ],
    config: z.strictObject({
      project_id: z.string().min(1),
      services: z.array(firebaseService).min(1),
      /** The Realtime Database's own address, when it is not the project's default one. */
      database_url: z.url().optional(),
    }),
    secret: { holds: 'key_file', label: 'Service account key (JSON or base64)', required: true, multiline: true },
    server: { runner: 'npx', package: 'firebase-tools' },
    access: ALL_LEVELS,
    accessNote: null,
    agentNote:
      'The config is project_id, services (any of realtime_database, firestore, auth, storage) and, for realtime_database, database_url (the address Firebase shows on the Realtime Database page, such as https://my-project-default-rtdb.firebaseio.com; ask for it). The secret is the service-account key, as JSON or base64, for that same project.',
  }),
  entry({
    id: 'kafka',
    category: ConnectionCategory.Other,
    name: 'Kafka',
    description: 'Event streaming cluster',
    icon: 'apachekafka',
    fields: [
      { key: 'bootstrap_servers', label: 'Bootstrap servers', kind: 'text' },
      { key: 'sasl_mechanism', label: 'SASL mechanism', kind: 'text' },
      { key: 'sasl_user', label: 'SASL user or API key (optional)', kind: 'text' },
      { key: 'schema_registry_url', label: 'Schema registry URL', kind: 'text' },
      { key: 'kafbat_url', label: 'Kafbat URL', kind: 'text' },
    ],
    config: z.strictObject({
      bootstrap_servers: z.string().min(1),
      sasl_mechanism: z.string(),
      /** Who signs in with SASL; the secret is its password or API secret. Older Connections have none. */
      sasl_user: z.string().optional(),
      schema_registry_url: z.string(),
      kafbat_url: z.string(),
    }),
    secret: { holds: 'password', label: 'SASL password or API secret', required: false },
    server: { runner: 'npx', package: '@confluentinc/mcp-confluent' },
    access: ALL_LEVELS,
    accessNote: null,
    url: {
      schemes: ['kafka'],
      read: (url) =>
        withSecret(
          {
            bootstrap_servers: url.hosts.map(({ host, port: at }) => `${host}:${at ?? 9092}`).join(','),
            sasl_mechanism: url.params.sasl_mechanism ?? '',
            ...(url.user ? { sasl_user: url.user } : {}),
            schema_registry_url: '',
            kafbat_url: '',
          },
          url.password,
        ),
    },
    // A Kafka broker is a `java` process, so on its own port that name counts.
    local: { image: /kafka|redpanda/, ports: [9092], program: /kafka|redpanda|^java$/ },
    agentNote:
      'With a SASL user and secret it signs in with SASL over TLS (PLAIN unless sasl_mechanism names another). At read only the tools that read load; reading messages uses a new consumer group each time and commits no offsets.',
  }),
  entry({
    id: 'mysql',
    category: ConnectionCategory.Relational,
    name: 'MySQL',
    description: 'Relational SQL database',
    icon: 'mysql',
    fields: networkFields({ port: 3306, database: 'app', user: 'root' }),
    config: networkConfig,
    secret: PASSWORD,
    server: { runner: 'npx', package: '@bytebase/dbhub' },
    access: ALL_LEVELS,
    accessNote: null,
    url: { schemes: ['mysql'], read: (url) => readNetworkUrl(url, { port: 3306, database: '', user: 'root' }) },
    local: { image: /mysql|percona/, ports: [3306], program: /^mysqld/ },
    agentNote:
      "TLS is require unless set: MySQL 8's usual sign-in needs it. Set disable only for a server without TLS.",
  }),
  entry({
    id: 'mariadb',
    category: ConnectionCategory.Relational,
    name: 'MariaDB',
    description: 'Relational SQL database, MySQL compatible',
    icon: 'mariadb',
    fields: networkFields({ port: 3306, database: 'app', user: 'root' }),
    config: networkConfig,
    secret: PASSWORD,
    server: { runner: 'npx', package: '@bytebase/dbhub' },
    access: ALL_LEVELS,
    accessNote: null,
    url: { schemes: ['mariadb'], read: (url) => readNetworkUrl(url, { port: 3306, database: '', user: 'root' }) },
    local: { image: /mariadb/, ports: [3306], program: /^mariadbd/ },
  }),
  entry({
    id: 'sqlserver',
    category: ConnectionCategory.Relational,
    name: 'SQL Server',
    description: 'Microsoft SQL Server and Azure SQL',
    icon: 'microsoft',
    fields: networkFields({ port: 1433, database: 'master', user: 'sa' }),
    config: networkConfig,
    secret: { holds: 'password', label: 'Password', required: true },
    server: { runner: 'npx', package: '@bytebase/dbhub' },
    access: ALL_LEVELS,
    accessNote: null,
    url: {
      schemes: ['sqlserver', 'mssql'],
      read: (url) => readNetworkUrl(url, { port: 1433, database: 'master', user: 'sa' }),
    },
    local: { image: /mssql|sql-?server|azure-sql-edge/, ports: [1433], program: /^sqlservr/ },
    agentNote: 'Azure SQL needs tls require.',
  }),
  entry({
    id: 'sqlite',
    category: ConnectionCategory.Files,
    name: 'SQLite',
    description: 'A database in one file',
    icon: 'sqlite',
    fields: [{ key: 'path', label: 'File', kind: 'text', placeholder: '/Users/me/app.db' }],
    config: z.strictObject({ path: filePath }),
    secret: NO_SECRET,
    server: { runner: 'npx', package: '@bytebase/dbhub' },
    access: ALL_LEVELS,
    accessNote: null,
    url: { schemes: ['sqlite', 'sqlite3'], read: (url) => ({ config: { path: sqlitePath(url.raw) } }) },
    agentNote: 'The config is the file path, absolute or from ~/.',
  }),
  entry({
    id: 'cockroachdb',
    category: ConnectionCategory.Relational,
    name: 'CockroachDB',
    description: 'Distributed SQL, Postgres wire compatible',
    icon: 'cockroachlabs',
    fields: networkFields({ port: 26257, database: 'defaultdb', user: 'root' }),
    config: networkConfig,
    secret: PASSWORD,
    server: { runner: 'npx', package: '@bytebase/dbhub' },
    access: ALL_LEVELS,
    accessNote: null,
    url: {
      schemes: ['cockroachdb', 'cockroach'],
      read: (url) => readNetworkUrl(url, { port: 26257, database: 'defaultdb', user: 'root' }),
    },
    local: { image: /cockroach/, ports: [26257], program: /^cockroach/ },
    agentNote: 'CockroachDB Cloud needs tls verify-full.',
  }),
  entry({
    id: 'tidb',
    category: ConnectionCategory.Relational,
    name: 'TiDB',
    description: 'Distributed SQL, MySQL wire compatible',
    icon: 'tidb',
    fields: networkFields({ port: 4000, database: 'test', user: 'root' }),
    config: networkConfig,
    secret: PASSWORD,
    server: { runner: 'npx', package: '@bytebase/dbhub' },
    access: ALL_LEVELS,
    accessNote: null,
    url: { schemes: ['tidb'], read: (url) => readNetworkUrl(url, { port: 4000, database: 'test', user: 'root' }) },
    local: { image: /tidb|pingcap/, ports: [4000], program: /^tidb-serv/ },
    agentNote:
      'At read, each statement runs in a transaction that is rolled back, and statements that change data or schema are refused before they run; TiDB commits DDL at once, so that refusal is what keeps it out. TiDB Cloud needs tls require.',
  }),
  entry({
    id: 'oceanbase',
    category: ConnectionCategory.Relational,
    name: 'OceanBase',
    description: 'Distributed SQL, MySQL mode',
    icon: 'oceanbase',
    fields: networkFields({ port: 2881, database: 'test', user: 'root@test' }),
    config: networkConfig,
    secret: PASSWORD,
    server: { runner: 'npx', package: '@bytebase/dbhub' },
    access: ALL_LEVELS,
    accessNote: null,
    url: {
      schemes: ['oceanbase'],
      read: (url) => readNetworkUrl(url, { port: 2881, database: 'test', user: 'root@test' }),
    },
    local: { image: /oceanbase/, ports: [2881], program: /^observer/ },
    agentNote: 'The user carries the tenant, such as root@test. MySQL mode only.',
  }),
  entry({
    id: 'starrocks',
    category: ConnectionCategory.Analytics,
    name: 'StarRocks',
    description: 'Analytics database, MySQL wire compatible',
    icon: 'starrocks',
    fields: [
      { key: 'host', label: 'Host', kind: 'text', placeholder: 'fe.example.com' },
      { key: 'port', label: 'Query port', kind: 'number', placeholder: '9030' },
      { key: 'database', label: 'Database (optional)', kind: 'text' },
      { key: 'user', label: 'User', kind: 'text', placeholder: 'root' },
    ],
    config: z.strictObject({ host: z.string().min(1), port, database: z.string().optional(), user: z.string().min(1) }),
    secret: PASSWORD,
    server: { runner: 'uvx', package: 'mcp-server-starrocks' },
    access: NO_READ_ONLY,
    accessNote:
      'mcp-server-starrocks has no read-only mode and StarRocks has no read-only transaction, so the agent gets read and write or nothing.',
    url: {
      schemes: ['starrocks'],
      read: (url) =>
        withSecret(
          { ...firstHost(url, 9030), ...(url.path ? { database: url.path } : {}), user: url.user || 'root' },
          url.password,
        ),
    },
    // The frontend is a `java` process; on the query port that name counts.
    local: { image: /starrocks/, ports: [9030], program: /starrocks|^java$/ },
    agentNote: 'The port is the frontend query port.',
  }),
  entry({
    id: 'redshift',
    category: ConnectionCategory.Analytics,
    name: 'Redshift',
    description: 'Amazon Redshift clusters and Serverless workgroups',
    icon: 'aws',
    fields: [
      { key: 'region', label: 'Region', kind: 'text', placeholder: 'us-east-1' },
      { key: 'cluster', label: 'Cluster or workgroup', kind: 'text', placeholder: 'analytics' },
      { key: 'database', label: 'Database', kind: 'text', placeholder: 'dev' },
      { key: 'profile', label: 'AWS profile (optional)', kind: 'text', placeholder: 'default' },
    ],
    config: z.strictObject({
      region: z.string().min(1),
      cluster: z.string().min(1),
      database: z.string().min(1),
      profile: z.string().optional(),
    }),
    secret: NO_SECRET,
    server: { runner: 'uvx', package: 'awslabs.redshift-mcp-server' },
    access: ALL_LEVELS,
    accessNote: null,
    url: {
      schemes: ['redshift'],
      // `my-cluster.abc123.us-east-1.redshift.amazonaws.com` or `wg.123456789012.us-east-1.redshift-serverless...`.
      read: (url) => {
        const host = url.hosts[0]?.host ?? '';
        return { config: { region: awsRegion(host), cluster: host.split('.')[0] ?? '', database: url.path || 'dev' } };
      },
    },
    agentNote:
      'It signs in with the AWS profile (or the default AWS credentials) and the Redshift Data API, so there is no secret; its tools take the cluster and database on each call. At write, each statement that could change data asks the operator to confirm it first.',
  }),
  entry({
    id: 'pglite',
    category: ConnectionCategory.Relational,
    name: 'PGlite',
    description: 'Postgres in WASM, served over pglite-socket',
    icon: 'postgresql',
    fields: networkFields({ port: 5432, database: 'postgres', user: 'postgres' }),
    config: networkConfig,
    secret: PASSWORD,
    server: { runner: 'npx', package: '@bytebase/dbhub' },
    access: ALL_LEVELS,
    accessNote: null,
    url: {
      schemes: ['pglite'],
      read: (url) => readNetworkUrl(url, { port: 5432, database: 'postgres', user: 'postgres' }),
    },
    local: { image: /pglite/, ports: [5432], program: /pglite/ },
    agentNote:
      'PGlite runs inside an app; the agent reaches one that serves it with pglite-socket (npx @electric-sql/pglite-socket --db=<folder>), which takes one connection at a time.',
  }),
  entry({
    id: 'databend',
    category: ConnectionCategory.Analytics,
    name: 'Databend',
    description: 'Cloud data warehouse',
    icon: 'databend',
    fields: networkFields({ port: 8000, database: 'default', user: 'root' }),
    config: networkConfig,
    secret: PASSWORD,
    server: { runner: 'uvx', package: 'mcp-databend' },
    access: NO_READ_ONLY,
    accessNote:
      "mcp-databend's safe mode still lets the agent create its own sandbox tables, users and warehouses, so it is not read-only; the agent gets read and write or nothing.",
    url: {
      schemes: ['databend'],
      read: (url) => readNetworkUrl(url, { port: 8000, database: 'default', user: 'root' }),
    },
    local: { image: /databend/, ports: [8000], program: /^databend-q/ },
    agentNote: 'The port is the HTTP handler (8000); Databend Cloud needs tls require.',
  }),
  entry({
    id: 'bigquery',
    category: ConnectionCategory.Analytics,
    name: 'BigQuery',
    description: 'Google Cloud data warehouse',
    icon: 'googlebigquery',
    fields: [
      { key: 'project_id', label: 'Project id', kind: 'text', placeholder: 'my-project-123' },
      { key: 'location', label: 'Location (optional)', kind: 'text', placeholder: 'US' },
    ],
    config: z.strictObject({ project_id: z.string().min(1), location: z.string().optional() }),
    secret: GOOGLE_KEY,
    server: { runner: 'npx', package: '@toolbox-sdk/server' },
    access: ALL_LEVELS,
    accessNote: null,
    url: {
      // SQLAlchemy's `bigquery://project/dataset`; the dataset is a name inside the project, which the agent picks.
      schemes: ['bigquery'],
      read: (url) => ({
        config: {
          project_id: url.hosts[0]?.host ?? '',
          ...(url.params.location ? { location: url.params.location } : {}),
        },
      }),
    },
    agentNote: `${GOOGLE_SIGN_IN} At read, each statement is dry-run first and any that is not a SELECT is refused.`,
  }),
  entry({
    id: 'spanner',
    category: ConnectionCategory.Cloud,
    name: 'Spanner',
    description: 'Google Cloud distributed SQL',
    icon: 'googlecloudspanner',
    fields: [
      { key: 'project_id', label: 'Project id', kind: 'text', placeholder: 'my-project-123' },
      { key: 'instance', label: 'Instance', kind: 'text', placeholder: 'main' },
      { key: 'database', label: 'Database', kind: 'text', placeholder: 'orders' },
      { key: 'dialect', label: 'Dialect (optional)', kind: 'text', placeholder: SPANNER_DIALECTS.join(', ') },
    ],
    config: z.strictObject({
      project_id: z.string().min(1),
      instance: z.string().min(1),
      database: z.string().min(1),
      dialect: z.enum(SPANNER_DIALECTS).optional(),
    }),
    secret: GOOGLE_KEY,
    server: { runner: 'npx', package: '@toolbox-sdk/server' },
    access: ALL_LEVELS,
    accessNote: null,
    url: {
      // The database's resource name, as SQLAlchemy's `spanner+spanner:///projects/p/instances/i/databases/d` has it.
      schemes: ['spanner', 'spanner+spanner'],
      read: (url) => {
        const name = /projects\/([^/]+)\/instances\/([^/]+)\/databases\/([^/?]+)/.exec(
          [url.hosts[0]?.host, url.path].filter(Boolean).join('/'),
        );
        return { config: { project_id: name?.[1] ?? '', instance: name?.[2] ?? '', database: name?.[3] ?? '' } };
      },
    },
    agentNote: `${GOOGLE_SIGN_IN} The dialect is googlesql unless the database was made with postgresql. At read, only the read-only SQL tool and the schema listings are loaded, and each runs in a read-only transaction.`,
  }),
  entry({
    id: 'snowflake',
    category: ConnectionCategory.Analytics,
    name: 'Snowflake',
    description: 'Cloud data warehouse',
    icon: 'snowflake',
    fields: [
      { key: 'account', label: 'Account', kind: 'text', placeholder: 'myorg-myaccount' },
      { key: 'user', label: 'User', kind: 'text', placeholder: 'ANALYST' },
      { key: 'warehouse', label: 'Warehouse (optional)', kind: 'text', placeholder: 'COMPUTE_WH' },
      { key: 'role', label: 'Role (optional)', kind: 'text', placeholder: 'ANALYST' },
    ],
    config: z.strictObject({
      account: z.string().min(1),
      user: z.string().min(1),
      warehouse: z.string().optional(),
      role: z.string().optional(),
    }),
    secret: { holds: 'password', label: 'Password or programmatic access token', required: true },
    server: { runner: 'uvx', package: 'snowflake-labs-mcp' },
    access: ALL_LEVELS,
    accessNote: null,
    url: {
      // `snowflake://user:password@account/database/schema?warehouse=W&role=R`; the server takes no database, so the
      // agent names it in its SQL.
      schemes: ['snowflake'],
      read: (url) =>
        withSecret(
          {
            account: url.hosts[0]?.host ?? '',
            user: url.user,
            ...(url.params.warehouse ? { warehouse: url.params.warehouse } : {}),
            ...(url.params.role ? { role: url.params.role } : {}),
          },
          url.password,
        ),
    },
    agentNote:
      'It has no default database: name database.schema.table in the SQL, or run USE first. At read, each statement is parsed and only SELECT, SHOW, DESCRIBE and USE run, one statement per call, and the object tools that create and drop are not loaded.',
  }),
  entry({
    id: 'duckdb',
    category: ConnectionCategory.Files,
    name: 'DuckDB',
    description: 'An analytics database in one file',
    icon: 'duckdb',
    fields: [{ key: 'path', label: 'File', kind: 'text', placeholder: '/Users/me/analytics.duckdb' }],
    config: z.strictObject({ path: filePath }),
    secret: NO_SECRET,
    server: { runner: 'uvx', package: 'mcp-server-motherduck' },
    access: ALL_LEVELS,
    accessNote: null,
    url: { schemes: ['duckdb'], read: (url) => ({ config: { path: sqlitePath(url.raw) } }) },
    agentNote:
      'The config is the file path, absolute or from ~/. At read the file opens read-only with file and network access off (no COPY TO, read_csv, ATTACH or INSTALL) and that setting locked; at write the server holds the file, so another program cannot open it while the agent works.',
  }),
  entry({
    id: 'motherduck',
    category: ConnectionCategory.Cloud,
    name: 'MotherDuck',
    description: 'DuckDB in the cloud',
    icon: 'duckdb',
    fields: [{ key: 'database', label: 'Database', kind: 'text', placeholder: 'my_db' }],
    config: z.strictObject({ database: z.string().min(1) }),
    secret: { holds: 'password', label: 'Token (a read scaling token for read)', required: true },
    server: { runner: 'uvx', package: 'mcp-server-motherduck' },
    access: ALL_LEVELS,
    accessNote: null,
    url: {
      // `md:my_db?motherduck_token=…`; `importConnectionUrl` adds the `//` these URLs lack.
      schemes: ['md', 'motherduck'],
      read: (url) =>
        withSecret({ database: url.hosts[0]?.host || url.path }, url.params.motherduck_token ?? url.params.token ?? ''),
    },
    agentNote:
      'At read the token must be a read scaling token, which MotherDuck serves from read-only replicas; with a read/write token the server refuses to start at read.',
  }),
  entry({
    id: 'influxdb',
    category: ConnectionCategory.Analytics,
    name: 'InfluxDB 3',
    description: 'Time series database',
    icon: 'influxdb',
    fields: [
      { key: 'url', label: 'URL', kind: 'text', placeholder: 'http://localhost:8181' },
      { key: 'product', label: 'Product (optional)', kind: 'text', placeholder: INFLUX_PRODUCTS.join(', ') },
    ],
    config: z.strictObject({ url: z.url(), product: z.enum(INFLUX_PRODUCTS).optional() }),
    secret: { holds: 'password', label: 'Token', required: true },
    server: { runner: 'npx', package: '@influxdata/influxdb3-mcp-server' },
    access: ALL_LEVELS,
    accessNote: null,
    url: {
      // `influxdb://host:8181`; `?tls=true` or `influxdbs://` reaches it over https.
      schemes: ['influxdb', 'influxdb3', 'influxdbs'],
      read: (url) => {
        const { host, port: at } = firstHost(url, 8181);
        const https = url.scheme === 'influxdbs' || url.params.tls === 'true';
        return withSecret(
          { url: `${https ? 'https' : 'http'}://${host.includes(':') ? `[${host}]` : host}:${at}` },
          url.password || (url.params.token ?? ''),
        );
      },
    },
    local: { image: /influxdb/, ports: [8181], program: /^influxdb3/ },
    agentNote:
      'The product is core unless set. A server started with --without-auth takes any token. At read only the query, list and describe tools load, and a query must be one SELECT, SHOW, EXPLAIN or WITH; at write the agent can also write line protocol.',
  }),
  entry({
    id: 'turso',
    category: ConnectionCategory.Cloud,
    name: 'Turso',
    description: 'Hosted libSQL databases',
    icon: 'turso',
    fields: [{ key: 'url', label: 'Database URL', kind: 'text', placeholder: 'libsql://my-db-my-org.turso.io' }],
    config: z.strictObject({ url: z.string().regex(/^libsql:\/\/\S+$/, 'a libsql:// URL') }),
    secret: { holds: 'password', label: 'Auth token', required: true },
    server: { runner: 'npx', package: '@database-mcp/libsql' },
    access: NO_READ_ONLY,
    accessNote: LIBSQL_NO_READ,
    url: {
      schemes: ['libsql'],
      read: (url) => ({
        config: { url: `libsql://${url.hosts[0]?.host ?? ''}` },
        ...(url.params.authToken ? { secret: url.params.authToken } : {}),
      }),
    },
  }),
  entry({
    id: 'libsql',
    category: ConnectionCategory.Relational,
    name: 'libSQL',
    description: 'Self-hosted libSQL server (sqld)',
    icon: 'turso',
    fields: [{ key: 'url', label: 'Server URL', kind: 'text', placeholder: 'http://localhost:8080' }],
    config: z.strictObject({ url: z.string().regex(/^(https?|wss?):\/\/\S+$/, 'an http:// or https:// URL') }),
    secret: { holds: 'password', label: 'Auth token (optional)', required: false },
    server: { runner: 'npx', package: '@database-mcp/libsql' },
    access: NO_READ_ONLY,
    accessNote: LIBSQL_NO_READ,
    local: { image: /libsql|sqld/, ports: [8080], program: /^sqld/ },
    agentNote: 'The URL is the HTTP address sqld listens on (8080 by default).',
  }),
  entry({
    id: 'dynamodb',
    category: ConnectionCategory.KeyValueDocument,
    name: 'DynamoDB',
    description: 'Amazon key-value and document tables',
    icon: 'aws',
    fields: [
      { key: 'region', label: 'Region', kind: 'text', placeholder: 'us-east-1' },
      { key: 'profile', label: 'AWS profile (optional)', kind: 'text', placeholder: 'default' },
      {
        key: 'endpoint',
        label: 'Endpoint (optional, for DynamoDB Local)',
        kind: 'text',
        placeholder: 'http://localhost:8000',
      },
    ],
    config: z.strictObject({
      region: z.string().min(1),
      profile: z.string().optional(),
      endpoint: z.url().optional(),
    }),
    secret: NO_SECRET,
    server: { runner: 'npx', package: 'aws-dynamodb-mcp-server' },
    access: ALL_LEVELS,
    accessNote: null,
    // DynamoDB Local runs on the JVM; its image is the sign.
    local: { image: /dynamodb-local|dynamodb/, ports: [8000], program: /dynamodblocal/ },
    agentNote:
      'It signs in with the AWS profile (or the default AWS credentials), so there is no secret. For DynamoDB Local set endpoint to its address. At read only the tools that get, query and scan load; at write the agent can also put, update and delete items and create, change and delete tables.',
  }),
  entry({
    id: 'd1',
    category: ConnectionCategory.Cloud,
    name: 'Cloudflare D1',
    description: 'SQLite databases on Cloudflare',
    icon: 'cloudflare',
    fields: [
      { key: 'account_id', label: 'Account id', kind: 'text', placeholder: '0123456789abcdef0123456789abcdef' },
      { key: 'database_id', label: 'Database id (optional)', kind: 'text' },
    ],
    config: z.strictObject({ account_id: z.string().min(1), database_id: z.string().optional() }),
    secret: { holds: 'password', label: 'API token', required: true },
    server: { runner: 'npx', package: '@cloudflare/mcp-server-cloudflare' },
    access: NO_READ_ONLY,
    accessNote:
      '@cloudflare/mcp-server-cloudflare has no read-only mode: d1_query runs any SQL, and the server also loads tools that change Workers, KV and R2, so the agent gets read and write or nothing.',
    agentNote:
      'Its tools take the database id on each call; d1_list_databases lists them. The API token reaches what its permissions allow in the account.',
  }),
  entry({
    id: 'r2sql',
    category: ConnectionCategory.Analytics,
    name: 'Cloudflare R2 SQL',
    description: 'SQL over Iceberg tables in R2',
    icon: 'cloudflare',
    fields: [
      { key: 'account_id', label: 'Account id', kind: 'text', placeholder: '0123456789abcdef0123456789abcdef' },
      { key: 'bucket', label: 'Bucket', kind: 'text', placeholder: 'analytics' },
    ],
    config: z.strictObject({ account_id: z.string().min(1), bucket: z.string().min(1) }),
    secret: { holds: 'password', label: 'API token (optional)', required: false },
    server: null,
    access: [AccessLevel.None],
    accessNote: 'No published MCP Server runs R2 SQL queries, so it saves with Access Level none.',
  }),
  entry({
    id: 'trino',
    category: ConnectionCategory.Analytics,
    name: 'Trino',
    description: 'Distributed SQL query engine',
    icon: 'trino',
    fields: TRINO_FIELDS,
    config: trinoConfig,
    secret: PASSWORD,
    server: { runner: 'uvx', package: 'trino-mcp' },
    access: NO_READ_ONLY,
    accessNote:
      "trino-mcp's read tool checks the SQL's shape only and lets EXECUTE IMMEDIATE '<write>' and COMMENT ON through, which Trino runs, so the agent gets read and write or nothing.",
    url: { schemes: ['trino'], read: readTrinoUrl },
    local: { image: /trino/, ports: [8080], program: /trino-server/ },
    agentNote:
      'With no password it signs in without one, as a Trino without authentication takes; tls require uses https.',
  }),
  entry({
    id: 'presto',
    category: ConnectionCategory.Analytics,
    name: 'Presto',
    description: 'Distributed SQL query engine',
    icon: 'presto',
    fields: TRINO_FIELDS,
    config: trinoConfig,
    secret: PASSWORD,
    server: null,
    access: [AccessLevel.None],
    accessNote:
      'No published MCP Server speaks Presto: the Trino servers send X-Trino headers, which Presto refuses ("User must be set"), so it saves with Access Level none.',
    url: { schemes: ['presto'], read: readTrinoUrl },
    local: { image: /presto/, ports: [8080], program: /presto-server/ },
  }),
  entry({
    id: 'oracle',
    category: ConnectionCategory.Relational,
    name: 'Oracle',
    description: 'Oracle Database',
    icon: 'oracle',
    fields: networkFields({ port: 1521, database: 'FREEPDB1', user: 'system' }),
    config: networkConfig,
    secret: { holds: 'password', label: 'Password', required: true },
    server: { runner: 'npx', package: '@bytebase/dbhub' },
    access: ALL_LEVELS,
    accessNote: null,
    url: {
      schemes: ['oracle'],
      read: (url) => readNetworkUrl(url, { port: 1521, database: 'FREEPDB1', user: 'system' }),
    },
    local: { image: /oracle/, ports: [1521], program: /^(tnslsnr|oracle)/ },
    agentNote:
      'The database is the service name, such as FREEPDB1 or ORCLPDB1. At read, only SELECT, WITH and EXPLAIN run, each in a read-only transaction that is rolled back.',
  }),
  entry({
    id: 'hana',
    category: ConnectionCategory.Relational,
    name: 'SAP HANA',
    description: 'SAP HANA and HANA Cloud',
    icon: 'sap',
    fields: [
      { key: 'host', label: 'Host', kind: 'text', placeholder: 'abc123.hana.prod-eu10.hanacloud.ondemand.com' },
      { key: 'port', label: 'Port', kind: 'number', placeholder: '443' },
      { key: 'user', label: 'User', kind: 'text', placeholder: 'DBADMIN' },
      { key: 'schema', label: 'Schema (optional)', kind: 'text' },
      TLS_FIELD,
    ],
    config: z.strictObject({
      host: z.string().min(1),
      port,
      user: z.string().min(1),
      schema: z.string().optional(),
      tls: z.enum(TLS_MODES).optional(),
    }),
    secret: { holds: 'password', label: 'Password', required: true },
    server: { runner: 'npx', package: 'hana-mcp-server' },
    access: NO_READ_ONLY,
    accessNote:
      'hana-mcp-server refuses only statements that start with INSERT, UPDATE, DELETE or TRUNCATE; CREATE, DROP, ALTER, MERGE and CALL still run, so the agent gets read and write or nothing.',
    url: {
      schemes: ['hana', 'saphana'],
      read: (url) =>
        withSecret(
          { ...firstHost(url, 443), user: url.user || 'SYSTEM', ...(url.path ? { schema: url.path } : {}) },
          url.password,
        ),
    },
    local: { image: /hana/, ports: [39041, 39017, 39015], program: /^hdb(indexserver|nameserver)/ },
    agentNote:
      'HANA Cloud listens on 443; an on-premise tenant on 3<instance>15 or 3<instance>41. TLS is verify-full unless set.',
  }),
  entry({
    id: 'teradata',
    category: ConnectionCategory.Analytics,
    name: 'Teradata',
    description: 'Teradata Vantage',
    icon: 'teradata',
    fields: [
      { key: 'host', label: 'Host', kind: 'text', placeholder: 'td.example.com' },
      { key: 'port', label: 'Port', kind: 'number', placeholder: '1025' },
      { key: 'database', label: 'Database (optional)', kind: 'text' },
      { key: 'user', label: 'User', kind: 'text', placeholder: 'dbc' },
    ],
    config: z.strictObject({ host: z.string().min(1), port, database: z.string().optional(), user: z.string().min(1) }),
    secret: { holds: 'password', label: 'Password', required: true },
    server: { runner: 'uvx', package: 'teradata-mcp-server' },
    access: NO_READ_ONLY,
    accessNote:
      "teradata-mcp-server's query tool runs any SQL it is given; its read-only label is a hint to the agent, not a check, so the agent gets read and write or nothing.",
    url: {
      schemes: ['teradata', 'teradatasql'],
      read: (url) =>
        withSecret(
          { ...firstHost(url, 1025), ...(url.path ? { database: url.path } : {}), user: url.user || 'dbc' },
          url.password,
        ),
    },
    agentNote: 'The first start downloads the Teradata driver (about 120 MB).',
  }),
  entry({
    id: 'dameng',
    category: ConnectionCategory.Relational,
    name: 'Dameng DM8',
    description: 'Dameng database',
    icon: 'dameng',
    fields: [
      { key: 'host', label: 'Host', kind: 'text', placeholder: 'dm.example.com' },
      { key: 'port', label: 'Port', kind: 'number', placeholder: '5236' },
      { key: 'user', label: 'User', kind: 'text', placeholder: 'SYSDBA' },
      { key: 'schema', label: 'Schema (optional)', kind: 'text' },
    ],
    config: z.strictObject({ host: z.string().min(1), port, user: z.string().min(1), schema: z.string().optional() }),
    secret: { holds: 'password', label: 'Password', required: true },
    server: { runner: 'npx', package: 'mcp-server-dmdb' },
    access: ALL_LEVELS,
    accessNote: null,
    url: {
      schemes: ['dm', 'dameng'],
      read: (url) =>
        withSecret(
          { ...firstHost(url, 5236), user: url.user || 'SYSDBA', ...(url.path ? { schema: url.path } : {}) },
          url.password,
        ),
    },
    local: { image: /dameng|dm8/, ports: [5236], program: /^dmserver/ },
    agentNote:
      'At read the tools that change data and schema are not loaded, and each query must be one statement that the server itself types as SELECT.',
  }),
  entry({
    id: 'kingbase',
    category: ConnectionCategory.Relational,
    name: 'KingbaseES',
    description: 'Kingbase database, Postgres wire compatible',
    icon: 'kingbase',
    fields: networkFields({ port: 54321, database: 'test', user: 'system' }),
    config: networkConfig,
    secret: { holds: 'password', label: 'Password', required: true },
    server: { runner: 'npx', package: '@bytebase/dbhub' },
    access: ALL_LEVELS,
    accessNote: null,
    url: {
      schemes: ['kingbase', 'kingbasees'],
      read: (url) => readNetworkUrl(url, { port: 54321, database: 'test', user: 'system' }),
    },
    local: { image: /kingbase/, ports: [54321], program: /^kingbase/ },
    agentNote:
      'dbhub reaches it as Postgres: at read each statement runs in BEGIN READ ONLY and writes are refused first.',
  }),
] as const;

/** A Connection type: the id of one catalog entry. */
export type ConnectionType = (typeof CONNECTION_CATALOG)[number]['id'];

export const CONNECTION_TYPES = CONNECTION_CATALOG.map((one) => one.id) as [ConnectionType, ...ConnectionType[]];

export const connectionTypeSchema = z.enum(CONNECTION_TYPES);

const BY_ID = new Map<string, CatalogEntry<ConnectionType>>(CONNECTION_CATALOG.map((one) => [one.id, one]));

/** The catalog entry of a type. */
export function catalogEntry(type: ConnectionType): CatalogEntry<ConnectionType> {
  const found = BY_ID.get(type);
  if (!found) throw new Error(`no Connection type ${type}`);
  return found;
}

export const isConnectionType = (id: string): id is ConnectionType => BY_ID.has(id);

/** Whether a type has an MCP Server; without one it saves with Access Level `none` only. */
export const hasServer = (type: ConnectionType): boolean => catalogEntry(type).server !== null;

/** Whether the type allows the Access Level. */
export const allowsAccess = (type: ConnectionType, access: AccessLevel): boolean =>
  catalogEntry(type).access.includes(access);

/** A new Connection's Access Level when none is given: read where its server enforces it, else none. */
export const defaultAccess = (type: ConnectionType): AccessLevel =>
  allowsAccess(type, AccessLevel.Read) ? AccessLevel.Read : AccessLevel.None;

const URL_SHAPE = /^([a-z][a-z0-9+.-]*):\/\/(?:([^@/?#]*)@)?([^/?#]*)(\/[^?#]*)?(\?[^#]*)?(#.*)?$/i;

const decode = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** `?a=1&b=2` as `{ a: '1', b: '2' }`; the first of a repeated name wins. */
function paramsOf(query: string): Record<string, string> {
  const params: Record<string, string> = {};
  for (const pair of query.replace(/^\?/, '').split('&').filter(Boolean)) {
    const at = pair.indexOf('=');
    const name = decode(at < 0 ? pair : pair.slice(0, at));
    if (!(name in params)) params[name] = at < 0 ? '' : decode(pair.slice(at + 1).replace(/\+/g, ' '));
  }
  return params;
}

/** `host`, `host:port`, `[::1]:port`; null when the port is not a number. */
function hostOf(text: string): { host: string; port: number | null } | null {
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(text);
  if (bracketed) return { host: bracketed[1] ?? '', port: bracketed[2] ? Number(bracketed[2]) : null };
  const colon = text.lastIndexOf(':');
  if (colon < 0) return { host: text, port: null };
  const number = text.slice(colon + 1);
  if (!/^\d+$/.test(number)) return null;
  return { host: text.slice(0, colon), port: Number(number) };
}

/**
 * Splits a connection URL by hand: `mongodb://a:27017,b:27017/db` and `kafka://a:9092,b:9092` list several hosts,
 * which the WHATWG `URL` refuses.
 */
export function splitConnectionUrl(text: string): ParsedUrl | null {
  const raw = text.trim();
  const match = URL_SHAPE.exec(raw);
  if (!match) return null;
  const [, scheme = '', login = '', hostList = '', path = '', query = ''] = match;
  const colon = login.indexOf(':');
  const hosts: { host: string; port: number | null }[] = [];
  for (const part of hostList.split(',').filter(Boolean)) {
    const host = hostOf(part);
    if (!host) return null;
    hosts.push(host);
  }
  return {
    scheme: scheme.toLowerCase(),
    user: decode(colon < 0 ? login : login.slice(0, colon)),
    password: colon < 0 ? '' : decode(login.slice(colon + 1)),
    hosts,
    path: decode(path.replace(/^\//, '')),
    params: paramsOf(query),
    raw,
  };
}

/** What Import from URL fills in, or why it cannot. */
export type UrlImport = ({ type: ConnectionType } & UrlFill) | { error: string };

/** Reads a pasted connection URL with the catalog entry whose schemes take it. */
export function importConnectionUrl(text: string): UrlImport {
  // `sqlite:/path/app.db` and `md:my_db` have no `//`, which every other connection URL has.
  const url = splitConnectionUrl(text.trim().replace(/^(sqlite3?|duckdb|md|motherduck):(?!\/\/)/i, '$1://'));
  if (!url) return { error: 'That is not a connection URL, such as postgres://user@host:5432/db.' };
  const reader = CONNECTION_CATALOG.find((one) => one.url?.schemes.includes(url.scheme));
  if (!reader?.url) return { error: `No Connection type reads ${url.scheme}:// yet.` };
  return { type: reader.id, ...reader.url.read(url) };
}
