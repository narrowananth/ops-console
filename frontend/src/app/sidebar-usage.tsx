import { type ClaudeAccount, CliProxyStatus } from '@ops-console/shared';
import { useEffect, useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { ago, FIVE_HOUR_HOT, resetsIn, WEEKLY_HOT } from '../agents/usage-bar';
import { useAgentAccounts, useCliProxy } from '../lib/queries';
import { ascending } from '../lib/sort';

/** The rail holds this many accounts; the rest count as "+N". */
const RAIL_MAX = 5;

/** Every signed-in account, A to Z, and the Smart pick when there is a choice to make. */
function useSignedIn(): { accounts: ClaudeAccount[]; pickId: string | null } {
  const list = useAgentAccounts().data;
  const accounts = ascending(
    (list?.data ?? []).filter((account) => account.signed_in),
    (account) => account.label,
  );
  return { accounts, pickId: accounts.length > 1 ? (list?.meta.smart_pick?.account_id ?? null) : null };
}

/** The email's name before the `@`, or the whole email when two accounts share it. */
function shortName(account: ClaudeAccount, all: ClaudeAccount[]): string {
  const email = account.email ?? account.label;
  const name = email.split('@')[0] ?? email;
  return all.some((other) => other.id !== account.id && (other.email ?? other.label).split('@')[0] === name)
    ? email
    : name;
}

const windowLine = (name: string, pct: number | null, resetsAt: string | null) =>
  pct === null ? `${name}: no usage yet` : `${name} ${Math.round(pct)}% · ${resetsIn(resetsAt)}`;

/** What hovering an account shows: its windows with their resets, the Smart note, and why a read failed. */
function details(account: ClaudeAccount): string {
  return [
    [account.email ?? account.label, account.plan].filter(Boolean).join(' · '),
    windowLine('5-hour', account.five_hour_pct, account.five_hour_resets_at),
    windowLine('Weekly', account.weekly_pct, account.weekly_resets_at),
    account.enabled ? account.smart_note : 'Disabled: skipped by Use, Smart pick and failover',
    account.usage_error &&
      (account.usage_error.reason === 'auth'
        ? 'Sign-in expired: Re-login in Accounts & Privacy'
        : `Couldn't read usage: ${account.usage_error.message}`),
    account.usage_seen_at && `usage seen ${ago(account.usage_seen_at)}`,
  ]
    .filter(Boolean)
    .join('\n');
}

function ThinBar({ pct, hotAt, className = 'h-1' }: { pct: number | null; hotAt: number; className?: string }) {
  return (
    <span aria-hidden className={`block overflow-hidden rounded-full bg-neutral-300 ${className}`}>
      <span
        className={`block h-full rounded-full ${pct !== null && pct >= hotAt ? 'bg-accent' : 'bg-text'}`}
        style={{ width: `${Math.min(pct ?? 0, 100)}%` }}
      />
    </span>
  );
}

const shown = (pct: number | null) => (pct === null ? '–' : Math.round(pct));

function UsageList({
  accounts,
  pickId,
  className,
}: {
  accounts: ClaudeAccount[];
  pickId: string | null;
  className: string;
}) {
  return (
    <ul aria-label="Claude accounts" className={`m-0 list-none overflow-auto p-0 px-1.5 pb-1.5 ${className}`}>
      {accounts.map((account) => (
        <li key={account.id} className={`rounded-sm hover:bg-text/6 ${account.enabled ? '' : 'opacity-55'}`}>
          <div title={details(account)} className="px-1.5 py-1.25">
            <div className="flex items-center justify-between gap-1.5 font-mono text-xs font-semibold">
              <span className="truncate">{shortName(account, accounts)}</span>
              <span className="flex flex-none items-center gap-1">
                {account.usage_error && (
                  <span aria-hidden className="text-accent-700">
                    !
                  </span>
                )}
                {account.is_active && (
                  <span className="rounded-full bg-ok/12 px-2 py-px font-sans text-[9.5px] font-extrabold tracking-[0.06em] text-ok">
                    ACTIVE
                  </span>
                )}
                {account.id === pickId && (
                  <span className="rounded-full bg-accent-100 px-2 py-px font-sans text-[9.5px] font-extrabold tracking-[0.06em] text-accent-700">
                    PICK
                  </span>
                )}
              </span>
            </div>
            <div className="mt-1 grid grid-cols-[auto_1fr_auto_auto_1fr_auto] items-center gap-1 font-mono text-[10px] text-neutral-700">
              <span>5h</span>
              <ThinBar pct={account.five_hour_pct} hotAt={FIVE_HOUR_HOT} />
              <span className="w-5 text-right">{shown(account.five_hour_pct)}</span>
              <span>wk</span>
              <ThinBar pct={account.weekly_pct} hotAt={WEEKLY_HOT} />
              <span className="w-5 text-right">{shown(account.weekly_pct)}</span>
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

const headerClass =
  'flex items-center justify-between gap-2 px-3 pt-2.25 pb-1.5 text-[10.5px] font-bold tracking-[0.08em] text-neutral-700 uppercase no-underline hover:text-text';

function Header({ count }: { count: number }) {
  return (
    <NavLink to="/agents" title="Every signed-in account's usage. Opens Accounts & Privacy." className={headerClass}>
      <span>Claude usage</span>
      <span className="font-mono">{count}</span>
    </NavLink>
  );
}

/** Beside the nav: every signed-in account with its 5-hour and weekly bars. Tall lists scroll. */
function UsagePanel() {
  const { accounts, pickId } = useSignedIn();
  if (accounts.length === 0) return null;
  return (
    <section
      aria-label="Claude account usage"
      className="overflow-hidden rounded-lg border border-line bg-card text-xs shadow-sm"
    >
      <Header count={accounts.length} />
      <UsageList accounts={accounts} pickId={pickId} className="max-h-43" />
    </section>
  );
}

/**
 * The collapsed rail's usage: a pair of micro-bars per account, the active one ringed, up to `RAIL_MAX` and then "+N".
 * A click opens the same list as the open sidebar, like the run tray beside it.
 */
function UsageRail() {
  const { accounts, pickId } = useSignedIn();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const location = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: moving to another page closes the list
  useEffect(() => setOpen(false), [location.pathname, location.search]);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  if (accounts.length === 0) return null;
  const head = accounts.slice(0, RAIL_MAX);
  const active = accounts.find((account) => account.is_active);
  const inRail = active && !head.includes(active) ? [...head.slice(0, RAIL_MAX - 1), active] : head;
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-label="Claude account usage"
        aria-expanded={open}
        title={`Claude account usage: ${accounts.length} ${accounts.length === 1 ? 'account' : 'accounts'}`}
        onClick={() => setOpen(!open)}
        className="flex w-full cursor-pointer flex-col items-center gap-1.25 rounded-lg border border-line bg-card px-0 py-2 shadow-sm hover:bg-neutral-200"
      >
        {inRail.map((account) => (
          <span
            key={account.id}
            aria-hidden
            className={`grid w-7 gap-0.5 rounded-sm p-0.5 ${account.is_active ? 'ring-[1.5px] ring-ok' : ''} ${account.enabled ? '' : 'opacity-50'}`}
          >
            <ThinBar pct={account.five_hour_pct} hotAt={FIVE_HOUR_HOT} className="h-0.75" />
            <ThinBar pct={account.weekly_pct} hotAt={WEEKLY_HOT} className="h-0.75" />
          </span>
        ))}
        {accounts.length > inRail.length && (
          <span className="font-mono text-[10px] font-semibold text-neutral-700">
            +{accounts.length - inRail.length}
          </span>
        )}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Claude account usage"
          className="absolute bottom-0 left-full z-50 ml-2 w-68 overflow-hidden rounded-2xl border border-line bg-card text-xs shadow-lg"
        >
          <Header count={accounts.length} />
          <UsageList accounts={accounts} pickId={pickId} className="max-h-72" />
        </div>
      )}
    </div>
  );
}

/** CLIProxy's status in place of the accounts: it picks the account and tracks the quota. */
function CliProxyStatusLink() {
  const hub = useCliProxy().data?.data;
  if (!hub?.enabled) return null;
  const connected = hub.status === CliProxyStatus.Connected;
  return (
    <NavLink
      to="/agents"
      aria-label="Claude account hub"
      title="CLIProxy signs the agent in to Claude and tracks the quota. Opens Accounts & Privacy."
      className="flex items-center justify-between gap-2 rounded-lg border border-line bg-card px-3.5 py-3 text-xs text-text no-underline shadow-sm hover:text-text"
    >
      <span className="font-mono font-semibold">CLIProxy</span>
      <span className={`flex items-center gap-1.5 ${connected ? 'text-ok' : 'text-accent-700'}`}>
        <span aria-hidden className={`size-1.5 rounded-full ${connected ? 'bg-ok' : 'bg-accent'}`} />
        {connected ? 'connected' : hub.status.replace('_', ' ')}
      </span>
    </NavLink>
  );
}

/**
 * The sidebar's Claude usage: every signed-in account's 5-hour and weekly usage, open as a panel and collapsed as a
 * rail widget that opens it. With CLIProxy on, its status stands in (open sidebar only): CLIProxy tracks the quota.
 */
export function SidebarUsage({ collapsed }: { collapsed: boolean }) {
  const proxied = useCliProxy().data?.data.enabled ?? false;
  if (proxied) return collapsed ? null : <CliProxyStatusLink />;
  return collapsed ? <UsageRail /> : <UsagePanel />;
}
