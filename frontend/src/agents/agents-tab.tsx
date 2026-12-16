import {
  AGENT_NAME,
  Agent,
  type AgentAccountsSetting,
  type ClaudeAccount,
  type CliProxy,
  type SessionDefaults,
  SignInVia,
  type SmartPick,
  THRESHOLD_RULE,
} from '@ops-console/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  type AlertPermission,
  sendTestAlert,
  type TestAlertResult,
  useAlertPermission,
  useDesktopAlerts,
} from '../agent-runs/alerts';
import { Section } from '../app/page';
import { type DisplaySize, useUi } from '../app/ui-store';
import { MenuButton, MenuItem } from '../browser/menu-button';
import { AGENT_BRAND, BrandIcon } from '../components/ui/brand-icon';
import { Button, Spinner } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Dropdown } from '../components/ui/dropdown';
import { Empty } from '../components/ui/empty';
import { Segmented } from '../components/ui/segmented';
import { Toggle } from '../components/ui/toggle';
import { CHIME_KEY, chimeSchema, DEFAULT_VOLUME, playChime, unlockChime, VOLUME_KEY, volumeSchema } from '../lib/chime';
import {
  useActivateAccount,
  useAddAccount,
  useAgentAccounts,
  useAgentSettings,
  useCancelLogin,
  useCliProxy,
  useLogout,
  usePatchSettings,
  useReadUsage,
  useRemoveAccount,
  useStartLogin,
} from '../lib/queries';
import { useStored } from '../lib/remember';
import { ascending } from '../lib/sort';
import { ICON_BUTTON, Icon, RefreshAll, RefreshIcon, UseIcon } from './account-actions';
import { AccountSwitch, AllDisabledBanner, allDisabled, successorOf } from './account-switch';
import { CliProxyHub } from './cliproxy-hub';
import { MachineSection } from './machine-section';
import { ACCESS_MODES, AGENTS, EFFORTS, useModelOptions } from './options';
import { SignInLinkDialog } from './sign-in-link-dialog';
import { ago, FIVE_HOUR_HOT, UsageBar, WEEKLY_HOT } from './usage-bar';

function AccountRow({
  account,
  number,
  isPick,
  successor,
  proxied,
  onUse,
  onShowLink,
}: {
  account: ClaudeAccount;
  number: number;
  isPick: boolean;
  /** The account runs move to when this one, if it is active, is disabled. */
  successor: ClaudeAccount | null;
  proxied: boolean;
  onUse: () => void;
  onShowLink: () => void;
}) {
  const login = useStartLogin();
  const cancel = useCancelLogin();
  const logout = useLogout();
  const remove = useRemoveAccount();
  const refresh = useReadUsage();
  const [removing, setRemoving] = useState(false);
  const error = login.error ?? cancel.error ?? logout.error ?? remove.error ?? refresh.error;
  const startLogin = () => login.mutate({ id: account.id });
  const current = account.is_active && account.signed_in;
  return (
    <li
      aria-label={account.label}
      className={`grid grid-cols-[24px_auto_minmax(0,1fr)_auto] items-center gap-3 px-5 py-4 ${current ? 'bg-ok/5' : ''}`}
    >
      <span className="font-mono text-xs text-neutral-700">{String(number).padStart(2, '0')}</span>
      <BrandIcon brand={AGENT_BRAND[account.agent]} />
      <div className={`flex min-w-0 flex-col gap-1.25 ${account.enabled ? '' : 'opacity-55'}`}>
        <div className="flex flex-wrap items-center gap-2">
          <strong className="font-mono text-[13px]">{account.label}</strong>
          {account.plan && <span className="text-xs text-neutral-700">{account.plan}</span>}
          {current && (
            <span
              title="The agent runs under this account now"
              className="rounded-full bg-ok/12 px-2 py-px text-xs font-semibold text-ok"
            >
              ACTIVE
            </span>
          )}
          {!account.enabled && (
            <span
              title="Agents never use this account: Use, Smart pick and failover skip it"
              className="rounded-full bg-neutral-200 px-2 py-px text-xs font-semibold text-neutral-700"
            >
              DISABLED
            </span>
          )}
          {isPick && (
            <span
              title="Smart usage ranks this account first: it has the most weekly quota left per day until its reset"
              className="rounded-full bg-accent-100 px-2 py-px text-xs font-semibold text-accent-700"
            >
              SMART PICK
            </span>
          )}
        </div>
        {!account.signed_in ? (
          <div className="text-xs text-neutral-700">
            {account.sign_in_link
              ? 'Waiting for a sign-in through the link.'
              : account.signing_in
                ? 'Finish signing in with Anthropic in your browser.'
                : 'Not signed in.'}
          </div>
        ) : (
          <>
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
          </>
        )}
        {error && (
          <div role="alert" className="text-xs text-accent-700">
            {error.message}
          </div>
        )}
        {account.signed_in && account.usage_error && (
          <div className="text-xs text-accent-700">
            {account.usage_error.reason === 'auth' ? (
              <>
                <strong>Sign-in expired.</strong> Re-login to read usage again
              </>
            ) : (
              `Couldn't read usage: ${account.usage_error.message}`
            )}{' '}
            · {ago(account.usage_error.at)}
          </div>
        )}
        {account.signed_in && (
          <div className="text-xs text-neutral-700">
            {account.enabled
              ? [account.smart_note, account.usage_seen_at && `usage seen ${ago(account.usage_seen_at)}`]
                  .filter(Boolean)
                  .join(' · ')
              : 'Disabled: skipped by Use, Smart pick and failover. Runs going on it finish.'}
          </div>
        )}
      </div>
      <div className="flex flex-col items-end gap-2">
        <div className="flex items-center gap-1.5">
          {account.signing_in ? (
            <>
              {account.sign_in_link ? (
                <Button
                  className="px-3 py-1.25 text-xs"
                  title="Show the sign-in link and the box for the code Anthropic shows"
                  onClick={onShowLink}
                >
                  Show link
                </Button>
              ) : (
                <Button className="px-3 py-1.25 text-xs" disabled={login.isPending} onClick={startLogin}>
                  Re-login
                </Button>
              )}
              <Button
                className="px-3 py-1.25 text-xs"
                disabled={cancel.isPending}
                onClick={() => cancel.mutate(account.id)}
              >
                Cancel
              </Button>
            </>
          ) : !account.signed_in ? (
            <Button variant="primary" className="px-3 py-1.25 text-xs" disabled={login.isPending} onClick={startLogin}>
              Sign in
            </Button>
          ) : (
            <>
              <Button
                variant={account.usage_error?.reason === 'auth' ? 'primary' : 'secondary'}
                className="px-3 py-1.25 text-xs"
                title="Sign in to this account again, in your browser"
                disabled={login.isPending}
                onClick={startLogin}
              >
                Re-login
              </Button>
              <Button
                className="px-3 py-1.25 text-xs"
                title="Sign this account out. It stays in the list so you can sign in again."
                disabled={logout.isPending}
                onClick={() => logout.mutate(account.id)}
              >
                Log out
              </Button>
            </>
          )}
        </div>
        {!account.signing_in && (
          <div className="flex items-center gap-1.5">
            {account.signed_in && !current && (
              <Button
                icon
                className={ICON_BUTTON}
                aria-label={`Use ${account.label}`}
                title={
                  account.enabled
                    ? 'Make this the active account. The agent runs under it from now on.'
                    : 'Enable this account first'
                }
                disabled={!account.enabled}
                onClick={onUse}
              >
                <UseIcon />
              </Button>
            )}
            {account.signed_in && (
              <Button
                icon
                className={ICON_BUTTON}
                aria-label={`Refresh ${account.label}`}
                title="Read this account's usage from Anthropic now"
                disabled={refresh.isPending}
                onClick={() => refresh.mutate(account.id)}
              >
                {refresh.isPending ? <Spinner /> : <RefreshIcon />}
              </Button>
            )}
            <AccountSwitch account={account} current={current} successor={successor} proxied={proxied} />
            <Button
              icon
              className={`${ICON_BUTTON} hover:text-accent-700`}
              aria-label={`Remove ${account.label}`}
              title="Remove this account from the console. You can add it again later."
              disabled={remove.isPending}
              onClick={() => setRemoving(true)}
            >
              <Icon>
                <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 10v6M14 10v6" />
              </Icon>
            </Button>
          </div>
        )}
      </div>
      {removing && (
        <ConfirmDialog
          title={`Remove ${account.label}?`}
          action="Remove"
          pending={remove.isPending}
          error={remove.isError ? remove.error.message : null}
          onCancel={() => setRemoving(false)}
          onConfirm={() => remove.mutate(account.id, { onSuccess: () => setRemoving(false) })}
        >
          The account leaves the console and is signed out. Sessions on it move to another account. You can add it again
          later.
        </ConfirmDialog>
      )}
    </li>
  );
}

/** How each agent's accounts sign in: the methods its card names, and the menu's options in order. */
const SIGN_IN: Record<Agent, { methods: string; options: { via: SignInVia; label: string; title: string }[] }> = {
  [Agent.Claude]: {
    methods: 'Browser sign-in · Sign-in link',
    options: [
      {
        via: SignInVia.Browser,
        label: 'Sign in in this browser',
        title: "Open Anthropic's sign-in in a browser tab on this Mac",
      },
      {
        via: SignInVia.Link,
        label: 'Get a sign-in link',
        title:
          "Get a link to sign in from any browser, yours or someone else's, then paste back the code Anthropic shows",
      },
    ],
  },
};

/**
 * One agent's card in Add an account: its mark, its name and its sign-in methods, or "Awaiting authorization" while one
 * of its sign-ins waits. Its menu adds an account and starts the picked sign-in; the account is labelled with its email
 * once it signs in. A sign-in link opens `SignInLinkDialog` through `onLink`.
 */
function AddAccountCard({
  agent,
  waiting,
  paused,
  onLink,
}: {
  agent: Agent;
  waiting: boolean;
  /** CLIProxy manages the agent's accounts. */
  paused: boolean;
  onLink: (id: string) => void;
}) {
  const add = useAddAccount();
  const login = useStartLogin();
  const name = AGENT_NAME[agent];
  const start = (via: SignInVia) =>
    add.mutate(agent, {
      onSuccess: ({ data }) =>
        login.mutate(
          { id: data.account.id, via },
          { onSuccess: () => via === SignInVia.Link && onLink(data.account.id) },
        ),
    });
  const error = add.error ?? login.error;
  return (
    <li className="flex min-w-0 flex-col gap-1">
      <MenuButton
        label={`Add a ${name} account`}
        title={paused ? 'CLIProxy manages Claude accounts now. Turn off Use CLIProxy to add one here.' : undefined}
        disabled={paused || add.isPending || login.isPending}
        className="w-full"
        width="w-60"
        face="group flex w-full cursor-pointer items-center gap-3 rounded-xl border border-line bg-card px-4 py-3.5 text-left text-text shadow-sm transition-colors hover:border-divider hover:bg-neutral-100 aria-expanded:border-accent-400 disabled:cursor-not-allowed disabled:opacity-50"
        menuChildren={(close) =>
          SIGN_IN[agent].options.map((option) => (
            <MenuItem
              key={option.via}
              title={option.title}
              onClick={() => {
                close();
                start(option.via);
              }}
            >
              {option.label}
            </MenuItem>
          ))
        }
      >
        <BrandIcon brand={AGENT_BRAND[agent]} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13px] font-semibold">{name}</span>
          <span className={`truncate text-xs ${waiting ? 'text-accent-700' : 'text-neutral-700'}`}>
            {waiting ? '• Awaiting authorization' : SIGN_IN[agent].methods}
          </span>
        </span>
        <span
          aria-hidden
          className="grid size-7 flex-none place-items-center rounded-full border border-divider text-base leading-none text-neutral-700 transition-colors group-hover:border-accent-400 group-hover:text-accent-700"
        >
          {add.isPending || login.isPending ? <Spinner /> : '+'}
        </span>
      </MenuButton>
      {error && (
        <span role="alert" className="px-1 text-xs text-accent-700">
          {add.error ? 'Could not add the account.' : error.message}
        </span>
      )}
    </li>
  );
}

/** Add an account: one card per agent the console runs, in `AGENTS` order. */
function AddAccountGrid({
  list,
  proxied,
  onLink,
}: {
  list: ClaudeAccount[];
  proxied: boolean;
  onLink: (id: string) => void;
}) {
  return (
    <section aria-label="Add an account" className="mb-8">
      <h3 className="m-0 mb-3 px-1 text-[15px]">Add an account</h3>
      <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-3 p-0">
        {AGENTS.map((agent) => (
          <AddAccountCard
            key={agent}
            agent={agent}
            waiting={list.some((account) => account.agent === agent && account.signing_in)}
            paused={agent === Agent.Claude && proxied}
            onLink={onLink}
          />
        ))}
      </ul>
    </section>
  );
}

function Switches({
  setting,
  onChange,
}: {
  setting: AgentAccountsSetting;
  onChange: (next: AgentAccountsSetting) => void;
}) {
  const [threshold, setThreshold] = useState(String(setting.threshold));
  // A threshold saved elsewhere, or the answer to this box's own save, shows in the box unless the operator is typing.
  const typing = useRef(false);
  useEffect(() => {
    if (!typing.current) setThreshold(String(setting.threshold));
  }, [setting.threshold]);
  // Blur on the threshold and a click on a switch land before React re-renders; the click must not send the old threshold.
  const latest = useRef(setting);
  latest.current = setting;
  const save = (change: Partial<AgentAccountsSetting>) => {
    latest.current = { ...latest.current, ...change };
    onChange(latest.current);
  };
  // Empty is nothing typed yet; a number outside 1 to 100 shows the rule until blur or Enter clamps it.
  const typed = threshold === '' ? null : Number(threshold);
  const outOfRange = typed !== null && (typed < 1 || typed > 100);
  const commitThreshold = () => {
    typing.current = false;
    if (typed === null) {
      setThreshold(String(latest.current.threshold));
      return;
    }
    const clamped = Math.min(100, Math.max(1, typed));
    setThreshold(String(clamped));
    if (clamped !== latest.current.threshold) save({ threshold: clamped });
  };
  return (
    <>
      <div className="flex items-center gap-4 px-5 py-4">
        <div className="flex-1">
          <div className="font-semibold">Auto-switch accounts</div>
          <div className="text-xs text-neutral-700">
            When the active account reaches {setting.threshold}% of its 5-hour window, the session moves to the next
            account with room. Once every account is past {setting.threshold}%, each is used to 100%, most room first.
            When all are spent, runs wait and carry on a minute after the first account resets. Context carries over.
          </div>
        </div>
        {setting.auto_switch && (
          <div className="flex flex-col items-end gap-1">
            <label className="flex items-center gap-1 font-mono text-xs">
              <input
                aria-label="Auto-switch threshold"
                aria-invalid={outOfRange}
                aria-describedby={outOfRange ? 'threshold-rule' : undefined}
                title="At this share of the 5-hour window, Sessions move to the next account. 1 to 100."
                type="number"
                inputMode="numeric"
                min={1}
                max={100}
                step={1}
                value={threshold}
                // Whole numbers only: no sign, no decimal point, no exponent, however it gets in.
                onKeyDown={(event) => {
                  if (['-', '+', '.', ',', 'e', 'E'].includes(event.key)) event.preventDefault();
                  else if (event.key === 'Enter') commitThreshold();
                }}
                onFocus={() => {
                  typing.current = true;
                }}
                onChange={(event) => {
                  typing.current = true;
                  setThreshold(
                    event.target.value
                      .replace(/[^\d.]/g, '')
                      .split('.')[0]
                      ?.slice(0, 3) ?? '',
                  );
                }}
                onBlur={commitThreshold}
                className={`w-16 border bg-card px-2 py-1.25 text-right text-text ${outOfRange ? 'border-accent' : 'border-divider'}`}
              />
              %
            </label>
            {outOfRange && (
              <span id="threshold-rule" role="alert" className="text-xs text-accent-700">
                The threshold {THRESHOLD_RULE}.
              </span>
            )}
          </div>
        )}
        <Toggle
          label="Auto-switch accounts"
          checked={setting.auto_switch}
          onChange={(auto_switch) => save({ auto_switch })}
        />
      </div>
      <div className="flex items-center gap-4 border-t border-line px-5 py-4">
        <div className="flex-1">
          <div className="font-semibold">Smart usage</div>
          <div className="text-xs text-neutral-700">
            Uses the account whose weekly quota would otherwise go unused first: weekly % left ÷ days until weekly
            reset. Accounts past the threshold are skipped until every one is; a run stopped by limits carries on when
            the first account resets.
          </div>
        </div>
        <Toggle label="Smart usage" checked={setting.smart_usage} onChange={(smart_usage) => save({ smart_usage })} />
      </div>
    </>
  );
}

const DEFAULT_ICONS: Record<keyof SessionDefaults, ReactNode> = {
  model: (
    <>
      <rect x="5" y="5" width="14" height="14" rx="2" />
      <path d="M9 1v4M15 1v4M9 19v4M15 19v4M1 9h4M1 15h4M19 9h4M19 15h4" />
    </>
  ),
  effort: <path d="M13 2 4 14h7l-1 8 9-12h-7z" />,
  access_mode: (
    <>
      <path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5z" />
      <path d="m9 12 2 2 4-4" />
    </>
  ),
};

const DEFAULTS: {
  key: keyof SessionDefaults;
  label: string;
  description: string;
  /** Absent for the model: the models endpoint lists those. */
  options?: typeof EFFORTS | typeof ACCESS_MODES;
}[] = [
  { key: 'model', label: 'Default model', description: 'Model new sessions start with.' },
  { key: 'effort', label: 'Default effort', description: 'How much the agent thinks before acting.', options: EFFORTS },
  {
    key: 'access_mode',
    label: 'Default access',
    description: 'What the agent may do without asking. Full access asks about nothing.',
    options: ACCESS_MODES,
  },
];

/** Each agent's switching setting, the key `PATCH /settings` takes. */
const SWITCHING: Record<Agent, 'agent_accounts'> = { [Agent.Claude]: 'agent_accounts' };

/** Greyed and out of reach, keyboard included, while CLIProxy manages the accounts. */
function Paused({ paused, children }: { paused: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.toggleAttribute('inert', paused);
  }, [paused]);
  return (
    <div
      ref={box}
      aria-disabled={paused || undefined} // The Section inside is its last child and drops its margin; the wrapper keeps the gap to the next one.
      className={`mb-8 last:mb-0 ${paused ? 'opacity-45 grayscale select-none' : ''}`}
    >
      {children}
    </div>
  );
}

/**
 * One agent's group of Settings › Accounts: its accounts, its Add buttons and its own Auto-switch and Smart usage. The
 * Claude Code group also holds CLIProxy, which serves Claude runs only; while CLIProxy is on, the group's accounts and
 * switching pause.
 */
function AgentGroup({
  agent,
  list,
  pick,
  setting,
  hub,
  onLink,
}: {
  agent: Agent;
  list: ClaudeAccount[];
  pick: SmartPick | null;
  setting: AgentAccountsSetting;
  hub: CliProxy | undefined;
  onLink: (id: string) => void;
}) {
  const patch = usePatchSettings();
  const activate = useActivateAccount();
  const name = AGENT_NAME[agent];
  const shownPick = list.length > 1 ? pick : null;
  const pickLabel = list.find((account) => account.id === shownPick?.account_id)?.label;
  const ready = list.some((account) => account.signed_in);
  // CLIProxy picks the account and tracks the quota, so the accounts and their switching pause.
  const proxied = agent === Agent.Claude && (hub?.enabled ?? false);
  return (
    <section aria-label={name} className="mb-10 last:mb-0">
      <h3 className="m-0 mb-4 flex items-center gap-2.5 px-1 text-[17px]">
        <BrandIcon brand={AGENT_BRAND[agent]} />
        {name}
      </h3>
      {agent === Agent.Claude && hub && <CliProxyHub key={hub.address} hub={hub} />}
      {proxied && (
        <div
          role="status"
          className="mb-3 rounded-lg border border-accent-200 bg-accent-100 px-4 py-2.5 text-xs text-accent-900"
        >
          CLIProxy manages Claude accounts and quota now. Turn off Use CLIProxy to manage them here.
        </div>
      )}
      <Paused paused={proxied}>
        <Section
          title={`${name} accounts`}
          level={4}
          sub={`${name} runs under one account at a time.`}
          aside={ready && <RefreshAll />}
        >
          {list.length === 0 ? (
            <div className="px-5 py-8 text-center text-xs text-neutral-700">
              No {name} account yet. Add one under Add an account; its usage and switching appear once it is signed in.
            </div>
          ) : (
            <ul aria-label={`${name} accounts`} className="m-0 list-none divide-y divide-line p-0">
              {ascending(list, (account) => account.label).map((account, index) => (
                <AccountRow
                  key={account.id}
                  number={index + 1}
                  account={account}
                  isPick={account.id === shownPick?.account_id}
                  successor={successorOf(account, list, shownPick?.account_id)}
                  proxied={proxied}
                  onUse={() => activate.mutate(account.id)}
                  onShowLink={() => onLink(account.id)}
                />
              ))}
            </ul>
          )}
        </Section>
      </Paused>
      {ready && (
        <Paused paused={proxied}>
          <Section
            title="Account switching"
            level={4}
            sub={`How the console moves ${name} sessions between its accounts.`}
          >
            <Switches setting={setting} onChange={(next) => patch.mutate({ [SWITCHING[agent]]: next })} />
            {shownPick && (
              <div className="border-t border-line bg-accent-100 px-5 py-3 text-xs text-accent-900">
                <strong className="font-mono">{pickLabel}</strong> is the smart pick: {shownPick.reason}. It is used
                automatically; turn Smart usage off to stop that.
              </div>
            )}
            {(patch.isError || activate.isError) && (
              <div role="alert" className="border-t border-line px-5 py-3 text-xs text-accent-700">
                {(patch.error ?? activate.error)?.message}
              </div>
            )}
          </Section>
        </Paused>
      )}
    </section>
  );
}

/** What new Sessions start with: the model, grouped by agent, the effort and the Access mode. */
function DefaultsSection({ defaults }: { defaults: SessionDefaults }) {
  const patch = usePatchSettings();
  const models = useModelOptions();
  return (
    <Section
      title="Defaults for new sessions"
      sub="Every agent the console starts begins with these: Sessions, Monitor Verify and Fix, and Agent Review. Change them for one session from its Model, Effort and Access chips."
    >
      <div className="divide-y divide-line">
        {DEFAULTS.map((row) => (
          <div key={row.key} className="flex items-center gap-4 px-5 py-4">
            <span className="flex size-9 flex-none items-center justify-center rounded-lg bg-accent-100 text-accent-700">
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinejoin="round"
                aria-hidden
              >
                {DEFAULT_ICONS[row.key]}
              </svg>
            </span>
            <div className="min-w-0 flex-1">
              <div className="font-semibold">{row.label}</div>
              <div className="text-xs text-neutral-700">{row.description}</div>
            </div>
            <Dropdown
              label={row.label}
              value={defaults[row.key]}
              options={(row.options ?? models) as { value: string; label: string; description: string }[]}
              onChange={(value) =>
                patch.mutate({ session_defaults: { ...defaults, [row.key]: value } as SessionDefaults })
              }
              className="w-52"
            />
          </div>
        ))}
      </div>
    </Section>
  );
}

/**
 * Agent accounts: one group per agent, in `AGENTS` order, then the defaults for new Sessions, the display, the
 * notifications and this Mac.
 */
export function AccountsPane() {
  const accounts = useAgentAccounts(true);
  const settings = useAgentSettings();
  const hub = useCliProxy(true);
  const [linkFor, setLinkFor] = useState<string | null>(null);
  const { hash } = useLocation();
  const loaded = accounts.isSuccess && settings.isSuccess;
  // A link to `#notifications` lands on that section once the page has drawn it.
  useEffect(() => {
    if (hash !== '#notifications' || !loaded) return;
    const frame = requestAnimationFrame(() => document.getElementById('notifications')?.scrollIntoView());
    return () => cancelAnimationFrame(frame);
  }, [hash, loaded]);

  if (accounts.isPending || settings.isPending) return <Empty>Loading agents…</Empty>;
  if (accounts.isError || settings.isError) {
    return (
      <div className="flex items-center gap-3 px-6 py-5 text-[13px]">
        <span role="alert">Could not load the agent accounts.</span>
        <Button
          className="px-3 py-1.25 text-xs"
          onClick={() => {
            void accounts.refetch();
            void settings.refetch();
          }}
        >
          Retry
        </Button>
      </div>
    );
  }

  const { data: list, meta } = accounts.data;
  // Nothing below the accounts means anything until one account is signed in.
  const ready = list.some((account) => account.signed_in);
  const proxied = hub.data?.data.enabled ?? false;

  return (
    <div>
      {allDisabled(list) && !proxied && <AllDisabledBanner />}
      {list.length > 0 && !ready && !proxied && (
        <div className="mb-8 rounded-xl border border-accent-200 bg-accent-100 px-5 py-4 text-accent-900">
          <div className="font-semibold">Sign in to an agent account</div>
          <div className="text-xs">
            The agent runs under one of your accounts. Sign in below; the settings appear once one account is signed in.
          </div>
        </div>
      )}
      <section aria-label="Agent accounts" className="mb-8">
        <div className="mb-4 px-1">
          <h2 className="m-0 text-[15px]">Agent accounts</h2>
          <p className="mt-1 mb-0 text-xs text-neutral-700">
            Each agent runs on its own accounts, with its own active account, Auto-switch and Smart usage.
          </p>
        </div>
        <AddAccountGrid list={list} proxied={proxied} onLink={setLinkFor} />
        {AGENTS.map((agent) => (
          <AgentGroup
            key={agent}
            agent={agent}
            list={list.filter((account) => account.agent === agent)}
            pick={meta.smart_pick_by_agent[agent] ?? null}
            setting={settings.data.data[SWITCHING[agent]]}
            hub={hub.data?.data}
            onLink={setLinkFor}
          />
        ))}
      </section>
      {linkFor !== null && (
        <SignInLinkDialog account={list.find((account) => account.id === linkFor)} onClose={() => setLinkFor(null)} />
      )}
      {ready && <DefaultsSection defaults={settings.data.data.session_defaults} />}
      <DisplaySection />
      <NotificationsSection />
      <MachineSection />
    </div>
  );
}

/** What the browser's permission means for the alerts, in a line. It is kept per address, so the dev copy has its own. */
function permissionText(permission: AlertPermission): string {
  switch (permission) {
    case 'allowed':
      return `Allowed for ${location.host}. An alert shows while this console is open in a tab you are not looking at, so none shows while you are on this page. If a test shows nothing, check your Mac's System Settings › Notifications for this browser, and Focus.`;
    case 'blocked':
      return `Blocked in this browser for ${location.host}, so no alert below can show. Allow notifications for this site in the browser's site settings.`;
    case 'not-asked':
      return `Not asked yet for ${location.host}. Turning an alert on, or sending a test, asks the browser once.`;
    case 'unsupported':
      return 'This browser has no desktop alerts.';
  }
}

function testedText(result: TestAlertResult): string {
  switch (result) {
    case 'sent':
      return 'Sent. If nothing appeared, your Mac is holding it back: open System Settings › Notifications, allow this browser, and check that no Focus is on.';
    case 'blocked':
      return 'The browser did not allow the alert. Allow notifications for this site in the browser, then send a test again.';
    case 'unsupported':
      return 'This browser has no desktop alerts.';
    case 'failed':
      return 'The browser refused to show the alert.';
  }
}

const DISPLAY_SIZES: { value: DisplaySize; label: string; title: string }[] = [
  { value: 'small', label: 'Small', title: '80%, as the browser zoomed to 80%' },
  { value: 'medium', label: 'Medium', title: '90%, as the browser zoomed to 90%' },
  { value: 'large', label: 'Large', title: "100%, the browser's own size" },
];

/** How large this browser draws the console. The browser keeps the choice; Medium until one is made. */
function DisplaySection() {
  const size = useUi((state) => state.displaySize);
  const setSize = useUi((state) => state.setDisplaySize);
  return (
    <div id="display" className="mb-8 scroll-mt-6">
      <Section title="Display" sub="How large this browser draws the console.">
        <NotifyRow
          title="Display size"
          text="Small is 80%, Medium 90% and Large 100%, as the browser's own zoom. Text, buttons and panels all scale."
        >
          <Segmented label="Display size" hideLabel value={size} onChange={setSize} options={DISPLAY_SIZES} />
        </NotifyRow>
      </Section>
    </div>
  );
}

/** One row of Notifications: what it does, and the control that sets it. */
function NotifyRow({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 px-5 py-4">
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{title}</div>
        <div className="text-xs text-neutral-700">{text}</div>
      </div>
      {children}
    </div>
  );
}

/**
 * What this browser does when the agent is done: the chime and how loud it is, and the desktop alerts. Every choice is
 * kept per browser, like the theme.
 */
function NotificationsSection() {
  const [on, setOn] = useStored(CHIME_KEY, chimeSchema, true);
  const [volume, setVolume] = useStored(VOLUME_KEY, volumeSchema, DEFAULT_VOLUME);
  const alerts = useDesktopAlerts();
  const permission = useAlertPermission();
  const [tested, setTested] = useState<TestAlertResult | null>(null);
  const anyOn = alerts.needs || alerts.ends || alerts.health;
  const hear = () => {
    unlockChime();
    playChime('done', true);
  };
  return (
    <div id="notifications" className="mb-8 scroll-mt-6">
      <Section title="Notifications" sub="What this browser does when the agent is done, or needs you.">
        <div className="divide-y divide-line">
          <NotifyRow
            title="Sound when the agent finishes"
            text="A soft two-note chime when a run you started ends: rising when it finished, falling when it failed. Monitor and pull request jobs stay quiet."
          >
            <Button className="px-3 py-1.25 text-xs" title="Hear the chime" onClick={hear}>
              Play
            </Button>
            <Toggle label="Sound when the agent finishes" checked={on} onChange={setOn} />
          </NotifyRow>
          <NotifyRow title="Volume" text="How loud the chime is. Release the slider to hear it.">
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={volume}
              disabled={!on}
              aria-label="Volume"
              title={on ? `${volume}%` : 'Turn the sound on to set the volume'}
              onChange={(event) => setVolume(Number(event.target.value))}
              onPointerUp={hear}
              onKeyUp={hear}
              className="w-44 accent-accent disabled:cursor-default disabled:opacity-40"
            />
            <span className={`w-10 text-right font-mono text-xs ${on ? '' : 'opacity-40'}`}>{volume}%</span>
          </NotifyRow>
          <NotifyRow
            title="Alert when a run needs me"
            text="A desktop alert while this console is open in a tab you are not looking at."
          >
            <Toggle label="Alert when a run needs me" checked={alerts.needs} onChange={alerts.setNeeds} />
          </NotifyRow>
          <NotifyRow
            title="Alert when a run ends"
            text="A desktop alert when a run finishes, fails or stops, in a tab you are not looking at."
          >
            <Toggle label="Alert when a run ends" checked={alerts.ends} onChange={alerts.setEnds} />
          </NotifyRow>
          <NotifyRow
            title="Alert when a connection or integration breaks"
            text="A desktop alert when a Connection, Connector or MCP server stops working, and when it recovers."
          >
            <Toggle
              label="Alert when a connection or integration breaks"
              checked={alerts.health}
              onChange={alerts.setHealth}
            />
          </NotifyRow>
        </div>
        <NotifyRow title="Alert status" text={permissionText(permission)}>
          <Button
            className="px-3 py-1.25 text-xs"
            title="Show one alert now, to see that this browser and your Mac let it through"
            onClick={() => void sendTestAlert().then(setTested)}
          >
            Send a test alert
          </Button>
        </NotifyRow>
        {anyOn && permission !== 'allowed' && (
          <p role="alert" className="m-0 border-t border-line px-5 py-3 text-xs text-accent-700">
            An alert is on, but this browser has not allowed desktop alerts for {location.host}, so none will show.
            {permission === 'blocked'
              ? ' Allow notifications for this site in the browser, then send a test.'
              : ' Send a test alert to be asked.'}
          </p>
        )}
        {tested !== null && (
          <p role="status" className="m-0 border-t border-line px-5 py-3 text-xs text-neutral-700">
            {testedText(tested)}
          </p>
        )}
        {alerts.refused && (
          <p role="alert" className="m-0 border-t border-line px-5 py-3 text-xs text-accent-700">
            The browser did not allow alerts. Allow notifications for this site in the browser, then turn this on again.
          </p>
        )}
      </Section>
    </div>
  );
}
