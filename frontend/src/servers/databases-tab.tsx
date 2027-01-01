import { type Connection, catalogEntry, HealthStatus, type Server, type ServerDatabase } from '@ops-console/shared';
import { useState } from 'react';
import { Button, Spinner } from '../components/ui/button';
import { Empty } from '../components/ui/empty';
import { IconButton } from '../components/ui/icon-button';
import { PencilIcon, PlusIcon, ReconnectIcon } from '../components/ui/icons';
import { useConnections } from '../lib/queries';
import { useReconnect, useServerDatabases } from '../lib/server-queries';
import { ascending } from '../lib/sort';
import { ConnectDialog, EditDialog } from './database-dialogs';
import { Mark } from './marks';
import { AskIcon, Block, CARD, Column, Failure, Pill, type Tone } from './server-parts';

/** The databases on the Server, and the Connections that reach them through it. */
export function DatabasesTab({ server }: { server: Server }) {
  const found = useServerDatabases(server.id);
  const connections = useConnections();
  // A database to connect; null for one that is in no container.
  const [connecting, setConnecting] = useState<{ database: ServerDatabase | null } | null>(null);
  const through = (connections.data?.data ?? []).filter((connection) => connection.server_id === server.id);
  // A database's own row says which Connection reaches it; these reach one outside a container, or one that is gone.
  const others = through.filter((one) => !found.data?.some((database) => database.connection === one.name));
  return (
    <Column>
      <Block
        title="Databases in containers"
        aside={
          <Button className="px-2.5 py-1 text-xs" onClick={() => setConnecting({ database: null })}>
            <PlusIcon />
            Add another database
          </Button>
        }
      >
        <p className="mt-0 mb-3 px-1 text-xs text-neutral-700">
          Connect makes a Connection that goes over SSH, open to this machine only and only while it is used. Nothing
          changes on the Server.
        </p>
        {found.isError ? (
          <Failure>Could not read the databases: {found.error.message}</Failure>
        ) : found.isPending || found.data.length === 0 ? (
          <div className={CARD}>
            <Empty>
              {found.isPending
                ? 'Looking in the containers…'
                : 'No container here runs a database the console can reach through a Server.'}
            </Empty>
          </div>
        ) : (
          <ul className={LIST}>
            {found.data.map((database) => (
              <li key={database.container} aria-label={database.container} className={ITEM}>
                <Mark of={database.type} name={database.container} />
                <div className="min-w-0 flex-[1_1_16rem]">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 truncate font-semibold">{database.container}</span>
                    {!database.running && <Pill tone="idle">Not running</Pill>}
                  </div>
                  <div className="text-xs text-neutral-700">
                    {[
                      catalogEntry(database.type).name,
                      database.database && `database ${database.database}`,
                      database.user && `user ${database.user}`,
                      database.password_found && 'password found',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </div>
                {database.connection !== null ? (
                  <Reached
                    name={database.connection}
                    connection={through.find(({ name }) => name === database.connection)}
                  />
                ) : (
                  <Button
                    className="px-2.5 py-1 text-xs"
                    disabled={!database.running}
                    onClick={() => setConnecting({ database })}
                  >
                    Connect
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Block>
      {!found.isPending && others.length > 0 && (
        <Block title="Other Connections through this Server">
          <ul className={LIST}>
            {ascending(others, (one) => one.name).map((one) => (
              <li key={one.id} className={ITEM}>
                <Mark of={one.type} name={one.name} />
                <span className="min-w-0 flex-1 text-xs text-neutral-700">
                  {catalogEntry(one.type).name}
                  {one.container && ` · container ${one.container}`}
                </span>
                <Reached name={one.name} connection={one} />
              </li>
            ))}
          </ul>
        </Block>
      )}
      {connecting && (
        <ConnectDialog server={server} database={connecting.database} onClose={() => setConnecting(null)} />
      )}
    </Column>
  );
}

const LIST = `m-0 list-none divide-y divide-line overflow-hidden p-0 ${CARD}`;
const ITEM = 'flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 text-[13px]';

const STATUS: Record<HealthStatus, { label: string; tone: Tone }> = {
  [HealthStatus.Ok]: { label: 'Connected', tone: 'ok' },
  [HealthStatus.Auth]: { label: 'Sign-in failed', tone: 'bad' },
  [HealthStatus.Fail]: { label: 'Not connected', tone: 'bad' },
  [HealthStatus.Off]: { label: 'Not checked', tone: 'idle' },
  [HealthStatus.Checking]: { label: 'Checking', tone: 'info' },
};

/** The Connection that reaches a database, with how its last check went; `connection` is missing until they are read. */
function Reached({ name, connection }: { name: string; connection?: Connection }) {
  const reconnect = useReconnect();
  const failure =
    reconnect.error?.message ??
    (connection && STATUS[connection.status].tone === 'bad' ? connection.status_detail : null);
  return (
    <>
      <span className="flex items-center gap-1 text-xs">
        {connection && <Pill tone={STATUS[connection.status].tone}>{STATUS[connection.status].label}</Pill>}
        <span className="mx-2 font-mono">{name}</span>
        {connection && (
          <Change
            connection={connection}
            reconnecting={reconnect.isPending}
            onReconnect={() => reconnect.mutate(connection.id)}
          />
        )}
        <AskIcon prompt={`Use the Connection ${name}. `} about={name} />
      </span>
      {failure && (
        <div className="basis-full">
          <Failure>{failure}</Failure>
        </div>
      )}
    </>
  );
}

function Change({
  connection,
  reconnecting,
  onReconnect,
}: {
  connection: Connection;
  reconnecting: boolean;
  onReconnect: () => void;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <>
      <IconButton label={`Reconnect ${connection.name}`} disabled={reconnecting} onClick={onReconnect}>
        {reconnecting ? <Spinner /> : <ReconnectIcon />}
      </IconButton>
      <IconButton label={`Edit ${connection.name}`} onClick={() => setEditing(true)}>
        <PencilIcon />
      </IconButton>
      {editing && <EditDialog connection={connection} onClose={() => setEditing(false)} />}
    </>
  );
}
