import { type CreateLink, type LinkedEnvironment, LinkKind, LinkState } from '@ops-console/shared';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { Button, Spinner } from '../components/ui/button';
import { Checkbox } from '../components/ui/checkbox';
import { StatusPill } from '../components/ui/pathway';
import { Segmented } from '../components/ui/segmented';
import { useCreateLink, useLinkAction, useLinkedEnvironments, useLinkOptions } from '../lib/environment-queries';
import { switchEnvironment } from '../lib/environment-target';
import { INPUT, LINK_STATE, linkWhere, SMALL } from './environment-look';

export type AddKind = 'ssh' | 'wsl' | 'console';

const KIND_LABEL: Record<AddKind, string> = {
  ssh: 'SSH host',
  wsl: 'WSL distribution',
  console: 'Another console',
};

/**
 * Add environment: an SSH host (from `~/.ssh/config` or typed), a WSL distribution on Windows, or another console by
 * the pairing link it made. Once added, the dialog follows the link as it comes up: the Verification code to approve
 * there, the password SSH asks for, or why it failed. Escape, Close and a click on the dimmed page close it; the link
 * keeps going.
 */
export function AddEnvironmentDialog({
  initialKind = 'ssh',
  initialHost,
  onClose,
  onLinked,
}: {
  initialKind?: AddKind;
  /** The host an agent's Link request named. */
  initialHost?: string | null;
  onClose: () => void;
  /** Called once with the new link, as soon as it is made. */
  onLinked?: (link: LinkedEnvironment) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [kind, setKind] = useState<AddKind>(initialKind);
  const [made, setMade] = useState<string | null>(null);
  const options = useLinkOptions(true);
  const create = useCreateLink();
  const links = useLinkedEnvironments();
  const link = links.data?.find((one) => one.id === made) ?? null;

  useEffect(() => {
    const box = dialog.current;
    if (!box || box.open) return;
    box.showModal();
    return () => box.close();
  }, []);

  const wslAvailable = options.data?.wsl.available ?? false;
  const submit = (input: CreateLink) =>
    create.mutate(input, {
      onSuccess: (created) => {
        setMade(created.id);
        onLinked?.(created);
      },
    });

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes a modal dialog natively; the click is the backdrop
    <dialog
      ref={dialog}
      aria-labelledby="add-environment-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="m-auto w-[min(560px,calc(100vw-32px))] overflow-hidden rounded-2xl border border-line bg-card p-0 text-text shadow-2xl backdrop:bg-scrim/35"
    >
      <div className="flex items-center gap-3 px-5 pt-5 pb-2">
        <h2 id="add-environment-title" className="m-0 flex-1 font-heading text-base">
          Add environment
        </h2>
        <Button icon className="size-8 rounded-full" aria-label="Close" onClick={onClose}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </Button>
      </div>
      <div className="flex flex-col gap-4 px-5 pb-5">
        {link ? (
          <LinkProgress link={link} onClose={onClose} />
        ) : (
          <>
            <Segmented
              label="What to link"
              hideLabel
              value={kind}
              onChange={setKind}
              options={(['ssh', 'wsl', 'console'] as const).map((value) => ({
                value,
                label: KIND_LABEL[value],
                disabled: value === 'wsl' && !wslAvailable,
                title:
                  value === 'wsl' && !wslAvailable
                    ? 'WSL is on Windows only, with a distribution installed'
                    : undefined,
              }))}
            />
            {kind === 'ssh' && (
              <SshForm
                hosts={options.data?.ssh.hosts ?? []}
                available={options.data?.ssh.available ?? true}
                initialHost={initialHost ?? ''}
                pending={create.isPending}
                onSubmit={submit}
              />
            )}
            {kind === 'wsl' && (
              <WslForm distros={options.data?.wsl.distros ?? []} pending={create.isPending} onSubmit={submit} />
            )}
            {kind === 'console' && <ConsoleForm pending={create.isPending} onSubmit={submit} />}
            {create.error && (
              <p role="alert" className="m-0 text-xs text-accent-700">
                {create.error.message}
              </p>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}

function Field({ label, children, id }: { label: string; id: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-xs font-semibold">
        {label}
      </label>
      {children}
    </div>
  );
}

function SshForm({
  hosts,
  available,
  initialHost,
  pending,
  onSubmit,
}: {
  hosts: { alias: string; hostname: string | null; user: string | null; port: number | null }[];
  available: boolean;
  initialHost: string;
  pending: boolean;
  onSubmit: (input: CreateLink) => void;
}) {
  const id = useId();
  const [host, setHost] = useState(initialHost);
  const [user, setUser] = useState('');
  const [port, setPort] = useState('');
  const [label, setLabel] = useState('');
  const [install, setInstall] = useState(true);
  const portValid = port === '' || (/^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65535);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (host.trim() === '' || !portValid) return;
    onSubmit({
      kind: LinkKind.Ssh,
      host: host.trim(),
      user: user.trim() || null,
      port: port === '' ? null : Number(port),
      install,
      ...(label.trim() ? { label: label.trim() } : {}),
    });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      {!available && (
        <p className="m-0 text-xs text-accent-700">No `ssh` client was found on this machine. Install OpenSSH first.</p>
      )}
      {hosts.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-xs font-semibold">From ~/.ssh/config</span>
          <ul aria-label="SSH hosts" className="m-0 flex max-h-36 list-none flex-wrap gap-1.5 overflow-auto p-0">
            {hosts.map((one) => (
              <li key={one.alias}>
                <button
                  type="button"
                  aria-pressed={host === one.alias}
                  title={[one.user && `${one.user}@`, one.hostname ?? one.alias, one.port && `:${one.port}`]
                    .filter(Boolean)
                    .join('')}
                  onClick={() => setHost(one.alias)}
                  className={`cursor-pointer rounded-full border px-2.5 py-1 font-mono text-xs ${
                    host === one.alias ? 'border-accent bg-accent-100 text-accent-700' : 'border-line bg-surface'
                  }`}
                >
                  {one.alias}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <Field label="Host" id={`${id}-host`}>
        <input
          id={`${id}-host`}
          value={host}
          // biome-ignore lint/a11y/noAutofocus: the dialog opens because the operator asked to add an environment
          autoFocus
          placeholder="devbox.example.com or a ~/.ssh/config alias"
          onChange={(event) => setHost(event.target.value)}
          className={`${INPUT} font-mono`}
        />
      </Field>
      <div className="grid grid-cols-[minmax(0,1fr)_120px] gap-3">
        <Field label="User (optional)" id={`${id}-user`}>
          <input
            id={`${id}-user`}
            value={user}
            onChange={(event) => setUser(event.target.value)}
            className={`${INPUT} font-mono`}
          />
        </Field>
        <Field label="Port (optional)" id={`${id}-port`}>
          <input
            id={`${id}-port`}
            inputMode="numeric"
            value={port}
            aria-invalid={!portValid}
            onChange={(event) => setPort(event.target.value)}
            className={`${INPUT} font-mono`}
          />
        </Field>
      </div>
      <Field label="Name (optional)" id={`${id}-label`}>
        <input
          id={`${id}-label`}
          value={label}
          maxLength={80}
          placeholder="Its own Environment label"
          onChange={(event) => setLabel(event.target.value)}
          className={INPUT}
        />
      </Field>
      <label className="flex items-center gap-2 text-xs">
        <Checkbox checked={install} onChange={setInstall} />
        Install Ops Console there at this version when it is missing
      </label>
      <p className="m-0 text-xs text-neutral-700">
        The console runs <code>ssh</code> as you, so your keys and config apply. A password or passphrase SSH asks for
        shows here; it is used once and never kept.
      </p>
      <div className="flex justify-end">
        <Button
          type="submit"
          variant="primary"
          className={SMALL}
          disabled={pending || host.trim() === '' || !portValid}
        >
          {pending && <Spinner />}
          Link SSH host
        </Button>
      </div>
    </form>
  );
}

function WslForm({
  distros,
  pending,
  onSubmit,
}: {
  distros: { name: string; default: boolean }[];
  pending: boolean;
  onSubmit: (input: CreateLink) => void;
}) {
  const [distro, setDistro] = useState(distros.find((one) => one.default)?.name ?? distros[0]?.name ?? '');
  const [install, setInstall] = useState(true);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (distro) onSubmit({ kind: LinkKind.Wsl, distro, install });
      }}
      className="flex flex-col gap-3"
    >
      <ul aria-label="WSL distributions" className="m-0 flex list-none flex-col gap-1 p-0">
        {distros.map((one) => (
          <li key={one.name}>
            <button
              type="button"
              aria-pressed={distro === one.name}
              onClick={() => setDistro(one.name)}
              className={`flex w-full cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-left text-xs ${
                distro === one.name ? 'border-accent bg-accent-100' : 'border-line bg-surface'
              }`}
            >
              <span className="flex-1 font-mono">{one.name}</span>
              {one.default && <span className="text-neutral-700">default</span>}
            </button>
          </li>
        ))}
      </ul>
      <label className="flex items-center gap-2 text-xs">
        <Checkbox checked={install} onChange={setInstall} />
        Install Ops Console in it at this version when it is missing
      </label>
      <div className="flex justify-end">
        <Button type="submit" variant="primary" className={SMALL} disabled={pending || !distro}>
          {pending && <Spinner />}
          Link WSL distribution
        </Button>
      </div>
    </form>
  );
}

function ConsoleForm({ pending, onSubmit }: { pending: boolean; onSubmit: (input: CreateLink) => void }) {
  const id = useId();
  const [link, setLink] = useState('');
  const [label, setLabel] = useState('');
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (link.trim())
          onSubmit({ kind: LinkKind.Console, link: link.trim(), ...(label.trim() ? { label: label.trim() } : {}) });
      }}
      className="flex flex-col gap-3"
    >
      <Field label="Pairing link" id={`${id}-link`}>
        <input
          id={`${id}-link`}
          value={link}
          // biome-ignore lint/a11y/noAutofocus: the dialog opens because the operator asked to add an environment
          autoFocus
          placeholder="https://devbox.example-tailnet.ts.net/pair#code=…"
          onChange={(event) => setLink(event.target.value)}
          className={`${INPUT} font-mono`}
        />
      </Field>
      <p className="m-0 text-xs text-neutral-700">
        On the other console, turn Remote access on and make a pairing link (Settings › Remote access, or{' '}
        <code>ops-console pair</code>). Its Scopes are what this console may do there.
      </p>
      <Field label="Name (optional)" id={`${id}-label`}>
        <input
          id={`${id}-label`}
          value={label}
          maxLength={80}
          onChange={(event) => setLabel(event.target.value)}
          className={INPUT}
        />
      </Field>
      <div className="flex justify-end">
        <Button type="submit" variant="primary" className={SMALL} disabled={pending || link.trim() === ''}>
          {pending && <Spinner />}
          Link console
        </Button>
      </div>
    </form>
  );
}

/** The new link as it comes up, with what the operator does next. */
function LinkProgress({ link, onClose }: { link: LinkedEnvironment; onClose: () => void }) {
  const action = useLinkAction();
  const look = LINK_STATE[link.state];
  return (
    <div className="flex flex-col gap-3" aria-live="polite">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">{link.label}</span>
        <StatusPill state={look.pill}>{look.label}</StatusPill>
      </div>
      <div className="font-mono text-xs text-neutral-700">{linkWhere(link)}</div>
      {link.state === LinkState.Connecting && (
        <p className="m-0 flex items-center gap-2 text-xs text-neutral-700">
          <Spinner />
          {link.kind === LinkKind.Console
            ? 'Pairing with the other console…'
            : 'Starting Ops Console there; a first install takes a minute…'}
        </p>
      )}
      {link.state === LinkState.WaitingForApproval && link.verification_code && (
        <div className="rounded-lg border border-line bg-surface px-4 py-3 text-xs">
          Approve this console on the other one: it shows the code
          <div className="mt-1.5 font-mono text-lg font-bold tracking-wider">{link.verification_code}</div>
        </div>
      )}
      {link.state === LinkState.NeedsPassword && <PasswordForm link={link} />}
      {(link.state === LinkState.Failed || link.state === LinkState.Disconnected) && link.error && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          {link.error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        {(link.state === LinkState.Failed || link.state === LinkState.Disconnected) && (
          <Button
            className={SMALL}
            disabled={action.isPending}
            onClick={() => action.mutate({ id: link.id, action: 'reconnect' })}
          >
            Try again
          </Button>
        )}
        {link.state === LinkState.Connected && (
          <Button className={SMALL} onClick={() => switchEnvironment(link.id)}>
            Open {link.label}
          </Button>
        )}
        <Button variant="primary" className={SMALL} onClick={onClose}>
          Done
        </Button>
      </div>
    </div>
  );
}

/** The password or passphrase SSH asks for: sent once, never kept. */
export function PasswordForm({ link }: { link: LinkedEnvironment }) {
  const id = useId();
  const [password, setPassword] = useState('');
  const action = useLinkAction();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (password === '') return;
        action.mutate({ id: link.id, action: 'password', password }, { onSettled: () => setPassword('') });
      }}
      className="flex flex-col gap-2 rounded-lg border border-line bg-surface px-4 py-3"
    >
      <label htmlFor={id} className="text-xs font-semibold">
        {link.password_prompt ?? 'SSH asks for a password'}
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          type="password"
          autoComplete="off"
          // biome-ignore lint/a11y/noAutofocus: the dialog opens because the operator asked to add an environment
          autoFocus
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          className={`${INPUT} min-w-0 flex-1`}
        />
        <Button type="submit" variant="primary" className={SMALL} disabled={action.isPending || password === ''}>
          Send
        </Button>
        <Button
          className={SMALL}
          disabled={action.isPending}
          onClick={() => action.mutate({ id: link.id, action: 'password', password: null })}
        >
          Cancel
        </Button>
      </div>
      {action.error && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          {action.error.message}
        </p>
      )}
    </form>
  );
}
