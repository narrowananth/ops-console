import { RunHealth, Scope } from '@ops-console/shared';
import { type KeyboardEvent, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { AgentRunsActions, RunsView } from '../agent-runs/agent-runs-view';
import { FILTER_KEYS } from '../agent-runs/insights-filters';
import { FailuresView } from '../agent-runs/run-failures';
import { InsightsView } from '../agent-runs/run-insights';
import { AccountUsageView } from '../agents/account-usage-view';
import { AccountsPane } from '../agents/agents-tab';
import { item } from '../components/ui/item';
import { useAgentAccounts, useAgentRuns } from '../lib/queries';
import { useAddress } from '../lib/remember';
import { useScopes } from '../lib/remote-queries';
import { PrivacyPane } from '../privacy/privacy-pane';
import { ListPage } from '../workspace/list-page';
import { ListGroup, useFolded } from '../workspace/list-parts';
import { AboutPane } from './about-pane';
import { ArchivePane } from './archive-pane';
import { DiagnosticsPane } from './diagnostics-pane';
import { DiffsPane } from './diffs-pane';
import { GENERAL_SECTIONS, GeneralPane } from './general-pane';
import { KeybindingsPane } from './keybindings-pane';
import { RemoteAccessPane } from './remote-access-pane';
import { SessionsSettingsPane } from './sessions-settings-pane';
import { type SettingsTab, TABS } from './tabs';
import { TextGenerationPane } from './text-generation-pane';
import { WorktreesPane } from './worktrees-pane';

/** Tabs whose changes need the `settings` Scope on a Paired device. General stays open: its display, alerts and chime are this browser's own. */
const SETTINGS_SCOPED: SettingsTab[] = ['accounts', 'privacy', 'text', 'keybindings', 'worktrees'];

/** The address parts a tab can carry; moving to another tab drops all of them. */
const PARTS = ['run', 'view', 'class', 'account', 'type', 'source', 'range', ...FILTER_KEYS] as const;

/**
 * The tab the address names. The Failures table, opened from a count anywhere, is its own tab; an address with no tab
 * that names a section of General after `#`, as the alerts pill's `/settings#notifications`, opens General.
 */
export function tabOf(tab: string | null, view: string | null, hash = ''): SettingsTab {
  if (view === 'failures') return 'failures';
  if (tab === null && GENERAL_SECTIONS.includes(hash)) return 'general';
  return TABS.find((one) => one.id === tab)?.id ?? 'accounts';
}

/**
 * Settings: the agent accounts, what they spent and what the console keeps, then the agents' runs, insights and
 * failures, then General: the display, notifications and this machine. The tabs sit in the same list column as the Sessions and Pull requests pages, and fold to a strip like them.
 */
export function SettingsPage() {
  const [address, setAddress] = useAddress('tab', ...PARTS);
  const { hash } = useLocation();
  const tab = tabOf(address.tab, address.view, hash);
  const [isFolded, toggleFold] = useFolded('settings');
  // A Paired device without `settings` reads these tabs but changes nothing on them.
  const readOnly = !useScopes().holds(Scope.Settings) && SETTINGS_SCOPED.includes(tab);
  const buttons = useRef<Partial<Record<SettingsTab, HTMLButtonElement | null>>>({});
  const accounts = useAgentAccounts(true).data?.data.length;
  const waiting = (useAgentRuns().data ?? []).filter((run) => run.health === RunHealth.NeedsYou).length;
  const pick = (id: SettingsTab) =>
    setAddress({ tab: id === 'accounts' ? null : id, ...Object.fromEntries(PARTS.map((key) => [key, null])) });
  // Arrow keys move between the tabs, Home and End go to the first and last, and focus follows.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const at = TABS.findIndex((one) => one.id === tab);
    const to =
      event.key === 'ArrowDown'
        ? (at + 1) % TABS.length
        : event.key === 'ArrowUp'
          ? (at - 1 + TABS.length) % TABS.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? TABS.length - 1
              : -1;
    const next = TABS[to];
    if (!next) return;
    event.preventDefault();
    pick(next.id);
    buttons.current[next.id]?.focus();
  };
  const count = (id: SettingsTab) =>
    id === 'accounts' && accounts !== undefined ? (
      <span className="flex-none font-mono text-[11px] text-neutral-600">{accounts}</span>
    ) : id === 'runs' && waiting > 0 ? (
      <span
        title={`${waiting} agent runs wait on you`}
        className="flex-none rounded-full bg-accent px-1.5 font-mono text-[10.5px] leading-4 font-semibold text-on-fill"
      >
        {waiting}
      </span>
    ) : null;
  const groups = [...new Set(TABS.map((one) => one.group))];
  const current = TABS.find((one) => one.id === tab);

  return (
    <ListPage
      page="settings"
      title="Settings"
      tip="Agent accounts, what they spent, what this machine keeps, and the agents' runs, insights and failures"
      icon={SETTINGS_ICON}
      badge={waiting}
      rail={groups.map((group) =>
        TABS.filter((one) => one.group === group).map((one) => ({
          key: one.id,
          label: one.label,
          icon: one.icon,
          on: one.id === tab,
          count: one.id === 'runs' && waiting > 0 ? String(waiting) : undefined,
          urgent: true,
          onPick: () => pick(one.id),
        })),
      )}
      list={
        <nav aria-label="Settings" onKeyDown={onKeyDown} className="pt-1 pb-3">
          {groups.map((group) => (
            <ListGroup
              key={group}
              label={group}
              count={TABS.filter((one) => one.group === group).length}
              dot="bg-neutral-400"
              folded={isFolded(group)}
              onToggle={() => toggleFold(group)}
            >
              {TABS.filter((one) => one.group === group).map((one) => {
                const on = one.id === tab;
                return (
                  <li key={one.id}>
                    <button
                      ref={(node) => {
                        buttons.current[one.id] = node;
                      }}
                      type="button"
                      aria-current={on ? 'page' : undefined}
                      title={one.sub}
                      onClick={() => pick(one.id)}
                      className={`flex w-full items-center gap-2.5 px-2.5 py-2 text-[13px] ${item(on)}`}
                    >
                      <span className={`flex-none ${on ? 'text-accent-700' : 'text-neutral-700'}`}>{one.icon}</span>
                      <span className={`min-w-0 flex-1 truncate ${on ? 'font-semibold' : ''}`}>{one.label}</span>
                      {count(one.id)}
                    </button>
                  </li>
                );
              })}
            </ListGroup>
          ))}
        </nav>
      }
    >
      <div className="mx-auto w-full max-w-[1400px] px-8 py-6 max-[900px]:px-4 max-[900px]:py-4">
        <section aria-label={current?.label} className="min-w-0 motion-safe:animate-rise-in" key={tab}>
          {(tab === 'runs' || tab === 'insights' || tab === 'failures') && (
            <div className="mb-4 flex flex-wrap items-center justify-end gap-2 [&>button]:py-1 [&>button]:text-[13px]">
              <AgentRunsActions />
            </div>
          )}
          {readOnly && (
            <p className="m-0 mb-4 text-xs text-neutral-700">
              This device can read this tab but not change it. Pair it with the settings scope to change it.
            </p>
          )}
          <div ref={(node) => node?.toggleAttribute('inert', readOnly)} className="contents">
            {tab === 'accounts' && <AccountsPane />}
            {tab === 'usage' && (
              <AccountUsageView
                account={address.account}
                agent={address.agent}
                range={address.range}
                onChange={(next) => setAddress(next, { replace: true })}
                onOpenAccounts={() => pick('accounts')}
              />
            )}
            {tab === 'privacy' && <PrivacyPane />}
            {tab === 'general' && <GeneralPane />}
            {tab === 'text' && <TextGenerationPane />}
            {tab === 'sessions' && <SessionsSettingsPane />}
            {tab === 'diffs' && <DiffsPane />}
            {tab === 'archive' && <ArchivePane />}
            {tab === 'worktrees' && <WorktreesPane />}
            {tab === 'keybindings' && <KeybindingsPane />}
          </div>
          {tab === 'remote' && <RemoteAccessPane />}
          {tab === 'diagnostics' && <DiagnosticsPane />}
          {tab === 'about' && <AboutPane />}
          {tab === 'runs' && <RunsView />}
          {tab === 'insights' && <InsightsView />}
          {tab === 'failures' && (
            <>
              <div className="mb-3 flex flex-wrap items-baseline gap-3">
                <h2 className="m-0 text-[15px]">Failures</h2>
                <span className="text-xs text-neutral-700">
                  every failed run and failed subagent, each linked to its Session
                </span>
              </div>
              <FailuresView />
            </>
          )}
        </section>
      </div>
    </ListPage>
  );
}

const SETTINGS_ICON = (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
  </svg>
);
