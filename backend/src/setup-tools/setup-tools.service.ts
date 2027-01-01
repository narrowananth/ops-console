import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  AccessLevel,
  type Connection,
  type ConnectionTestResult,
  type ConnectionType,
  createMcpServerSchema,
  createServerSchema,
  ErrorCode,
  HealthStatus,
  hasServer,
  type SecretRequest,
  type Server,
  type ServerAdmin,
  UpdateAction,
  type UpdateConnection,
  UpdateRunState,
  updateServerSchema,
} from '@ops-console/shared';
import { AgentRuntime } from '../agent/runtime';
import { SessionsService } from '../agent/sessions.service';
import { type SetupCall, type SetupTools, type ToolPlan } from '../agent/setup-tools';
import { DATA_DIR } from '../common/data-dir';
import { ApiError, parseInput, validationFailed } from '../common/errors';
import { ConnectionsService } from '../connections/connections.service';
import { ConnectorsService } from '../connectors/connectors.service';
import { STORE, type Store } from '../db/store';
import { LocalDatabasesService } from '../machine/local-databases';
import { McpServersService } from '../mcp/mcp-servers.service';
import { ServerDatabasesService } from '../servers/server-databases.service';
import { ServerUpdatesService } from '../servers/server-updates.service';
import { ServersService, serverError } from '../servers/servers.service';
import { type Output, SshFailure } from '../servers/ssh-failure';
import { fetchUrl, LOCAL_KEYCHAIN, type LocalKeychain, listLocalDir, readLocalFile } from './local-sources';
import { PLACEHOLDER } from './secret-masking';

type Pending = { sessionId: string; label: string; resolve(placeholder: string): void; reject(error: Error): void };

const where = (config: Record<string, unknown>) =>
  `${String(config.host ?? '')}${config.port ? `:${String(config.port)}` : ''}${config.database ? `/${String(config.database)}` : ''}`;

/**
 * The config keys that say which database a Connection reaches: host, port and database, and the fields that stand in
 * for them in some types. The user, the schema and the options do not.
 */
const PLACE_KEYS = [
  'host',
  'port',
  'http_port',
  'database',
  'db_index',
  'path',
  'url',
  'database_url',
  'database_id',
  'project_id',
  'account_id',
  'account',
  'instance',
  'cluster',
  'catalog',
  'bucket',
  'endpoint',
  'bootstrap_servers',
] as const;

/** A database name, a port or an index alone does not place a database: MongoDB keeps its host in the secret. */
const ANCHOR_KEYS = PLACE_KEYS.filter((key) => !['port', 'http_port', 'database', 'db_index'].includes(key));

const placeOf = (config: Record<string, unknown>) => PLACE_KEYS.map((key) => String(config[key] ?? ''));

type Through = Pick<Connection, 'server_id' | 'container'>;

/** The same database: the same type and the same place, where the new settings name a host or what stands for one. */
function sameDatabase(saved: Connection, type: string, config: Record<string, unknown>, through: Through): boolean {
  if (saved.server_id !== through.server_id || saved.container !== through.container) return false;
  // A container places its database by itself.
  if (through.container !== null) return saved.type === type;
  if (saved.type !== type || ANCHOR_KEYS.every((key) => config[key] === undefined)) return false;
  const [was, now] = [placeOf(saved.config), placeOf(config)];
  return was.every((value, index) => value === now[index]);
}

/** The Server a call names, after the database's address in its Action Log row. */
const onServer = ({ server, container }: { server?: string; container?: string }) =>
  server === undefined ? '' : ` through ${server}${container === undefined ? '' : ` container ${container}`}`;

/** How long `connect_connector` waits for a sign-in to print its code or page. */
const PROMPT_WAIT_MS = 10_000;

/** What the agent gets of each stream of a command: the end of it. */
const OUTPUT_CHARS = 64 * 1024;
const LOG_LINES = 200;

/** How long one call waits: a tool answers within the Session's own limits. */
const RESTART_WAIT_MS = 5 * 60_000;
const UPDATE_WAIT_MS = 9 * 60_000;

const tail = (text: string) =>
  text.length > OUTPUT_CHARS
    ? `[the first ${text.length - OUTPUT_CHARS} characters are left out]\n${text.slice(-OUTPUT_CHARS)}`
    : text;

const answerOf = ({ stdout, stderr, exitCode }: Output) => ({
  exit_code: exitCode,
  stdout: tail(stdout),
  stderr: tail(stderr),
});

/** What the agent reads of a Server in a list: what a check read of the machine comes from `check_server`. */
const briefServer = ({ id: _id, overview: _overview, overview_at: _at, created_at: _created, ...server }: Server) =>
  server;

const wholeServer = (server: Server) => ({ ...briefServer(server), overview: server.overview });

/** A save or a change that waits for its check: it runs only when the check reads ok. */
async function checked<T>(
  check: boolean,
  test: () => Promise<ConnectionTestResult>,
  store: () => Promise<T>,
): Promise<{ stored: false; check: ConnectionTestResult } | { stored: true; check?: ConnectionTestResult; result: T }> {
  if (!check) return { stored: true, result: await store() };
  const result = await test();
  if (result.status !== HealthStatus.Ok) return { stored: false, check: result };
  return { stored: true, check: result, result: await store() };
}

/**
 * The Setup tools of a Session's chat, in the daemon. Secrets the tools read or the operator types are kept here in
 * memory, per Session, and the agent gets `{{secret:<n>}}` placeholders: the value is swapped back in only inside a
 * call the console runs (a test, a save, a header), and the Keychain gets it when a Connection is saved or changed. A
 * check's detail that repeats one of them reads the placeholder too.
 */
@Injectable()
export class SetupToolsService implements SetupTools {
  /** Each Session's secrets with the number of their placeholder `{{secret:<n>}}`, from 1 in order. Daemon memory only. */
  private readonly secrets = new Map<string, Map<string, number>>();
  private readonly requests = new Map<string, Pending>();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(ConnectionsService) private readonly connections: ConnectionsService,
    @Inject(ConnectorsService) private readonly connectors: ConnectorsService,
    @Inject(McpServersService) private readonly mcp: McpServersService,
    @Inject(LOCAL_KEYCHAIN) private readonly keychain: LocalKeychain,
    @Inject(AgentRuntime) runtime: AgentRuntime,
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Optional() @Inject(LocalDatabasesService) private readonly localDatabases: LocalDatabasesService | null = null,
    @Optional() @Inject(ServersService) private readonly servers: ServersService | null = null,
    @Optional() @Inject(ServerDatabasesService) private readonly databases: ServerDatabasesService | null = null,
    @Optional() @Inject(ServerUpdatesService) private readonly updates: ServerUpdatesService | null = null,
  ) {
    runtime.setSetupTools(this);
    this.sessions.onRemoved((id) => this.forget(id));
  }

  /** Every Session's chat: the operator sets up and looks after Connections by asking the agent. */
  offers(): boolean {
    return true;
  }

  plan(sessionId: string, call: SetupCall): ToolPlan {
    switch (call.tool) {
      case 'test_connection': {
        this.resolve(sessionId, call.input.secret);
        const at = where(call.input.config) + onServer(call.input);
        return {
          target: `${call.input.type} ${at}`,
          command: `test_connection ${call.input.type} ${at}`,
        };
      }
      case 'save_connection': {
        this.resolve(sessionId, call.input.secret);
        const { name, type, config } = call.input;
        const at = where(config) + onServer(call.input);
        return {
          target: `connection ${name}`,
          command: `save_connection ${name} ${type} ${at}${call.input.check === false ? ' (no check)' : ''}`,
        };
      }
      case 'update_connection': {
        this.resolve(sessionId, call.input.secret);
        const { name, rename, config, access, secret } = call.input;
        const changes = [
          rename && `name ${rename}`,
          config && `config ${Object.keys(config).join(', ')}`,
          access && `access ${access}`,
          secret && 'secret',
          call.input.server !== undefined && `Server ${call.input.server ?? 'none'}`,
          call.input.container !== undefined && `container ${call.input.container ?? 'none'}`,
        ].filter(Boolean);
        return {
          target: `connection ${name}`,
          command: `update_connection ${name}${changes.length > 0 ? ` (${changes.join('; ')})` : ''}${call.input.check === false ? ' (no check)' : ''}`,
        };
      }
      case 'delete_connection':
        return { target: `connection ${call.input.name}`, command: `delete_connection ${call.input.name}` };
      case 'check_connection':
        return { target: `connection ${call.input.name}`, command: `check_connection ${call.input.name}` };
      case 'connect_connector':
        return {
          target: `connector ${call.input.id}`,
          command: `connect_connector ${call.input.id}`,
        };
      case 'authenticate_mcp_server':
        return {
          target: `MCP Server ${call.input.name}`,
          command: `authenticate_mcp_server ${call.input.name}`,
        };
      case 'add_mcp_server': {
        this.addMcpBody(sessionId, call.input);
        const headers = Object.keys(call.input.headers ?? {});
        return {
          target: `MCP Server ${call.input.name}`,
          command: `add_mcp_server ${call.input.name} ${call.input.url}${headers.length > 0 ? ` (headers ${headers.join(', ')})` : ''}`,
        };
      }
      case 'read_keychain_secret': {
        const { service, account } = call.input;
        return {
          target: 'Keychain',
          command: `read_keychain_secret ${service}${account ? ` ${account}` : ''}`,
        };
      }
      case 'list_keychain_items':
        return {
          target: 'Keychain',
          command: `list_keychain_items ${call.input.filter}`,
        };
      case 'read_local_file':
        return { target: call.input.path, command: `read_local_file ${call.input.path}` };
      case 'list_local_folder':
        return { target: call.input.path, command: `list_local_folder ${call.input.path}` };
      case 'fetch_url':
        return { target: call.input.url, command: `fetch_url ${call.input.url}` };
      case 'request_secret':
        return { target: 'masked field', command: `request_secret ${call.input.label}` };
      case 'save_server':
      case 'update_server': {
        const { name, secret, passphrase, admin_password, ...fields } = call.input;
        for (const value of [secret, passphrase, admin_password]) this.resolve(sessionId, value);
        const given = Object.entries(fields).filter(([, value]) => value !== undefined);
        const says = [
          ...given.map(([key, value]) => `${key} ${String(value)}`),
          ...(secret === undefined ? [] : ['secret']),
          ...(passphrase === undefined ? [] : ['passphrase']),
          ...(admin_password === undefined ? [] : ['admin_password']),
        ];
        return { target: `server ${name}`, command: `${call.tool} ${name} (${says.join('; ')})` };
      }
      case 'trust_server':
        return {
          target: `server ${call.input.name}`,
          command: `trust_server ${call.input.name} ${call.input.fingerprint}`,
        };
      case 'delete_server':
      case 'check_server':
      case 'server_workloads':
      case 'server_restart':
      case 'server_updates':
        return { target: `server ${call.input.name}`, command: `${call.tool} ${call.input.name}` };
      case 'server_run':
        return { target: `server ${call.input.name}`, command: call.input.command };
      case 'server_install_updates': {
        const { name, action = UpdateAction.Install } = call.input;
        return { target: `server ${name}`, command: `server_install_updates ${name} ${action}` };
      }
      case 'server_container': {
        const { name, container, action } = call.input;
        return { target: `server ${name}`, command: `server_container ${action} ${container}` };
      }
      case 'list_connections':
      case 'list_mcp_servers':
      case 'list_servers':
        return { target: 'console', command: call.tool };
      case 'find_local_databases':
        return { target: 'this machine', command: call.tool };
    }
  }

  async run(sessionId: string, call: SetupCall, signal: AbortSignal | undefined): Promise<unknown> {
    return this.withPlaceholders(sessionId, await this.perform(sessionId, call, signal));
  }

  /**
   * A database server may repeat a typed password in what a check answers, as typed or as its URL encodes it: the
   * agent reads its placeholder there.
   */
  private withPlaceholders(sessionId: string, answer: unknown): unknown {
    // A shorter value is in ordinary words too.
    const held = new Map(
      [...(this.secrets.get(sessionId) ?? [])]
        .filter(([value]) => value.length >= 6)
        .flatMap(([value, n]) => [[encodeURIComponent(value), n] as const, [value, n] as const]),
    );
    // The longest goes first, as one secret may hold another.
    const values = [...held.keys()].sort((a, b) => b.length - a.length);
    if (values.length === 0) return answer;
    const repeated = new RegExp(values.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
    return JSON.parse(JSON.stringify(answer), (key, value) =>
      typeof value === 'string' && /(?:^|_)detail$/.test(key)
        ? value.replace(repeated, (secret) => `{{secret:${held.get(secret)}}}`)
        : value,
    );
  }

  private async perform(sessionId: string, call: SetupCall, signal: AbortSignal | undefined): Promise<unknown> {
    const keep = (value: string) => this.keep(sessionId, value);
    switch (call.tool) {
      case 'request_secret':
        return { placeholder: await this.request(sessionId, call.input.label, signal) };
      case 'test_connection': {
        const through = await this.through(call.input);
        const { config, secret } = await this.settings(sessionId, call.input, through);
        return this.connections.test(call.input.type, config, secret ?? null, through);
      }
      case 'save_connection': {
        const { check = true, server, container, ...input } = call.input;
        const through = await this.through({ server, container });
        const saved = (await this.connections.list()).data;
        // The database is a Connection already: the save changes that one, as update_connection would.
        const same = saved.find((connection) => sameDatabase(connection, input.type, input.config, through));
        if (same) {
          const secret = this.resolve(sessionId, input.secret);
          const patch: UpdateConnection = {
            config: input.config,
            ...(input.access === undefined ? {} : { access: input.access }),
            ...(secret === null ? {} : { secret }),
          };
          const changed = await this.change(same, patch, check);
          return changed.stored
            ? {
                saved: true,
                updated: same.name,
                ...(changed.check ? { check: changed.check } : {}),
                connection: this.brief(changed.result),
              }
            : { saved: false, check: changed.check, note: `Nothing was stored: ${same.name} keeps its old settings.` };
        }
        if (saved.some((connection) => connection.name === input.name)) {
          throw new ApiError(
            409,
            ErrorCode.Duplicate,
            `${input.name} is already a Connection to another database: change it with update_connection, or save under another name`,
          );
        }
        const body = { ...input, ...through, ...(await this.settings(sessionId, input, through)) };
        // A type with no MCP server yet (kafka) has nothing to check with: it is stored unchecked.
        const created = await checked(
          check && hasServer(body.type),
          () => this.connections.test(body.type, body.config, body.secret ?? null, through),
          () => this.connections.create(body),
        );
        return created.stored
          ? { saved: true, ...(created.check ? { check: created.check } : {}), connection: this.brief(created.result) }
          : { saved: false, check: created.check, note: 'Nothing was stored.' };
      }
      case 'update_connection': {
        const { name, rename, config, access, check = true } = call.input;
        const connection = this.connections.named(name);
        const secret = this.resolve(sessionId, call.input.secret);
        const patch: UpdateConnection = {
          ...(rename === undefined ? {} : { name: rename }),
          ...(config === undefined ? {} : { config }),
          ...(access === undefined ? {} : { access }),
          ...(secret === null ? {} : { secret }),
          ...(await this.throughChange(connection, call.input)),
        };
        const changed = await this.change(connection, patch, check);
        return changed.stored
          ? {
              updated: true,
              ...(changed.check ? { check: changed.check } : {}),
              connection: this.brief(changed.result),
            }
          : { updated: false, check: changed.check, note: `${name} keeps its old settings.` };
      }
      case 'delete_connection': {
        const { id } = this.connections.named(call.input.name);
        await this.connections.remove(id);
        return { deleted: call.input.name };
      }
      case 'check_connection': {
        const { id } = this.connections.named(call.input.name);
        return { name: call.input.name, ...(await this.connections.reconnect(id)) };
      }
      case 'find_local_databases': {
        if (!this.localDatabases) throw new ApiError(503, ErrorCode.UpstreamFailed, 'finding local databases is off');
        return (await this.localDatabases.scan()).data.filter((found) => !found.ignored);
      }
      case 'connect_connector':
        await this.connectors.connect(call.input.id);
        // The code and link go to the Session, so the operator can sign in from there too.
        return { started: call.input.id, sign_in: await this.connectors.signInPrompt(call.input.id, PROMPT_WAIT_MS) };
      case 'authenticate_mcp_server':
        await this.mcp.authenticate(call.input.name);
        return { started: call.input.name };
      case 'list_connections':
        return (await this.connections.list()).data.map((connection) => this.brief(connection));
      case 'list_mcp_servers':
        return this.mcp.registeredServers();
      case 'read_local_file':
        return readLocalFile(call.input.path, keep, call.input.pick, this.dataDir);
      case 'list_local_folder':
        return listLocalDir(call.input.path);
      case 'fetch_url':
        return fetchUrl(call.input.url, keep);
      case 'list_keychain_items':
        return this.keychain.items(call.input.filter);
      case 'read_keychain_secret': {
        const { kind = 'generic', service, account = '' } = call.input;
        const value = await this.keychain.read({ kind, service, account });
        if (value === null) throw new ApiError(404, ErrorCode.NotFound, `no Keychain item ${service}`);
        return { placeholder: `{{secret:${keep(value)}}}` };
      }
      case 'add_mcp_server': {
        const body = this.addMcpBody(sessionId, call.input);
        await this.mcp.create(body);
        return { added: body.name };
      }
      case 'list_servers':
        return (await this.machines().list()).map(briefServer);
      case 'save_server': {
        const { secret, passphrase, admin_password, ...input } = call.input;
        const body = {
          ...input,
          secret: this.resolve(sessionId, secret) ?? undefined,
          passphrase: this.resolve(sessionId, passphrase) ?? undefined,
          admin_password: this.resolve(sessionId, admin_password) ?? undefined,
        };
        const server = await this.machines().create(parseInput(createServerSchema, body, 'body'));
        return { saved: true, server: wholeServer(server) };
      }
      case 'update_server': {
        const { name, rename, secret, passphrase, admin_password, ...input } = call.input;
        const { id } = await this.machines().named(name);
        const body = {
          ...input,
          name: rename,
          secret: this.resolve(sessionId, secret) ?? undefined,
          passphrase: this.resolve(sessionId, passphrase) ?? undefined,
          admin_password: this.resolve(sessionId, admin_password) ?? undefined,
        };
        const server = await this.machines().update(id, parseInput(updateServerSchema, body, 'body'));
        return {
          updated: true,
          server: server.access === AccessLevel.None ? briefServer(server) : wholeServer(server),
          ...(admin_password === undefined ? {} : await this.adminOf(server)),
        };
      }
      case 'delete_server': {
        const { id } = await this.machines().named(call.input.name);
        await this.machines().remove(id);
        return { deleted: call.input.name };
      }
      case 'trust_server': {
        const { id } = await this.reachable(call.input.name, AccessLevel.Read);
        const server = await this.machines().trust(id, call.input.fingerprint);
        return { ...wholeServer(server), ...(server.admin_password_stored ? await this.adminOf(server) : {}) };
      }
      case 'check_server': {
        const { id } = await this.reachable(call.input.name, AccessLevel.Read);
        return wholeServer(await this.machines().check(id));
      }
      case 'server_workloads': {
        const { id } = await this.reachable(call.input.name, AccessLevel.Read);
        return this.machines().workloads(id);
      }
      case 'server_run': {
        const { name, command, timeout_s } = call.input;
        const { id } = await this.reachable(name, AccessLevel.Write);
        try {
          const output = await this.machines().run(id, {
            command,
            admin: true,
            ...(timeout_s === undefined ? {} : { timeoutMs: timeout_s * 1000 }),
          });
          return { ...answerOf(output), ms: output.ms };
        } catch (error) {
          if (!(error instanceof SshFailure)) throw error;
          // What it wrote before it was cut off says how far it came.
          if (error.output === null) throw serverError(name, error);
          return { stopped: error.message, stdout: tail(error.output.stdout), stderr: tail(error.output.stderr) };
        }
      }
      case 'server_restart': {
        const { id } = await this.reachable(call.input.name, AccessLevel.Write);
        const server = await this.machines().restartAndWait(id, RESTART_WAIT_MS);
        return { back: server.restarting_since === null && server.status === HealthStatus.Ok, ...wholeServer(server) };
      }
      case 'server_updates': {
        const { id } = await this.reachable(call.input.name, AccessLevel.Read);
        return this.machineUpdates().list(id);
      }
      case 'server_install_updates': {
        const { name, action = UpdateAction.Install } = call.input;
        const { id } = await this.reachable(name, AccessLevel.Write);
        const run = await this.machineUpdates().finish(id, action, UPDATE_WAIT_MS);
        // The package manager is busy until it ends, and would answer for a state half way.
        return run?.state === UpdateRunState.Running ? { run } : this.machineUpdates().list(id);
      }
      case 'server_container': {
        const { name, container, action, lines = LOG_LINES } = call.input;
        const { id } = await this.reachable(name, action === 'logs' ? AccessLevel.Read : AccessLevel.Write);
        if (action === 'logs') return { logs: tail(await this.machines().containerLogs(id, container, lines)) };
        const { overview } = await this.machines().containerAction(id, container, action);
        return { done: action, container: overview?.containers.find((one) => one.name === container) ?? null };
      }
    }
  }

  /** What the agent reads of a Connection: everything but the secret, which it never gets back. */
  private brief(connection: Connection) {
    const { name, type, access, config, server_id, container, status, status_detail, last_checked_at } = connection;
    return {
      name,
      type,
      access,
      config,
      ...(server_id === null ? {} : { server: this.machines().nameOf(server_id) }),
      ...(container === null ? {} : { container }),
      status,
      status_detail,
      last_checked_at,
    };
  }

  private machines(): ServersService {
    if (!this.servers) throw new ApiError(503, ErrorCode.UpstreamFailed, 'Servers are off');
    return this.servers;
  }

  private machineUpdates(): ServerUpdatesService {
    if (!this.updates) throw new ApiError(503, ErrorCode.UpstreamFailed, 'Servers are off');
    return this.updates;
  }

  /** Whether the administrator password works, tried now; nothing on a Server that cannot be asked yet. */
  private async adminOf(server: Server): Promise<{ admin?: ServerAdmin }> {
    const usable = server.status === HealthStatus.Ok && server.access === AccessLevel.Write;
    return usable ? { admin: await this.machines().admin(server.id) } : {};
  }

  /** The Server by name, when its Access Level lets the agent do this much there. */
  private async reachable(name: string, needs: AccessLevel.Read | AccessLevel.Write): Promise<Server> {
    const server = await this.machines().named(name);
    if (server.access === AccessLevel.Write || server.access === needs) return server;
    const allows =
      server.access === AccessLevel.Read
        ? 'the agent may check it and read container logs'
        : 'the agent may do nothing there';
    throw new ApiError(
      403,
      ErrorCode.ServerAccess,
      `the Access Level of ${name} is ${server.access}: ${allows}. The operator can raise it on the Servers page, or ask you to.`,
    );
  }

  /**
   * The Server and container a new Connection goes through. A name the agent gives is a Server's name. A database can
   * be reached from there only where the agent may do anything.
   */
  private async through({ server, container }: { server?: string; container?: string }): Promise<Through> {
    const server_id = server === undefined ? null : (await this.reachable(server, AccessLevel.Write)).id;
    return { server_id, container: container ?? null };
  }

  private async throughChange(
    connection: Connection,
    { server, container }: { server?: string | null; container?: string | null },
  ): Promise<Partial<Through>> {
    // Another container is another place on the Server the Connection has.
    if (server === undefined && container && connection.server_id !== null) {
      await this.reachable(this.machines().nameOf(connection.server_id), AccessLevel.Write);
    }
    return {
      ...(server === undefined ? {} : { server_id: server && (await this.reachable(server, AccessLevel.Write)).id }),
      ...(container === undefined ? {} : { container }),
    };
  }

  /** What to connect with. The sign-in the agent leaves out comes from the database's container, unseen by it. */
  private async settings(
    sessionId: string,
    { type, config, secret }: { type: ConnectionType; config: Record<string, unknown>; secret?: string },
    { server_id, container }: Through,
  ): Promise<{ config: Record<string, unknown>; secret: string | undefined }> {
    const given = { type, config, secret: this.resolve(sessionId, secret) ?? undefined };
    if (server_id === null || container === null || !this.databases) return given;
    const found = await this.databases.settings(server_id, { ...given, container });
    // Kept, so a check that repeats it reads the placeholder.
    if (found.secret !== undefined) this.keep(sessionId, found.secret);
    return found;
  }

  /** Changes a Connection, checking first when `check` is on and the change could stop it answering. */
  private change(connection: Connection, patch: UpdateConnection, check: boolean) {
    return checked(
      check && this.connections.couldStop(connection.id, patch),
      () => this.connections.testChange(connection.id, patch),
      () => this.connections.update(connection.id, patch),
    );
  }

  /** The masked fields a Session's agent waits on. */
  pending(sessionId: string): SecretRequest[] {
    return [...this.requests.entries()]
      .filter(([, request]) => request.sessionId === sessionId)
      .map(([request_id, request]) => ({ request_id, label: request.label }));
  }

  /** The operator filled the masked field: the value stays here and the agent's call gets its placeholder. */
  answer(sessionId: string, requestId: string, value: string): void {
    const request = this.requests.get(requestId);
    if (!request || request.sessionId !== sessionId)
      throw new ApiError(404, ErrorCode.NotFound, 'no such secret request');
    this.requests.delete(requestId);
    request.resolve(this.keepSecret(sessionId, value));
    this.store.emit('secret.settled', { session_id: sessionId, request_id: requestId });
  }

  /** A secret the operator pasted into the Session's composer: kept like a masked field's, its placeholder returned. */
  keepPasted(sessionId: string, value: string): string {
    this.sessions.get(sessionId);
    return this.keepSecret(sessionId, value);
  }

  keepSecret(sessionId: string, value: string): string {
    return `{{secret:${this.keep(sessionId, value)}}}`;
  }

  private request(sessionId: string, label: string, signal: AbortSignal | undefined): Promise<string> {
    if (signal?.aborted) return Promise.reject(new Error('stopped'));
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      this.requests.set(requestId, { sessionId, label, resolve, reject });
      // A Stop on the run takes the field away: nobody waits for it.
      signal?.addEventListener('abort', () => this.cancel(requestId, 'stopped'), { once: true });
      this.store.emit('secret.requested', { session_id: sessionId, request_id: requestId, label });
    });
  }

  private cancel(requestId: string, why: string): void {
    const request = this.requests.get(requestId);
    if (!request) return;
    this.requests.delete(requestId);
    request.reject(new Error(why));
    this.store.emit('secret.settled', { session_id: request.sessionId, request_id: requestId });
  }

  private forget(sessionId: string): void {
    for (const [requestId, request] of this.requests)
      if (request.sessionId === sessionId) this.cancel(requestId, 'the Session ended');
    this.secrets.delete(sessionId);
  }

  /** Remote servers only: a stdio server is a command the daemon would run. */
  private addMcpBody(sessionId: string, input: Extract<SetupCall, { tool: 'add_mcp_server' }>['input']) {
    const headers = Object.fromEntries(
      Object.entries(input.headers ?? {}).map(([name, value]) => [name, this.substitute(sessionId, value)]),
    );
    return parseInput(
      createMcpServerSchema,
      { name: input.name, transport: input.transport ?? 'http', target: input.url, scope: 'user', headers },
      'body',
    );
  }

  /** Swaps `{{secret:<n>}}` for the Session's secret. Only the daemon ever holds the value. */
  private resolve(sessionId: string, value: string | undefined): string | null {
    return value === undefined ? null : this.substitute(sessionId, value);
  }

  private substitute(sessionId: string, value: string): string {
    const list = [...(this.secrets.get(sessionId)?.keys() ?? [])];
    return value.replace(PLACEHOLDER, (_all, n: string) => {
      const secret = list[Number(n) - 1];
      if (secret === undefined) throw validationFailed(`unknown placeholder {{secret:${n}}}: ask with request_secret`);
      return secret;
    });
  }

  private keep(sessionId: string, value: string): number {
    const known = this.secrets.get(sessionId) ?? new Map<string, number>();
    this.secrets.set(sessionId, known);
    const number = known.get(value) ?? known.size + 1;
    known.set(value, number);
    return number;
  }
}
