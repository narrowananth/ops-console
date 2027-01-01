import {
  AccessLevel,
  CONNECTION_CATALOG,
  type ConfigField,
  type Connection,
  type ConnectionType,
  catalogEntry,
  portField,
  type Server,
  type ServerDatabase,
  throughServer,
} from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Dropdown } from '../components/ui/dropdown';
import { ApiError } from '../lib/api';
import { useConnectDatabase, useEditConnection } from '../lib/server-queries';
import { ascending } from '../lib/sort';
import { STORED } from './server-form';
import { FIELD, Field } from './server-parts';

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

/**
 * A typed field as the config holds it; null for an empty one, which is left to its default. The API
 * says what is wrong with a number that is none.
 */
function typedValue({ key, kind }: ConfigField, typed: Record<string, string>): unknown {
  const value = (typed[key] ?? '').trim();
  if (value === '') return null;
  if (kind === 'number') return Number.isNaN(Number(value)) ? value : Number(value);
  return kind === 'list' ? value.split(/[\s,]+/) : value;
}

/** What a form asks for. A container is found by its name, so its address and port are left out. */
const fieldsOf = (type: ConnectionType, inContainer: boolean): ConfigField[] =>
  catalogEntry(type).fields.filter(({ key }) => !inContainer || (key !== 'host' && key !== portField(type)));

/** A stored config as its form shows it. */
const typedOf = (fields: ConfigField[], config: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(
    fields.map(({ key }) => {
      const value = config[key] ?? '';
      return [key, Array.isArray(value) ? value.join(', ') : String(value)];
    }),
  );

type Draft = { name: string; typed: Record<string, string>; secret: string; access: AccessLevel };

/** The fields of a Connection, for a new one and for one being changed. Enter in one saves. */
function ConnectionForm({
  type,
  fields,
  levels,
  draft,
  onChange,
  onSubmit,
  secretHint,
  secretPlaceholder,
  children,
}: {
  type: ConnectionType;
  fields: ConfigField[];
  levels: readonly AccessLevel[];
  draft: Draft;
  onChange: (draft: Draft) => void;
  onSubmit: () => void;
  secretHint?: string;
  secretPlaceholder?: string;
  children: ReactNode;
}) {
  const { name, typed, secret, access } = draft;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {children}
      <Field label="Connection name">
        <input
          autoComplete="off"
          spellCheck={false}
          value={name}
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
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
            onChange={(event) => onChange({ ...draft, typed: { ...typed, [field.key]: event.target.value } })}
            className={FIELD}
          />
        </Field>
      ))}
      <Field label={catalogEntry(type).secret.label} hint={secretHint}>
        <input
          type="password"
          autoComplete="new-password"
          value={secret}
          placeholder={secretPlaceholder}
          onChange={(event) => onChange({ ...draft, secret: event.target.value })}
          className={FIELD}
        />
      </Field>
      <div className="flex flex-col gap-1 text-xs">
        <span className="font-semibold text-text">Access Level</span>
        <Dropdown
          label="Access Level"
          value={access}
          options={levels.map((level) => ({ value: level, label: ACCESS_LABEL[level] }))}
          onChange={(next) => onChange({ ...draft, access: next })}
        />
      </div>
      <button type="submit" hidden />
    </form>
  );
}

const agentLevels = (type: ConnectionType) => catalogEntry(type).access.filter((level) => level !== AccessLevel.None);

/** Makes a Connection to a database on the Server; null is one in no container. */
export function ConnectDialog({
  server,
  database,
  onClose,
}: {
  server: Server;
  database: ServerDatabase | null;
  onClose: () => void;
}) {
  const connect = useConnectDatabase(server.id);
  const start = (type: ConnectionType): Draft => ({
    name: plain(`${server.name}-${database?.container ?? type}`),
    typed: initialConfig(type, database),
    secret: '',
    access: agentLevels(type)[0] ?? AccessLevel.None,
  });
  const [type, setType] = useState<ConnectionType>(database?.type ?? 'postgres');
  const [draft, setDraft] = useState(() => start(type));
  const fields = fieldsOf(type, database !== null);
  const ready = draft.name.trim() !== '' && !connect.isPending;
  const save = () =>
    connect.mutate(
      {
        type,
        name: draft.name.trim(),
        config: Object.fromEntries(
          fields.map((field) => [field.key, typedValue(field, draft.typed)]).filter(([, value]) => value !== null),
        ),
        access: draft.access,
        ...(database ? { container: database.container } : {}),
        ...(draft.secret === '' ? {} : { secret: draft.secret }),
      },
      { onSuccess: onClose },
    );
  return (
    <ConfirmDialog
      title={database ? `Connect ${database.container}` : 'Connect a database'}
      action="Connect"
      pending={connect.isPending}
      disabled={!ready}
      error={connect.error?.message}
      onConfirm={save}
      onCancel={onClose}
    >
      <ConnectionForm
        type={type}
        fields={fields}
        levels={agentLevels(type)}
        draft={draft}
        onChange={setDraft}
        onSubmit={() => ready && save()}
        secretHint={database?.password_found ? "Leave it empty to use the one in the container's settings." : undefined}
      >
        <p className="m-0 text-xs">The console reads from it once and saves it only when that works.</p>
        {!database && (
          <div className="flex flex-col gap-1 text-xs">
            <span className="font-semibold text-text">Type</span>
            <Dropdown
              label="Type"
              value={type}
              options={TYPES}
              onChange={(next) => {
                setType(next);
                setDraft(start(next));
              }}
              searchable
            />
          </div>
        )}
      </ConnectionForm>
    </ConfirmDialog>
  );
}

/** The status of a check that failed, as against a change the console refused. */
const CHECK_FAILED = 502;

/** Changes a Connection that goes through a Server. Only what changed is sent. */
export function EditDialog({ connection, onClose }: { connection: Connection; onClose: () => void }) {
  const { type, container } = connection;
  const edit = useEditConnection(connection.id);
  const fields = fieldsOf(type, container !== null);
  const stored = typedOf(fields, connection.config);
  const [draft, setDraft] = useState<Draft>({
    name: connection.name,
    typed: stored,
    secret: '',
    access: connection.access,
  });
  const name = draft.name.trim();
  const config = Object.fromEntries(
    fields
      .filter(({ key }) => (draft.typed[key] ?? '').trim() !== stored[key])
      .map((field) => [field.key, typedValue(field, draft.typed)]),
  );
  const change = {
    ...(name === connection.name ? {} : { name }),
    ...(Object.keys(config).length === 0 ? {} : { config }),
    ...(draft.secret === '' ? {} : { secret: draft.secret }),
    ...(draft.access === connection.access ? {} : { access: draft.access }),
  };
  const ready = name !== '' && Object.keys(change).length > 0 && !edit.isPending;
  const save = (check: boolean) => edit.mutate({ ...change, check }, { onSuccess: onClose });
  const unanswered = edit.error instanceof ApiError && edit.error.status === CHECK_FAILED;
  return (
    <ConfirmDialog
      title={`Edit ${connection.name}`}
      action="Save"
      alternative={unanswered ? { action: 'Save anyway', onConfirm: () => save(false) } : undefined}
      pending={edit.isPending}
      disabled={!ready}
      error={edit.error?.message}
      onConfirm={() => save(true)}
      onCancel={onClose}
    >
      <ConnectionForm
        type={type}
        fields={fields}
        levels={catalogEntry(type).access}
        draft={draft}
        onChange={setDraft}
        onSubmit={() => ready && save(true)}
        secretPlaceholder={connection.secret_stored ? STORED : undefined}
      >
        <p className="m-0 text-xs">
          {container !== null && `${catalogEntry(type).name} in the container ${container}. `}
          The console reads from it once with the change and saves only when that works.
        </p>
      </ConnectionForm>
    </ConfirmDialog>
  );
}
