import {
  AccessLevel,
  allowsAccess,
  type Connection,
  type ConnectionType,
  catalogEntry,
  defaultAccess,
  hasServer,
  ServerInstall,
} from '@ops-console/shared';
import { useEffect, useRef, useState } from 'react';
import { BrandIcon, connectionBrand } from '../components/ui/brand-icon';
import { Button, Spinner } from '../components/ui/button';
import { Elapsed } from '../components/ui/elapsed';
import { Segmented } from '../components/ui/segmented';
import { ACCESS_TIPS, toConfig } from './fields';
import {
  useConnectionTypes,
  useCreateConnection,
  useInstallServer,
  useTestConnection,
  useUpdateConnection,
} from './queries';

const input = 'w-full rounded-md border border-divider bg-card px-2 py-1.5 font-mono text-[13px] text-text';

/** What a URL import or an edit starts the form with. */
export type Prefill = { drafts: Record<string, string>; secret?: string };

/**
 * Add (no `connection`) or edit one Connection of a type. Blank fields on edit keep their value. A type whose server is
 * missing starts its install when the form opens; Test and Save wait for it.
 */
export function ConnectionForm({
  type,
  connection,
  prefill,
  onDone,
  onBack,
}: {
  type: ConnectionType;
  connection?: Connection;
  prefill?: Prefill;
  onDone: () => void;
  onBack: () => void;
}) {
  const entry = catalogEntry(type);
  const create = useCreateConnection();
  const update = useUpdateConnection();
  const test = useTestConnection();
  const [name, setName] = useState(connection?.name ?? '');
  const [access, setAccess] = useState<AccessLevel>(connection?.access ?? defaultAccess(type));
  const [drafts, setDrafts] = useState<Record<string, string>>(prefill?.drafts ?? {});
  const [secret, setSecret] = useState(prefill?.secret ?? '');
  const install = useServerInstall(type);
  const config = toConfig(type, drafts);
  const error = create.error ?? update.error ?? test.error;
  const needsSecret = !connection && entry.secret.required;
  const blocked = install.busy || (needsSecret && secret === '');

  const save = () => {
    const withSecret = secret ? { secret } : {};
    if (connection) {
      update.mutate({ id: connection.id, body: { name, access, config, ...withSecret } }, { onSuccess: onDone });
    } else {
      create.mutate({ name, type, access, config, ...withSecret }, { onSuccess: onDone });
    }
  };

  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-line px-5 py-2.5">
        <Button className="px-2.5 py-1 text-xs" onClick={onBack}>
          ← Back
        </Button>
        <BrandIcon brand={connectionBrand(type)} size="sm" />
        <h2 className="m-0 font-heading text-[14px]">
          {connection ? `Edit ${connection.name}` : `New ${entry.name} Connection`}
        </h2>
      </div>
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 py-4">
        {install.bar}
        {connection && (
          <p className="m-0 text-[13px] text-neutral-700">Leave a field blank to keep its current value.</p>
        )}
        <label className="flex flex-col gap-1 text-xs font-semibold">
          Name
          <input
            className={input}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="orders-staging"
          />
          <span className="font-normal text-neutral-700">Also the name of the MCP Server the agent sees.</span>
        </label>
        {entry.fields.map((field) => {
          const current = connection?.config[field.key];
          return (
            <label key={field.key} className="flex flex-col gap-1 text-xs font-semibold">
              {field.label}
              <input
                className={input}
                type={field.kind === 'number' ? 'number' : 'text'}
                value={drafts[field.key] ?? ''}
                placeholder={
                  current === undefined
                    ? field.placeholder
                    : Array.isArray(current)
                      ? current.join(', ')
                      : String(current)
                }
                onChange={(event) => setDrafts({ ...drafts, [field.key]: event.target.value })}
              />
            </label>
          );
        })}
        {entry.secret.holds !== 'none' && (
          <div className="flex flex-col gap-1 text-xs font-semibold">
            <label htmlFor="connection-secret">
              {entry.secret.label}
              {entry.secret.required ? '' : ' (optional)'}
            </label>
            {entry.secret.multiline ? (
              <textarea
                id="connection-secret"
                className={input}
                rows={4}
                value={secret}
                spellCheck={false}
                onChange={(event) => setSecret(event.target.value)}
              />
            ) : (
              <input
                id="connection-secret"
                className={input}
                type="password"
                autoComplete="off"
                value={secret}
                placeholder={connection?.secret_stored ? 'stored in the Keychain' : ''}
                onChange={(event) => setSecret(event.target.value)}
              />
            )}
            <span className="font-normal text-neutral-700">Kept in the Keychain; never shown again.</span>
          </div>
        )}
        <div className="flex flex-col gap-1">
          <Segmented
            label="Agent access"
            hint="The Access Level: what the agent may do on this Connection. The console enforces it when the MCP Server starts."
            value={access}
            onChange={setAccess}
            options={[
              { value: AccessLevel.None, label: 'Off' },
              { value: AccessLevel.Read, label: 'Read-only' },
              { value: AccessLevel.Write, label: 'Read / write' },
            ].map((option) => ({
              ...option,
              disabled: !allowsAccess(type, option.value),
              title: allowsAccess(type, option.value) ? ACCESS_TIPS[option.value] : (entry.accessNote ?? undefined),
            }))}
          />
          <span className="text-xs text-neutral-700">
            {ACCESS_TIPS[access]}
            {entry.accessNote && ` ${entry.accessNote}`}
          </span>
        </div>
        {test.data && (
          <p role="status" className={`m-0 text-xs ${test.data.status === 'ok' ? 'text-text' : 'text-accent-700'}`}>
            {test.data.status === 'ok' ? `Connected in ${test.data.latency_ms} ms.` : `Failed: ${test.data.detail}`}
          </p>
        )}
        {connection?.status_detail && (
          <p role="alert" className="m-0 text-xs text-accent-700">
            {connection.status_detail}
          </p>
        )}
        {error && (
          <p role="alert" className="m-0 text-xs text-accent-700">
            {error.message}
          </p>
        )}
      </div>
      <div className="flex items-center gap-2.5 border-t border-line px-5 py-3.5">
        <Button
          title={hasServer(type) ? 'Try to reach the database with these settings. Saves nothing.' : undefined}
          disabled={!hasServer(type) || test.isPending || blocked}
          onClick={() => {
            create.reset();
            update.reset();
            test.mutate({ type, config, ...(secret ? { secret } : {}) });
          }}
        >
          {test.isPending && <Spinner />}
          Test
        </Button>
        <Button
          variant="primary"
          className="ml-auto"
          disabled={create.isPending || update.isPending || name === '' || blocked}
          title={name === '' ? 'Give it a Name first' : undefined}
          onClick={save}
        >
          {connection ? 'Save changes' : 'Save'}
        </Button>
      </div>
    </div>
  );
}

/**
 * The type's Server install: starts it once when the form opens on a missing server, and shows its progress, or its
 * failure with Install again.
 */
function useServerInstall(type: ConnectionType) {
  const types = useConnectionTypes();
  const state = types.data?.find((one) => one.id === type);
  const install = useInstallServer();
  const asked = useRef(false);
  const [since, setSince] = useState<number | null>(null);
  useEffect(() => {
    if (state?.install !== ServerInstall.Missing || asked.current) return;
    asked.current = true;
    setSince(Date.now());
    install.mutate(type);
  }, [state?.install, type, install]);
  const busy = types.isPending || state?.install === ServerInstall.Installing || install.isPending;
  const again = () => {
    setSince(Date.now());
    install.mutate(type);
  };
  const lines = state?.output ?? [];
  const bar =
    state?.install === ServerInstall.Installing ? (
      <section aria-label="Server install" className="rounded-md border border-line bg-surface/40 px-3 py-2 text-xs">
        <div className="flex items-center gap-2 font-semibold">
          <Spinner />
          Installing {state.server?.package}
          {since !== null && <Elapsed from={new Date(since).toISOString()} to={null} running className="ml-auto" />}
        </div>
        {lines.length > 0 && <pre className="m-0 mt-1 font-mono text-[11px] text-neutral-700">{lines.join('\n')}</pre>}
      </section>
    ) : state?.install === ServerInstall.Failed ? (
      <section aria-label="Server install" role="alert" className="rounded-md border border-accent px-3 py-2 text-xs">
        <div className="font-semibold text-accent-700">
          Installing {state.server?.package} failed: {state.detail}
        </div>
        {lines.length > 0 && <pre className="m-0 mt-1 font-mono text-[11px] text-neutral-700">{lines.join('\n')}</pre>}
        <Button className="mt-2 px-2.5 py-1 text-xs" onClick={again}>
          Install again
        </Button>
      </section>
    ) : install.error ? (
      <p role="alert" className="m-0 text-xs text-accent-700">
        {install.error.message}
      </p>
    ) : null;
  return { busy, bar };
}
