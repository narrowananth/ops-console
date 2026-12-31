import { Inject, Injectable } from '@nestjs/common';
import { CONNECTION_CATALOG, type ConnectionType, type FoundDatabase, FoundSource } from '@ops-console/shared';
import { isNull } from 'drizzle-orm';
import { z } from 'zod';
import { connections } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { type Listener, type LocalToolsHost, onPath } from './local-tools';

/** The settings key that holds the keys of the found databases the operator chose to hide. */
const IGNORED_FOUND_KEY = 'local_databases_ignored';
const ignoredSchema = z.array(z.string());

export const LOCAL_DATABASES_ENV = Symbol('LOCAL_DATABASES_ENV');

type Found = Omit<FoundDatabase, 'ignored'>;

/**
 * What each kind is told apart by, from its catalog entry: words in a container's image, its usual container ports
 * (first is preferred), and its program.
 */
const KINDS: { type: ConnectionType; image: RegExp; ports: number[]; program: RegExp }[] = CONNECTION_CATALOG.flatMap(
  (entry) => (entry.local ? [{ type: entry.id, ...entry.local }] : []),
);

/** Programs that forward ports for Docker; the container they serve is found through `docker ps`. */
const DOCKER_PROGRAM = /docker|orbstack|colima|lima|vpnkit/i;
const LOCAL_ADDRESSES = new Set(['*', '0.0.0.0', '127.0.0.1', '[::]', '[::1]']);
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);

const keyOf = (source: FoundSource, type: ConnectionType, port: number, who: string) =>
  `${source}:${type}:${port}:${who}`;

/** The `docker context show` name as the console calls the runtime. */
const runtimeOf = (context: string) => (context === 'desktop-linux' ? 'docker-desktop' : context);

/** The host ports a `docker ps` Ports column publishes over TCP, by container port. Ranges and unpublished ports are skipped. */
function published(ports: string): Map<number, number> {
  const map = new Map<number, number>();
  for (const part of ports.split(',')) {
    const match = /(?:^|:)(\d+)->(\d+)\/tcp$/.exec(part.trim());
    if (match?.[1] && match[2] && !map.has(Number(match[2]))) map.set(Number(match[2]), Number(match[1]));
  }
  return map;
}

/**
 * Looks for databases on the Mac: in Docker containers (`docker ps`) and as servers installed on it (`lsof`). It reads
 * the list of containers and sockets only, never a database, a database's files, a login or the Keychain.
 */
export class LocalDatabasesScanner {
  constructor(private readonly host: LocalToolsHost) {}

  async scan(): Promise<Found[]> {
    const searchPath = await this.host.loginPath();
    const [docker, installed] = await Promise.all([
      this.docker(searchPath).catch(() => []),
      this.installed().catch(() => []),
    ]);
    return [...docker, ...installed];
  }

  private async docker(searchPath: string): Promise<Found[]> {
    const bin = await onPath('docker', searchPath);
    if (!bin) return [];
    const env = { ...process.env, PATH: searchPath };
    const [listed, context] = await Promise.all([
      this.host.exec(bin, ['ps', '--format', '{{.Names}}\\t{{.Image}}\\t{{.Ports}}'], env),
      this.host.exec(bin, ['context', 'show'], env).catch(() => ''),
    ]);
    const runtime = context.trim() ? runtimeOf(context.trim()) : null;
    const found: Found[] = [];
    for (const line of listed.split('\n')) {
      const [name, image, ports] = line.split('\t').map((part) => part.trim());
      if (!name || !image || !ports) continue;
      const mapped = published(ports);
      for (const kind of KINDS) {
        if (!kind.image.test(image.toLowerCase())) continue;
        const containerPort = kind.ports.find((port) => mapped.has(port));
        const hostPort = containerPort === undefined ? undefined : mapped.get(containerPort);
        if (hostPort === undefined) continue;
        found.push({
          key: keyOf(FoundSource.Docker, kind.type, hostPort, name),
          type: kind.type,
          name,
          host: 'localhost',
          port: hostPort,
          source: FoundSource.Docker,
          detail: image,
          runtime,
        });
        break;
      }
    }
    return found;
  }

  private async installed(): Promise<Found[]> {
    const found = new Map<string, Found>();
    for (const listener of await this.host.listeners()) {
      const kind = matchProgram(listener);
      if (!kind) continue;
      const key = keyOf(FoundSource.Installed, kind.type, listener.port, listener.command);
      found.set(key, {
        key,
        type: kind.type,
        name: `${kind.type}-${listener.port}`,
        host: 'localhost',
        port: listener.port,
        source: FoundSource.Installed,
        detail: listener.command || `port ${listener.port}`,
        runtime: null,
      });
    }
    return [...found.values()];
  }
}

/** The database a listener is; one with no command (another user's socket on Linux) goes by its port alone. */
function matchProgram({ command, port, address }: Listener) {
  if (!LOCAL_ADDRESSES.has(address) || DOCKER_PROGRAM.test(command)) return undefined;
  return KINDS.find(
    (kind) => kind.ports.includes(port) && (command === '' || kind.program.test(command.toLowerCase())),
  );
}

/** The `host:port` a Connection reaches, as far as its config says; a MongoDB Connection keeps its address in the Keychain. */
function endpoints(config: Record<string, unknown>): { host: string; port: number }[] {
  const direct = config.host;
  const port = config.port ?? config.http_port;
  if (typeof direct === 'string' && typeof port === 'number') return [{ host: direct, port }];
  // InfluxDB, libSQL and DynamoDB Local keep their address as a URL.
  const address = config.url ?? config.endpoint;
  if (typeof address === 'string' && /^(https?|libsql):\/\//.test(address)) {
    try {
      const url = new URL(address.replace(/^libsql:/, 'https:'));
      const at = Number(url.port) || (url.protocol === 'http:' ? 80 : 443);
      return [{ host: url.hostname.replace(/^\[|\]$/g, ''), port: at }];
    } catch {
      return [];
    }
  }
  if (typeof config.bootstrap_servers !== 'string') return [];
  return config.bootstrap_servers.split(',').flatMap((server) => {
    const split = server.trim().lastIndexOf(':');
    const number = Number(server.trim().slice(split + 1));
    return split > 0 && Number.isInteger(number)
      ? [
          {
            host: server
              .trim()
              .slice(0, split)
              .replace(/^\[|\]$/g, ''),
            port: number,
          },
        ]
      : [];
  });
}

/** The databases found on this machine, kept in memory: scanned on the first read after the daemon starts and on Rescan. */
@Injectable()
export class LocalDatabasesService {
  private scanned: { at: string; found: Found[] } | null = null;
  private scanning: Promise<void> | null = null;

  constructor(
    @Inject(LOCAL_DATABASES_ENV) private readonly scanner: LocalDatabasesScanner,
    @Inject(STORE) private readonly store: Store,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
  ) {
    registry.register({ key: IGNORED_FOUND_KEY, schema: ignoredSchema, default: [] });
  }

  async list(): Promise<{ data: FoundDatabase[]; meta: { scanned_at: string } }> {
    if (!this.scanned) await this.scan();
    return this.view();
  }

  /** One scan at a time: a Rescan during a scan waits for it. */
  async scan(): Promise<{ data: FoundDatabase[]; meta: { scanned_at: string } }> {
    this.scanning ??= this.scanner
      .scan()
      .then((found) => {
        this.scanned = { at: new Date().toISOString(), found };
      })
      .finally(() => {
        this.scanning = null;
      });
    await this.scanning;
    return this.view();
  }

  ignore(key: string): void {
    const keys = this.ignoredKeys();
    if (!keys.includes(key)) this.settings.update({ [IGNORED_FOUND_KEY]: [...keys, key] });
  }

  unignore(key: string): void {
    const keys = this.ignoredKeys();
    if (keys.includes(key)) this.settings.update({ [IGNORED_FOUND_KEY]: keys.filter((one) => one !== key) });
  }

  private ignoredKeys(): string[] {
    return this.settings.get(IGNORED_FOUND_KEY, ignoredSchema);
  }

  /** What a scan found, minus the databases a Connection already reaches, with the ignored ones marked. */
  private view(): { data: FoundDatabase[]; meta: { scanned_at: string } } {
    const taken = new Set<number>();
    // One through a Server has the address the Server reaches it at.
    const direct = this.store.db
      .select({ config: connections.config })
      .from(connections)
      .where(isNull(connections.serverId))
      .all();
    for (const row of direct) {
      for (const { host, port } of endpoints(JSON.parse(row.config))) if (LOCAL_HOSTS.has(host)) taken.add(port);
    }
    const ignored = new Set(this.ignoredKeys());
    const { at, found } = this.scanned ?? { at: new Date().toISOString(), found: [] };
    return {
      data: found.filter((one) => !taken.has(one.port)).map((one) => ({ ...one, ignored: ignored.has(one.key) })),
      meta: { scanned_at: at },
    };
  }
}
