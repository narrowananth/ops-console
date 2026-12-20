import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  CONNECTION_CATALOG,
  type ConnectionType,
  type ConnectionTypeState,
  catalogEntry,
  ErrorCode,
  isConnectionType,
  ServerInstall,
} from '@ops-console/shared';
import { ApiError, validationFailed } from '../common/errors';
import { STORE, type Store } from '../db/store';
import { SERVER_INSTALLER, type ServerInstaller } from './server-installer';

/** How many of the installer's last lines a type keeps. */
const KEPT_LINES = 8;

type Known = { install: ServerInstall; detail: string | null; output: string[] };

/**
 * Each Connection type's Server install state, held in memory: looked at once on the first read, then moved by installs
 * started here. An install of a type answers at once and goes on in the background; one asked for while it runs joins it.
 */
@Injectable()
export class ConnectionTypesService {
  private readonly logger = new Logger('connection-types');
  private readonly known = new Map<ConnectionType, Known>();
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
    if (this.known.get(id)?.install === ServerInstall.Installing) return this.state(id);
    this.set(id, { install: ServerInstall.Installing, detail: null, output: [] });
    void this.installer
      .install(server, (line) => {
        const now = this.known.get(id);
        if (now?.install !== ServerInstall.Installing) return;
        this.set(id, { ...now, output: [...now.output, line].slice(-KEPT_LINES) });
      })
      .then(
        () => this.set(id, { install: ServerInstall.Installed, detail: null, output: [] }),
        (error: unknown) => {
          const detail = error instanceof Error ? error.message : String(error);
          this.logger.warn(`installing the ${id} server failed: ${detail}`);
          this.set(id, { install: ServerInstall.Failed, detail, output: this.known.get(id)?.output ?? [] });
        },
      );
    return this.state(id);
  }

  /** Looks at what is installed once; every type with a server in parallel. */
  private lookOnce(): Promise<void> {
    this.looked ??= Promise.all(
      CONNECTION_CATALOG.map(async (entry) => {
        if (!entry.server || this.known.has(entry.id)) return;
        const there = await this.installer.installed(entry.server).catch(() => false);
        if (this.known.has(entry.id)) return;
        this.known.set(entry.id, {
          install: there ? ServerInstall.Installed : ServerInstall.Missing,
          detail: null,
          output: [],
        });
      }),
    ).then(() => {});
    return this.looked;
  }

  private set(id: ConnectionType, known: Known): void {
    this.known.set(id, known);
    this.store.emit('connection_type.install', this.state(id));
  }

  private state(id: ConnectionType): ConnectionTypeState {
    const server = catalogEntry(id).server;
    const known = this.known.get(id);
    return {
      id,
      server: server ? { runner: server.runner, package: server.package } : null,
      install: server ? (known?.install ?? ServerInstall.Missing) : ServerInstall.None,
      detail: known?.detail ?? null,
      output: known?.output ?? [],
    };
  }
}
