import { z } from 'zod';

/**
 * The Connection type catalog: every Connection type the console knows, one entry each. The Connections page, the Setup
 * tools, the local database scan and the daemon's launch all read it. A new engine is one entry here and one Recipe in
 * the daemon (`backend/src/connections/launch.ts`).
 */

export enum AccessLevel {
  None = 'none',
  Read = 'read',
  Write = 'write',
}

/** The group a Connection type sits in on the New Connection picker. */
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

/** One field of a type's config on the form: `list` is comma separated text that saves as an array. */
export type ConfigField = { key: string; label: string; kind: 'text' | 'number' | 'list'; placeholder?: string };

/** What a type's secret holds, and whether a Connection of the type needs one. */
export type SecretKind = {
  holds: 'password' | 'connection_string' | 'key_file';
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
  /** The config fields, as the form shows them and in that order. */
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
    ],
    config: z.strictObject({
      host: z.string().min(1),
      port,
      database: z.string().min(1),
      user: z.string().min(1),
    }),
    secret: { holds: 'password', label: 'Password', required: true },
    server: { runner: 'npx', package: '@bytebase/dbhub' },
    access: ALL_LEVELS,
    accessNote: null,
    url: {
      schemes: ['postgres', 'postgresql'],
      read: (url) => withSecret({ ...firstHost(url, 5432), database: url.path, user: url.user }, url.password),
    },
    local: { image: /postgres|postgis|timescale/, ports: [5432], program: /^postgres/ },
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
    ],
    config: z.strictObject({ host: z.string().min(1), port, db_index: z.number().int().min(0) }),
    secret: { holds: 'password', label: 'Password', required: false },
    server: { runner: 'uvx', package: 'redis-mcp-server' },
    access: NO_READ_ONLY,
    accessNote: 'redis-mcp-server has no read-only mode, so the agent gets read and write or nothing.',
    url: {
      schemes: ['redis', 'rediss'],
      read: (url) => withSecret({ ...firstHost(url, 6379), db_index: Number(url.path) || 0 }, url.password),
    },
    local: { image: /redis|valkey/, ports: [6379], program: /^(redis|valkey)-server/ },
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
    ],
    config: z.strictObject({
      host: z.string().min(1),
      http_port: port,
      database: z.string().min(1),
      user: z.string().min(1),
    }),
    secret: { holds: 'password', label: 'Password', required: false },
    server: { runner: 'uvx', package: 'mcp-clickhouse' },
    access: ALL_LEVELS,
    accessNote: null,
    url: {
      schemes: ['clickhouse'],
      read: (url) => {
        const { host, port: httpPort } = firstHost(url, 8123);
        return withSecret(
          { host, http_port: httpPort, database: url.path || 'default', user: url.user || 'default' },
          url.password,
        );
      },
    },
    local: { image: /clickhouse/, ports: [8123, 9000], program: /^clickhouse/ },
    agentNote: 'The port is its http_port.',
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
      { key: 'schema_registry_url', label: 'Schema registry URL', kind: 'text' },
      { key: 'kafbat_url', label: 'Kafbat URL', kind: 'text' },
    ],
    config: z.strictObject({
      bootstrap_servers: z.string().min(1),
      sasl_mechanism: z.string(),
      schema_registry_url: z.string(),
      kafbat_url: z.string(),
    }),
    secret: { holds: 'password', label: 'SASL password', required: false },
    server: null,
    access: [AccessLevel.None],
    accessNote: 'No MCP Server is picked for Kafka yet, so it saves with Access Level none.',
    url: {
      schemes: ['kafka'],
      read: (url) =>
        withSecret(
          {
            bootstrap_servers: url.hosts.map(({ host, port: at }) => `${host}:${at ?? 9092}`).join(','),
            sasl_mechanism: url.params.sasl_mechanism ?? '',
            schema_registry_url: '',
            kafbat_url: '',
          },
          url.password,
        ),
    },
    // A Kafka broker is a `java` process, so on its own port that name counts.
    local: { image: /kafka|redpanda/, ports: [9092], program: /kafka|redpanda|^java$/ },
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
  const url = splitConnectionUrl(text);
  if (!url) return { error: 'That is not a connection URL, such as postgres://user@host:5432/db.' };
  const reader = CONNECTION_CATALOG.find((one) => one.url?.schemes.includes(url.scheme));
  if (!reader?.url) return { error: `No Connection type reads ${url.scheme}:// yet.` };
  return { type: reader.id, ...reader.url.read(url) };
}
