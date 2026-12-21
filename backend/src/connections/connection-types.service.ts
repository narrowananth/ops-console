import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  CONNECTION_CATALOG,
  type ConnectionType,
  type ConnectionTypeState,
  catalogEntry,
  ErrorCode,
  isConnectionType,
  ServerInstall,
  type ServerPackage,
} from '@ops-console/shared';
import { ApiError, validationFailed } from '../common/errors';
import { STORE, type Store } from '../db/store';
import { SERVER_INSTALLER, type ServerInstaller } from './server-installer';

/** How many of the installer's last lines a type keeps. */
const KEPT_LINES = 8;

type Known = { install: ServerInstall; detail: string | null; output: string[] };

/** Types that start the same package, such as every engine on dbhub, share one install. */
const packageKey = (server: ServerPackage): string => `${server.runner}:${server.package}`;

/**
 * Each Connection type's Server install state, held in memory by server package: looked at once on the first read, then
 * moved by installs started here. An install answers at once and goes on in the background; one asked for while the
 * same package installs, for this type or another that starts it, joins it.
 */
@Injectable()
export class ConnectionTypesService {
  private readonly logger = new Logger('connection-types');
  private readonly known = new Map<string, Known>();
  private looked: Promise<void> | null = null;

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SERVER_INSTALLER) private readonly installer: ServerInstaller,
  ) {}

  async list(): Promise<ConnectionTypeState[]> {
    await this.lookOnce();
    return CONNECTION_CATALOG.map((entry) => this.state(entry.id));
  }

  async install(id: string): Promise<ConnectionTypeState> {
    if (!isConnectionType(id)) throw new ApiError(404, ErrorCode.NotFound, `no Connection type ${id}`);
    const server = catalogEntry(id).server;
    if (!server) throw validationFailed(`${id} has no MCP server to install`);
    await this.lookOnce();
    const key = packageKey(server);
    if (this.known.get(key)?.install === ServerInstall.Installing) return this.state(id);
    this.set(key, { install: ServerInstall.Installing, detail: null, output: [] });
    void this.installer
      .install(server, (line) => {
        const now = this.known.get(key);
        if (now?.install !== ServerInstall.Installing) return;
        this.set(key, { ...now, output: [...now.output, line].slice(-KEPT_LINES) });
      })
      .then(
        () => this.set(key, { install: ServerInstall.Installed, detail: null, output: [] }),
        (error: unknown) => {
          const detail = error instanceof Error ? error.message : String(error);
          this.logger.warn(`installing ${server.package} for ${id} failed: ${detail}`);
          this.set(key, { install: ServerInstall.Failed, detail, output: this.known.get(key)?.output ?? [] });
        },
      );
    return this.state(id);
  }

  /** Looks at what is installed once; every package in parallel. */
  private lookOnce(): Promise<void> {
    const servers = new Map(
      CONNECTION_CATALOG.flatMap((entry) => (entry.server ? [[packageKey(entry.server), entry.server] as const] : [])),
    );
    this.looked ??= Promise.all(
      [...servers].map(async ([key, server]) => {
        if (this.known.has(key)) return;
        const there = await this.installer.installed(server).catch(() => false);
        if (this.known.has(key)) return;
        this.known.set(key, {
          install: there ? ServerInstall.Installed : ServerInstall.Missing,
          detail: null,
          output: [],
        });
      }),
    ).then(() => {});
    return this.looked;
  }

  /** Moves a package's state, and tells the browser about every type that starts it. */
  private set(key: string, known: Known): void {
    this.known.set(key, known);
    for (const entry of CONNECTION_CATALOG)
      if (entry.server && packageKey(entry.server) === key)
        this.store.emit('connection_type.install', this.state(entry.id));
  }

  private state(id: ConnectionType): ConnectionTypeState {
    const server = catalogEntry(id).server;
    const known = server ? this.known.get(packageKey(server)) : undefined;
    return {
      id,
      server: server ? { runner: server.runner, package: server.package } : null,
      install: server ? (known?.install ?? ServerInstall.Missing) : ServerInstall.None,
      detail: known?.detail ?? null,
      output: known?.output ?? [],
    };
  }
}
