import {
  AccessLevel,
  type Connection,
  type ConnectionType,
  catalogEntry,
  HealthStatus,
  Scope,
} from '@ops-console/shared';
import { useEffect, useRef, useState } from 'react';
import { BrandIcon, connectionBrand } from '../components/ui/brand-icon';
import { Button, Spinner } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Empty } from '../components/ui/empty';
import { useConnections } from '../lib/queries';
import { useScopes } from '../lib/remote-queries';
import { ConnectionForm, type Prefill } from './connection-form';
import { addressOf } from './fields';
import { useCheckConnection, useDeleteConnection } from './queries';
import { TypePicker } from './type-picker';

const ACCESS_LABELS: Record<AccessLevel, string> = {
  [AccessLevel.None]: 'Off',
  [AccessLevel.Read]: 'Read-only',
  [AccessLevel.Write]: 'Read / write',
};

/** What the dialog shows: the picker, or the form for a picked type or an edited Connection. */
type Step = { kind: 'pick' } | { kind: 'form'; type: ConnectionType; prefill?: Prefill; connection?: Connection };

/** The Connections page: every Connection with its status, and New Connection. */
export function ConnectionsPage() {
  const connections = useConnections();
  const manages = useScopes().holds(Scope.Connections);
  const [step, setStep] = useState<Step | null>(null);
  const list = connections.data?.data ?? [];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <p className="m-0 flex-1 text-[13px] text-neutral-700">
          The agent in any Session can also set up, change and delete Connections when you ask it.
        </p>
        {manages && (
          <Button variant="primary" onClick={() => setStep({ kind: 'pick' })}>
            New Connection
          </Button>
        )}
      </div>
      {connections.isPending ? (
        <Empty>Loading the Connections…</Empty>
      ) : connections.error ? (
        <p role="alert" className="m-0 text-[13px] text-accent-700">
          {connections.error.message}
        </p>
      ) : list.length === 0 ? (
        <Empty>No Connections yet. Add one with New Connection, or ask the agent in any Session.</Empty>
      ) : (
        <ul aria-label="Connections" className="m-0 flex list-none flex-col gap-2 p-0">
          {list.map((connection) => (
            <ConnectionRow
              key={connection.id}
              connection={connection}
              manages={manages}
              onEdit={() => setStep({ kind: 'form', type: connection.type, connection })}
            />
          ))}
        </ul>
      )}
      {step && (
        <NewConnectionDialog
          step={step}
          onStep={setStep}
          onClose={() => setStep(null)}
          title={step.kind === 'form' && step.connection ? 'Edit Connection' : 'New Connection'}
        />
      )}
    </div>
  );
}

function ConnectionRow({
  connection,
  manages,
  onEdit,
}: {
  connection: Connection;
  /** False on a Paired device without the `connections` Scope: the row only shows. */
  manages: boolean;
  onEdit: () => void;
}) {
  const check = useCheckConnection();
  const remove = useDeleteConnection();
  const [confirming, setConfirming] = useState(false);
  const failing = connection.status === HealthStatus.Fail || connection.status === HealthStatus.Auth;
  return (
    <li
      aria-label={connection.name}
      className="flex items-center gap-3 rounded-lg border border-line bg-card px-4 py-3 shadow-sm"
    >
      <BrandIcon brand={connectionBrand(connection.type)} size="md" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-[14px] font-semibold">
          {connection.name}
          <span className="text-xs font-normal text-neutral-700">{catalogEntry(connection.type).name}</span>
        </div>
        <div className="truncate font-mono text-xs text-neutral-700">{addressOf(connection.config)}</div>
        {failing && connection.status_detail && (
          <div role="alert" className="text-xs text-accent-700">
            {connection.status_detail}
          </div>
        )}
      </div>
      <span className="text-xs text-neutral-700">{ACCESS_LABELS[connection.access]}</span>
      <span className={`text-xs font-semibold ${failing ? 'text-accent-700' : 'text-neutral-700'}`}>
        {connection.status}
        {connection.latency_ms !== null && !failing && ` · ${connection.latency_ms} ms`}
      </span>
      {manages && (
        <>
          <Button
            className="px-2.5 py-1 text-xs"
            disabled={check.isPending}
            onClick={() => check.mutate(connection.id)}
          >
            {check.isPending && <Spinner />}
            Check
          </Button>
          <Button className="px-2.5 py-1 text-xs" onClick={onEdit}>
            Edit
          </Button>
          <Button className="px-2.5 py-1 text-xs" onClick={() => setConfirming(true)}>
            Delete…
          </Button>
        </>
      )}
      {confirming && (
        <ConfirmDialog
          title={`Delete ${connection.name}?`}
          action="Delete"
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate(connection.id, { onSuccess: () => setConfirming(false) })}
          onCancel={() => setConfirming(false)}
        >
          Its Keychain item and its MCP Server go too. Sessions no longer reach it.
        </ConfirmDialog>
      )}
    </li>
  );
}

/** The picker and the form in one modal; Escape and a click on the dimmed page close it. */
function NewConnectionDialog({
  step,
  title,
  onStep,
  onClose,
}: {
  step: Step;
  title: string;
  onStep: (step: Step) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const box = dialog.current;
    if (!box || box.open) return;
    box.showModal();
    return () => box.close();
  }, []);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes a modal dialog natively; the click is the backdrop
    <dialog
      ref={dialog}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="m-auto h-[min(640px,calc(100vh-48px))] w-[min(860px,calc(100vw-32px))] flex-col rounded-xl border border-line bg-surface p-0 text-text shadow-2xl backdrop:bg-scrim/35 open:flex"
    >
      <div className="flex items-center border-b border-line px-5 py-3">
        <h2 className="m-0 flex-1 font-heading text-base">{title}</h2>
        <Button className="px-2.5 py-1 text-xs" onClick={onClose}>
          Close
        </Button>
      </div>
      {step.kind === 'pick' ? (
        <TypePicker onPick={(pick) => onStep({ kind: 'form', ...pick })} />
      ) : (
        <ConnectionForm
          key={step.connection?.id ?? step.type}
          type={step.type}
          connection={step.connection}
          prefill={step.prefill}
          onDone={onClose}
          onBack={() => (step.connection ? onClose() : onStep({ kind: 'pick' }))}
        />
      )}
    </dialog>
  );
}
