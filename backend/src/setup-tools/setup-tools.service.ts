import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  type Connection,
  type ConnectionTestResult,
  createMcpServerSchema,
  ErrorCode,
  HealthStatus,
  hasServer,
  type SecretRequest,
  type UpdateConnection,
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

/** The same database: the same type and the same place, where the new settings name a host or what stands for one. */
function sameDatabase(saved: Connection, type: string, config: Record<string, unknown>): boolean {
  if (saved.type !== type || ANCHOR_KEYS.every((key) => config[key] === undefined)) return false;
  const [was, now] = [placeOf(saved.config), placeOf(config)];
  return was.every((value, index) => value === now[index]);
}

/** How long `connect_connector` waits for a sign-in to print its code or page. */
const PROMPT_WAIT_MS = 10_000;

/** What the agent reads of a Connection: everything but the secret, which it never gets back. */
const brief = ({ name, type, access, config, status, status_detail, last_checked_at }: Connection) => ({
  name,
  type,
  access,
  config,
  status,
  status_detail,
  last_checked_at,
});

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
        const at = where(call.input.config);
        return {
          target: `${call.input.type} ${at}`,
          command: `test_connection ${call.input.type} ${at}`,
        };
      }
      case 'save_connection': {
        this.resolve(sessionId, call.input.secret);
        const { name, type, config } = call.input;
        const at = where(config);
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
      case 'list_connections':
      case 'list_mcp_servers':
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
      case 'test_connection':
        return this.connections.test(call.input.type, call.input.config, this.resolve(sessionId, call.input.secret));
      case 'save_connection': {
        const { check = true, ...input } = call.input;
        const saved = (await this.connections.list()).data;
        // The database is a Connection already: the save changes that one, as update_connection would.
        const same = saved.find((connection) => sameDatabase(connection, input.type, input.config));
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
                connection: brief(changed.result),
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
        const body = { ...input, secret: this.resolve(sessionId, input.secret) ?? undefined };
        // A type with no MCP server yet (kafka) has nothing to check with: it is stored unchecked.
        const created = await checked(
          check && hasServer(body.type),
          () => this.connections.test(body.type, body.config, body.secret ?? null),
          () => this.connections.create(body),
        );
        return created.stored
          ? { saved: true, ...(created.check ? { check: created.check } : {}), connection: brief(created.result) }
          : { saved: false, check: created.check, note: 'Nothing was stored.' };
      }
      case 'update_connection': {
        const { name, rename, config, access, check = true } = call.input;
        const secret = this.resolve(sessionId, call.input.secret);
        const patch: UpdateConnection = {
          ...(rename === undefined ? {} : { name: rename }),
          ...(config === undefined ? {} : { config }),
          ...(access === undefined ? {} : { access }),
          ...(secret === null ? {} : { secret }),
        };
        const changed = await this.change(this.connections.named(name), patch, check);
        return changed.stored
          ? { updated: true, ...(changed.check ? { check: changed.check } : {}), connection: brief(changed.result) }
          : { updated: false, check: changed.check, note: `${name} keeps its old settings.` };
      }
      case 'delete_connection': {
        const { id } = this.connections.named(call.input.name);
        await this.connections.remove(id);
        return { deleted: call.input.name };
      }
      case 'check_connection': {
        const { id } = this.connections.named(call.input.name);
        return { name: call.input.name, ...(await this.connections.check(id)) };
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
        return (await this.connections.list()).data.map(brief);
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
    }
  }

  /** Changes a Connection, checking first when `check` is on and the change could stop it answering. */
  private change(connection: Connection, patch: UpdateConnection, check: boolean) {
    // Only a new config or secret can stop it answering: a rename or an Access Level is stored at once.
    const reaches = patch.config !== undefined || patch.secret !== undefined;
    return checked(
      check && reaches && hasServer(connection.type),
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
