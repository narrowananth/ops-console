import path from 'node:path';
import {
  AccessLevel,
  CONNECTION_CATALOG,
  type ConnectionType,
  catalogEntry,
  importConnectionUrl,
  type ServerPackage,
  type WsEvent,
} from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SETUP_INSTRUCTIONS } from '../src/agent/setup-tools';
import { ConnectionsModule } from '../src/connections/connections.module';
import { launchFor, pingFor, secretProblem } from '../src/connections/launch';
import type { ServerInstaller } from '../src/connections/server-installer';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { type AgentDaemon, api, listen, startAgentDaemon, until } from './agent-fixtures';
import { FakeConnectionTester } from './fakes/connection-tester';
import { FakeProbe } from './fakes/probe';

const LAUNCH_DIR = path.resolve(import.meta.dirname, '../launch');

/** A config each type saves with, to launch its Recipe. */
const SAMPLES: Record<ConnectionType, Record<string, unknown>> = {
  postgres: { host: 'db.example.com', port: 5432, database: 'orders', user: 'reader' },
  mongodb: { database: 'orders' },
  redis: { host: 'redis.example.com', port: 6379, db_index: 0 },
  clickhouse: { host: 'ch.example.com', http_port: 8123, database: 'default', user: 'default' },
  firebase: { project_id: 'demo', services: ['firestore'] },
  kafka: { bootstrap_servers: 'k:9092', sasl_mechanism: '', schema_registry_url: '', kafbat_url: '' },
  mysql: { host: 'mysql.example.com', port: 3306, database: 'shop', user: 'reader' },
  mariadb: { host: 'maria.example.com', port: 3306, database: 'shop', user: 'reader' },
  sqlserver: { host: 'sql.example.com', port: 1433, database: 'shop', user: 'sa', tls: 'require' },
  sqlite: { path: '/Users/me/app.db' },
  cockroachdb: { host: 'crdb.example.com', port: 26257, database: 'defaultdb', user: 'root', tls: 'verify-full' },
  tidb: { host: 'tidb.example.com', port: 4000, database: 'test', user: 'root' },
  oceanbase: { host: 'ob.example.com', port: 2881, database: 'test', user: 'root@test' },
  starrocks: { host: 'fe.example.com', port: 9030, user: 'root' },
  redshift: { region: 'us-east-1', cluster: 'analytics', database: 'dev' },
  pglite: { host: 'localhost', port: 5432, database: 'postgres', user: 'postgres' },
  databend: { host: 'localhost', port: 8000, database: 'default', user: 'root' },
  bigquery: { project_id: 'demo', location: 'EU' },
  spanner: { project_id: 'demo', instance: 'main', database: 'orders' },
};

describe('the catalog', () => {
  it('gives every entry a unique id, a schema that takes its form fields, and a Recipe exactly when it has a server', () => {
    const ids = CONNECTION_CATALOG.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of CONNECTION_CATALOG) {
      expect(entry.config).toBeInstanceOf(z.ZodObject);
      const shape = Object.keys((entry.config as z.ZodObject).shape);
      expect(entry.fields.map((field) => field.key).sort(), entry.id).toEqual(shape.sort());
      expect(entry.config.safeParse(SAMPLES[entry.id]).success, entry.id).toBe(true);
      expect(entry.access, entry.id).toContain(AccessLevel.None);
      const launch = launchFor({
        type: entry.id,
        config: entry.config.parse(SAMPLES[entry.id]),
        secret: 'pw',
        access: AccessLevel.Write,
        launchDir: LAUNCH_DIR,
      });
      if (entry.server) {
        expect(launch?.target, entry.id).toContain(entry.server.package);
        expect(launch?.target.startsWith(entry.server.runner), entry.id).toBe(true);
        expect(pingFor(entry.id), entry.id).not.toBeNull();
        expect(entry.access, entry.id).toContain(AccessLevel.Write);
      } else {
        expect(launch, entry.id).toBeNull();
        expect(entry.access, entry.id).toEqual([AccessLevel.None]);
      }
      if (entry.access.length < 3) expect(entry.accessNote, entry.id).not.toBeNull();
    }
  });

  it('keeps read only on the types whose server enforces it at launch', () => {
    const readOnly = CONNECTION_CATALOG.filter((entry) => entry.access.includes(AccessLevel.Read)).map(
      (entry) => entry.id,
    );
    expect(readOnly).toEqual([
      'postgres',
      'mongodb',
      'clickhouse',
      'firebase',
      'mysql',
      'mariadb',
      'sqlserver',
      'sqlite',
      'cockroachdb',
      'tidb',
      'oceanbase',
      'redshift',
      'pglite',
      'bigquery',
      'spanner',
    ]);
  });

  it('puts the types in their Categories', () => {
    expect(Object.fromEntries(CONNECTION_CATALOG.map((entry) => [entry.id, entry.category]))).toEqual({
      postgres: 'relational',
      mongodb: 'key_value_document',
      redis: 'key_value_document',
      clickhouse: 'analytics',
      firebase: 'cloud',
      kafka: 'other',
      mysql: 'relational',
      mariadb: 'relational',
      sqlserver: 'relational',
      sqlite: 'files',
      cockroachdb: 'relational',
      tidb: 'relational',
      oceanbase: 'relational',
      starrocks: 'analytics',
      redshift: 'analytics',
      pglite: 'relational',
      databend: 'analytics',
      bigquery: 'analytics',
      spanner: 'cloud',
    });
  });

  it('tells the agent every type, its fields, its secret and why a level is missing', () => {
    for (const entry of CONNECTION_CATALOG) expect(SETUP_INSTRUCTIONS).toContain(`- ${entry.id} (${entry.name})`);
    expect(SETUP_INSTRUCTIONS).toContain('redis-mcp-server has no read-only mode');
    expect(SETUP_INSTRUCTIONS).toContain('mongodb+srv://');
    expect(SETUP_INSTRUCTIONS).toContain('- sqlite (SQLite): config path; secret: none;');
    expect(SETUP_INSTRUCTIONS).toContain('mcp-server-starrocks has no read-only mode');
  });
});

const READ_ONLY_TOML = path.join(LAUNCH_DIR, 'dbhub-readonly.toml');

const launchAt = (type: ConnectionType, access: AccessLevel, secret: string | null = 'p@ss') =>
  launchFor({ type, config: SAMPLES[type], secret, access, launchDir: LAUNCH_DIR });

describe('SQL wire databases', () => {
  it.each([
    ['mysql', 'mysql://reader:p%40ss@mysql.example.com:3306/shop?sslmode=require'],
    ['mariadb', 'mariadb://reader:p%40ss@maria.example.com:3306/shop'],
    ['sqlserver', 'sqlserver://sa:p%40ss@sql.example.com:1433/shop?sslmode=require'],
    ['sqlite', 'sqlite:///Users/me/app.db'],
    ['cockroachdb', 'postgres://root:p%40ss@crdb.example.com:26257/defaultdb?sslmode=verify-full'],
    ['tidb', 'mysql://root:p%40ss@tidb.example.com:4000/test'],
    ['oceanbase', 'mysql://root%40test:p%40ss@ob.example.com:2881/test'],
    ['pglite', 'postgres://postgres:p%40ss@localhost:5432/postgres?sslmode=disable'],
  ] as const)('starts %s on dbhub, read-only through its TOML unless the Access Level is write', (type, dsn) => {
    const read = launchAt(type, AccessLevel.Read);
    expect(read?.env).toEqual({ DSN: dsn });
    expect(read?.target).toBe(`npx -y @bytebase/dbhub@latest --transport stdio --config ${READ_ONLY_TOML}`);
    expect(launchAt(type, AccessLevel.Write)?.target).toBe('npx -y @bytebase/dbhub@latest --transport stdio');
    expect(pingFor(type)).toEqual({ tool: 'execute_sql', args: { sql: 'select 1' } });
  });

  it('escapes the characters dbhub reads in a SQLite path', () => {
    const launch = launchFor({
      type: 'sqlite',
      config: { path: '/tmp/100% sure?.db' },
      secret: null,
      access: AccessLevel.Read,
      launchDir: LAUNCH_DIR,
    });
    expect(launch?.env.DSN).toBe('sqlite:///tmp/100%25 sure%3F.db');
  });

  it('starts StarRocks and Databend with write on, the only level besides none they allow', () => {
    expect(launchAt('starrocks', AccessLevel.Write)).toEqual({
      target: 'uvx --from mcp-server-starrocks@latest --with fastmcp~=2.14 mcp-server-starrocks',
      env: {
        STARROCKS_HOST: 'fe.example.com',
        STARROCKS_PORT: '9030',
        STARROCKS_USER: 'root',
        STARROCKS_PASSWORD: 'p@ss',
      },
    });
    expect(pingFor('starrocks')).toEqual({ tool: 'read_query', args: { query: 'select 1' } });
    expect(launchAt('databend', AccessLevel.Write)).toEqual({
      target: 'uvx --from mcp-databend@latest mcp-databend',
      env: {
        DATABEND_DSN: 'databend://root:p%40ss@localhost:8000/default?sslmode=disable',
        DATABEND_MCP_SAFE_MODE: 'false',
      },
    });
    for (const type of ['starrocks', 'databend'] as const) {
      expect(catalogEntry(type).access).toEqual([AccessLevel.None, AccessLevel.Write]);
      expect(catalogEntry(type).accessNote).toMatch(/read and write or nothing/);
    }
  });

  it('starts Redshift read-only unless the Access Level is write, signed in by the AWS profile', () => {
    expect(launchAt('redshift', AccessLevel.Read, null)).toEqual({
      target: 'uvx --from awslabs.redshift-mcp-server@latest awslabs.redshift-mcp-server',
      env: { AWS_REGION: 'us-east-1', ACCESS_MODE: 'read-only', FASTMCP_LOG_LEVEL: 'ERROR' },
    });
    const write = launchFor({
      type: 'redshift',
      config: { ...SAMPLES.redshift, profile: 'analytics' },
      secret: null,
      access: AccessLevel.Write,
      launchDir: LAUNCH_DIR,
    });
    expect(write?.env).toMatchObject({ AWS_PROFILE: 'analytics', ACCESS_MODE: 'read-write' });
    expect(pingFor('redshift')).toEqual({ tool: 'list_clusters', args: {} });
  });

  it('refuses a SQLite path the daemon could not open from any folder', () => {
    const sqlite = catalogEntry('sqlite').config;
    expect(sqlite.safeParse({ path: 'app.db' }).success).toBe(false);
    expect(sqlite.safeParse({ path: '~/app.db' }).success).toBe(true);
    expect(sqlite.safeParse({ path: 'C:\\data\\app.db' }).success).toBe(true);
    expect(catalogEntry('mysql').config.safeParse({ ...SAMPLES.mysql, tls: 'prefer' }).success).toBe(false);
  });

  it.each([
    [
      'mysql://app:pw@mysql.example.com/shop?sslmode=require',
      'mysql',
      { host: 'mysql.example.com', port: 3306, database: 'shop', user: 'app', tls: 'require' },
      'pw',
    ],
    [
      'mariadb://maria.example.com:3307/shop',
      'mariadb',
      { host: 'maria.example.com', port: 3307, database: 'shop', user: 'root' },
    ],
    [
      'mssql://sa:pw@sql.example.com',
      'sqlserver',
      { host: 'sql.example.com', port: 1433, database: 'master', user: 'sa' },
      'pw',
    ],
    [
      'cockroachdb://max@crdb.example.com/bank?sslmode=verify-full',
      'cockroachdb',
      { host: 'crdb.example.com', port: 26257, database: 'bank', user: 'max', tls: 'verify-full' },
    ],
    ['tidb://tidb.example.com', 'tidb', { host: 'tidb.example.com', port: 4000, database: 'test', user: 'root' }],
    [
      'oceanbase://root%40sales:pw@ob.example.com/crm',
      'oceanbase',
      { host: 'ob.example.com', port: 2881, database: 'crm', user: 'root@sales' },
      'pw',
    ],
    [
      'starrocks://fe.example.com/sales',
      'starrocks',
      { host: 'fe.example.com', port: 9030, database: 'sales', user: 'root' },
    ],
    ['pglite://localhost', 'pglite', { host: 'localhost', port: 5432, database: 'postgres', user: 'postgres' }],
    [
      'databend://root:@localhost/default',
      'databend',
      { host: 'localhost', port: 8000, database: 'default', user: 'root' },
    ],
    [
      'redshift://admin@analytics.abc123.us-east-1.redshift.amazonaws.com:5439/sales',
      'redshift',
      { region: 'us-east-1', cluster: 'analytics', database: 'sales' },
    ],
    [
      'redshift://wg.123456789012.eu-west-2.redshift-serverless.amazonaws.com:5439',
      'redshift',
      { region: 'eu-west-2', cluster: 'wg', database: 'dev' },
    ],
    ['sqlite:///Users/me/app.db', 'sqlite', { path: '/Users/me/app.db' }],
    ['sqlite:/Users/me/my%20app.db', 'sqlite', { path: '/Users/me/my app.db' }],
    ['sqlite3://~/app.db', 'sqlite', { path: '~/app.db' }],
  ])('imports %s', (url, type, config, secret?: string) => {
    expect(importConnectionUrl(url)).toEqual({ type, config, ...(secret ? { secret } : {}) });
  });
});

const KEY = JSON.stringify({ project_id: 'demo', client_email: 'reader@demo.iam.example.com', private_key: 'k' });
const TOOLBOX = 'npx -y @toolbox-sdk/server@latest --stdio --disable-version-check';

describe('Google Cloud databases on the MCP Toolbox', () => {
  it('starts BigQuery with writes blocked and only the data tools below write, and everything at write', () => {
    expect(launchAt('bigquery', AccessLevel.Read, null)).toEqual({
      target: `${TOOLBOX} --prebuilt bigquery --allowlist-file {{files}}/allowlist.yaml`,
      env: {
        BIGQUERY_PROJECT: 'demo',
        BIGQUERY_LOCATION: 'EU',
        BIGQUERY_WRITE_MODE: 'blocked',
        '@file:allowlist.yaml':
          'tools:\n  - execute_sql\n  - list_dataset_ids\n  - list_table_ids\n  - get_dataset_info\n  - get_table_info\n  - search_catalog\n',
      },
    });
    expect(launchAt('bigquery', AccessLevel.Write, null)).toEqual({
      target: `${TOOLBOX} --prebuilt bigquery`,
      env: { BIGQUERY_PROJECT: 'demo', BIGQUERY_LOCATION: 'EU', BIGQUERY_WRITE_MODE: 'allowed' },
    });
    expect(pingFor('bigquery')).toEqual({ tool: 'execute_sql', args: { sql: 'select 1' } });
  });

  it('starts Spanner on the read-only SQL tool and the listings below write, for either dialect', () => {
    const read = launchAt('spanner', AccessLevel.Read, null);
    expect(read?.target).toBe(`${TOOLBOX} --prebuilt spanner --allowlist-file {{files}}/allowlist.yaml`);
    expect(read?.env).toEqual({
      SPANNER_PROJECT: 'demo',
      SPANNER_INSTANCE: 'main',
      SPANNER_DATABASE: 'orders',
      '@file:allowlist.yaml': 'tools:\n  - execute_sql_readonly\n  - list_tables\n  - list_graphs\n',
    });
    const postgres = launchFor({
      type: 'spanner',
      config: { ...SAMPLES.spanner, dialect: 'postgresql' },
      secret: null,
      access: AccessLevel.Read,
      launchDir: LAUNCH_DIR,
    });
    expect(postgres?.target).toContain('--prebuilt spanner-postgres ');
    expect(postgres?.env['@file:allowlist.yaml']).toBe('tools:\n  - execute_sql_readonly\n  - list_tables\n');
    expect(launchAt('spanner', AccessLevel.Write, null)?.target).toBe(`${TOOLBOX} --prebuilt spanner`);
    expect(pingFor('spanner')).toEqual({ tool: 'execute_sql_readonly', args: { sql: 'select 1' } });
  });

  it('writes a service-account key to a file the client libraries read, and refuses a secret that is not one', () => {
    const launch = launchAt('bigquery', AccessLevel.Read, Buffer.from(KEY).toString('base64'));
    expect(launch?.env).toMatchObject({
      '@file:key.json': KEY,
      GOOGLE_APPLICATION_CREDENTIALS: '{{files}}/key.json',
    });
    expect(secretProblem('spanner', SAMPLES.spanner, KEY)).toBeNull();
    expect(secretProblem('bigquery', SAMPLES.bigquery, 'hunter2')).toMatch(/service-account key/);
  });

  it.each([
    ['bigquery://demo-123/sales?location=EU', 'bigquery', { project_id: 'demo-123', location: 'EU' }],
    [
      'spanner+spanner:///projects/demo/instances/main/databases/orders',
      'spanner',
      { project_id: 'demo', instance: 'main', database: 'orders' },
    ],
    [
      'spanner://projects/demo/instances/main/databases/orders',
      'spanner',
      { project_id: 'demo', instance: 'main', database: 'orders' },
    ],
  ])('imports %s', (url, type, config) => {
    expect(importConnectionUrl(url)).toEqual({ type, config });
  });
});

describe('Import from URL', () => {
  it('reads a Postgres URL, decoding the login, and takes the usual port when none is given', () => {
    expect(importConnectionUrl('postgresql://reader:p%40ss@db.example.com:6543/orders?sslmode=require')).toEqual({
      type: 'postgres',
      config: { host: 'db.example.com', port: 6543, database: 'orders', user: 'reader' },
      secret: 'p@ss',
    });
    expect(importConnectionUrl('postgres://reader@[::1]/orders')).toEqual({
      type: 'postgres',
      config: { host: '::1', port: 5432, database: 'orders', user: 'reader' },
    });
  });

  it('keeps a whole MongoDB URL, several hosts included, as the secret', () => {
    const url = 'mongodb+srv://app:pw@cluster0.example.net/shop?retryWrites=true';
    expect(importConnectionUrl(url)).toEqual({ type: 'mongodb', config: { database: 'shop' }, secret: url });
    const many = 'mongodb://a.example.com:27017,b.example.com:27017/shop';
    expect(importConnectionUrl(many)).toEqual({ type: 'mongodb', config: { database: 'shop' }, secret: many });
  });

  it('reads Redis, ClickHouse and Kafka URLs', () => {
    expect(importConnectionUrl('rediss://:secret@cache.example.com:6380/2')).toEqual({
      type: 'redis',
      config: { host: 'cache.example.com', port: 6380, db_index: 2 },
      secret: 'secret',
    });
    expect(importConnectionUrl('clickhouse://ch.example.com')).toEqual({
      type: 'clickhouse',
      config: { host: 'ch.example.com', http_port: 8123, database: 'default', user: 'default' },
    });
    expect(importConnectionUrl('kafka://b1.example.com,b2.example.com:9093?sasl_mechanism=PLAIN')).toEqual({
      type: 'kafka',
      config: {
        bootstrap_servers: 'b1.example.com:9092,b2.example.com:9093',
        sasl_mechanism: 'PLAIN',
        schema_registry_url: '',
        kafbat_url: '',
      },
    });
  });

  it('says when no type reads the scheme, or the text is no URL', () => {
    expect(importConnectionUrl('oracle://system@localhost:1521/XE')).toEqual({
      error: 'No Connection type reads oracle:// yet.',
    });
    expect(importConnectionUrl('db.example.com')).toHaveProperty('error');
    expect(importConnectionUrl('postgres://db.example.com:port/x')).toHaveProperty('error');
  });
});

/** Installs on cue: each install waits until the test ends it. */
class FakeInstaller implements ServerInstaller {
  readonly there = new Set<string>(['@bytebase/dbhub']);
  readonly asked: string[] = [];
  private finish: ((error?: Error) => void) | null = null;
  private line: ((line: string) => void) | null = null;

  async installed(server: ServerPackage): Promise<boolean> {
    return this.there.has(server.package);
  }

  install(server: ServerPackage, onLine: (line: string) => void): Promise<void> {
    this.asked.push(server.package);
    this.line = onLine;
    return new Promise((resolve, reject) => {
      this.finish = (error) => {
        if (error) reject(error);
        else {
          this.there.add(server.package);
          resolve();
        }
      };
    });
  }

  say(line: string): void {
    this.line?.(line);
  }

  end(error?: Error): void {
    this.finish?.(error);
  }
}

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start() {
  const installer = new FakeInstaller();
  const daemon = await startAgentDaemon({
    modules: [
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console/bin/ops-console' }),
      ConnectionsModule.forRoot({ tester: new FakeConnectionTester(), launchDir: LAUNCH_DIR, installer }),
    ],
  });
  running.push(daemon);
  return { daemon, installer };
}

const installs = (events: WsEvent[]) =>
  events.flatMap((event) => (event.event === 'connection_type.install' ? [event.data] : []));

describe('install on demand', () => {
  it('lists each type with its install state, and none for a type with no server', async () => {
    const { daemon } = await start();
    const { body } = await api(daemon).get('/connection-types');
    const by = Object.fromEntries(body.data.map((one: { id: string; install: string }) => [one.id, one.install]));
    expect(by).toMatchObject({
      postgres: 'installed',
      mysql: 'installed',
      sqlite: 'installed',
      mongodb: 'missing',
      redis: 'missing',
      clickhouse: 'missing',
      firebase: 'missing',
      starrocks: 'missing',
      redshift: 'missing',
      kafka: 'none',
    });
    expect(body.data[0]).toMatchObject({ server: { runner: 'npx', package: '@bytebase/dbhub' }, detail: null });
  });

  it('installs in the background with its lines, joins a second ask, and ends installed', async () => {
    const { daemon, installer } = await start();
    const { events, close } = await listen(daemon);
    const first = await api(daemon).post('/connection-types/mongodb/install');
    expect(first.status).toBe(202);
    expect(first.body.data).toMatchObject({ id: 'mongodb', install: 'installing' });
    expect((await api(daemon).post('/connection-types/mongodb/install')).body.data.install).toBe('installing');
    expect(installer.asked).toEqual(['mongodb-mcp-server']);
    installer.say('added 120 packages');
    await until(
      () => installs(events),
      (seen) => seen.some((one) => one.output.includes('added 120 packages')),
      'the line',
    );
    installer.end();
    await until(
      () => installs(events),
      (seen) => seen.at(-1)?.install === 'installed',
      'the end',
    );
    close();
    const listed = (await api(daemon).get('/connection-types')).body.data;
    expect(listed.find((one: { id: string }) => one.id === 'mongodb')).toMatchObject({
      install: 'installed',
      output: [],
    });
  });

  it('ends failed with the reason and its lines, and installs again when asked', async () => {
    const { daemon, installer } = await start();
    await api(daemon).post('/connection-types/redis/install');
    installer.say('Resolving redis-mcp-server');
    installer.end(new Error('uv is not installed: brew install uv'));
    await until(
      async () =>
        (await api(daemon).get('/connection-types')).body.data.find((one: { id: string }) => one.id === 'redis'),
      (redis) => redis.install === 'failed',
      'the failure',
    );
    const redis = (await api(daemon).get('/connection-types')).body.data.find(
      (one: { id: string }) => one.id === 'redis',
    );
    expect(redis).toMatchObject({
      detail: 'uv is not installed: brew install uv',
      output: ['Resolving redis-mcp-server'],
    });
    expect((await api(daemon).post('/connection-types/redis/install')).body.data.install).toBe('installing');
    expect(installer.asked).toEqual(['redis-mcp-server', 'redis-mcp-server']);
  });

  it('shares one install among the types that start the same package', async () => {
    const { daemon, installer } = await start();
    installer.there.delete('@bytebase/dbhub');
    const states = async () =>
      Object.fromEntries(
        (await api(daemon).get('/connection-types')).body.data.map((one: { id: string; install: string }) => [
          one.id,
          one.install,
        ]),
      );
    expect(await states()).toMatchObject({ postgres: 'missing', mysql: 'missing', sqlite: 'missing' });
    await api(daemon).post('/connection-types/mysql/install');
    expect((await api(daemon).post('/connection-types/sqlite/install')).body.data.install).toBe('installing');
    expect(installer.asked).toEqual(['@bytebase/dbhub']);
    expect(await states()).toMatchObject({ postgres: 'installing', tidb: 'installing', redis: 'missing' });
    installer.end();
    await until(states, (now) => now.pglite === 'installed', 'the shared install');
    expect(await states()).toMatchObject({ postgres: 'installed', mysql: 'installed', sqlserver: 'installed' });
  });

  it('refuses a type with no server and an unknown id', async () => {
    const { daemon } = await start();
    const kafka = await api(daemon).post('/connection-types/kafka/install');
    expect(kafka.status).toBe(400);
    expect(kafka.body.error.message).toContain('no MCP server');
    expect((await api(daemon).post('/connection-types/oracle/install')).status).toBe(404);
  });
});
