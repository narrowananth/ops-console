import { AccessLevel, type Connection, type Session } from '@ops-console/shared';
import { useConnections } from '../lib/queries';
import { ascending } from '../lib/sort';

/** The Connections the Session's agent may reach, A to Z: the scope less what no longer exists or has Access Level none. */
export function useScopedConnections(session: Session): Connection[] {
  const connections = useConnections().data?.data ?? [];
  const ids = session.connection_ids ?? [];
  return ascending(
    connections.filter((connection) => ids.includes(connection.id) && connection.access !== AccessLevel.None),
    (connection) => connection.name,
  );
}
