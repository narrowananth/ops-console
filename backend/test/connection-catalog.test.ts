import path from 'node:path';
import {
  AccessLevel,
  CONNECTION_CATALOG,
  type ConnectionType,
  importConnectionUrl,
  type ServerPackage,
  type WsEvent,
} from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SETUP_INSTRUCTIONS } from '../src/agent/setup-tools';
import { ConnectionsModule } from '../src/connections/connections.module';
import { launchFor, pingFor } from '../src/connections/launch';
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
    expect(readOnly).toEqual(['postgres', 'mongodb', 'clickhouse', 'firebase']);
  });

  it('puts the six types in their Categories', () => {
    expect(Object.fromEntries(CONNECTION_CATALOG.map((entry) => [entry.id, entry.category]))).toEqual({
      postgres: 'relational',
      mongodb: 'key_value_document',
      redis: 'key_value_document',
      clickhouse: 'analytics',
      firebase: 'cloud',
      kafka: 'other',
    });
  });

  it('tells the agent every type, its fields, its secret and why a level is missing', () => {
    for (const entry of CONNECTION_CATALOG) expect(SETUP_INSTRUCTIONS).toContain(`- ${entry.id} (${entry.name})`);
    expect(SETUP_INSTRUCTIONS).toContain('redis-mcp-server has no read-only mode');
    expect(SETUP_INSTRUCTIONS).toContain('mongodb+srv://');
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
    expect(importConnectionUrl('mysql://root@localhost:3306/app')).toEqual({
      error: 'No Connection type reads mysql:// yet.',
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
    expect(by).toEqual({
      postgres: 'installed',
      mongodb: 'missing',
      redis: 'missing',
      clickhouse: 'missing',
      firebase: 'missing',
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

  it('refuses a type with no server and an unknown id', async () => {
    const { daemon } = await start();
    const kafka = await api(daemon).post('/connection-types/kafka/install');
    expect(kafka.status).toBe(400);
    expect(kafka.body.error.message).toContain('no MCP server');
    expect((await api(daemon).post('/connection-types/mysql/install')).status).toBe(404);
  });
});
