import {
  type Environment,
  EnvironmentCapability,
  type LinkedEnvironment,
  LinkKind,
  LinkState,
  MachineKind,
} from '@ops-console/shared';
import { type ReactNode, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Section } from '../app/page';
import { Button } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Empty } from '../components/ui/empty';
import { StatusPill } from '../components/ui/pathway';
import {
  useLinkAction,
  useLinkedEnvironments,
  useOwnEnvironment,
  useRenameOwnEnvironment,
} from '../lib/environment-queries';
import { activeEnvironment, switchEnvironment } from '../lib/environment-target';
import { remoteOrigin } from '../lib/session';
import { type AddKind, PasswordForm } from './add-environment-dialog';
import { INPUT, LINK_STATE, linkWhere, MachineIcon, SMALL } from './environment-look';
import { useEnvironmentUi } from './environment-switcher';

const MACHINE_LABEL: Record<MachineKind, string> = {
  [MachineKind.Laptop]: 'Laptop',
  [MachineKind.Desktop]: 'Desktop',
  [MachineKind.Server]: 'Server',
  [MachineKind.VirtualMachine]: 'Virtual machine',
  [MachineKind.Cloud]: 'Cloud machine',
  [MachineKind.Wsl]: 'WSL',
  [MachineKind.Container]: 'Container',
};

const PLATFORM_LABEL: Record<Environment['platform'], string> = {
  darwin: 'macOS',
  linux: 'Linux',
  win32: 'Windows',
};

const CAPABILITY_LABEL: Record<EnvironmentCapability, string> = {
  [EnvironmentCapability.Delegation]: 'takes Delegated tasks',
  [EnvironmentCapability.Handoff]: 'takes Machine handoffs',
  [EnvironmentCapability.EnvironmentTools]: 'answers Environment tools',
  [EnvironmentCapability.Ssh]: 'reaches SSH hosts',
  [EnvironmentCapability.Wsl]: 'starts WSL distributions',
};

const KIND_LABEL: Record<LinkKind, string> = {
  [LinkKind.Ssh]: 'SSH host',
  [LinkKind.Wsl]: 'WSL distribution',
  [LinkKind.Console]: 'Console link',
};

const when = (iso: string) => new Date(iso).toLocaleString();

/**
 * Settings › Environments: this console's Environment label and machine, and every Linked environment with its state,
 * Rename, Reconnect, Update and Unlink. A Paired device reaches one console and links nothing.
 */
export function EnvironmentsPane() {
  useAddFromAddress();
  if (remoteOrigin()) {
    return (
      <Section title="Environments" sub="Linked environments are added on the machine the console runs on.">
        <Empty>This device reaches one console. Open the console on its own machine to link others.</Empty>
      </Section>
    );
  }
  return (
    <div>
      <ThisConsole />
      <LinkedSection />
    </div>
  );
}

const ADD_KINDS: readonly AddKind[] = ['ssh', 'wsl', 'console'];

/** `?add=ssh|wsl|console`, as the Desktop app's File menu opens the tab: the Add environment dialog opens once. */
function useAddFromAddress() {
  const [params, setParams] = useSearchParams();
  const add = useEnvironmentUi((state) => state.add);
  const asked = params.get('add');
  useEffect(() => {
    if (asked === null) return;
    const kind = ADD_KINDS.find((one) => one === asked);
    if (kind && !remoteOrigin()) add({ kind });
    setParams(
      (before) => {
        const next = new URLSearchParams(before);
        next.delete('add');
        return next;
      },
      { replace: true },
    );
  }, [asked, add, setParams]);
}

function Row({ title, text, children }: { title: ReactNode; text: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-4 px-5 py-4">
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{title}</div>
        <div className="text-xs text-neutral-700">{text}</div>
      </div>
      {children}
    </div>
  );
}

/** This console's Environment: its label, which the operator may rename, and what it runs on. */
function ThisConsole() {
  const own = useOwnEnvironment();
  const rename = useRenameOwnEnvironment();
  const [draft, setDraft] = useState<string | null>(null);
  if (own.isPending) return <Empty>Loading this console…</Empty>;
  if (own.isError) return <Empty>Could not read this console: {own.error.message}</Empty>;
  const env = own.data;
  return (
    <Section title="This console" sub="How other consoles and the switcher name this one.">
      <div className="divide-y divide-line">
        <Row
          title={
            draft === null ? (
              <span className="flex items-center gap-2">
                <MachineIcon kind={env.machine_kind} />
                {env.label}
              </span>
            ) : (
              <form
                className="flex items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (draft.trim() === '') return;
                  rename.mutate(draft.trim(), { onSuccess: () => setDraft(null) });
                }}
              >
                <input
                  aria-label="Environment label"
                  value={draft}
                  maxLength={80}
                  onChange={(event) => setDraft(event.target.value)}
                  className={`${INPUT} w-60`}
                />
                <Button type="submit" className={SMALL} disabled={rename.isPending || draft.trim() === ''}>
                  Save
                </Button>
                <Button className={SMALL} onClick={() => setDraft(null)}>
                  Cancel
                </Button>
              </form>
            )
          }
          text={
            env.label_set ? `Named by you. The machine calls itself ${env.detected_label}.` : "The machine's own name."
          }
        >
          {draft === null && (
            <div className="flex gap-2">
              <Button className={SMALL} onClick={() => setDraft(env.label)}>
                Rename
              </Button>
              {env.label_set && (
                <Button className={SMALL} disabled={rename.isPending} onClick={() => rename.mutate(null)}>
                  Use {env.detected_label}
                </Button>
              )}
            </div>
          )}
        </Row>
        <Row
          title="Machine"
          text={`${MACHINE_LABEL[env.machine_kind]} · ${PLATFORM_LABEL[env.platform]} · Ops Console ${env.version}`}
        />
        <Row
          title="Environment id"
          text={
            <span>
              <code>{env.id}</code> · the same across restarts and updates
            </span>
          }
        />
        <Row
          title="Can"
          text={
            env.capabilities.length === 0
              ? 'Nothing yet'
              : env.capabilities.map((one) => CAPABILITY_LABEL[one]).join(', ')
          }
        />
        {rename.error && (
          <p role="alert" className="m-0 px-5 py-3 text-xs text-accent-700">
            {rename.error.message}
          </p>
        )}
      </div>
    </Section>
  );
}

/** Every Linked environment, with Add environment above the list. */
function LinkedSection() {
  const links = useLinkedEnvironments();
  const add = useEnvironmentUi((state) => state.add);
  return (
    <Section
      title="Linked environments"
      sub="Other machines this console reaches: SSH hosts, WSL distributions and consoles paired over Remote access."
      aside={
        <Button variant="primary" className={SMALL} onClick={() => add({ kind: 'ssh' })}>
          Add environment
        </Button>
      }
    >
      {links.isPending ? (
        <Empty>Loading environments…</Empty>
      ) : links.isError ? (
        <Empty>Could not read the environments: {links.error.message}</Empty>
      ) : links.data.length === 0 ? (
        <Empty>No Linked environments. Add an SSH host, a WSL distribution or another console.</Empty>
      ) : (
        <ul aria-label="Linked environments" className="m-0 list-none divide-y divide-line p-0">
          {links.data.map((link) => (
            <LinkRow key={link.id} link={link} />
          ))}
        </ul>
      )}
    </Section>
  );
}

function LinkRow({ link }: { link: LinkedEnvironment }) {
  const action = useLinkAction();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [unlinking, setUnlinking] = useState(false);
  const look = LINK_STATE[link.state];
  const shown = activeEnvironment() === link.id;
  const broken = link.state === LinkState.Failed || link.state === LinkState.Disconnected;
  return (
    <li aria-label={link.label} className="flex flex-col gap-3 px-5 py-3">
      <div className="flex flex-wrap items-center gap-4">
        <div className="min-w-0 flex-1">
          {renaming === null ? (
            <div className="flex items-center gap-2 font-semibold">
              <MachineIcon kind={link.machine_kind} />
              <span className="min-w-0 truncate">{link.label}</span>
              <StatusPill state={look.pill}>{look.label}</StatusPill>
              {link.outdated && <StatusPill state="pending">runs {link.remote_version}</StatusPill>}
            </div>
          ) : (
            <form
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (renaming.trim() === '') return;
                action.mutate({ id: link.id, action: 'rename', label: renaming.trim() });
                setRenaming(null);
              }}
            >
              <input
                aria-label="Environment name"
                value={renaming}
                maxLength={80}
                onChange={(event) => setRenaming(event.target.value)}
                className={`${INPUT} w-60`}
              />
              <Button type="submit" className={SMALL}>
                Save
              </Button>
              <Button className={SMALL} onClick={() => setRenaming(null)}>
                Cancel
              </Button>
            </form>
          )}
          <div className="text-xs text-neutral-700">
            {KIND_LABEL[link.kind]} · <span className="font-mono">{linkWhere(link)}</span>
            {link.platform && ` · ${PLATFORM_LABEL[link.platform]}`}
            {link.remote_version && ` · ${link.remote_version}`}
            {link.scopes.length > 0 && ` · ${link.scopes.join(', ')}`}
            {link.addresses.length > 0 && ` · ${link.addresses.join(', ')}`}
            {' · '}
            {link.last_connected_at
              ? `last connected ${when(link.last_connected_at)}`
              : `added ${when(link.created_at)}`}
          </div>
          {link.error && (
            <div role="alert" className="mt-1 text-xs text-accent-700">
              {link.error}
            </div>
          )}
        </div>
        {renaming === null && (
          <div className="flex flex-wrap gap-2">
            {link.state === LinkState.Connected && !shown && (
              <Button className={SMALL} onClick={() => switchEnvironment(link.id)}>
                Open
              </Button>
            )}
            {link.state === LinkState.Connected && link.outdated && (
              <Button
                className={SMALL}
                disabled={action.isPending}
                title="Updates it once no run is going there"
                onClick={() => action.mutate({ id: link.id, action: 'update' })}
              >
                Update
              </Button>
            )}
            {broken && (
              <Button
                className={SMALL}
                disabled={action.isPending}
                onClick={() => action.mutate({ id: link.id, action: 'reconnect' })}
              >
                Reconnect
              </Button>
            )}
            <Button className={SMALL} onClick={() => setRenaming(link.label)}>
              Rename
            </Button>
            <Button className={SMALL} onClick={() => setUnlinking(true)}>
              Unlink
            </Button>
          </div>
        )}
      </div>
      {link.state === LinkState.WaitingForApproval && link.verification_code && (
        <div className="rounded-lg border border-line bg-surface px-4 py-3 text-xs">
          Approve this console on the other one: it shows the code{' '}
          <span className="font-mono text-sm font-bold tracking-wider">{link.verification_code}</span>
        </div>
      )}
      {link.state === LinkState.NeedsPassword && <PasswordForm link={link} />}
      {action.error && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          {action.error.message}
        </p>
      )}
      {unlinking && (
        <ConfirmDialog
          title={`Unlink ${link.label}?`}
          action="Unlink"
          pending={action.isPending}
          onCancel={() => setUnlinking(false)}
          onConfirm={() => {
            action.mutate(
              { id: link.id, action: 'unlink' },
              {
                onSuccess: () => {
                  setUnlinking(false);
                  if (shown) switchEnvironment(null);
                },
              },
            );
          }}
        >
          This console stops reaching it, and Delegated tasks there show as lost. Its Sessions there keep running.
          {link.kind === LinkKind.Console
            ? ' This console signs itself out there.'
            : ' The tunnel closes; the console started there keeps running until it is stopped there.'}
        </ConfirmDialog>
      )}
    </li>
  );
}
