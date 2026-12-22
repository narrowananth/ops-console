import {
  AGENT_NAME,
  Agent,
  type AgentAccountsSetting,
  agentOf,
  type ClaudeAccount,
  Effort,
  HARNESS_AGENTS,
  MANAGE_USAGE_URL,
  Model,
  RUNNABLE_AGENTS,
  type SessionDefaults,
  SignInVia,
  type SmartPick,
  siblingInitials,
  THRESHOLD_RULE,
  usageWindows,
} from '@ops-console/shared';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Section } from '../app/page';
import { MenuButton } from '../browser/menu-button';
import { AccountBadge, accountName } from '../components/ui/account-badge';
import { AgentBadge } from '../components/ui/agent-badge';
import { AGENT_BRAND, BrandIcon } from '../components/ui/brand-icon';
import { Button, buttonClasses, Spinner } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Dropdown, type DropdownOption } from '../components/ui/dropdown';
import { Empty } from '../components/ui/empty';
import { Toggle } from '../components/ui/toggle';
import { modelFullName } from '../lib/model-names';
import {
  useActivateAccount,
  useAgentAccounts,
  useAgentSettings,
  useCancelLogin,
  useCheckAccount,
  useCliProxy,
  useLogout,
  usePatchSettings,
  useReadUsage,
  useRemoveAccount,
  useStartLogin,
} from '../lib/queries';
import { useScopes } from '../lib/remote-queries';
import { ascending } from '../lib/sort';
import { settingAnchor } from '../settings/setting-row';
import { SettingTools } from '../settings/settings-scope';
import { CheckAll, ICON_BUTTON, Icon, RefreshAll, RefreshIcon, UseIcon } from './account-actions';
import { AccountSettingsPanel } from './account-settings-panel';
import { AccountSwitch, AllDisabledBanner, allDisabled, successorOf } from './account-switch';
import {
  AddAccountGrid,
  ProviderSignInDialog,
  type SignInDialogState,
  SignInOptions,
  useBeginSignIn,
} from './agent-sign-in';
import { CliProxyHub } from './cliproxy-hub';
import { ModelPreferencesSection } from './model-preferences-section';
import { ACCESS_MODES, AGENTS, EFFORTS, MODELS, NO_WINDOWS, useModelOptions } from './options';
import { ResetCredits } from './reset-credits';
import { SignInLinkDialog } from './sign-in-link-dialog';
import { ago, FIVE_HOUR_HOT, UsageBar, WEEKLY_HOT } from './usage-bar';

/** The sign-in a waiting account's dialog shows: its code or paste box, its API key check, or its browser page. */
function waitingVia(account: ClaudeAccount): SignInVia {
  if (account.sign_in_code || account.sign_in_paste) return SignInVia.Link;
  return account.agent === Agent.DeepSeek ? SignInVia.ApiKey : SignInVia.Browser;
}

const ROW_BUTTON = 'px-3 py-1.25 text-xs';

/**
 * Sign in, or Sign in again, for an agent the console signs in itself: its sign-in options, as on its card, for this
 * account's own id, so no new account is added.
 */
function SignInMenu({
  account,
  label,
  primary,
  onDialog,
}: {
  account: ClaudeAccount;
  label: string;
  primary: boolean;
  onDialog: (state: SignInDialogState) => void;
}) {
  const sign = useBeginSignIn({ onClaudeLink: () => {}, onDialog });
  return (
    <>
      <MenuButton
        label={label}
        title="Sign in to this account again: in this browser, by a link, or with a new key"
        disabled={sign.pending}
        width="w-60"
        // The same face as the row's other buttons, so Sign in again matches Sign out beside it.
        face={buttonClasses({
          variant: primary ? 'primary' : 'secondary',
          className: `${ROW_BUTTON} aria-expanded:border-accent-400`,
        })}
        menuChildren={(close) => (
          <SignInOptions
            agent={account.agent}
            close={close}
            onPick={(via) => sign.begin(account.agent, via, account.id)}
          />
        )}
      >
        {sign.pending && <Spinner />}
        {label}
      </MenuButton>
      {sign.error && (
        <span role="alert" className="text-xs text-accent-700">
          {sign.error}
        </span>
      )}
    </>
  );
}

/**
 * One account of any agent, with the same actions everywhere: Sign in again, Sign out, Use, Refresh, the enable switch
 * and Remove. Claude Code signs in through its CLI (a link opens `onShowLink`); the other agents through the console's
 * own sign-ins (`onDialog`). An agent the console runs shows its usage bars; one without a driver yet says so.
 */
/** Each account's badge letters among one agent's accounts, so two never read the same where their names allow. */
function initialsOf(list: ClaudeAccount[]): Map<string, string> {
  return siblingInitials(list.map((account) => ({ id: account.id, name: accountName(account) })));
}

function AccountRow({
  account,
  number,
  isPick,
  successor,
  proxied,
  onShowLink,
  onDialog,
  initials,
}: {
  account: ClaudeAccount;
  /** The badge's letters, told apart from the agent's other accounts. */
  initials?: string | undefined;
  number: number;
  isPick: boolean;
  /** The account runs move to when this one, if it is active, is disabled. */
  successor: ClaudeAccount | null;
  proxied: boolean;
  onShowLink: () => void;
  onDialog: (state: SignInDialogState) => void;
}) {
  const login = useStartLogin();
  const cancel = useCancelLogin();
  const logout = useLogout();
  const remove = useRemoveAccount();
  const activate = useActivateAccount();
  const readUsage = useReadUsage();
  const check = useCheckAccount();
  const [removing, setRemoving] = useState(false);
  const [configuring, setConfiguring] = useState(false);
  const claude = account.agent === Agent.Claude;
  // Other agents' sign-ins return to a loopback address, so they finish only in a browser on the console's machine.
  const { remote, machine } = useScopes();
  const runnable = RUNNABLE_AGENTS.includes(account.agent);
  const name = AGENT_NAME[account.agent];
  const windows = usageWindows(account.agent);
  // Claude Code's Refresh reads its usage; another agent's checks its sign-in.
  const refresh = claude ? readUsage : check;
  const error = login.error ?? cancel.error ?? logout.error ?? remove.error ?? refresh.error ?? activate.error;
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
          <AccountBadge account={account} initials={initials} />
          <strong className="font-mono text-[13px]">{accountName(account)}</strong>
          {account.settings.display_name !== null && (
            <span className="font-mono text-xs text-neutral-700">{account.label}</span>
          )}
          <AgentBadge agent={account.agent} />
          {account.settings.endpoint !== null && (
            <span
              title={`Its runs go to ${account.settings.endpoint.base_url} through the Console relay`}
              className="rounded-full bg-neutral-200 px-2 py-px text-xs font-semibold text-neutral-700"
            >
              CUSTOM ENDPOINT
            </span>
          )}
          {current && (
            <span
              title={`The one active account: new Sessions start on ${name} under it`}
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
          {!runnable && account.signed_in && !current && (
            <span
              title="Signed in; its tokens are in the Keychain"
              className="rounded-full bg-ok/12 px-2 py-px text-xs font-semibold text-ok"
            >
              SIGNED IN
            </span>
          )}
          {account.plan && <span className="text-xs text-neutral-700">{account.plan}</span>}
        </div>
        {!account.signed_in ? (
          <div className="text-xs text-neutral-700">
            {!claude
              ? account.signing_in
                ? 'Waiting for the sign-in.'
                : 'Not signed in.'
              : account.sign_in_link
                ? 'Waiting for a sign-in through the link.'
                : account.signing_in
                  ? 'Finish signing in with Anthropic in your browser.'
                  : 'Not signed in.'}
          </div>
        ) : runnable && windows.short === null && windows.long === null ? (
          <div className="text-xs text-neutral-700">{NO_WINDOWS(name)}</div>
        ) : runnable ? (
          <>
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
          </>
        ) : (
          <div className="text-xs text-neutral-700">Signed in. Sessions on {name} arrive with its agent driver.</div>
        )}
        {claude && account.signed_in && <ResetCredits account={account} />}
        {error && (
          <div role="alert" className="text-xs text-accent-700">
            {error.message}
          </div>
        )}
        {account.signed_in && account.usage_error && (
          <div className="text-xs text-accent-700">
            {account.usage_error.reason === 'auth' ? (
              <>
                <strong>Sign-in expired.</strong> Sign in again to read usage again
              </>
            ) : (
              `Couldn't read usage: ${account.usage_error.message}`
            )}{' '}
            · {ago(account.usage_error.at)}
          </div>
        )}
        {account.signed_in && (
          <div className="flex flex-wrap items-center gap-x-1 text-xs text-neutral-700">
            <span>
              {!account.enabled
                ? 'Disabled: skipped by Use, Smart pick and failover. Runs going on it finish.'
                : [
                    runnable && account.smart_note,
                    claude && !account.read_usage && 'usage reading off',
                    runnable && account.usage_seen_at && `usage seen ${ago(account.usage_seen_at)}`,
                    account.last_checked_at && `checked ${ago(account.last_checked_at)}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
            </span>
            {MANAGE_USAGE_URL[account.agent] && (
              <>
                <span aria-hidden>·</span>
                <a
                  href={MANAGE_USAGE_URL[account.agent]}
                  target="_blank"
                  rel="noreferrer"
                  title={`Open ${name}'s own usage page for this plan`}
                  className="text-accent-700 underline-offset-2 hover:underline"
                >
                  Manage usage
                </a>
              </>
            )}
          </div>
        )}
      </div>
      <div className="flex flex-col items-end gap-2">
        <div className="flex items-center gap-1.5">
          {account.signing_in ? (
            <>
              {!claude ? (
                <Button
                  className={ROW_BUTTON}
                  title="Show the sign-in page, its code or the box for the key"
                  onClick={() => onDialog({ agent: account.agent, accountId: account.id, via: waitingVia(account) })}
                >
                  Show sign-in
                </Button>
              ) : account.sign_in_link ? (
                <Button
                  className={ROW_BUTTON}
                  title="Show the sign-in link and the box for the code Anthropic shows"
                  onClick={onShowLink}
                >
                  Show link
                </Button>
              ) : (
                <Button className={ROW_BUTTON} disabled={login.isPending} onClick={startLogin}>
                  Sign in again
                </Button>
              )}
              {!account.signed_in && (
                <Button
                  className={ROW_BUTTON}
                  title="Stop this sign-in and keep the account, not signed in, to sign in later"
                  disabled={cancel.isPending}
                  onClick={() => cancel.mutate({ id: account.id, keep: true })}
                >
                  Skip for now
                </Button>
              )}
              <Button
                className={ROW_BUTTON}
                title="Stop this sign-in. A new account that never signed in is removed."
                disabled={cancel.isPending}
                onClick={() => cancel.mutate(account.id)}
              >
                Delete sign-in
              </Button>
            </>
          ) : (
            <>
              {claude ? (
                <Button
                  variant={!account.signed_in || account.usage_error?.reason === 'auth' ? 'primary' : 'secondary'}
                  className={ROW_BUTTON}
                  title="Sign in to this account again, in your browser"
                  disabled={login.isPending}
                  onClick={startLogin}
                >
                  {account.signed_in ? 'Sign in again' : 'Sign in'}
                </Button>
              ) : remote ? (
                <Button
                  className={ROW_BUTTON}
                  disabled
                  title="This sign-in returns to the console’s own machine: open the console there to finish it"
                >
                  Sign in on {machine ?? 'its machine'}
                </Button>
              ) : (
                <SignInMenu
                  account={account}
                  label={account.signed_in ? 'Sign in again' : 'Sign in'}
                  primary={!account.signed_in}
                  onDialog={onDialog}
                />
              )}
              {account.signed_in && (
                <Button
                  className={ROW_BUTTON}
                  title="Sign this account out. It stays in the list so you can sign in again."
                  disabled={logout.isPending}
                  onClick={() => logout.mutate(account.id)}
                >
                  Sign out
                </Button>
              )}
            </>
          )}
        </div>
        {!account.signing_in && (
          <div className="flex items-center gap-1.5">
            {account.signed_in && !current && runnable && (
              <Button
                icon
                className={ICON_BUTTON}
                aria-label={`Use ${account.label}`}
                title={
                  account.enabled
                    ? `Make this the active account. New Sessions start on ${name} under it.`
                    : 'Enable this account first'
                }
                disabled={!account.enabled || activate.isPending}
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
                  claude
                    ? "Read this account's usage from Anthropic now"
                    : `Check this account's sign-in with ${name} now, refreshing it when due`
                }
                disabled={refresh.isPending}
                onClick={() => refresh.mutate(account.id)}
              >
                {refresh.isPending ? <Spinner /> : <RefreshIcon />}
              </Button>
            )}
            <Button
              icon
              className={ICON_BUTTON}
              aria-label={`Settings for ${account.label}`}
              title="This account's Program, Check timeout, Custom models and Environment"
              onClick={() => setConfiguring(true)}
            >
              <Icon>
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
              </Icon>
            </Button>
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
      {configuring && <AccountSettingsPanel account={account} onClose={() => setConfiguring(false)} />}
      {removing && (
        <ConfirmDialog
          title={`Remove ${account.label}?`}
          action="Remove"
          pending={remove.isPending}
          error={remove.isError ? remove.error.message : null}
          onCancel={() => setRemoving(false)}
          onConfirm={() => remove.mutate(account.id, { onSuccess: () => setRemoving(false) })}
        >
          {claude
            ? 'The account leaves the console and is signed out. Sessions on it move to another account. You can add it again later.'
            : 'The account leaves the console, is signed out and its tokens leave the Keychain. You can add it again later.'}
        </ConfirmDialog>
      )}
    </li>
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
      <div id={settingAnchor('auto-switch')} className="flex scroll-mt-6 items-center gap-4 px-5 py-4">
        <div className="flex-1">
          <div className="flex flex-wrap items-center gap-x-2 font-semibold">
            Auto-switch accounts
            <SettingTools setting="auto-switch" />
          </div>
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
      <div
        id={settingAnchor('smart-usage')}
        className="flex scroll-mt-6 items-center gap-4 border-t border-line px-5 py-4"
      >
        <div className="flex-1">
          <div className="flex flex-wrap items-center gap-x-2 font-semibold">
            Smart usage
            <SettingTools setting="smart-usage" />
          </div>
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

/** The icon of each row of the defaults for new Sessions. */
const DEFAULT_ICONS: Record<'agent' | keyof SessionDefaults, ReactNode> = {
  agent: (
    <>
      <rect x="4" y="7" width="16" height="12" rx="3" />
      <path d="M12 3v4M9 12h.01M15 12h.01M9 16h6" />
    </>
  ),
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

/** A group's title: the agent's mark, small, inline before its name, as other sections look. */
const groupIcon = (agent: Agent) => <BrandIcon brand={AGENT_BRAND[agent]} size="xs" />;

/** The accounts of an agent the console signs in for, before it runs Sessions on it. */
function ProviderGroup({
  agent,
  list,
  onDialog,
}: {
  agent: Agent;
  list: ClaudeAccount[];
  onDialog: (state: SignInDialogState) => void;
}) {
  const name = AGENT_NAME[agent];
  return (
    <Section
      title={`${name} accounts`}
      icon={groupIcon(agent)}
      level={3}
      sub={
        agent === Agent.Cursor
          ? 'Signed in by the console. Their tokens stay in the Keychain.'
          : 'Signed in by the console. Their tokens stay in the Keychain. Each sign-in serves every agent program through the Console relay.'
      }
    >
      <ul aria-label={`${name} accounts`} className="m-0 list-none divide-y divide-line p-0">
        {ascending(list, (account) => account.label).map((account, index) => (
          <AccountRow
            key={account.id}
            account={account}
            number={index + 1}
            isPick={false}
            successor={successorOf(account, list, undefined)}
            proxied={false}
            onShowLink={() => {}}
            onDialog={onDialog}
            initials={initialsOf(list).get(account.id)}
          />
        ))}
      </ul>
    </Section>
  );
}

/** The accounts of an agent the console runs Sessions on, paused while CLIProxy picks every agent's. */
function AgentGroup({
  agent,
  list,
  pick,
  proxied,
  onLink,
  onDialog,
}: {
  agent: Agent;
  list: ClaudeAccount[];
  pick: SmartPick | null;
  proxied: boolean;
  onLink: (id: string) => void;
  onDialog: (state: SignInDialogState) => void;
}) {
  const name = AGENT_NAME[agent];
  const ready = list.some((account) => account.signed_in);
  return (
    <Paused paused={proxied}>
      <Section
        title={`${name} accounts`}
        icon={groupIcon(agent)}
        level={3}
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
                isPick={account.id === pick?.account_id}
                successor={successorOf(account, list, pick?.account_id)}
                proxied={proxied}
                onShowLink={() => onLink(account.id)}
                onDialog={onDialog}
                initials={initialsOf(list).get(account.id)}
              />
            ))}
          </ul>
        )}
      </Section>
    </Paused>
  );
}

/**
 * Account switching, for every agent: the active account per agent, Auto-switch at the threshold and Smart usage, each
 * applied within an agent's own accounts. The one `agent_accounts` setting holds it.
 */
function SwitchingSection({
  setting,
  pick,
  pickLabel,
}: {
  setting: AgentAccountsSetting;
  pick: SmartPick | null;
  pickLabel: string | undefined;
}) {
  const patch = usePatchSettings();
  return (
    <Section
      title="Account switching"
      sub="How the console moves sessions between accounts: a Session moves to another agent once its own has no account with room, and keeps its program where the Console relay can carry the new agent. The active account, Auto-switch at the threshold and Smart usage apply to every agent's accounts."
    >
      <Switches setting={setting} onChange={(next) => patch.mutate({ agent_accounts: next })} />
      {pick && (
        <div className="border-t border-line bg-accent-100 px-5 py-3 text-xs text-accent-900">
          <strong className="font-mono">{pickLabel}</strong> is the smart pick: {pick.reason}. It is used automatically;
          turn Smart usage off to stop that.
        </div>
      )}
      {patch.isError && (
        <div role="alert" className="border-t border-line px-5 py-3 text-xs text-accent-700">
          {patch.error.message}
        </div>
      )}
    </Section>
  );
}

/** One row of the defaults: its icon, what it sets, and the control. */
function DefaultRow({
  setting,
  icon,
  label,
  description,
  children,
}: {
  /** The row's id in Settings' registry: its search anchor, Reset and Repo marks. */
  setting: string;
  icon: ReactNode;
  label: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div id={settingAnchor(setting)} className="flex scroll-mt-6 items-center gap-4 px-5 py-4">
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
          {icon}
        </svg>
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 font-semibold">
          {label}
          <SettingTools setting={setting} />
        </div>
        <div className="text-xs text-neutral-700">{description}</div>
      </div>
      {children}
    </div>
  );
}

/**
 * What new Sessions start with: the agent, its model, the effort and the Access mode. The agent is the active
 * account's, as a new Session's is; the model the default model when it is that agent's, else the agent's own default
 * (Sonnet, or the plan's first). Picking an agent uses its best signed-in account and picks its first model.
 */
function DefaultsSection({
  defaults,
  accounts,
  pick,
}: {
  defaults: SessionDefaults;
  accounts: ClaudeAccount[];
  pick: SmartPick | null;
}) {
  const patch = usePatchSettings();
  const activate = useActivateAccount();
  const active = accounts.find((one) => one.is_active);
  const agent = active?.agent ?? agentOf(defaults.model);
  const offered = useModelOptions(null, false);
  const models = offered.filter((one) => one.agent === agent);
  const named = offered.map((one) => ({ id: one.value, name: one.label }));
  const model =
    agentOf(defaults.model) === agent
      ? defaults.model
      : agent === Agent.Claude
        ? Model.Sonnet
        : (models.find((one) => !one.disabled)?.value ?? defaults.model);
  // A saved model the account's plan does not offer keeps its name, with a note, until another is picked.
  const offPlan = !models.some((one) => one.value === model);
  const modelOptions: DropdownOption<string>[] = offPlan
    ? [
        ...models,
        {
          value: model,
          label: modelFullName(model, named),
          description: 'Not on your plan: pick another',
          disabled: true,
        },
      ]
    : models;
  const efforts = EFFORTS.filter((one) =>
    (
      models.find((it) => it.value === model)?.efforts ??
      MODELS.find((it) => it.value === model)?.efforts ??
      Object.values(Effort)
    ).includes(one.value),
  );
  // An agent with a driver and models on offer can be picked; the others say when they arrive.
  const agentOptions: DropdownOption<Agent>[] = AGENTS.map((one) => {
    const runs = RUNNABLE_AGENTS.includes(one);
    const has = offered.some((model) => model.agent === one);
    return {
      value: one,
      label: AGENT_NAME[one],
      description: !runs
        ? `${AGENT_NAME[one]} arrives with its agent driver`
        : has
          ? 'Runs new sessions'
          : `Sign in to ${/^[aeiou]/i.test(AGENT_NAME[one]) ? 'an' : 'a'} ${AGENT_NAME[one]} account first`,
      disabled: !runs || !has,
    };
  });
  const save = (change: Partial<SessionDefaults>) => patch.mutate({ session_defaults: { ...defaults, ...change } });
  return (
    <Section
      title="Defaults for new sessions"
      sub="Every agent the console starts begins with these: Sessions, Monitor Verify and Fix, and Agent Review. Change them for one session from its Model, Effort and Access chips."
    >
      <div className="divide-y divide-line">
        <DefaultRow
          setting="default-agent"
          icon={DEFAULT_ICONS.agent}
          label="Default agent"
          description="The agent new sessions run on."
        >
          <Dropdown
            label="Default agent"
            value={agent}
            options={agentOptions}
            onChange={(next) => {
              const first = offered.find((one) => one.agent === next && !one.disabled);
              const usable = accounts.filter((one) => one.agent === next && one.signed_in && one.enabled);
              const account = usable.find((one) => one.id === pick?.account_id) ?? usable[0];
              if (!first || !account) return;
              const effort = first.efforts.includes(defaults.effort) ? defaults.effort : first.efforts.at(-1);
              activate.mutate(account.id);
              save({ model: first.value as Model, ...(effort ? { effort } : {}) });
            }}
            className="w-52"
          />
        </DefaultRow>
        <DefaultRow
          setting="default-model"
          icon={DEFAULT_ICONS.model}
          label="Default model"
          description={
            offPlan
              ? `${modelFullName(model, named)} is not on your plan; pick another.`
              : 'Model new sessions start with.'
          }
        >
          <Dropdown
            label="Default model"
            value={model as string}
            options={modelOptions}
            onChange={(model) => save({ model: model as Model })}
            className="w-52"
          />
        </DefaultRow>
        <DefaultRow
          setting="default-effort"
          icon={DEFAULT_ICONS.effort}
          label="Default effort"
          description="How much the agent thinks before acting."
        >
          <Dropdown
            label="Default effort"
            value={defaults.effort}
            options={efforts}
            onChange={(effort) => save({ effort })}
            className="w-52"
          />
        </DefaultRow>
        <DefaultRow
          setting="default-access"
          icon={DEFAULT_ICONS.access_mode}
          label="Default access"
          description="What the agent may do without asking. Full access asks about nothing."
        >
          <Dropdown
            label="Default access"
            value={defaults.access_mode}
            options={ACCESS_MODES}
            onChange={(access_mode) => save({ access_mode })}
            className="w-52"
          />
        </DefaultRow>
      </div>
    </Section>
  );
}

/**
 * Settings › Accounts: CLIProxy first, then Agent accounts (Add an account, and a group per agent with accounts), then
 * Account switching and the defaults for new Sessions.
 */
export function AccountsPane() {
  const accounts = useAgentAccounts(true);
  const settings = useAgentSettings();
  const hub = useCliProxy(true);
  const [linkFor, setLinkFor] = useState<string | null>(null);
  const [signIn, setSignIn] = useState<SignInDialogState | null>(null);
  const closeSignIn = useCallback(() => setSignIn(null), []);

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
  // Sessions run on the accounts of agents with a driver: switching, the defaults and the banners follow those.
  const runnable = list.filter((account) => RUNNABLE_AGENTS.includes(account.agent));
  // Nothing below the accounts means anything until one account is signed in.
  const ready = runnable.some((account) => account.signed_in);
  // CLIProxy picks Claude Code's account and tracks its quota, so those accounts and their switching pause.
  const proxied = hub.data?.data.enabled ?? false;
  // The Smart pick is one account across every agent with a driver.
  const pick = runnable.filter((account) => account.signed_in).length > 1 ? meta.smart_pick : null;
  const pickOf = (agent: Agent) => (list.find((one) => one.id === pick?.account_id)?.agent === agent ? pick : null);

  return (
    <div>
      {hub.data && <CliProxyHub key={hub.data.data.address} hub={hub.data.data} />}
      {proxied && (
        <div
          role="status"
          className="-mt-5 mb-8 rounded-lg border border-accent-200 bg-accent-100 px-4 py-2.5 text-xs text-accent-900"
        >
          CLIProxy manages every agent's accounts and quota now. Turn off Use CLIProxy to manage them here.
        </div>
      )}
      {allDisabled(runnable) && !proxied && <AllDisabledBanner />}
      {runnable.length > 0 && !ready && !proxied && (
        <div className="mb-8 rounded-xl border border-accent-200 bg-accent-100 px-5 py-4 text-accent-900">
          <div className="font-semibold">Sign in to an agent account</div>
          <div className="text-xs">
            The agent runs under one of your accounts. Sign in below; the settings appear once one account is signed in.
          </div>
        </div>
      )}
      <section aria-label="Agent accounts" className="mb-8">
        <div className="mb-4 flex flex-wrap items-start gap-3 px-1">
          <div className="min-w-0 flex-1">
            <h2 className="m-0 text-[15px]">Agent accounts</h2>
            <p className="mt-1 mb-0 text-xs text-neutral-700">
              Each agent runs on its own accounts. Add one below; it joins its agent's group.
            </p>
          </div>
          {list.some((account) => account.signed_in) && !proxied && <CheckAll list={list} />}
        </div>
        <AddAccountGrid list={list} proxied={proxied} onClaudeLink={setLinkFor} onDialog={setSignIn} />
        {AGENTS.map((agent) => {
          const mine = list.filter((account) => account.agent === agent);
          // Claude Code's group always shows, with CLIProxy's pause; another agent's once it has an account.
          if (RUNNABLE_AGENTS.includes(agent) && (agent === Agent.Claude || mine.length > 0)) {
            return (
              <AgentGroup
                key={agent}
                agent={agent}
                list={mine}
                pick={pickOf(agent)}
                proxied={proxied}
                onLink={setLinkFor}
                onDialog={setSignIn}
              />
            );
          }
          // An agent without accounts has only its card above.
          return mine.length > 0 && <ProviderGroup key={agent} agent={agent} list={mine} onDialog={setSignIn} />;
        })}
      </section>
      {signIn !== null && <ProviderSignInDialog state={signIn} list={list} onState={setSignIn} onClose={closeSignIn} />}
      {linkFor !== null && (
        <SignInLinkDialog
          accountId={linkFor}
          account={list.find((account) => account.id === linkFor)}
          onClose={() => setLinkFor(null)}
        />
      )}
      {ready && (
        <>
          <Paused paused={proxied}>
            <SwitchingSection
              setting={settings.data.data.agent_accounts}
              pick={pick}
              pickLabel={runnable.find((account) => account.id === pick?.account_id)?.label}
            />
          </Paused>
          <DefaultsSection defaults={settings.data.data.session_defaults} accounts={list} pick={meta.smart_pick} />
          <ModelPreferencesSection />
        </>
      )}
    </div>
  );
}
