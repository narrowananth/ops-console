import {
  bundleOf,
  SCOPE_BUNDLES,
  SCRIPT_TOKEN_MAX_DAYS,
  Scope,
  ScopeBundle,
  type ScriptTokenMade,
  type SignOuts,
  type UnusedPairingCode,
} from '@ops-console/shared';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { Section } from '../app/page';
import { Button, Spinner } from '../components/ui/button';
import { Checkbox } from '../components/ui/checkbox';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Empty } from '../components/ui/empty';
import { Segmented } from '../components/ui/segmented';
import { copyLabel, useCopy } from '../lib/clipboard';
import {
  useCancelPairingCode,
  useEndSignIn,
  useIssueScriptToken,
  useRevokeScriptToken,
  useScriptTokens,
  useSignIns,
  useSignOutOthers,
  useUnusedPairingCodes,
} from '../lib/remote-queries';

export const SMALL = 'px-3 py-1.25 text-xs';
export const INPUT =
  'rounded-md border border-divider bg-card px-2.5 py-1.5 font-mono text-xs text-text outline-none focus:border-accent-400';

const when = (iso: string) => new Date(iso).toLocaleString();

const SCOPES: { scope: Scope; label: string; line: string }[] = [
  { scope: Scope.Read, label: 'Read', line: 'Everything the console shows, with stored secrets masked. Always on.' },
  {
    scope: Scope.Sessions,
    label: 'Sessions',
    line: 'Start, message and stop Sessions, answer Approvals, git and PRs.',
  },
  { scope: Scope.Terminal, label: 'Terminal', line: 'The Terminals dock and Session processes.' },
  { scope: Scope.Browser, label: 'Browser', line: 'The Browser panel and Inspector.' },
  {
    scope: Scope.Connections,
    label: 'Connections',
    line: 'Add, edit, check, sign in and delete Connections and servers.',
  },
  { scope: Scope.Settings, label: 'Settings', line: 'Settings and Privacy deletes.' },
  { scope: Scope.Accounts, label: 'Accounts', line: 'Sign agent accounts in and out, and switch them.' },
  { scope: Scope.Updates, label: 'Updates', line: 'Update the console, the agent CLIs and the Desktop app.' },
  { scope: Scope.Diagnostics, label: 'Diagnostics', line: 'Logs, traces and diagnostics.' },
];

const BUNDLES: { value: ScopeBundle | 'custom'; label: string; title: string }[] = [
  { value: ScopeBundle.ReadOnly, label: 'Read only', title: 'Read' },
  { value: ScopeBundle.Standard, label: 'Standard', title: 'Read, Sessions, Terminal and Browser' },
  { value: ScopeBundle.Everything, label: 'Everything', title: 'Every Scope' },
  { value: 'custom', label: 'Custom', title: 'The boxes picked below' },
];

/** Scope bundles above the Scope boxes; a bundle fills the boxes, and a box changed by hand makes it Custom. */
export function ScopePicker({
  scopes,
  onChange,
  note,
  denied,
  deniedNote,
}: {
  scopes: Scope[];
  onChange: (scopes: Scope[]) => void;
  /** A line under a box while it is picked, such as what Sessions lets the agent do. */
  note?: (scope: Scope) => ReactNode;
  /** Why a Scope cannot be picked, such as a Managed policy's limit; null when it can. */
  denied?: (scope: Scope) => string | null;
  /** What a refused box shows beside its line. */
  deniedNote?: (scope: Scope, reason: string) => ReactNode;
}) {
  const bundle = bundleOf(scopes) ?? 'custom';
  const toggle = (scope: Scope) =>
    onChange(scopes.includes(scope) ? scopes.filter((one) => one !== scope) : [...scopes, scope]);
  return (
    <div className="flex flex-col gap-3">
      <Segmented
        label="Scope bundle"
        value={bundle}
        options={BUNDLES}
        onChange={(picked) => {
          if (picked !== 'custom') onChange([...SCOPE_BUNDLES[picked]]);
        }}
      />
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-1 p-0 text-xs font-semibold">Scopes</legend>
        {SCOPES.map((one) => (
          <label
            key={one.scope}
            className="flex items-start gap-2 text-[13px]"
            title={denied?.(one.scope) ?? undefined}
          >
            <Checkbox
              checked={one.scope === Scope.Read || scopes.includes(one.scope)}
              disabled={one.scope === Scope.Read || (denied?.(one.scope) ?? null) !== null}
              onChange={() => toggle(one.scope)}
              className="mt-0.5"
            />
            <span>
              <span className="font-semibold">{one.label}</span>{' '}
              <span className="text-xs text-neutral-700">{one.line}</span>
              {denied?.(one.scope) ? deniedNote?.(one.scope, denied(one.scope) ?? '') : null}
              {scopes.includes(one.scope) && note?.(one.scope)}
            </span>
          </label>
        ))}
      </fieldset>
    </div>
  );
}

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [state, copy] = useCopy();
  return (
    <Button className={SMALL} onClick={() => copy(text)}>
      {copyLabel(state, label)}
    </Button>
  );
}

function timeLeft(until: string, now: number): string | null {
  const left = Math.max(0, Math.round((Date.parse(until) - now) / 1000));
  if (left === 0) return null;
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left`;
}

/** Pairing codes made and not yet used, with Cancel. A used, cancelled or expired code drops out. */
export function UnusedCodes() {
  const query = useUnusedPairingCodes();
  const cancel = useCancelPairingCode();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const codes = (query.data ?? []).filter((code) => timeLeft(code.expires_at, now) !== null);
  if (codes.length === 0) return null;
  return (
    <section aria-label="Unused codes" className="border-t border-line px-5 py-4">
      <h3 className="m-0 mb-2 text-xs font-semibold">Unused codes</h3>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {codes.map((code: UnusedPairingCode) => (
          <li key={code.id} className="flex flex-wrap items-center gap-3 text-xs">
            <div className="min-w-0 flex-1">
              <span className="font-semibold">{code.label ?? 'Unnamed code'}</span>
              <span className="text-neutral-700">
                {' · '}
                {code.scopes.join(', ')} · <code>{code.address}</code> · {timeLeft(code.expires_at, now)}
              </span>
            </div>
            <Button className={SMALL} disabled={cancel.isPending} onClick={() => cancel.mutate(code.id)}>
              Cancel
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Sign out all other devices, after asking: every Paired device and every other browser on this machine. */
export function SignOutOthers() {
  const signOut = useSignOutOthers();
  const [asking, setAsking] = useState(false);
  const [done, setDone] = useState<SignOuts | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-3 px-1 pt-3">
      <Button className={SMALL} onClick={() => setAsking(true)}>
        Sign out all other devices
      </Button>
      {done !== null && (
        <span role="status" className="text-xs text-neutral-700">
          Signed out {done.devices} Paired device{done.devices === 1 ? '' : 's'} and {done.sign_ins} other browser
          {done.sign_ins === 1 ? '' : 's'}.
        </span>
      )}
      {asking && (
        <ConfirmDialog
          title="Sign out all other devices?"
          action="Sign out"
          pending={signOut.isPending}
          error={signOut.error?.message ?? null}
          onCancel={() => setAsking(false)}
          onConfirm={() =>
            signOut.mutate(undefined, {
              onSuccess: (counts) => {
                setDone(counts);
                setAsking(false);
              },
            })
          }
        >
          Every Paired device and every other browser signed in on this machine loses access at once. This browser stays
          signed in. A device pairs again only with a new code.
        </ConfirmDialog>
      )}
    </div>
  );
}

/** Browsers on this machine signed in through `ops-console open`, with Sign out. */
export function SignInsSection() {
  const query = useSignIns();
  const end = useEndSignIn();
  return (
    <Section
      title="Browsers on this machine"
      sub="Each browser ops-console open signed in. A browser unused for 30 days signs out by itself."
    >
      {query.isPending ? (
        <Empty>Loading browsers…</Empty>
      ) : query.isError ? (
        <Empty>Could not read the browsers: {query.error.message}</Empty>
      ) : query.data.length === 0 ? (
        <Empty>No browser signed in with ops-console open.</Empty>
      ) : (
        <ul className="m-0 list-none divide-y divide-line p-0">
          {query.data.map((signIn) => (
            <li key={signIn.id} className="flex flex-wrap items-center gap-4 px-5 py-3">
              <div className="min-w-0 flex-1">
                <div className="font-semibold">
                  {signIn.label ?? 'Unknown browser'}
                  {signIn.current && (
                    <span className="ml-2 rounded-full bg-neutral-200 px-1.5 text-xs font-normal">This browser</span>
                  )}
                </div>
                <div className="text-xs text-neutral-700">
                  signed in {when(signIn.created_at)} · last seen {when(signIn.last_seen_at)}
                  {signIn.bound ? ' · held by its Device key' : ''}
                </div>
              </div>
              <Button className={SMALL} disabled={end.isPending} onClick={() => end.mutate(signIn.id)}>
                Sign out
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

const STATE_LABEL = { active: 'Active', expired: 'Expired', revoked: 'Revoked' } as const;

/** Script tokens: a scoped bearer token for a script, made here, listed with Revoke. */
export function ScriptTokensSection() {
  const query = useScriptTokens();
  const revoke = useRevokeScriptToken();
  const [open, setOpen] = useState(false);
  const [made, setMade] = useState<ScriptTokenMade | null>(null);
  return (
    <Section
      title="Script tokens"
      sub="A token for a script, holding only the Scopes picked. It works on this machine and on the Remote port, and opens no socket."
      aside={
        !open &&
        made === null && (
          <Button className={SMALL} onClick={() => setOpen(true)}>
            New token
          </Button>
        )
      }
    >
      {open && (
        <IssueForm
          onClose={() => setOpen(false)}
          onIssued={(token) => {
            setOpen(false);
            setMade(token);
          }}
        />
      )}
      {made !== null && (
        <div className="flex flex-col gap-2 px-5 py-4 text-[13px]">
          <div className="text-xs text-neutral-700">
            Shown once: keep it somewhere safe. Send it as <code>Authorization: Bearer &lt;token&gt;</code>.
          </div>
          <div className="flex items-center gap-3">
            <code data-testid="script-token" className="min-w-0 flex-1 truncate text-xs">
              {made.token}
            </code>
            <CopyButton text={made.token} />
            <Button className={SMALL} onClick={() => setMade(null)}>
              Done
            </Button>
          </div>
        </div>
      )}
      {query.isPending ? (
        <Empty>Loading Script tokens…</Empty>
      ) : query.isError ? (
        <Empty>Could not read the Script tokens: {query.error.message}</Empty>
      ) : query.data.length === 0 ? (
        !open && made === null && <Empty>No Script tokens.</Empty>
      ) : (
        <ul className="m-0 list-none divide-y divide-line p-0">
          {query.data.map((token) => (
            <li key={token.id} className="flex flex-wrap items-center gap-4 px-5 py-3">
              <div className="min-w-0 flex-1">
                <div className="font-semibold">{token.name}</div>
                <div className="text-xs text-neutral-700">
                  <span className={token.state === 'active' ? '' : 'font-semibold text-accent-700'}>
                    {STATE_LABEL[token.state]}
                  </span>{' '}
                  · {token.scopes.join(', ')} · expires {when(token.expires_at)} · last used{' '}
                  {token.last_used_at === null ? 'never' : when(token.last_used_at)}
                </div>
              </div>
              {token.state === 'active' && (
                <Button className={SMALL} disabled={revoke.isPending} onClick={() => revoke.mutate(token.id)}>
                  Revoke
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function IssueForm({ onClose, onIssued }: { onClose: () => void; onIssued: (made: ScriptTokenMade) => void }) {
  const issue = useIssueScriptToken();
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<Scope[]>([Scope.Read]);
  const [days, setDays] = useState('30');
  const nameId = useId();
  const daysId = useId();
  const dayCount = Number(days);
  const daysValid = Number.isInteger(dayCount) && dayCount >= 1 && dayCount <= SCRIPT_TOKEN_MAX_DAYS;
  return (
    <form
      className="flex flex-col gap-3 px-5 py-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim() === '' || !daysValid) return;
        issue.mutate({ name: name.trim(), scopes, ttl_days: dayCount }, { onSuccess: onIssued });
      }}
    >
      <label htmlFor={nameId} className="flex flex-col gap-1 text-xs font-semibold">
        Name
        <input
          id={nameId}
          value={name}
          maxLength={100}
          onChange={(event) => setName(event.target.value)}
          className={`${INPUT} w-60 font-body`}
        />
      </label>
      <ScopePicker scopes={scopes} onChange={setScopes} />
      <label htmlFor={daysId} className="flex flex-col gap-1 text-xs font-semibold">
        Lifetime in days (1 to {SCRIPT_TOKEN_MAX_DAYS})
        <input
          id={daysId}
          inputMode="numeric"
          value={days}
          aria-invalid={!daysValid}
          onChange={(event) => setDays(event.target.value)}
          className={`${INPUT} w-24`}
        />
      </label>
      {issue.error && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          {issue.error.message}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          variant="primary"
          className={SMALL}
          disabled={issue.isPending || name.trim() === '' || !daysValid}
        >
          {issue.isPending && <Spinner />}
          Issue token
        </Button>
        <Button className={SMALL} onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
