import { Inject, Injectable } from '@nestjs/common';
import {
  type Connection,
  type ConnectionType,
  catalogEntry,
  type connectServerDatabaseSchema,
  ErrorCode,
  HealthStatus,
  portField,
  type ServerDatabase,
} from '@ops-console/shared';
import { z } from 'zod';
import { ApiError, validationFailed } from '../common/errors';
import { ConnectionsService, serverRefusal } from '../connections/connections.service';
import { ServersService } from './servers.service';

/** The part of `docker inspect` a database's settings are in. */
const configSchema = z.object({
  Env: z.array(z.string()).nullish(),
  Cmd: z.array(z.string()).nullish(),
  Entrypoint: z.array(z.string()).nullish(),
});

type Login = { user: string | null; database: string | null; password: string | null };

const NONE: Login = { user: null, database: null, password: null };

/** The sign-in a database's container was made with, from the settings its image documents. */
export function loginIn(type: ConnectionType, config: z.infer<typeof configSchema>): Login {
  const env = new Map(
    (config.Env ?? []).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)] as const),
  );
  const first = (...names: string[]): string | null => names.map((name) => env.get(name)).find(Boolean) ?? null;
  switch (type) {
    case 'postgres': {
      const user = first('POSTGRES_USER', 'POSTGRESQL_USERNAME') ?? 'postgres';
      return {
        user,
        database: first('POSTGRES_DB', 'POSTGRESQL_DATABASE') ?? user,
        password: first('POSTGRES_PASSWORD', 'POSTGRESQL_PASSWORD'),
      };
    }
    case 'mysql':
    case 'mariadb': {
      const database = first('MARIADB_DATABASE', 'MYSQL_DATABASE');
      const user = first('MARIADB_USER', 'MYSQL_USER');
      if (user !== null) return { user, database, password: first('MARIADB_PASSWORD', 'MYSQL_PASSWORD') };
      return { user: 'root', database, password: first('MARIADB_ROOT_PASSWORD', 'MYSQL_ROOT_PASSWORD') };
    }
    case 'clickhouse':
      return {
        user: first('CLICKHOUSE_USER') ?? 'default',
        database: first('CLICKHOUSE_DB') ?? 'default',
        password: first('CLICKHOUSE_PASSWORD'),
      };
    case 'sqlserver':
      return { user: 'sa', database: 'master', password: first('MSSQL_SA_PASSWORD', 'SA_PASSWORD') };
    case 'redis': {
      const words = [...(config.Entrypoint ?? []), ...(config.Cmd ?? [])].flatMap((word) => word.split(/\s+/));
      const at = words.indexOf('--requirepass');
      const given = at === -1 ? undefined : words[at + 1]?.replace(/^(["'])(.*)\1$/, '$2');
      // `sh -c 'redis-server --requirepass $REDIS_PASSWORD'` names one of the container's own variables.
      const variable = /^\$\{?(\w+)\}?$/.exec(given ?? '')?.[1];
      return { ...NONE, password: (variable ? first(variable) : given) || first('REDIS_PASSWORD') };
    }
    default:
      return NONE;
  }
}

/** The databases in a Server's containers, and the Connections made to them through the Server. */
@Injectable()
export class ServerDatabasesService {
  constructor(
    @Inject(ServersService) private readonly servers: ServersService,
    @Inject(ConnectionsService) private readonly connections: ConnectionsService,
  ) {}

  async list(id: string): Promise<ServerDatabase[]> {
    const server = await this.servers.get(id);
    const through = this.servers.connectionsThrough(id);
    const found = (server.overview?.containers ?? []).flatMap(({ name, image, state, database }) =>
      database === null ? [] : [{ name, image, running: state === 'running', type: database }],
    );
    const listed = await Promise.all(
      found.map(async ({ name, image, running, type }) => {
        const login = await this.login(id, name, type).catch((error: unknown) => {
          // Removed since the last check read the containers.
          if (error instanceof ApiError && error.status === 404) return null;
          throw error;
        });
        if (login === null) return [];
        return {
          container: name,
          type,
          image,
          running,
          port: usualPort(type),
          user: login.user,
          database: login.database,
          password_found: login.password !== null,
          connection: through.find((connection) => connection.container === name)?.name ?? null,
        };
      }),
    );
    return listed.flat();
  }

  /** Saves a Connection through the Server once one read through it worked. */
  async connect(id: string, body: z.output<typeof connectServerDatabaseSchema>): Promise<Connection> {
    const through = { server_id: id, container: body.container ?? null };
    const { config, secret } = await this.settings(id, body);
    const result = await this.connections.test(body.type, config, secret ?? null, through);
    if (result.status !== HealthStatus.Ok) {
      throw new ApiError(502, ErrorCode.UpstreamFailed, `the check failed: ${result.detail ?? 'no answer'}`);
    }
    return this.connections.create({
      name: body.name,
      type: body.type,
      access: body.access,
      config,
      secret,
      ...through,
    });
  }

  /** The settings to connect with: the ones given, then what the database's container says. */
  async settings(
    id: string,
    given: { type: ConnectionType; container?: string | null; config: Record<string, unknown>; secret?: string },
  ): Promise<{ config: Record<string, unknown>; secret: string | undefined }> {
    const { type, container = null } = given;
    const refused = serverRefusal(type);
    if (refused) throw validationFailed(`invalid body: type (${refused})`);
    const login = container === null ? NONE : await this.login(id, container, type);
    const known = {
      host: '127.0.0.1',
      [portField(type) ?? 'port']: usualPort(type),
      user: login.user,
      database: login.database,
      db_index: 0,
    };
    const fields = catalogEntry(type).fields.map((field) => field.key);
    const config = {
      ...Object.fromEntries(Object.entries(known).filter(([key, value]) => fields.includes(key) && value !== null)),
      ...given.config,
    };
    return { config, secret: given.secret ?? login.password ?? undefined };
  }

  private async login(id: string, container: string, type: ConnectionType): Promise<Login> {
    const inspect = 'inspect --type container --format "{{json .Config}}"';
    const printed = await this.servers.engine(id, inspect, container, { read: true });
    return loginIn(type, configSchema.parse(JSON.parse(printed)));
  }
}

/** The port a type's databases listen on in their containers. */
function usualPort(type: ConnectionType): number {
  const [port] = catalogEntry(type).local?.ports ?? [];
  if (port === undefined) throw validationFailed('invalid body: config (port)');
  return port;
}
