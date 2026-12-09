import { type Connection, HealthStatus, isFailing, type Message } from '@ops-console/shared';
import { useMemo } from 'react';
import { useConnections } from '../lib/queries';
import { ascending } from '../lib/sort';

/** The server of an MCP tool step, as the daemon writes it: `pg-tenant (read-only): execute_sql`. */
const SERVER_STEP = /^([\w.-]+)(?: \(read-(?:only|write)\))?: /;

/** The MCP servers whose tools the conversation called. */
function calledServers(messages: Message[]): Set<string> {
  const servers = new Set<string>();
  for (const message of messages) {
    for (const part of message.parts) {
      const server = part.kind === 'step' ? SERVER_STEP.exec(part.text)?.[1] : undefined;
      if (server) servers.add(server);
    }
  }
  return servers;
}

/** Why the Connection's last check failed, without a closing full stop: the line adds its own. */
const why = (connection: Connection): string =>
  (
    connection.status_detail ??
    (connection.status === HealthStatus.Auth ? 'its credentials were refused' : 'not answering')
  ).replace(/\.$/, '');

/**
 * A line for each Connection this Session's agent called that now fails its check. A failed tool call re-checks the
 * Connection, and `connection.checked` refetches the list, so a line comes and goes as the Connection answers.
 */
export function ConnectionTrouble({ messages }: { messages: Message[] }) {
  const connections = useConnections().data?.data ?? [];
  const called = useMemo(() => calledServers(messages), [messages]);
  const failing = connections.filter((connection) => called.has(connection.name) && isFailing(connection.status));
  return ascending(failing, (connection) => connection.name).map((connection) => (
    <div
      key={connection.id}
      role="status"
      className="rounded-lg border border-accent-300 bg-accent-100 px-3 py-2 text-xs text-accent-900"
    >
      <span className="font-mono font-semibold">{connection.name}</span>: {why(connection)}. Ask the agent to fix it, or
      tell it what changed.
    </div>
  ));
}
