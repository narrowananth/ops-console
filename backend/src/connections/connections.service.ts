import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  AccessLevel,
  CheckTarget,
  type Connection,
  type ConnectionTestResult,
  ConnectionType,
  type CreateConnection,
  connectionConfigSchemas,
  ErrorCode,
  HealthStatus,
  SECRET_REQUIRED,
  type UpdateConnection,
} from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { ConnectionLookup } from '../agent/connection-lookup';
import { bounded } from '../common/bounded';
import { ApiError, validationFailed } from '../common/errors';
import { mergeConfig } from '../common/merge-config';
import { connections } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { KEYCHAIN, type Keychain } from '../keychain/keychain';
import { ConnectionServers, McpServersService } from '../mcp/mcp-servers.service';
import { CONNECTION_TESTER, type ConnectionTester } from './connection-tester';
import { hasServer, type Launch, launchFor, parseServiceAccount, supportsReadOnly } from './launch';

type Row = typeof connections.$inferSelect;

/** The Connection's own secret. The launch env vars the server reads sit under the MCP server's Keychain key. */
const secretKey = (id: string) => `connection:${id}`;

/** A registration still queued this long after a stop is left for the next save. */
const STOP_WAIT_MS = 5_000;

/** The folder of launch config files shipped with the app. */
export const LAUNCH_DIR = Symbol('LAUNCH_DIR');

@Injectable()
export class ConnectionsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('connections');
  /**
   * Claude Code registrations, one at a time and in order. Each runs `claude mcp` once per account, near a second
   * apiece, so a create, edit or delete answers before it and the work goes on here.
   */
  private queue: Promise<void> = Promise.resolve();
  /** Names whose server is queued to go, so a Connection can take one again at once. */
  private readonly leaving = new Set<string>();
  /** Ids of the Connections whose secret the Keychain holds. Every write to `connection:<id>` goes through this service. */
  private readonly stored = new Set<string>();
  private storedRead: Promise<void> | null = null;
  /** Checks and tests the operator started, still running. */
  private operatorWork = 0;
  /** Connections checked again after a failed call, while that check runs: one at a time each. */
  private readonly rechecking = new Set<string>();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(KEYCHAIN) private readonly keychain: Keychain,
    @Inject(CONNECTION_TESTER) private readonly tester: ConnectionTester,
    @Inject(McpServersService) private readonly mcp: McpServersService,
    @Inject(ConnectionServers) private readonly servers: ConnectionServers,
    @Inject(LAUNCH_DIR) private readonly launchDir: string,
    @Inject(ConnectionLookup) private readonly lookup: ConnectionLookup,
  ) {}

  onModuleInit(): void {
    this.servers.use(() => this.rows().map((row) => row.name));
    // The runtime ties an MCP tool call to the Connection whose server it is, and reports a failed one back.
    this.lookup.use((server) => {
      const row = this.store.db.select().from(connections).where(eq(connections.name, server)).get();
      return row ? { id: row.id, name: row.name, type: row.type, access: row.access } : null;
    });
    this.lookup.onFailure((id) => this.recheck(id));
  }

  /** The Connection with this name; a 404 names the ones there are. */
  named(name: string): Connection {
    const row = this.rows().find((candidate) => candidate.name === name);
    if (row) return this.view(row);
    const names = this.rows().map((candidate) => candidate.name);
    throw new ApiError(
      404,
      ErrorCode.NotFound,
      `no Connection named ${name}; the Connections are ${names.length > 0 ? names.join(', ') : 'none'}`,
    );
  }

  /** A call to the Connection's server failed: the scheduled kind of check runs again, once at a time. */
  private recheck(id: string): void {
    if (this.rechecking.has(id) || !this.store.db.select().from(connections).where(eq(connections.id, id)).get())
      return;
    this.rechecking.add(id);
    void this.check(id, { scheduled: true })
      .catch((error) => this.logger.warn(`checking connection ${id} again failed: ${String(error)}`))
      .finally(() => this.rechecking.delete(id));
  }

  async onModuleDestroy(): Promise<void> {
    this.mcp.abortInFlight();
    // A registration still queued after this is left: the Connection shows it as not registered until it is saved again.
    await bounded(this.settled(), STOP_WAIT_MS);
    await bounded(this.tester.close?.() ?? Promise.resolve(), STOP_WAIT_MS);
  }

  /** Whether an operator's check, test or registration is running, so scheduled checks can wait their turn. */
  busy(): boolean {
    return this.operatorWork > 0 || this.leaving.size > 0;
  }

  /** Resolves once every queued registration has run. */
  async settled(): Promise<void> {
    await this.queue;
  }

  async list(): Promise<{ data: Connection[]; meta: { next_cursor: null } }> {
    await this.readStored();
    return { data: this.rows().map((row) => this.view(row)), meta: { next_cursor: null } };
  }

  async get(id: string): Promise<Connection> {
    await this.readStored();
    return this.view(this.row(id));
  }

  private async saveSecret(id: string, secret: string): Promise<void> {
    await this.keychain.set(secretKey(id), secret);
    this.stored.add(id);
  }

  /** Reads which Connections have a secret from the Keychain once; after that the writes keep the set. */
  private readStored(): Promise<void> {
    this.storedRead ??= Promise.all(
      this.rows().map(async (row) => {
        if ((await this.keychain.get(secretKey(row.id))) !== null) this.stored.add(row.id);
      }),
    ).then(
      () => {},
      (error: unknown) => {
        this.storedRead = null;
        throw error;
      },
    );
    return this.storedRead;
  }

  async create(body: CreateConnection): Promise<Connection> {
    const config = this.validConfig(body.type, body.config);
    if (SECRET_REQUIRED.includes(body.type) && !body.secret) throw validationFailed('invalid body: secret');
    this.checkKey(body.type, config, body.secret ?? null);
    if (await this.taken(body.name)) throw new ApiError(409, ErrorCode.Duplicate, `${body.name} is already used`);
    const access = this.accessFor(body.type, body.access);
    const id = crypto.randomUUID();
    if (body.secret) await this.saveSecret(id, body.secret);
    this.store.write((tx) => {
      tx.insert(connections)
        .values({ id, name: body.name, type: body.type, access, config: JSON.stringify(config) })
        .run();
    });
    const secret = body.secret ?? null;
    this.sync(id, body.name, async () => {
      await this.register(body.name, { type: body.type, config, secret, access });
      void this.check(id).catch((error) => this.logger.warn(`checking ${body.name} failed: ${String(error)}`));
    });
    return this.get(id);
  }

  async update(id: string, body: UpdateConnection): Promise<Connection> {
    const row = this.row(id);
    const config =
      body.config === undefined
        ? (JSON.parse(row.config) as Record<string, unknown>)
        : this.validConfig(row.type, mergeConfig(JSON.parse(row.config) as Record<string, unknown>, body.config));
    const access = body.access ?? row.access;
    if (body.access !== undefined) this.accessFor(row.type, access);
    const name = body.name ?? row.name;
    if (name !== row.name && (await this.taken(name)))
      throw new ApiError(409, ErrorCode.Duplicate, `${name} is already used`);
    const secret = body.secret ?? (await this.keychain.get(secretKey(id)));
    if (body.secret !== undefined || body.config !== undefined) this.checkKey(row.type, config, secret);
    const changed = [body.name, body.access, body.config, body.secret].some((value) => value !== undefined);
    if (body.secret) await this.saveSecret(id, body.secret);
    if (changed) {
      await this.tester.forget?.(id);
      if (name !== row.name) this.leave(row.name);
      // As after a create: the changed Connection is checked again, so an old failure clears once it answers.
      this.sync(id, name, async () => {
        await this.register(name, { type: row.type, config, secret, access });
        void this.check(id).catch((error) => this.logger.warn(`checking ${name} failed: ${String(error)}`));
      });
    }
    this.store.write((tx) => {
      tx.update(connections)
        .set({ name, access, config: JSON.stringify(config) })
        .where(eq(connections.id, id))
        .run();
    });
    return this.get(id);
  }

  async remove(id: string): Promise<void> {
    const row = this.row(id);
    await this.keychain.delete(secretKey(id));
    this.stored.delete(id);
    await this.tester.forget?.(id);
    this.store.write((tx, emit) => {
      tx.delete(connections).where(eq(connections.id, id)).run();
      emit('connection.removed', { id });
    });
    this.leave(row.name);
  }

  /** Used by a Connection, or by an MCP Server that is not on its way out. */
  private async taken(name: string): Promise<boolean> {
    if (this.rows().some((row) => row.name === name)) return true;
    return !this.leaving.has(name) && (await this.mcp.exists(name));
  }

  private leave(name: string): void {
    this.leaving.add(name);
    this.sync(null, name, async () => {
      // A Connection that took the name again while this waited has registered it already.
      if (!this.rows().some((row) => row.name === name)) await this.mcp.unregisterConnectionServer(name);
      this.leaving.delete(name);
    });
  }

  /** Queues a registration. A failure shows on the Connection as a failed check, with what Claude Code said. */
  private sync(id: string | null, name: string, work: () => Promise<void>): void {
    this.queue = this.queue.then(work).catch((error) => {
      this.logger.warn(`registering ${name} with Claude Code failed: ${String(error)}`);
      if (id === null || !this.store.db.select().from(connections).where(eq(connections.id, id)).get()) return;
      const detail = `not added to Claude Code: ${error instanceof Error ? error.message : String(error)}`;
      this.store.write((tx, emit) => {
        tx.update(connections)
          .set({ status: HealthStatus.Fail, statusDetail: detail, lastCheckedAt: new Date().toISOString() })
          .where(eq(connections.id, id))
          .run();
        emit('connection.checked', {
          target: CheckTarget.Connection,
          id,
          status: HealthStatus.Fail,
          detail,
          latency_ms: null,
        });
      });
    });
  }

  /** Starts the server with the given secret held in memory and runs one read. Nothing is stored. */
  async test(
    type: ConnectionType,
    rawConfig: Record<string, unknown>,
    secret: string | null,
    pool?: string,
  ): Promise<ConnectionTestResult> {
    const config = this.validConfig(type, rawConfig);
    this.checkKey(type, config, secret);
    const launch = launchFor({ type, config, secret, access: AccessLevel.Read, launchDir: this.launchDir });
    if (!launch) return { status: HealthStatus.Fail, latency_ms: null, detail: `no MCP server for ${type}` };
    return this.tester.run(type, launch, pool);
  }

  /**
   * Tests an edit before it is saved: the merged config, and the new secret or else the stored one. Nothing is stored.
   */
  async testChange(id: string, body: UpdateConnection): Promise<ConnectionTestResult> {
    const row = this.row(id);
    const stored = JSON.parse(row.config) as Record<string, unknown>;
    const config = body.config === undefined ? stored : mergeConfig(stored, body.config);
    return this.test(row.type, config, body.secret ?? (await this.keychain.get(secretKey(id))));
  }

  /** The same test with the stored secret; records the result. `scheduled` is the health watch, which waits for the operator's own work. */
  async check(id: string, options: { scheduled?: boolean } = {}) {
    if (options.scheduled) return this.checked(id);
    this.operatorWork += 1;
    try {
      return await this.checked(id);
    } finally {
      this.operatorWork -= 1;
    }
  }

  private async checked(id: string) {
    const row = this.row(id);
    const secret = await this.keychain.get(secretKey(id));
    // A server started with no password or key falls back to whatever the machine has, such as a Firebase CLI login,
    // and fails with that tool's own words. Say what is wrong here instead.
    const result =
      secret === null && SECRET_REQUIRED.includes(row.type)
        ? {
            status: HealthStatus.Auth,
            latency_ms: null,
            detail:
              'The saved password or key for this Connection is missing from the Keychain. Edit it and enter it again.',
          }
        : await this.test(row.type, JSON.parse(row.config) as Record<string, unknown>, secret, id);
    const at = new Date().toISOString();
    this.store.write((tx, emit) => {
      tx.update(connections)
        .set({ status: result.status, statusDetail: result.detail, latencyMs: result.latency_ms, lastCheckedAt: at })
        .where(eq(connections.id, id))
        .run();
      emit('connection.checked', {
        target: CheckTarget.Connection,
        id,
        status: result.status,
        detail: result.detail,
        latency_ms: result.latency_ms,
      });
    });
    return { status: result.status, status_detail: result.detail, latency_ms: result.latency_ms, last_checked_at: at };
  }

  /** A Connection with Access Level `none` is not registered, so no agent session can reach it. */
  private async register(
    name: string,
    input: { type: ConnectionType; config: Record<string, unknown>; secret: string | null; access: AccessLevel },
  ): Promise<void> {
    const launch: Launch | null =
      input.access === AccessLevel.None ? null : launchFor({ ...input, launchDir: this.launchDir });
    if (launch === null) await this.mcp.unregisterConnectionServer(name);
    else await this.mcp.registerConnectionServer(name, launch.target, launch.env);
  }

  /** A Firebase secret is a service-account key for the Connection's own project. */
  private checkKey(type: ConnectionType, config: Record<string, unknown>, secret: string | null): void {
    if (type !== ConnectionType.Firebase || !secret) return;
    const key = parseServiceAccount(secret);
    if (!key) throw validationFailed('invalid body: secret (a Firebase service-account key, as JSON or base64)');
    if (key.project_id !== config.project_id)
      throw validationFailed(
        `invalid body: secret (the key is for project ${key.project_id}, not ${String(config.project_id)})`,
      );
  }

  /** The Access Level the operator picked, as far as the type's MCP Servers allow. */
  private accessFor(type: ConnectionType, requested: AccessLevel | undefined): AccessLevel {
    const access = requested ?? (supportsReadOnly(type) ? AccessLevel.Read : AccessLevel.None);
    if (access === AccessLevel.Read && !supportsReadOnly(type)) {
      throw validationFailed(`invalid body: access (no read-only server for ${type})`);
    }
    if (access !== AccessLevel.None && !hasServer(type)) {
      throw validationFailed(`invalid body: access (no MCP server for ${type} yet)`);
    }
    return access;
  }

  private validConfig(type: ConnectionType, config: Record<string, unknown>): Record<string, unknown> {
    const parsed = connectionConfigSchemas[type].safeParse(config);
    if (!parsed.success) {
      const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.') || 'config'))];
      throw validationFailed(`invalid config: ${fields.join(', ')}`);
    }
    return parsed.data;
  }

  private view(row: Row): Connection {
    return {
      id: row.id,
      name: row.name,
      type: row.type,
      access: row.access,
      config: JSON.parse(row.config) as Record<string, unknown>,
      status: row.status,
      status_detail: row.statusDetail,
      latency_ms: row.latencyMs,
      last_checked_at: row.lastCheckedAt,
      created_at: row.createdAt,
      secret_stored: this.stored.has(row.id),
    };
  }

  private rows(): Row[] {
    return this.store.db.select().from(connections).orderBy(connections.createdAt).all();
  }

  private row(id: string): Row {
    const row = this.store.db.select().from(connections).where(eq(connections.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such Connection');
    return row;
  }
}
