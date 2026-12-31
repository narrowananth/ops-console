import {
  AccessLevel,
  CONNECTION_CATALOG,
  type ConfigField,
  type ConnectionType,
  catalogEntry,
  portField,
  type Server,
  type ServerDatabase,
  throughServer,
} from '@ops-console/shared';
import { useState } from 'react';
import { Button } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Dropdown } from '../components/ui/dropdown';
import { Empty } from '../components/ui/empty';
import { PlusIcon } from '../components/ui/icons';
import { useConnections } from '../lib/queries';
import { useConnectDatabase, useServerDatabases } from '../lib/server-queries';
import { ascending } from '../lib/sort';
import { Mark } from './marks';
import { AskIcon, Block, CARD, Column, Failure, FIELD, Field, Pill } from './server-parts';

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
                  <Reached connection={database.connection} />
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
                <Reached connection={one.name} />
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

function Reached({ connection }: { connection: string }) {
  return (
    <span className="flex items-center gap-3 text-xs">
      <Pill tone="ok">Connected</Pill>
      <span className="font-mono">{connection}</span>
      <AskIcon prompt={`Use the Connection ${connection}. `} about={connection} />
    </span>
  );
}

const ACCESS_LABEL: Record<AccessLevel, string> = {
  [AccessLevel.None]: 'No access',
  [AccessLevel.Read]: 'Read only',
  [AccessLevel.Write]: 'Read and write',
};

const TYPES = ascending(
  CONNECTION_CATALOG.filter((entry) => throughServer(entry.id)),
  (entry) => entry.name,
).map((entry) => ({ value: entry.id, label: entry.name }));

/** A Connection's name takes fewer characters than a Server's. */
const plain = (text: string) =>
  text
    .replace(/[^A-Za-z0-9.-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .toLowerCase();

/** What the form starts with: the container's own settings, or the usual port of a database outside one. */
function initialConfig(type: ConnectionType, database: ServerDatabase | null): Record<string, string> {
  if (database) return { user: database.user ?? '', database: database.database ?? '' };
  const port = portField(type);
  return { host: '127.0.0.1', ...(port ? { [port]: String(catalogEntry(type).local?.ports[0] ?? '') } : {}) };
}

/** The typed fields as the Connection's config; an empty one is left to its default. */
function configOf(fields: ConfigField[], typed: Record<string, string>): Record<string, unknown> {
  return Object.fromEntries(
    fields.flatMap(({ key, kind }): [string, unknown][] => {
      const value = (typed[key] ?? '').trim();
      if (value === '') return [];
      if (kind === 'number') return [[key, Number(value)]];
      return [[key, kind === 'list' ? value.split(/[\s,]+/) : value]];
    }),
  );
}

function ConnectDialog({
  server,
  database,
  onClose,
}: {
  server: Server;
  database: ServerDatabase | null;
  onClose: () => void;
}) {
  const connect = useConnectDatabase(server.id);
  const [type, setType] = useState<ConnectionType>(database?.type ?? 'postgres');
  const entry = catalogEntry(type);
  const [name, setName] = useState(plain(`${server.name}-${database?.container ?? type}`));
  const [typed, setTyped] = useState(() => initialConfig(type, database));
  const [secret, setSecret] = useState('');
  const levels = entry.access.filter((level) => level !== AccessLevel.None);
  const [access, setAccess] = useState<AccessLevel>(levels[0] ?? AccessLevel.None);
  // A container is found by its name, so its address and port are not asked for.
  const fields = database ? entry.fields.filter(({ key }) => key !== 'host' && key !== portField(type)) : entry.fields;
  const pick = (next: ConnectionType) => {
    setType(next);
    setTyped(initialConfig(next, null));
    setName(plain(`${server.name}-${next}`));
    setAccess(catalogEntry(next).access.find((level) => level !== AccessLevel.None) ?? AccessLevel.None);
  };
  const save = () =>
    connect.mutate(
      {
        type,
        name: name.trim(),
        config: configOf(fields, typed),
        access,
        ...(database ? { container: database.container } : {}),
        ...(secret === '' ? {} : { secret }),
      },
      { onSuccess: onClose },
    );
  return (
    <ConfirmDialog
      title={database ? `Connect ${database.container}` : 'Connect a database'}
      action="Connect"
      pending={connect.isPending}
      disabled={name.trim() === ''}
      error={connect.error?.message}
      onConfirm={save}
      onCancel={onClose}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!connect.isPending && name.trim() !== '') save();
        }}
      >
        <p className="m-0 text-xs">The console reads from it once and saves it only when that works.</p>
        {!database && (
          <div className="flex flex-col gap-1 text-xs">
            <span className="font-semibold text-text">Type</span>
            <Dropdown label="Type" value={type} options={TYPES} onChange={pick} searchable />
          </div>
        )}
        <Field label="Connection name">
          <input
            autoComplete="off"
            spellCheck={false}
            value={name}
            onChange={(event) => setName(event.target.value)}
            className={FIELD}
          />
        </Field>
        {fields.map((field) => (
          <Field key={field.key} label={field.label}>
            <input
              autoComplete="off"
              spellCheck={false}
              value={typed[field.key] ?? ''}
              placeholder={field.placeholder}
              onChange={(event) => setTyped({ ...typed, [field.key]: event.target.value })}
              className={FIELD}
            />
          </Field>
        ))}
        <Field
          label={entry.secret.label}
          hint={database?.password_found ? "Leave it empty to use the one in the container's settings." : undefined}
        >
          <input
            type="password"
            autoComplete="new-password"
            value={secret}
            onChange={(event) => setSecret(event.target.value)}
            className={FIELD}
          />
        </Field>
        <div className="flex flex-col gap-1 text-xs">
          <span className="font-semibold text-text">Access Level</span>
          <Dropdown
            label="Access Level"
            value={access}
            options={levels.map((level) => ({ value: level, label: ACCESS_LABEL[level] }))}
            onChange={setAccess}
          />
        </div>
        <button type="submit" hidden />
      </form>
    </ConfirmDialog>
  );
}
