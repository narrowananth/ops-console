import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit, Optional } from '@nestjs/common';
import {
  AccessLevel,
  allowsAccess,
  CheckTarget,
  type Connection,
  type ConnectionTestResult,
  type ConnectionType,
  type CreateConnection,
  catalogEntry,
  defaultAccess,
  ErrorCode,
  HealthStatus,
  hasServer,
  portField,
  throughServer,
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
import { parseEnv } from '../mcp/launcher';
import { ConnectionServers, McpServersService } from '../mcp/mcp-servers.service';
import { resolvedText, storedText } from '../secrets/secret-references';
import { DOOR_ENTRY, DOOR_HOST, DOOR_PORT, type DoorTarget } from '../servers/door';
import { ServersService } from '../servers/servers.service';
import { CONNECTION_TESTER, type ConnectionTester } from './connection-tester';
import { type Launch, type LaunchInput, launchFor, secretProblem } from './launch';

type Row = typeof connections.$inferSelect;

/** The Server a Connection goes through, and the database's container there. */
type Through = { server_id: string | null; container: string | null };

const DIRECT: Through = { server_id: null, container: null };

/** What a body says of the Server, over what the Connection has. A container belongs to the Server it was found on. */
function throughOf(body: Partial<Through>, saved: Through = DIRECT): Through {
  const server_id = body.server_id === undefined ? saved.server_id : body.server_id;
  if (server_id === null) {
    if (body.container) throw validationFailed('a container needs the Server it is on');
    return DIRECT;
  }
  const kept = server_id === saved.server_id ? saved.container : null;
  return { server_id, container: body.container === undefined ? kept : body.container };
}

const throughOfRow = (row: Row): Through => ({ server_id: row.serverId, container: row.container });

/** Why a Connection of the type cannot go through a Server; null when it can. */
export function serverRefusal(type: ConnectionType): string | null {
  if (throughServer(type)) return null;
  const why =
    portField(type) === null ? 'its address is not a host and port' : 'the console has no MCP Server that reaches it';
  return `${type} cannot go through a Server: ${why}`;
}

/** The Connection's own secret. The launch env vars the server reads sit under the MCP server's Keychain key. */
const secretKey = (id: string) => `connection:${id}`;

/** A failed check before a save, as the API answers it. */
export const checkFailed = ({ detail }: ConnectionTestResult): ApiError =>
  new ApiError(502, ErrorCode.UpstreamFailed, `the check failed: ${detail ?? 'no answer'}`);

/** A blank field keeps what is stored, and a null one forgets it. */
const changedConfig = (stored: Record<string, unknown>, changes: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(mergeConfig(stored, changes)).filter(([, value]) => value !== null));

/** A registration still queued this long after a stop is left for the next save. */
const STOP_WAIT_MS = 5_000;

/** The folder of launch config files shipped with the app. */
export const LAUNCH_DIR = Symbol('LAUNCH_DIR');

@Injectable()
export class ConnectionsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('connections');
  /**
   * Claude Code registrations, one at a time and in order. Each runs `claude mcp` once per account, near a second
   * apiece, so a create or edit answers before it and the work goes on here. A delete waits for its own.
   */
  private queue: Promise<void> = Promise.resolve();
  /** Names whose server is queued to go, so a Connection can take one an edit gave up at once. */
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
    @Optional() @Inject(ServersService) private readonly machines: ServersService | null = null,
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
        if ((await storedText(this.keychain, secretKey(row.id))) !== null) this.stored.add(row.id);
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
    const through = throughOf(body);
    const config = this.validConfig(body.type, body.config, through);
    if (catalogEntry(body.type).secret.required && !body.secret) throw validationFailed('invalid body: secret');
    await this.checkKey(body.type, config, body.secret ?? null);
    if (await this.taken(body.name)) throw new ApiError(409, ErrorCode.Duplicate, `${body.name} is already used`);
    const access = this.accessFor(body.type, body.access);
    const id = crypto.randomUUID();
    if (body.secret) await this.saveSecret(id, body.secret);
    this.store.write((tx) => {
      tx.insert(connections)
        .values({
          id,
          name: body.name,
          type: body.type,
          access,
          config: JSON.stringify(config),
          serverId: through.server_id,
          container: through.container,
        })
        .run();
    });
    const secret = body.secret ?? null;
    this.sync(id, body.name, async () => {
      await this.register(body.name, { type: body.type, config, secret, access, through });
      void this.check(id).catch((error) => this.logger.warn(`checking ${body.name} failed: ${String(error)}`));
    });
    return this.get(id);
  }

  async update(id: string, body: UpdateConnection): Promise<Connection> {
    const row = this.row(id);
    const through = throughOf(body, throughOfRow(row));
    const stored = JSON.parse(row.config) as Record<string, unknown>;
    const moved = body.server_id !== undefined || body.container !== undefined;
    const config =
      body.config === undefined && !moved
        ? stored
        : this.validConfig(row.type, changedConfig(stored, body.config ?? {}), through);
    const access = body.access ?? row.access;
    if (body.access !== undefined) this.accessFor(row.type, access);
    const name = body.name ?? row.name;
    if (name !== row.name && (await this.taken(name)))
      throw new ApiError(409, ErrorCode.Duplicate, `${name} is already used`);
    const secret = body.secret ?? (await storedText(this.keychain, secretKey(id)));
    if (body.secret !== undefined || body.config !== undefined) await this.checkKey(row.type, config, secret);
    const changed = moved || [body.name, body.access, body.config, body.secret].some((value) => value !== undefined);
    if (body.secret) await this.saveSecret(id, body.secret);
    if (changed) {
      await this.tester.forget?.(id);
      if (name !== row.name)
        void this.leave(row.name, async () => {
          // A Connection that took the name again while this waited has registered it already.
          if (!this.rows().some((other) => other.name === row.name))
            await this.mcp.unregisterConnectionServer(row.name);
        });
      // As after a create: the changed Connection is checked again, so an old failure clears once it answers.
      this.sync(id, name, async () => {
        await this.register(name, { type: row.type, config, secret, access, through });
        void this.check(id).catch((error) => this.logger.warn(`checking ${name} failed: ${String(error)}`));
      });
    }
    this.store.write((tx) => {
      tx.update(connections)
        .set({
          name,
          access,
          config: JSON.stringify(config),
          serverId: through.server_id,
          container: through.container,
        })
        .where(eq(connections.id, id))
        .run();
    });
    return this.get(id);
  }

  /** The row goes last: a delete that fails keeps the Connection, so the operator can delete it again. */
  async remove(id: string): Promise<void> {
    const { name } = this.row(id);
    await this.leave(name, async () => {
      try {
        await this.mcp.unregisterConnectionServer(name);
      } catch (error) {
        const reason = error instanceof ApiError ? error.message : 'claude mcp remove failed';
        throw new ApiError(502, ErrorCode.UpstreamFailed, `${name} was not deleted: ${reason}`);
      }
      await this.keychain.delete(secretKey(id));
      this.stored.delete(id);
      await this.tester.forget?.(id);
      this.store.write((tx, emit) => {
        tx.delete(connections).where(eq(connections.id, id)).run();
        emit('connection.removed', { id });
      });
    });
  }

  /** Used by a Connection, or by an MCP Server that is not on its way out. */
  private async taken(name: string): Promise<boolean> {
    if (this.rows().some((row) => row.name === name)) return true;
    return !this.leaving.has(name) && (await this.mcp.exists(name));
  }

  /** Queues the work that takes the server `name` away; rejects when it fails. */
  private leave(name: string, work: () => Promise<void>): Promise<void> {
    this.leaving.add(name);
    const removal = this.queue.then(work).finally(() => this.leaving.delete(name));
    this.queue = removal.catch((error) =>
      this.logger.warn(`removing ${name} from Claude Code failed: ${String(error)}`),
    );
    return removal;
  }

  /**
   * Queues a registration, dropped when its Connection is deleted first. A failure shows on the Connection as a failed
   * check, with what Claude Code said.
   */
  private sync(id: string, name: string, work: () => Promise<void>): void {
    const exists = () => this.rows().some((row) => row.id === id);
    this.queue = this.queue
      .then(async () => {
        if (exists()) await work();
      })
      .catch((error) => {
        this.logger.warn(`registering ${name} with Claude Code failed: ${String(error)}`);
        if (!exists()) return;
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

  /**
   * Starts the server with the given secret held in memory and runs one read. A Secret reference is read as the launcher
   * reads it for a run. `through` names the Server it goes through. Nothing is stored.
   */
  async test(
    type: ConnectionType,
    rawConfig: Record<string, unknown>,
    secret: string | null,
    given: Partial<Through> = {},
    pool?: string,
  ): Promise<ConnectionTestResult> {
    const through = throughOf(given);
    const config = this.validConfig(type, rawConfig, through);
    await this.checkKey(type, config, secret);
    const launch = this.launch({ type, config, secret, access: AccessLevel.Read, through });
    if (!launch) return { status: HealthStatus.Fail, latency_ms: null, detail: `no MCP server for ${type}` };
    const env = parseEnv(await resolvedText(this.keychain, JSON.stringify(launch.env)));
    const target = this.doorTarget(type, config, through);
    const door = target === null ? undefined : () => this.serversFor().openDoor(target);
    return this.tester.run(type, { ...launch, env, door }, pool);
  }

  /** Whether a change could stop a Connection answering. A rename or an Access Level cannot, nor can a type with no check. */
  couldStop(id: string, body: UpdateConnection): boolean {
    const reaches = [body.config, body.secret, body.server_id, body.container].some((value) => value !== undefined);
    return reaches && hasServer(this.row(id).type);
  }

  /**
   * Tests an edit before it is saved: the merged config, and the new secret or else the stored one. Nothing is stored.
   */
  async testChange(id: string, body: UpdateConnection): Promise<ConnectionTestResult> {
    const row = this.row(id);
    const stored = JSON.parse(row.config) as Record<string, unknown>;
    const config = body.config === undefined ? stored : changedConfig(stored, body.config);
    const secret = body.secret ?? (await storedText(this.keychain, secretKey(id)));
    return this.test(row.type, config, secret, throughOf(body, throughOfRow(row)));
  }

  /** The same check by a server that is started afresh, so it connects again. */
  async reconnect(id: string) {
    this.row(id);
    await this.tester.forget?.(id);
    return this.check(id);
  }

  /**
   * The same test with the stored secret; records the result. `scheduled` is the health watch, which waits for the
   * operator's own work.
   */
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
    const secret = await storedText(this.keychain, secretKey(id));
    // A server started with no password or key falls back to whatever the machine has, such as a Firebase CLI login,
    // and fails with that tool's own words. Say what is wrong here instead.
    const result =
      secret === null && catalogEntry(row.type).secret.required
        ? {
            status: HealthStatus.Auth,
            latency_ms: null,
            detail:
              'The saved password or key for this Connection is missing from the Keychain. Edit it and enter it again.',
          }
        : await this.test(row.type, JSON.parse(row.config) as Record<string, unknown>, secret, throughOfRow(row), id);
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
  private async register(name: string, input: Omit<LaunchInput, 'launchDir'> & { through: Through }): Promise<void> {
    const launch = input.access === AccessLevel.None ? null : this.launch(input);
    if (launch === null) await this.mcp.unregisterConnectionServer(name);
    else await this.mcp.registerConnectionServer(name, launch.target, launch.env);
  }

  /** How its MCP Server starts. Through a Server it is given the Server door's address in place of the database's own. */
  private launch({ through, ...input }: Omit<LaunchInput, 'launchDir'> & { through: Through }): Launch | null {
    const target = this.doorTarget(input.type, input.config, through);
    if (target === null) return launchFor({ ...input, launchDir: this.launchDir });
    const config = { ...input.config, host: DOOR_HOST, [portField(input.type) ?? 'port']: DOOR_PORT };
    const launch = launchFor({ ...input, config, launchDir: this.launchDir });
    return launch && { ...launch, env: { ...launch.env, [DOOR_ENTRY]: JSON.stringify(target) } };
  }

  /** The database the Server door leads to; null for a Connection that goes through no Server. */
  private doorTarget(type: ConnectionType, config: Record<string, unknown>, through: Through): DoorTarget | null {
    if (through.server_id === null) return null;
    return {
      server: through.server_id,
      host: String(config.host),
      port: Number(config[portField(type) ?? 'port']),
      container: through.container,
    };
  }

  private serversFor(): ServersService {
    if (this.machines === null) throw new ApiError(503, ErrorCode.UpstreamFailed, 'Servers are off');
    return this.machines;
  }

  /** A secret the type's Recipe can tell is not this Connection's, such as a Firebase key for another project. */
  private async checkKey(type: ConnectionType, config: Record<string, unknown>, secret: string | null): Promise<void> {
    const problem = secret ? await secretProblem(type, config, () => resolvedText(this.keychain, secret)) : null;
    if (problem) throw validationFailed(`invalid body: secret (${problem})`);
  }

  /** The Access Level the operator picked, as far as the type's catalog entry allows; refused with the entry's reason. */
  private accessFor(type: ConnectionType, requested: AccessLevel | undefined): AccessLevel {
    const access = requested ?? defaultAccess(type);
    if (!allowsAccess(type, access)) {
      throw validationFailed(`invalid body: access (${catalogEntry(type).accessNote ?? `not allowed for ${type}`})`);
    }
    return access;
  }

  private validConfig(
    type: ConnectionType,
    given: Record<string, unknown>,
    { server_id, container }: Through,
  ): Record<string, unknown> {
    // A container is found by its name, so its host says nothing.
    const config = container === null ? given : { host: DOOR_HOST, ...given };
    if (server_id !== null) {
      this.serversFor().nameOf(server_id);
      const refused = serverRefusal(type);
      if (refused) throw validationFailed(`invalid body: server_id (${refused})`);
      if (config.tls === 'verify-full') {
        throw validationFailed(
          'invalid config: tls (verify-full checks the host name, which a Server door does not have: use require)',
        );
      }
    }
    const parsed = catalogEntry(type).config.safeParse(config);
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
      server_id: row.serverId,
      container: row.container,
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
