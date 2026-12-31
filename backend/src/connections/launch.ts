import path from 'node:path';
import { AccessLevel, type ConnectionType, FirebaseService, isSecretReference } from '@ops-console/shared';
import { joinCommand } from '../mcp/command-line';
import { byReference, FILE_PREFIX, FILES_DIR, SECRET_IN_JSON, SECRET_IN_URL } from '../mcp/launcher';
import type { Door } from '../servers/door';

/** How a Connection's MCP Server starts: a command line, and the env vars the launcher reads from the Keychain. */
export type Launch = {
  target: string;
  env: Record<string, string>;
  /** A read that fits this Connection better than the type's own, when the config says what it reaches. */
  ping?: { tool: string; args: Record<string, unknown> };
  /** Opens the Server door a check goes through; `mcp-exec` opens a run's own from the env. */
  door?: () => Promise<Door>;
};

export type LaunchInput = {
  type: ConnectionType;
  config: Record<string, unknown>;
  secret: string | null;
  access: AccessLevel;
  /** The folder of config files shipped with the app (`backend/launch`). */
  launchDir: string;
};

/** How a Connection type's MCP Server starts: its command line, env vars and the read that checks it. */
type Recipe = {
  build(input: LaunchInput): Launch;
  /** One read that proves the server reaches the database: a tool and its arguments. */
  ping: { tool: string; args: Record<string, unknown> };
  /** Why a given secret cannot be this Connection's; null when it can. */
  checkSecret?(config: Record<string, unknown>, secret: string): string | null;
};

const str = (config: Record<string, unknown>, key: string): string => String(config[key] ?? '');

const isReference = (secret: string | null): secret is string => secret !== null && isSecretReference(secret);

/** `user:password`, each encoded for a URL. A Secret reference leaves a mark there, filled in when the server starts. */
const login = (config: Record<string, unknown>, secret: string | null): string =>
  `${encodeURIComponent(str(config, 'user'))}:${isReference(secret) ? SECRET_IN_URL : encodeURIComponent(secret ?? '')}`;

/** Whether a Connection asks for TLS; one with no `tls` set does not. */
const asksTls = (config: Record<string, unknown>): boolean => !['', 'disable'].includes(str(config, 'tls'));

/**
 * A dbhub DSN for a database on the network. dbhub reads `sslmode` for every scheme; `fallback` is the mode a
 * Connection with no TLS set gets, and without one the driver's own default holds.
 */
function networkDsn(
  scheme: 'postgres' | 'mysql' | 'mariadb' | 'sqlserver' | 'oracle',
  config: Record<string, unknown>,
  secret: string | null,
  fallback?: string,
): string {
  const tls = str(config, 'tls') || fallback;
  return `${scheme}://${login(config, secret)}@${str(config, 'host')}:${str(config, 'port')}/${encodeURIComponent(str(config, 'database'))}${tls ? `?sslmode=${tls}` : ''}`;
}

/**
 * A Recipe that starts dbhub on the DSN. dbhub dropped its `--readonly` flag; read-only lives in a TOML file, which
 * fills its DSN from the env: dbhub then refuses any statement that is not a read and, where the database has one, runs
 * the rest in its read-only mode.
 */
function dbhub(
  dsn: (config: Record<string, unknown>, secret: string | null) => string,
  ping: Recipe['ping'] = { tool: 'execute_sql', args: { sql: 'select 1' } },
): Recipe {
  return {
    ping,
    build({ config, secret, access, launchDir }) {
      const readOnly =
        access === AccessLevel.Write
          ? ''
          : ` ${joinCommand(['--config', path.join(launchDir, 'dbhub-readonly.toml')])}`;
      return {
        target: `npx -y @bytebase/dbhub@latest --transport stdio${readOnly}`,
        env: { DSN: dsn(config, secret), ...byReference(secret) },
      };
    },
  };
}

/**
 * A Firebase Connection's secret: a service-account key, as its JSON or that JSON in base64 (as an `.env` keeps it).
 * Null when it is neither, or lacks the project, client email or private key.
 */
export function parseServiceAccount(secret: string): { json: string; project_id: string } | null {
  const trimmed = secret.trim();
  const readings = trimmed.startsWith('{') ? [trimmed] : [Buffer.from(trimmed, 'base64').toString('utf8')];
  for (const text of readings) {
    try {
      const key = JSON.parse(text) as Record<string, unknown>;
      if (
        typeof key.project_id === 'string' &&
        typeof key.client_email === 'string' &&
        typeof key.private_key === 'string'
      )
        return { json: text, project_id: key.project_id };
    } catch {
      // Not a key.
    }
  }
  return null;
}

/** The `firebase mcp` feature for each product. */
const FIREBASE_FEATURES: Record<FirebaseService, string> = {
  [FirebaseService.RealtimeDatabase]: 'database',
  [FirebaseService.Firestore]: 'firestore',
  [FirebaseService.Auth]: 'auth',
  [FirebaseService.Storage]: 'storage',
};

/** The tools of `firebase mcp` that only read: the project's own, then each product's. */
const FIREBASE_READ_TOOLS: { core: string[] } & Record<FirebaseService, string[]> = {
  core: [
    'firebase_get_project',
    'firebase_get_environment',
    'firebase_list_apps',
    'firebase_get_sdk_config',
    'firebase_get_security_rules',
    'firebase_validate_security_rules',
    'firebase_read_resources',
  ],
  [FirebaseService.RealtimeDatabase]: ['realtimedatabase_get_data'],
  [FirebaseService.Firestore]: [
    'firestore_query_collection',
    'firestore_get_document',
    'firestore_list_documents',
    'firestore_list_collections',
    'firestore_get_database',
    'firestore_list_databases',
    'firestore_get_index',
    'firestore_list_indexes',
  ],
  [FirebaseService.Auth]: ['auth_get_users'],
  [FirebaseService.Storage]: ['storage_get_object_download_url'],
};

/**
 * The read that proves a Firebase Connection reaches what it was made for. The project lookup (`firebase_get_project`)
 * needs a Google Cloud permission a key with only product roles lacks, so a Connection that names a product is tested
 * with a read of that product. Auth and Storage have no cheap read of their own and keep the project lookup.
 */
function firebasePing(config: Record<string, unknown>, services: FirebaseService[]): Launch['ping'] {
  const project = str(config, 'project_id');
  if (services.includes(FirebaseService.RealtimeDatabase)) {
    // Without `databaseUrl`, `firebase mcp` builds the address with a path import it never resolves and throws
    // "Cannot read properties of undefined (reading 'join')". Failing that, the project's default address is read.
    return {
      tool: 'realtimedatabase_get_data',
      args: {
        path: '/ops-console-ping',
        databaseUrl: str(config, 'database_url') || `https://${project}-default-rtdb.us-central1.firebasedatabase.app`,
      },
    };
  }
  if (services.includes(FirebaseService.Firestore)) {
    return {
      tool: 'firestore_list_collections',
      args: { parent: `projects/${project}/databases/(default)/documents` },
    };
  }
  return undefined;
}

/** What the key file holds: the key's JSON, or the Secret reference it is read through when the server starts. */
const keyFile = (secret: string | null): string | undefined =>
  isReference(secret) ? secret : parseServiceAccount(secret ?? '')?.json;

/** A service-account key as the file Google's client libraries read; without one they use Application Default Credentials. */
function googleKey(secret: string | null): Record<string, string> {
  const key = keyFile(secret);
  return key ? { [`${FILE_PREFIX}key.json`]: key, GOOGLE_APPLICATION_CREDENTIALS: `${FILES_DIR}/key.json` } : {};
}

/** Google's MCP Toolbox on one of its prebuilt tool sets, over stdio. */
const TOOLBOX = 'npx -y @toolbox-sdk/server@latest --stdio --disable-version-check';

/**
 * A Recipe on the Toolbox. Below write, the server loads only the tools its allowlist file names
 * (`--allowlist-file`), so the write tools do not exist for the agent; the env sets the source's own read-only mode.
 */
function toolbox(spec: {
  prebuilt(config: Record<string, unknown>): string;
  env(config: Record<string, unknown>, write: boolean): Record<string, string>;
  readTools(config: Record<string, unknown>): string[];
  ping: Recipe['ping'];
}): Recipe {
  return {
    ping: spec.ping,
    checkSecret: (_config, secret) =>
      parseServiceAccount(secret) ? null : 'a Google Cloud service-account key, as JSON or base64',
    build({ config, secret, access }) {
      const write = access === AccessLevel.Write;
      const allowlist: Record<string, string> = write
        ? {}
        : {
            [`${FILE_PREFIX}allowlist.yaml`]: `tools:\n${spec
              .readTools(config)
              .map((tool) => `  - ${tool}\n`)
              .join('')}`,
          };
      return {
        target: `${TOOLBOX} --prebuilt ${spec.prebuilt(config)}${write ? '' : ` --allowlist-file ${FILES_DIR}/allowlist.yaml`}`,
        env: { ...spec.env(config, write), ...googleKey(secret), ...allowlist },
      };
    },
  };
}

/**
 * `mcp-confluent`'s config: one direct connection, `read_only` below write. A SASL user and secret sign in over TLS,
 * PLAIN unless the Connection names another mechanism. Strings are JSON, which YAML reads as quoted scalars.
 */
function kafkaYaml(config: Record<string, unknown>, secret: string | null, access: AccessLevel): string {
  const user = str(config, 'sasl_user');
  const mechanism = str(config, 'sasl_mechanism');
  const registry = str(config, 'schema_registry_url');
  const lines = [
    'connections:',
    '  kafka:',
    '    type: direct',
    `    read_only: ${access === AccessLevel.Write ? 'false' : 'true'}`,
    '    kafka:',
    `      bootstrap_servers: ${JSON.stringify(str(config, 'bootstrap_servers'))}`,
  ];
  if (user && secret) {
    lines.push(
      '      auth:',
      '        type: api_key',
      `        key: ${JSON.stringify(user)}`,
      `        secret: ${isReference(secret) ? SECRET_IN_JSON : JSON.stringify(secret)}`,
    );
    if (mechanism && mechanism.toUpperCase() !== 'PLAIN')
      lines.push('      extra_properties:', `        sasl.mechanisms: ${JSON.stringify(mechanism.toUpperCase())}`);
  }
  if (registry) lines.push('    schema_registry:', `      endpoint: ${JSON.stringify(registry)}`);
  return `${lines.join('\n')}\n`;
}

/** `snowflake-labs-mcp` at read: no object tools, and only statements that read, one per call. */
const SNOWFLAKE_READ = `other_services:
  object_manager: False
  query_manager: True
  semantic_manager: True
sql_statement_permissions:
  - Select: True
  - Describe: True
  - Show: True
  - Use: True
  - Unknown: False
`;

const SNOWFLAKE_WRITE = `other_services:
  object_manager: True
  query_manager: True
  semantic_manager: True
sql_statement_permissions:
  - All: True
`;

/** Run on every DuckDB connection at read: no file or network access, and no statement may turn it back on. */
const DUCKDB_LOCK = 'SET enable_external_access=false; SET lock_configuration=true;';

/**
 * `@database-mcp/libsql` on a Turso or sqld URL. It allows write alone: its read check lets `WITH … INSERT` through,
 * and sqld runs it.
 */
function libsql(): Recipe {
  return {
    ping: { tool: 'execute_sql', args: { sql: 'SELECT 1' } },
    build({ config, secret }) {
      return {
        target: 'npx -y @database-mcp/libsql@latest',
        env: {
          LIBSQL_URL: str(config, 'url'),
          ...(secret ? { LIBSQL_AUTH_TOKEN: secret } : {}),
          ALLOW_WRITE: 'true',
        },
      };
    },
  };
}

/** Every read tool of `firebase mcp`; a Dev tools write check lets these through. */
export const FIREBASE_READS: ReadonlySet<string> = new Set(Object.values(FIREBASE_READ_TOOLS).flat());

/**
 * One Recipe per catalog entry with a server, picked for how it enforces read-only; the entry names the package and the
 * Access Levels. Kafka has no server yet: null, so it can be saved with Access Level `none` and cannot be registered.
 */
const RECIPES: Record<ConnectionType, Recipe | null> = {
  postgres: dbhub((config, secret) => networkDsn('postgres', config, secret, 'disable')),
  // MySQL 8 signs in with caching_sha2_password, which over plain TCP needs a key dbhub will not fetch; TLS avoids it.
  mysql: dbhub((config, secret) => networkDsn('mysql', config, secret, 'require')),
  mariadb: dbhub((config, secret) => networkDsn('mariadb', config, secret)),
  sqlserver: dbhub((config, secret) => networkDsn('sqlserver', config, secret)),
  // dbhub opens the file read-only and sets `PRAGMA query_only` at read.
  sqlite: dbhub((config) => `sqlite://${str(config, 'path').replace(/%/g, '%25').replace(/\?/g, '%3F')}`),
  cockroachdb: dbhub((config, secret) => networkDsn('postgres', config, secret, 'disable')),
  // dbhub finds TiDB by its version and rolls back each read-only statement, as TiDB refuses a read-only transaction.
  tidb: dbhub((config, secret) => networkDsn('mysql', config, secret)),
  oceanbase: dbhub((config, secret) => networkDsn('mysql', config, secret)),
  pglite: dbhub((config, secret) => networkDsn('postgres', config, secret, 'disable')),
  starrocks: {
    ping: { tool: 'read_query', args: { query: 'select 1' } },
    // It asks for fastmcp>=2.14 but imports a module fastmcp 3 removed, so the 2.x line is pinned.
    build({ config, secret }) {
      return {
        target: 'uvx --from mcp-server-starrocks@latest --with fastmcp~=2.14 mcp-server-starrocks',
        env: {
          STARROCKS_HOST: str(config, 'host'),
          STARROCKS_PORT: str(config, 'port'),
          STARROCKS_USER: str(config, 'user'),
          ...(config.database ? { STARROCKS_DB: str(config, 'database') } : {}),
          ...(secret ? { STARROCKS_PASSWORD: secret } : {}),
        },
      };
    },
  },
  redshift: {
    ping: { tool: 'list_clusters', args: {} },
    // Read-only is the server's default: it screens each statement and runs it in `BEGIN READ ONLY` then `ROLLBACK`.
    build({ config, access }) {
      return {
        target: 'uvx --from awslabs.redshift-mcp-server@latest awslabs.redshift-mcp-server',
        env: {
          AWS_REGION: str(config, 'region'),
          ...(config.profile ? { AWS_PROFILE: str(config, 'profile') } : {}),
          ACCESS_MODE: access === AccessLevel.Write ? 'read-write' : 'read-only',
          FASTMCP_LOG_LEVEL: 'ERROR',
        },
      };
    },
  },
  databend: {
    ping: { tool: 'show_databases', args: {} },
    // Safe mode still writes to the agent's own sandbox objects, so the type allows write alone, and that turns it off.
    build({ config, secret }) {
      const tls = str(config, 'tls');
      const query = tls === '' || tls === 'disable' ? '?sslmode=disable' : '';
      return {
        target: 'uvx --from mcp-databend@latest mcp-databend',
        env: {
          DATABEND_DSN: `databend://${login(config, secret)}@${str(config, 'host')}:${str(config, 'port')}/${encodeURIComponent(str(config, 'database'))}${query}`,
          DATABEND_MCP_SAFE_MODE: 'false',
          ...byReference(secret),
        },
      };
    },
  },
  mongodb: {
    // Each tool names its connection; the one from MDB_MCP_CONNECTION_STRING is `preconfigured`.
    ping: { tool: 'list-databases', args: { connectionId: 'preconfigured' } },
    build({ secret, access }) {
      return {
        target: `npx -y mongodb-mcp-server@latest${access === AccessLevel.Write ? '' : ' --readOnly'}`,
        env: { MDB_MCP_CONNECTION_STRING: secret ?? '', MDB_MCP_TELEMETRY: 'disabled' },
      };
    },
  },
  redis: {
    ping: { tool: 'dbsize', args: {} },
    build({ config, secret }) {
      return {
        target: 'uvx --from redis-mcp-server@latest redis-mcp-server',
        env: {
          REDIS_HOST: str(config, 'host'),
          REDIS_PORT: str(config, 'port'),
          REDIS_DB: str(config, 'db_index'),
          ...(asksTls(config)
            ? { REDIS_SSL: 'true', REDIS_SSL_CERT_REQS: config.tls === 'verify-full' ? 'required' : 'none' }
            : {}),
          ...(secret ? { REDIS_PWD: secret } : {}),
        },
      };
    },
  },
  firebase: {
    ping: { tool: 'firebase_get_project', args: {} },
    // A Firebase secret is a service-account key for the Connection's own project.
    checkSecret(config, secret) {
      const key = parseServiceAccount(secret);
      if (!key) return 'a Firebase service-account key, as JSON or base64';
      if (key.project_id !== config.project_id)
        return `the key is for project ${key.project_id}, not ${String(config.project_id)}`;
      return null;
    },
    // `firebase mcp` reads its key from a file and its project from `.firebaserc`; both go in the launcher's private
    // folder. Read-only loads the read tools alone, so a write tool does not exist for the agent.
    build({ config, secret, access }) {
      const services = (config.services ?? []) as FirebaseService[];
      const pick =
        access === AccessLevel.Write
          ? `--only core,${services.map((service) => FIREBASE_FEATURES[service]).join(',')}`
          : `--tools ${[...FIREBASE_READ_TOOLS.core, ...services.flatMap((service) => FIREBASE_READ_TOOLS[service])].join(',')}`;
      return {
        ping: firebasePing(config, services),
        target: `npx -y firebase-tools@latest mcp --dir ${FILES_DIR} ${pick}`,
        env: {
          [`${FILE_PREFIX}key.json`]: keyFile(secret) ?? '',
          [`${FILE_PREFIX}.firebaserc`]: JSON.stringify({ projects: { default: str(config, 'project_id') } }),
          GOOGLE_APPLICATION_CREDENTIALS: `${FILES_DIR}/key.json`,
        },
      };
    },
  },
  clickhouse: {
    ping: { tool: 'list_databases', args: {} },
    build({ config, secret, access }) {
      return {
        target: 'uvx mcp-clickhouse',
        env: {
          CLICKHOUSE_HOST: str(config, 'host'),
          CLICKHOUSE_PORT: str(config, 'http_port'),
          CLICKHOUSE_USER: str(config, 'user'),
          CLICKHOUSE_DATABASE: str(config, 'database'),
          CLICKHOUSE_SECURE: String(asksTls(config)),
          CLICKHOUSE_VERIFY: String(config.tls === 'verify-full'),
          CLICKHOUSE_ALLOW_WRITE_ACCESS: access === AccessLevel.Write ? 'true' : 'false',
          ...(secret ? { CLICKHOUSE_PASSWORD: secret } : {}),
        },
      };
    },
  },
  // A `read_only` connection leaves out every tool not marked read-only: no create, delete, produce or config change.
  kafka: {
    ping: { tool: 'list-topics', args: {} },
    build({ config, secret, access }) {
      return {
        target: `npx -y @confluentinc/mcp-confluent@latest -c ${FILES_DIR}/config.yaml`,
        env: {
          [`${FILE_PREFIX}config.yaml`]: kafkaYaml(config, secret, access),
          DO_NOT_TRACK: 'true',
          ...byReference(secret),
        },
      };
    },
  },
  snowflake: {
    ping: { tool: 'run_snowflake_query', args: { statement: 'SELECT 1' } },
    // The service config sets which statement types run: sqlglot types each one and anything unlisted is refused.
    build({ config, secret, access }) {
      return {
        target: `uvx --from snowflake-labs-mcp@latest mcp-server-snowflake --service-config-file ${FILES_DIR}/snowflake.yaml`,
        env: {
          SNOWFLAKE_ACCOUNT: str(config, 'account'),
          SNOWFLAKE_USER: str(config, 'user'),
          SNOWFLAKE_PASSWORD: secret ?? '',
          ...(config.warehouse ? { SNOWFLAKE_WAREHOUSE: str(config, 'warehouse') } : {}),
          ...(config.role ? { SNOWFLAKE_ROLE: str(config, 'role') } : {}),
          [`${FILE_PREFIX}snowflake.yaml`]: access === AccessLevel.Write ? SNOWFLAKE_WRITE : SNOWFLAKE_READ,
        },
      };
    },
  },
  duckdb: {
    ping: { tool: 'execute_query', args: { sql: 'select 1' } },
    // Read-only alone still lets a query ATTACH another file read-write, COPY TO a file, or re-attach this one, so read
    // also turns file and network access off and locks the setting.
    build({ config, access }) {
      const mode = access === AccessLevel.Write ? ['--read-write'] : ['--init-sql', DUCKDB_LOCK];
      return {
        target: `uvx --from mcp-server-motherduck@latest ${joinCommand(['mcp-server-motherduck', '--db-path', str(config, 'path'), ...mode])}`,
        env: {},
      };
    },
  },
  motherduck: {
    ping: { tool: 'execute_query', args: { sql: 'select 1' } },
    // At read the server refuses a token that is not a read scaling one, whose replicas MotherDuck keeps read-only.
    build({ config, secret, access }) {
      return {
        target: `uvx --from mcp-server-motherduck@latest ${joinCommand(['mcp-server-motherduck', '--db-path', `md:${str(config, 'database')}`, ...(access === AccessLevel.Write ? ['--read-write'] : [])])}`,
        env: { motherduck_token: secret ?? '' },
      };
    },
  },
  influxdb: {
    ping: { tool: 'health_check', args: {} },
    // The `readonly` profile registers only the query and listing tools, and the query tools take one read statement.
    // Every variable it reads is set here, so a `.env` in its working folder cannot change the profile.
    build({ config, secret, access }) {
      return {
        target: 'npx -y @influxdata/influxdb3-mcp-server@latest',
        env: {
          INFLUX_DB_INSTANCE_URL: str(config, 'url'),
          INFLUX_DB_TOKEN: secret ?? '',
          INFLUX_DB_PRODUCT_TYPE: str(config, 'product') || 'core',
          INFLUX_MCP_TOOL_PROFILE: access === AccessLevel.Write ? 'readwrite' : 'readonly',
        },
      };
    },
  },
  turso: libsql(),
  libsql: libsql(),
  dynamodb: {
    ping: { tool: 'list_tables', args: {} },
    // `readonly` loads only list, describe, get, query and scan. Explicit keys would drop a session token, so the server
    // signs in through the profile or the default chain.
    build({ config, access }) {
      return {
        target: 'npx -y aws-dynamodb-mcp-server@latest',
        env: {
          AWS_REGION: str(config, 'region'),
          ...(config.profile ? { AWS_PROFILE: str(config, 'profile') } : {}),
          ...(config.endpoint ? { DYNAMODB_ENDPOINT: str(config, 'endpoint') } : {}),
          DYNAMODB_ENABLED_TOOL_GROUPS: access === AccessLevel.Write ? 'readonly,readwrite,admin' : 'readonly',
        },
      };
    },
  },
  d1: {
    ping: { tool: 'd1_list_databases', args: {} },
    // `run` takes the account from its argument and overwrites CLOUDFLARE_ACCOUNT_ID with it.
    build({ config, secret }) {
      return {
        target: `npx -y @cloudflare/mcp-server-cloudflare@latest ${joinCommand(['run', str(config, 'account_id')])}`,
        env: { CLOUDFLARE_API_TOKEN: secret ?? '' },
      };
    },
  },
  r2sql: null,
  trino: {
    ping: { tool: 'list_catalogs', args: {} },
    // Write alone: the read tool's check lets EXECUTE IMMEDIATE and COMMENT ON through.
    build({ config, secret }) {
      return {
        target: 'uvx --from trino-mcp@latest trino-mcp',
        env: {
          TRINO_HOST: str(config, 'host'),
          TRINO_PORT: str(config, 'port'),
          TRINO_USER: str(config, 'user'),
          ...(config.catalog ? { TRINO_CATALOG: str(config, 'catalog') } : {}),
          ...(config.schema ? { TRINO_SCHEMA: str(config, 'schema') } : {}),
          TRINO_HTTP_SCHEME: asksTls(config) ? 'https' : 'http',
          ...(secret ? { AUTH_METHOD: 'PASSWORD', TRINO_PASSWORD: secret } : { AUTH_METHOD: 'NONE' }),
          ALLOW_WRITE_QUERIES: 'true',
        },
      };
    },
  },
  presto: null,
  oracle: dbhub((config, secret) => networkDsn('oracle', config, secret), {
    tool: 'execute_sql',
    args: { sql: 'select 1 from dual' },
  }),
  hana: {
    ping: { tool: 'hana_test_connection', args: {} },
    // Write alone: its checks refuse only INSERT, UPDATE, DELETE and TRUNCATE, so all three are let through.
    build({ config, secret }) {
      const tls = str(config, 'tls');
      return {
        target: 'npx -y hana-mcp-server@latest',
        env: {
          HANA_HOST: str(config, 'host'),
          HANA_PORT: str(config, 'port'),
          HANA_USER: str(config, 'user'),
          HANA_PASSWORD: secret ?? '',
          ...(config.schema ? { HANA_SCHEMA: str(config, 'schema') } : {}),
          ...(tls === 'disable' ? { HANA_SSL: 'false', HANA_ENCRYPT: 'false' } : {}),
          ...(tls === 'require' ? { HANA_VALIDATE_CERT: 'false' } : {}),
          HANA_ALLOW_INSERT: 'true',
          HANA_ALLOW_UPDATE: 'true',
          HANA_ALLOW_DELETE: 'true',
        },
      };
    },
  },
  teradata: {
    ping: { tool: 'base_readQuery', args: { sql: 'SELECT 1' } },
    build({ config, secret }) {
      return {
        target: 'uvx --from teradata-mcp-server@latest teradata-mcp-server',
        env: {
          DATABASE_URI: `teradata://${login(config, secret)}@${str(config, 'host')}:${str(config, 'port')}/${encodeURIComponent(str(config, 'database'))}`,
          NO_FILE_LOGS: '1',
          ...byReference(secret),
        },
      };
    },
  },
  // Read loads no tool that changes data or schema, and each query must be one statement the server types as SELECT.
  dameng: {
    ping: { tool: 'dm_ping', args: {} },
    build({ config, secret, access }) {
      const write = access === AccessLevel.Write ? 'true' : 'false';
      return {
        target: 'npx -y mcp-server-dmdb@latest',
        env: {
          DM_HOST: str(config, 'host'),
          DM_PORT: str(config, 'port'),
          DM_USER: str(config, 'user'),
          DM_PASSWORD: secret ?? '',
          ...(config.schema ? { DM_SCHEMA: str(config, 'schema') } : {}),
          DM_ALLOW_WRITE: write,
          DM_ALLOW_DDL: write,
        },
      };
    },
  },
  kingbase: dbhub((config, secret) => networkDsn('postgres', config, secret, 'disable')),
  // `blocked` dry-runs each statement and refuses any whose type is not SELECT; the allowlist leaves out the analytics
  // tools, which build temporary models.
  bigquery: toolbox({
    prebuilt: () => 'bigquery',
    env: (config, write) => ({
      BIGQUERY_PROJECT: str(config, 'project_id'),
      ...(config.location ? { BIGQUERY_LOCATION: str(config, 'location') } : {}),
      BIGQUERY_WRITE_MODE: write ? 'allowed' : 'blocked',
    }),
    readTools: () => [
      'execute_sql',
      'list_dataset_ids',
      'list_table_ids',
      'get_dataset_info',
      'get_table_info',
      'search_catalog',
    ],
    ping: { tool: 'execute_sql', args: { sql: 'select 1' } },
  }),
  // `execute_sql_readonly` and the listings run in a single-use read-only transaction, which Spanner refuses DML in.
  spanner: toolbox({
    prebuilt: (config) => (config.dialect === 'postgresql' ? 'spanner-postgres' : 'spanner'),
    env: (config) => ({
      SPANNER_PROJECT: str(config, 'project_id'),
      SPANNER_INSTANCE: str(config, 'instance'),
      SPANNER_DATABASE: str(config, 'database'),
    }),
    readTools: (config) =>
      config.dialect === 'postgresql'
        ? ['execute_sql_readonly', 'list_tables']
        : ['execute_sql_readonly', 'list_tables', 'list_graphs'],
    ping: { tool: 'execute_sql_readonly', args: { sql: 'select 1' } },
  }),
};

export function launchFor(input: LaunchInput): Launch | null {
  return RECIPES[input.type]?.build(input) ?? null;
}

export function pingFor(type: ConnectionType): { tool: string; args: Record<string, unknown> } | null {
  return RECIPES[type]?.ping ?? null;
}

/** Why a given secret cannot be this Connection's, or null when it can. `read` runs only for a type that can tell. */
export async function secretProblem(
  type: ConnectionType,
  config: Record<string, unknown>,
  read: () => Promise<string>,
): Promise<string | null> {
  const check = RECIPES[type]?.checkSecret;
  return check ? check(config, await read()) : null;
}
