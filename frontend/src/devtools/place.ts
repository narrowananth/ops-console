import type { Connection } from '@ops-console/shared';
import { hostOf } from './fields';

export type Place = 'local' | 'external';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', 'host.docker.internal']);

const isLocalHost = (host: string): boolean => {
  const name = host.toLowerCase();
  return LOCAL_HOSTS.has(name) || name.endsWith('.local');
};

/** Where a Connection runs, decided by its host each time: On this Mac, or External (also when it has no host). */
export function connectionPlace(connection: Pick<Connection, 'config'>): Place {
  // `hostOf` joins the port on; Kafka lists servers, so the first one decides.
  const first = hostOf(connection.config).split(',')[0]?.trim() ?? '';
  return [first, first.replace(/:\d+$/, '')].some(isLocalHost) ? 'local' : 'external';
}

/** The port a Connection reaches, from whichever field holds it; null when it has none. */
export function portOf(config: Record<string, unknown>): number | null {
  const port = Number(
    config.port ?? config.http_port ?? /:(\d+)(?:,|$)/.exec(String(config.bootstrap_servers ?? ''))?.[1],
  );
  return Number.isInteger(port) && port > 0 ? port : null;
}
