import {
  AGENT_NAME,
  Agent,
  type ClaudeAccount,
  CliProxyStatus,
  HARNESS_AGENTS,
  RUNNABLE_AGENTS,
  usageWindows,
} from '@ops-console/shared';
import { NavLink } from 'react-router-dom';
import { Pill } from '../agent-runs/run-controls';
import { ICON_BUTTON, RefreshIcon, UseIcon } from '../agents/account-actions';
import { AccountSwitch, successorOf } from '../agents/account-switch';
import { AGENTS, NO_WINDOWS } from '../agents/options';
import { ago, FIVE_HOUR_HOT, resetsIn, UsageBar, WEEKLY_HOT } from '../agents/usage-bar';
import { AccountBadge, accountName } from '../components/ui/account-badge';
import { AgentBadge } from '../components/ui/agent-badge';
import { AGENT_BRAND, BrandIcon } from '../components/ui/brand-icon';
import { Button, Spinner } from '../components/ui/button';
import { useActivateAccount, useAgentAccounts, useCheckAccount, useCliProxy, useReadUsage } from '../lib/queries';
import { ascending } from '../lib/sort';
import { settingsTabPath } from '../settings/tabs';
import { lastAddress } from './last-address';
import { OpensBeside } from './running-tasks';
import { PopoverHeader, SidebarPopover, useSidebarPopover } from './sidebar-popover';

const PROXIED = 'CLIProxy picks the account';

/** One agent's accounts in the popover: the active one first, and its Smart pick. */
type AgentAccounts = { agent: Agent; accounts: ClaudeAccount[]; pickId: string | null; proxied: boolean };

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

/** One window of the active account on the sidebar card: its name, a thin bar and the percent. */
function Meter({ label, pct, hot }: { label: string; pct: number | null; hot: boolean }) {
  return (
    <span className="grid grid-cols-[40px_minmax(0,1fr)_32px] items-center gap-2">
      <span className="text-[11px] leading-4 text-neutral-700">{label}</span>
      <span aria-hidden className="block h-1.25 overflow-hidden rounded-full bg-neutral-200">
        <span
          className={`block h-full rounded-full transition-[width] duration-500 ${hot ? 'bg-accent' : 'bg-text'}`}
          style={{ width: `${Math.min(pct ?? 0, 100)}%` }}
        />
      </span>
      <span
        className={`text-right font-mono text-[11px] leading-4 tabular-nums ${hot ? 'font-semibold text-accent-700' : 'text-neutral-800'}`}
      >
        {pct === null ? '–' : `${Math.round(pct)}%`}
      </span>
    </span>
  );
}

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
  const readUsage = useReadUsage();
  const check = useCheckAccount();
  const activate = useActivateAccount();
  const claude = account.agent === Agent.Claude;
  const runnable = RUNNABLE_AGENTS.includes(account.agent);
  const name = AGENT_NAME[account.agent];
  const windows = usageWindows(account.agent);
  // Claude Code's Refresh reads its usage; another agent's checks its sign-in.
  const refresh = claude ? readUsage : check;
  const current = account.is_active && account.signed_in;
  const error = refresh.error ?? activate.error;
  return (
    <li aria-label={account.label} className={`flex flex-col gap-1.5 px-4 py-3 ${current ? 'bg-ok/5' : ''}`}>
      <div className="flex items-center gap-2">
        <div
          className={`flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 ${account.enabled ? '' : 'opacity-55'}`}
        >
          <AccountBadge account={account} />
          <strong className="truncate font-mono text-[13px]">{accountName(account)}</strong>
          <AgentBadge agent={account.agent} />
          {account.plan && <span className="text-xs text-neutral-700">{account.plan}</span>}
        </div>
        <div className="flex flex-none items-center gap-1.5">
          {current && (
            <Badge tone="ok" title={`The one active account: new Sessions start on ${name} under it`}>
              ACTIVE
            </Badge>
          )}
          {!runnable && account.signed_in && !current && (
            <Badge tone="ok" title="Signed in; its tokens are in the Keychain">
              Signed in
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
                    ? `Make this the active account. New Sessions start on ${name} under it.`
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
              title={
                proxied
                  ? PROXIED
                  : claude
                    ? "Read this account's usage from Anthropic now"
                    : `Check this account's sign-in with ${name} now, refreshing it when due`
              }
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
      {!runnable ? null : !account.signed_in ? (
        <div className="text-xs text-neutral-700">
          {account.signing_in
            ? account.sign_in_link
              ? 'Waiting for a sign-in through the link. '
              : 'Finish signing in with Anthropic in your browser. '
            : 'Not signed in. '}
          <NavLink to={settingsTabPath('accounts')} className="font-semibold text-accent-700 underline">
            {account.signing_in ? 'Open Accounts' : 'Sign in'}
          </NavLink>
        </div>
      ) : (
        <>
          {windows.short === null && windows.long === null ? (
            <div className="text-xs text-neutral-700">{NO_WINDOWS(name)}</div>
          ) : (
            <div className={`flex flex-col gap-1.25 ${account.enabled ? '' : 'opacity-55'}`}>
              {windows.short !== null && (
                <UsageBar
                  label={windows.short}
                  tip="How much of this account's 5-hour usage window is used. It empties again at the reset."
                  pct={account.five_hour_pct}
                  resetsAt={account.five_hour_resets_at}
                  accentAt={FIVE_HOUR_HOT}
                />
              )}
              {windows.long !== null && (
                <UsageBar
                  label={windows.long}
                  tip={`How much of this account's ${windows.long.toLowerCase()} usage is used. It empties again at the ${windows.long.toLowerCase()} reset.`}
                  pct={account.weekly_pct}
                  resetsAt={account.weekly_resets_at}
                  accentAt={WEEKLY_HOT}
                />
              )}
            </div>
          )}
          {account.usage_error && (
            <div className="text-xs text-accent-700">
              {account.usage_error.reason === 'auth' ? (
                <>
                  <strong>Sign-in expired.</strong> Sign in again in{' '}
                  <NavLink to={settingsTabPath('accounts')} className="font-semibold underline">
                    Settings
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

/** A group's heading in the popover: the agent's mark and name, held at the top while its rows scroll under it. */
function GroupHeading({ agent }: { agent: Agent }) {
  return (
    <h3 className="sticky top-0 z-1 m-0 flex items-center gap-2 border-b border-line bg-neutral-100 px-4 py-1.5 text-xs font-semibold text-neutral-700">
      <BrandIcon brand={AGENT_BRAND[agent]} size="xs" />
      {AGENT_NAME[agent]}
    </h3>
  );
}

/**
 * The popover: one header row like the agent runs one, with the title and count, what the last read did, Refresh all and
 * a link out to Settings; and each agent that has an account, under its name, in a scrolling list.
 */
function AccountsPopover({
  groups,
  others,
  proxied,
}: {
  groups: AgentAccounts[];
  /** Agents the console signs accounts in for before it runs them: their signed-in accounts, by agent. */
  others: { agent: Agent; accounts: ClaudeAccount[] }[];
  proxied: boolean;
}) {
  const read = useReadUsage();
  const readAt = read.data?.data.read_at;
  const all = groups.flatMap((group) => group.accounts);
  const signedIn =
    all.filter((account) => account.signed_in).length + others.reduce((sum, group) => sum + group.accounts.length, 0);
  const seen = all
    .map((account) => account.usage_seen_at)
    .filter((at) => at !== null)
    .sort()
    .at(-1);
  // CLIProxy serves Claude runs only: Refresh all pauses with it while Claude Code is the only agent with accounts.
  const paused = proxied && groups.every((group) => group.proxied);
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
      <PopoverHeader
        title="Agent accounts"
        count={signedIn}
        to={settingsTabPath('accounts')}
        openLabel="Open Accounts"
        openTitle="Open Accounts in Settings"
        bordered
      >
        <span
          role={read.isError && !proxied ? 'alert' : 'status'}
          // A basis of 0 keeps a long status from wrapping the header: it shrinks and truncates, its whole text in the title.
          className={`min-w-0 flex-[4_1_0%] truncate text-right text-[11px] ${read.isError && !proxied ? 'text-accent-700' : 'text-neutral-700'}`}
          title={status}
        >
          {status}
        </span>
        <Pill
          disabled={read.isPending || paused}
          title={paused ? PROXIED : "Read every signed-in account's usage now"}
          onClick={() => read.mutate(undefined)}
        >
          {read.isPending ? <Spinner /> : <RefreshIcon />}
          Refresh all
        </Pill>
      </PopoverHeader>
      <div className="min-h-0 flex-1 overflow-auto overscroll-contain">
        {groups.map((group) => (
          <section
            key={group.agent}
            aria-label={AGENT_NAME[group.agent]}
            className="border-b border-line last:border-b-0"
          >
            <GroupHeading agent={group.agent} />
            <ul aria-label={`${AGENT_NAME[group.agent]} accounts`} className="m-0 list-none divide-y divide-line p-0">
              {group.accounts.map((account) => (
                <AccountItem
                  key={account.id}
                  account={account}
                  list={group.accounts}
                  isPick={account.id === group.pickId}
                  pickId={group.pickId}
                  proxied={group.proxied}
                />
              ))}
            </ul>
          </section>
        ))}
        {others.map((group) => (
          <section
            key={group.agent}
            aria-label={AGENT_NAME[group.agent]}
            className="border-b border-line last:border-b-0"
          >
            <GroupHeading agent={group.agent} />
            <ul aria-label={`${AGENT_NAME[group.agent]} accounts`} className="m-0 list-none divide-y divide-line p-0">
              {group.accounts.map((account) => (
                <AccountItem
                  key={account.id}
                  account={account}
                  list={group.accounts}
                  isPick={false}
                  pickId={null}
                  proxied={false}
                />
              ))}
            </ul>
            <p className="m-0 border-t border-line px-4 py-2 text-[11px] text-neutral-600">
              Sessions arrive with its agent driver.
            </p>
          </section>
        ))}
      </div>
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
 * The sidebar's account card, under the Activity card. It opens the Usage page; its arrow opens a popover beside the
 * sidebar with each agent's accounts, their usage and their actions (`AccountsPopover`). Open, the card shows the
 * initial and name of the one active account with its agent's badge, counts the accounts, and draws its 5-hour and
 * weekly windows as labelled bars; the initial and a
 * bar take the accent once a window is past its mark. Collapsed, it is a gauge whose dot takes that colour. With
 * CLIProxy on, its status stands in for the bars and the actions pause.
 */
export function SidebarUsage({ collapsed }: { collapsed: boolean }) {
  const list = useAgentAccounts().data;
  const hub = useCliProxy().data?.data;
  const { open, setOpen, box, trigger, room } = useSidebarPopover();
  const hubOn = hub?.enabled ?? false;
  // Usage, Use and switching are the agents' the console runs Sessions on.
  const groups: AgentAccounts[] = RUNNABLE_AGENTS.map((agent) => {
    const mine = (list?.data ?? []).filter((account) => account.agent === agent);
    const pick = list?.meta.smart_pick_by_agent[agent]?.account_id ?? null;
    const pickId = mine.filter((account) => account.signed_in).length > 1 ? pick : null;
    return { agent, accounts: ordered(mine, pickId), pickId, proxied: hubOn };
  }).filter((group) => group.accounts.length > 0);
  // An agent without a driver lists its signed-in accounts apart, in `Agent` order.
  const others = AGENTS.filter((agent) => !RUNNABLE_AGENTS.includes(agent))
    .map((agent) => ({
      agent,
      accounts: ascending(
        (list?.data ?? []).filter((account) => account.agent === agent && account.signed_in),
        (account) => account.label,
      ),
    }))
    .filter((group) => group.accounts.length > 0);
  const accounts = groups.flatMap((group) => group.accounts);
  if (accounts.length === 0 && others.length === 0 && !hubOn) return null;

  // The card names the one active account, whatever its agent: new Sessions start on it.
  const active = accounts.find((account) => account.is_active && account.signed_in);
  const agent = active?.agent ?? Agent.Claude;
  const mine = groups.find((group) => group.agent === agent)?.accounts ?? [];
  const proxied = hubOn;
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
  const activeWindows = usageWindows(active?.agent ?? Agent.Claude);
  const title = proxied
    ? `CLIProxy ${connected ? 'connected' : (hub?.status ?? '').replace('_', ' ')}. ${count}.`
    : active
      ? `${shortName(active, mine)} is active on ${AGENT_NAME[agent]}. ${[
          activeWindows.short && windowText(activeWindows.short, active.five_hour_pct, active.five_hour_resets_at),
          activeWindows.long && windowText(activeWindows.long, active.weekly_pct, active.weekly_resets_at),
        ]
          .filter(Boolean)
          .map((text) => `${text}. `)
          .join('')}${count}.`
      : `${count}. None is active.`;
  const name = proxied ? 'CLIProxy' : active ? shortName(active, mine) : 'No active account';
  const status = connected ? 'connected' : (hub?.status ?? '').replace('_', ' ');
  return (
    <div ref={box} className="relative">
      <div
        className={`group relative flex w-full items-stretch rounded-lg border bg-card text-xs text-text shadow-sm transition-colors ${
          open ? 'border-divider' : 'border-line hover:border-divider'
        }`}
      >
        <NavLink
          to={lastAddress('/usage')}
          aria-label="Usage"
          title={`Open Usage. ${title}`}
          className={`relative flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left text-inherit no-underline hover:bg-neutral-100 hover:text-inherit ${
            collapsed ? 'h-10 justify-center' : 'px-2.5 py-2.5'
          }`}
        >
          {collapsed ? (
            <>
              <GaugeIcon />
              <span
                aria-hidden
                className={`absolute top-1.5 right-2.5 size-2 rounded-full ring-2 ring-card ${level}`}
              />
            </>
          ) : (
            <>
              <span
                aria-hidden
                className={`grid size-7 flex-none place-items-center self-start rounded-full text-[12px] font-extrabold uppercase ${
                  level === 'bg-accent'
                    ? 'bg-accent text-on-fill'
                    : level === 'bg-text'
                      ? 'bg-text text-card'
                      : 'bg-neutral-300 text-neutral-700'
                }`}
              >
                {name.charAt(0)}
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-1.25">
                <span className="flex items-baseline gap-2">
                  <span className="flex min-w-0 flex-1 items-center gap-1.5">
                    <span className="min-w-0 truncate text-[13px] leading-5 font-semibold">{name}</span>
                    {active && !proxied && <AgentBadge agent={active.agent} compact />}
                  </span>
                  {proxied ? (
                    <span className={`flex-none text-[11px] ${connected ? 'text-ok' : 'text-accent-700'}`}>
                      {status}
                    </span>
                  ) : (
                    <span className="flex-none text-[11px] text-neutral-700">{count}</span>
                  )}
                </span>
                {proxied ? (
                  <span className="truncate text-[11px] leading-4 text-neutral-700">Picks the account</span>
                ) : active ? (
                  <>
                    {activeWindows.short !== null && (
                      <Meter
                        label={activeWindows.short}
                        pct={active.five_hour_pct}
                        hot={(active.five_hour_pct ?? 0) >= FIVE_HOUR_HOT}
                      />
                    )}
                    {activeWindows.long !== null && (
                      <Meter
                        label={activeWindows.long}
                        pct={active.weekly_pct}
                        hot={(active.weekly_pct ?? 0) >= WEEKLY_HOT}
                      />
                    )}
                  </>
                ) : (
                  <span className="truncate text-[11px] leading-4 text-neutral-700">Pick one to run agents on</span>
                )}
              </span>
            </>
          )}
        </NavLink>
        {!collapsed && (
          <button
            ref={trigger}
            type="button"
            aria-label="Agent accounts"
            aria-expanded={open}
            aria-haspopup="dialog"
            title={`Agent accounts beside the sidebar. ${title}`}
            onClick={() => setOpen(!open)}
            className="flex flex-none cursor-pointer items-center rounded-r-lg border-0 border-l border-line bg-transparent px-1.5 hover:bg-neutral-100"
          >
            <OpensBeside />
          </button>
        )}
      </div>
      {open && (
        <SidebarPopover label="Agent accounts" room={room} width="w-128 max-w-[calc(100vw-20rem)]">
          <AccountsPopover groups={groups} others={others} proxied={hubOn} />
        </SidebarPopover>
      )}
    </div>
  );
}
