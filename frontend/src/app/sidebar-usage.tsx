import { type ClaudeAccount, CliProxyStatus } from '@ops-console/shared';
import { NavLink } from 'react-router-dom';
import { Pill, PillLink } from '../agent-runs/run-controls';
import { ICON_BUTTON, RefreshIcon, UseIcon } from '../agents/account-actions';
import { AccountSwitch, successorOf } from '../agents/account-switch';
import { ago, FIVE_HOUR_HOT, resetsIn, UsageBar, WEEKLY_HOT } from '../agents/usage-bar';
import { Button, Spinner } from '../components/ui/button';
import { useActivateAccount, useAgentAccounts, useCliProxy, useReadUsage } from '../lib/queries';
import { ascending } from '../lib/sort';
import { SidebarPopover, useSidebarPopover } from './sidebar-popover';

const PROXIED = 'CLIProxy picks the account';

/** The email's name before the `@`, or the whole email when two accounts share it. */
function shortName(account: ClaudeAccount, all: ClaudeAccount[]): string {
  const email = account.email ?? account.label;
  const name = email.split('@')[0] ?? email;
  return all.some((other) => other.id !== account.id && (other.email ?? other.label).split('@')[0] === name)
    ? email
    : name;
}

/** The active account first, then the Smart pick, then the rest A to Z. */
function ordered(list: ClaudeAccount[], pickId: string | null): ClaudeAccount[] {
  const rank = (account: ClaudeAccount) => (account.is_active && account.signed_in ? 0 : account.id === pickId ? 1 : 2);
  return ascending(list, (account) => account.label).sort((a, b) => rank(a) - rank(b));
}

const shown = (pct: number | null) => (pct === null ? '–' : Math.round(pct));

/** "5-hour 76%, resets in 1h 12m". */
const windowText = (name: string, pct: number | null, resetsAt: string | null) =>
  pct === null
    ? `${name} no usage yet`
    : [`${name} ${Math.round(pct)}%`, resetsIn(resetsAt)].filter(Boolean).join(', ');

function Badge({ tone, title, children }: { tone: 'ok' | 'accent' | 'muted'; title: string; children: string }) {
  const look = {
    ok: 'bg-ok/12 text-ok',
    accent: 'bg-accent-100 text-accent-700',
    muted: 'bg-neutral-200 text-neutral-700',
  }[tone];
  return (
    <span title={title} className={`rounded-full px-2 py-px text-xs font-semibold ${look}`}>
      {children}
    </span>
  );
}

/** One account in the popover: its name, bars and the actions of its card on the Accounts page, without the sign-in ones. */
function AccountItem({
  account,
  list,
  isPick,
  pickId,
  proxied,
}: {
  account: ClaudeAccount;
  list: ClaudeAccount[];
  isPick: boolean;
  pickId: string | null;
  proxied: boolean;
}) {
  const refresh = useReadUsage();
  const activate = useActivateAccount();
  const current = account.is_active && account.signed_in;
  const error = refresh.error ?? activate.error;
  return (
    <li aria-label={account.label} className={`flex flex-col gap-1.5 px-4 py-3 ${current ? 'bg-ok/5' : ''}`}>
      <div className="flex items-center gap-2">
        <div
          className={`flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 ${account.enabled ? '' : 'opacity-55'}`}
        >
          <strong className="truncate font-mono text-[13px]">{account.label}</strong>
          {account.plan && <span className="text-xs text-neutral-700">{account.plan}</span>}
        </div>
        <div className="flex flex-none items-center gap-1.5">
          {current && (
            <Badge tone="ok" title="The agent runs under this account now">
              ACTIVE
            </Badge>
          )}
          {isPick && (
            <Badge
              tone="accent"
              title="Smart usage ranks this account first: the most weekly quota left per day until its reset"
            >
              PICK
            </Badge>
          )}
          {!account.enabled && (
            <Badge tone="muted" title="Agents never use this account: Use, Smart pick and failover skip it">
              DISABLED
            </Badge>
          )}
          {account.signed_in && !current && (
            <Button
              icon
              className={ICON_BUTTON}
              aria-label={`Use ${account.label}`}
              title={
                proxied
                  ? PROXIED
                  : account.enabled
                    ? 'Make this the active account. The agent runs under it from now on.'
                    : 'Enable this account first'
              }
              disabled={!account.enabled || proxied || activate.isPending}
              onClick={() => activate.mutate(account.id)}
            >
              <UseIcon />
            </Button>
          )}
          {account.signed_in && (
            <Button
              icon
              className={ICON_BUTTON}
              aria-label={`Refresh ${account.label}`}
              title={proxied ? PROXIED : "Read this account's usage from Anthropic now"}
              disabled={proxied || refresh.isPending}
              onClick={() => refresh.mutate(account.id)}
            >
              {refresh.isPending ? <Spinner /> : <RefreshIcon />}
            </Button>
          )}
          {!account.signing_in && (
            <AccountSwitch
              account={account}
              current={current}
              successor={successorOf(account, list, pickId)}
              proxied={proxied}
            />
          )}
        </div>
      </div>
      {!account.signed_in ? (
        <div className="text-xs text-neutral-700">
          {account.signing_in
            ? account.sign_in_link
              ? 'Waiting for a sign-in through the link. '
              : 'Finish signing in with Anthropic in your browser. '
            : 'Not signed in. '}
          <NavLink to="/agents" className="font-semibold text-accent-700 underline">
            {account.signing_in ? 'Open Accounts' : 'Sign in'}
          </NavLink>
        </div>
      ) : (
        <>
          <div className={`flex flex-col gap-1.25 ${account.enabled ? '' : 'opacity-55'}`}>
            <UsageBar
              label="5-hour"
              tip="How much of this account's 5-hour usage window is used. It empties again at the reset."
              pct={account.five_hour_pct}
              resetsAt={account.five_hour_resets_at}
              accentAt={FIVE_HOUR_HOT}
            />
            <UsageBar
              label="Weekly"
              tip="How much of this account's weekly usage is used. It empties again at the weekly reset."
              pct={account.weekly_pct}
              resetsAt={account.weekly_resets_at}
              accentAt={WEEKLY_HOT}
            />
          </div>
          {account.usage_error && (
            <div className="text-xs text-accent-700">
              {account.usage_error.reason === 'auth' ? (
                <>
                  <strong>Sign-in expired.</strong> Re-login in{' '}
                  <NavLink to="/agents" className="font-semibold underline">
                    Accounts & Privacy
                  </NavLink>
                </>
              ) : (
                `Couldn't read usage: ${account.usage_error.message}`
              )}{' '}
              · {ago(account.usage_error.at)}
            </div>
          )}
          <div className="text-xs text-neutral-700">
            {account.enabled
              ? [account.smart_note, account.usage_seen_at && `usage seen ${ago(account.usage_seen_at)}`]
                  .filter(Boolean)
                  .join(' · ')
              : 'Disabled: skipped by Use, Smart pick and failover. Runs going on it finish.'}
          </div>
        </>
      )}
      {error && (
        <div role="alert" className="text-xs text-accent-700">
          {error.message}
        </div>
      )}
    </li>
  );
}

function OpenIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
    </svg>
  );
}

/**
 * The popover: a header row like the agent runs one, with the title and count, Refresh all and a link out to Accounts &
 * Privacy; a slim line under it for what the last read did; and every account in a scrolling list.
 */
function AccountsPopover({
  accounts,
  pickId,
  proxied,
}: {
  accounts: ClaudeAccount[];
  pickId: string | null;
  proxied: boolean;
}) {
  const read = useReadUsage();
  const readAt = read.data?.data.read_at;
  const seen = accounts
    .map((account) => account.usage_seen_at)
    .filter((at) => at !== null)
    .sort()
    .at(-1);
  const status = proxied
    ? 'CLIProxy picks the account and tracks the quota. Use, Refresh and the switches are paused.'
    : read.isPending
      ? 'Reading…'
      : read.isError
        ? read.error.message
        : readAt
          ? `Read ${ago(readAt)}`
          : seen
            ? `Usage seen ${ago(seen)}`
            : 'Not read yet';
  return (
    <>
      <header className="flex flex-none items-center gap-3 px-4 py-3">
        <b className="text-[14px]">Claude accounts</b>
        <span className="font-mono text-[11px] text-neutral-700">{accounts.length}</span>
        <span className="flex-1" />
        <Pill
          disabled={read.isPending || proxied}
          title={proxied ? PROXIED : "Read every signed-in account's usage from Anthropic now"}
          onClick={() => read.mutate(undefined)}
        >
          {read.isPending ? <Spinner /> : <RefreshIcon />}
          Refresh all
        </Pill>
        <PillLink
          to="/agents"
          aria-label="Open Accounts & Privacy"
          title="Open Accounts & Privacy"
          className="size-7.5 justify-center p-0!"
        >
          <OpenIcon />
        </PillLink>
      </header>
      <div
        role={read.isError && !proxied ? 'alert' : 'status'}
        className={`flex-none border-b border-divider px-4 pb-2 text-[11px] ${read.isError && !proxied ? 'text-accent-700' : 'text-neutral-700'}`}
      >
        {status}
      </div>
      <ul aria-label="Claude accounts" className="m-0 min-h-0 flex-1 list-none divide-y divide-line overflow-auto p-0">
        {accounts.map((account) => (
          <AccountItem
            key={account.id}
            account={account}
            list={accounts}
            isPick={account.id === pickId}
            pickId={pickId}
            proxied={proxied}
          />
        ))}
      </ul>
    </>
  );
}

/** A speedometer: an arc open at the bottom, a needle and its hub, drawn like the other rail icons. */
function GaugeIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden
    >
      <path d="M5.6 18.4A9 9 0 1 1 18.4 18.4" />
      <path d="m12 12 4-4" />
      <circle cx="12" cy="12" r="1.2" />
    </svg>
  );
}

/**
 * The sidebar's Claude accounts: one button in the footer, like the agent runs tray, that opens a popover beside the
 * sidebar with every account's usage and its actions (`AccountsPopover`). Open, the button names the active account
 * with its 5-hour and weekly percent and counts the accounts; collapsed, it is a gauge whose dot takes the colour of
 * the active account's 5-hour level. With CLIProxy on, its status stands in for the numbers and the actions pause.
 */
export function SidebarUsage({ collapsed }: { collapsed: boolean }) {
  const list = useAgentAccounts().data;
  const hub = useCliProxy().data?.data;
  const { open, setOpen, box, trigger, room } = useSidebarPopover();
  const proxied = hub?.enabled ?? false;
  const signedIn = (list?.data ?? []).filter((account) => account.signed_in);
  const pickId = signedIn.length > 1 ? (list?.meta.smart_pick?.account_id ?? null) : null;
  const accounts = ordered(list?.data ?? [], pickId);
  if (accounts.length === 0 && !proxied) return null;

  const active = signedIn.find((account) => account.is_active);
  const connected = hub?.status === CliProxyStatus.Connected;
  // The dot takes the bars' colours: dark, and the accent once either window is past its mark.
  const hot =
    active !== undefined && ((active.five_hour_pct ?? 0) >= FIVE_HOUR_HOT || (active.weekly_pct ?? 0) >= WEEKLY_HOT);
  const level = proxied
    ? connected
      ? 'bg-text'
      : 'bg-accent'
    : active
      ? hot
        ? 'bg-accent'
        : 'bg-text'
      : 'bg-neutral-400';
  const count = `${accounts.length} ${accounts.length === 1 ? 'account' : 'accounts'}`;
  const title = proxied
    ? `CLIProxy ${connected ? 'connected' : (hub?.status ?? '').replace('_', ' ')}. ${count}.`
    : active
      ? `${shortName(active, accounts)} is active. ${windowText('5-hour', active.five_hour_pct, active.five_hour_resets_at)}. ${windowText('Weekly', active.weekly_pct, active.weekly_resets_at)}. ${count}.`
      : `${count}. None is active.`;
  return (
    <div ref={box} className="relative">
      <button
        ref={trigger}
        type="button"
        aria-label="Claude accounts"
        aria-expanded={open}
        aria-haspopup="dialog"
        title={title}
        onClick={() => setOpen(!open)}
        className={`relative flex h-8.5 w-full cursor-pointer items-center gap-2 border border-line bg-card px-2.5 text-xs text-text transition-colors hover:bg-neutral-200 ${
          collapsed ? 'justify-center' : ''
        }`}
      >
        {collapsed ? (
          <>
            <GaugeIcon />
            <span aria-hidden className={`absolute top-1 right-2.5 size-2 rounded-full ring-2 ring-card ${level}`} />
          </>
        ) : (
          <>
            <span aria-hidden className={`size-2 flex-none rounded-full ${level}`} />
            <span className="min-w-0 flex-1 truncate text-left font-mono font-semibold">
              {proxied ? 'CLIProxy' : active ? shortName(active, accounts) : 'No active account'}
            </span>
            <span className="flex-none font-mono">
              {proxied
                ? connected
                  ? 'connected'
                  : (hub?.status ?? '').replace('_', ' ')
                : active && `${shown(active.five_hour_pct)} · ${shown(active.weekly_pct)}`}
            </span>
            {!proxied && <span className="flex-none font-mono text-[11px] text-neutral-700">{count}</span>}
          </>
        )}
      </button>
      {open && (
        <SidebarPopover label="Claude accounts" room={room} width="w-112 max-w-[calc(100vw-20rem)]">
          <AccountsPopover accounts={accounts} pickId={pickId} proxied={proxied} />
        </SidebarPopover>
      )}
    </div>
  );
}
