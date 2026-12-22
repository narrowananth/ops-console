import { Scope } from '@ops-console/shared';
import { type KeyboardEvent, useEffect, useRef } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { AccountsPane } from '../agents/agents-tab';
import { item } from '../components/ui/item';
import { EnvironmentsPane } from '../environments/environments-pane';
import { useAddress } from '../lib/remember';
import { useScopes } from '../lib/remote-queries';
import { NotificationsSection, ScreenReaderSection } from '../notifications/notifications-section';
import { ListPage } from '../workspace/list-page';
import { ListGroup, useFolded } from '../workspace/list-parts';
import { AboutPane } from './about-pane';
import { AgentClisSection } from './agent-clis';
import { AppearancePane } from './appearance-pane';
import { ArchivePane } from './archive-pane';
import { BrowserPane } from './browser-pane';
import { ChatPane } from './chat-pane';
import { DevicesPane } from './devices-pane';
import { DiagnosticsPane } from './diagnostics-pane';
import { DiffsPane } from './diffs-pane';
import { GeneralPane } from './general-pane';
import { GitHostsPane } from './git-hosts-pane';
import { IssueTrackersPane } from './issue-trackers-pane';
import { KeybindingsPane } from './keybindings-pane';
import { LicensesPane } from './licenses-pane';
import { ManagedBanner } from './managed-setting';
import { McpClientsPane } from './mcp-clients-pane';
import { REPO_SCOPED_TABS, type SettingEntry, settingEntry } from './registry';
import { RemoteAccessPane } from './remote-access-pane';
import { RepoAutoSettleSection, RepoBackgroundSection, RepoSessionDefaultsSection } from './repo-scope-sections';
import { RestoreDefaults } from './restore-defaults';
import { SecretsPane } from './secrets-pane';
import { SessionsSettingsPane } from './sessions-settings-pane';
import { revealSetting, settingAnchor } from './setting-row';
import { RepoScopeNote, RepoScopePicker, useSettingsRepo } from './settings-scope';
import { SettingsSearch } from './settings-search';
import { StoragePane } from './storage-pane';
import { FIRST_TAB, movedSettingsAddress, type SettingsTab, TAB_GROUPS, TABS, tabOf } from './tabs';
import { TextGenerationPane } from './text-generation-pane';
import { WorktreesPane } from './worktrees-pane';

/**
 * Tabs whose changes need the `settings` Scope on a Paired device. Appearance, Chat's composer choices, Notifications
 * and General stay open: they are this browser's own.
 */
const SETTINGS_SCOPED: SettingsTab[] = [
  'accounts',
  'storage',
  'text',
  'keybindings',
  'worktrees',
  'git-hosts',
  'trackers',
  'devices',
];

/** What a Paired device without the `settings` Scope can't do on a tab, said in the tab's own terms. */
const READ_ONLY_NOTE: Partial<Record<SettingsTab, string>> = {
  accounts:
    "This device can see the agent accounts and their usage, but can't add, sign in, sign out, switch, enable or set up an account, or update the agent CLIs.",
};

/** How long a section or row a link names may take to draw, its tab's data still loading, before the page stops looking. */
const REVEAL_WAIT_MS = 3000;

/**
 * The section or setting a link names after `#` scrolls into view once its tab is drawn; a setting inside a folded
 * part opens it first.
 */
function useScrollToSection(tab: SettingsTab) {
  const { hash } = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a tab change draws the section the hash names
  useEffect(() => {
    const id = decodeURIComponent(hash.slice(1));
    if (!id) return;
    const section = settingEntry(id.replace(/^setting-/, ''))?.section;
    const until = Date.now() + REVEAL_WAIT_MS;
    // The row first; its section once the row has had time to draw.
    const sectionFrom = Date.now() + REVEAL_WAIT_MS / 3;
    let frame = 0;
    const look = () => {
      if (!revealSetting(id, Date.now() > sectionFrom ? section : undefined) && Date.now() < until)
        frame = requestAnimationFrame(look);
    };
    frame = requestAnimationFrame(look);
    return () => cancelAnimationFrame(frame);
  }, [hash, tab]);
}

/** Settings as t3code groups it. An old address (Usage, Runs, Privacy, a section General held) goes to its new home. */
export function SettingsPage() {
  const { search, hash } = useLocation();
  const moved = movedSettingsAddress(search, hash);
  if (moved !== null) return <Navigate to={moved} replace />;
  return <SettingsTabs />;
}

/**
 * The tabs in the same list column as the Sessions and Pull requests pages, folding to a strip like them: a first group
 * with no heading (General, Appearance, Chat, Diffs & pull requests, Keybindings, Notifications), then Agents, Code,
 * Access and More.
 */
function SettingsTabs() {
  const [address, setAddress] = useAddress('tab');
  const tab = tabOf(address.tab);
  useScrollToSection(tab);
  const [isFolded, toggleFold] = useFolded('settings');
  // A Paired device without `settings` (`accounts` for Accounts) reads these tabs but changes nothing on them.
  const readOnly =
    !useScopes().holds(tab === 'accounts' ? Scope.Accounts : Scope.Settings) && SETTINGS_SCOPED.includes(tab);
  const buttons = useRef<Partial<Record<SettingsTab, HTMLButtonElement | null>>>({});
  const pick = (id: SettingsTab) => setAddress({ tab: id === FIRST_TAB ? null : id });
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
  const current = TABS.find((one) => one.id === tab);
  const navigate = useNavigate();
  const { hash } = useLocation();
  const scoped = REPO_SCOPED_TABS.includes(tab);
  const repo = useSettingsRepo();
  const shownRepo = scoped ? repo : null;
  // A setting a Repo cannot set opens on Every Repo, where its row is.
  const open = (entry: SettingEntry) => {
    const params = new URLSearchParams();
    if (entry.tab !== FIRST_TAB) params.set('tab', entry.tab);
    if (repo && entry.repo) params.set('repo', repo.id);
    const query = params.toString();
    navigate(`/settings${query ? `?${query}` : ''}#${settingAnchor(entry.id)}`);
  };
  const found = settingEntry(decodeURIComponent(hash.slice(1)).replace(/^setting-/, ''));
  const button = (one: (typeof TABS)[number]) => {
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
        </button>
      </li>
    );
  };

  return (
    <ListPage
      page="settings"
      title="Settings"
      tip="How the console looks and behaves, the agents' accounts and defaults, worktrees, remote access and storage"
      icon={SETTINGS_ICON}
      rail={TAB_GROUPS.map(({ tabs }) =>
        tabs.map((one) => ({
          key: one.id,
          label: one.label,
          icon: one.icon,
          on: one.id === tab,
          onPick: () => pick(one.id),
        })),
      )}
      list={
        <nav aria-label="Settings" onKeyDown={onKeyDown} className="pt-1 pb-3">
          {TAB_GROUPS.map(({ group, tabs }) =>
            group.heading ? (
              <ListGroup
                key={group.name}
                label={group.name}
                dot="bg-neutral-400"
                folded={isFolded(group.name)}
                onToggle={() => toggleFold(group.name)}
              >
                {tabs.map(button)}
              </ListGroup>
            ) : (
              <section key={group.name} aria-label={group.name} className="px-2 pt-1 pb-2">
                <ul className="m-0 list-none p-0">{tabs.map(button)}</ul>
              </section>
            ),
          )}
          <div className="px-4 pt-3">
            <RestoreDefaults tab={null} />
          </div>
        </nav>
      }
    >
      <div className="mx-auto w-full max-w-[1400px] px-8 py-6 max-[900px]:px-4 max-[900px]:py-4">
        <div className="mb-5 flex flex-wrap items-center gap-3">
          <nav aria-label="Breadcrumb" className="min-w-0 flex-1 truncate text-xs text-neutral-700">
            <ol className="m-0 flex list-none items-center gap-1.5 p-0">
              <li>Settings</li>
              {current?.group.heading && (
                <>
                  <li aria-hidden>›</li>
                  <li>{current.group.name}</li>
                </>
              )}
              <li aria-hidden>›</li>
              <li aria-current={found?.tab === tab ? undefined : 'page'} className="font-semibold text-text">
                {current?.label}
              </li>
              {shownRepo && (
                <>
                  <li aria-hidden>›</li>
                  <li>{shownRepo.name}</li>
                </>
              )}
              {found?.tab === tab && (
                <>
                  <li aria-hidden>›</li>
                  <li aria-current="page">{found.section}</li>
                </>
              )}
            </ol>
          </nav>
          <SettingsSearch onPick={open} />
          {scoped && <RepoScopePicker />}
          {shownRepo === null && <RestoreDefaults tab={tab} />}
        </div>
        <section aria-label={current?.label} className="min-w-0 motion-safe:animate-rise-in" key={tab}>
          <ManagedBanner />
          {shownRepo && <RepoScopeNote repo={shownRepo} />}
          {readOnly && (
            <p role="note" className="m-0 mb-4 text-xs text-neutral-700">
              {READ_ONLY_NOTE[tab] ?? 'This device can read this tab but not change it.'} Pair it with the settings
              scope to change it.
            </p>
          )}
          <div ref={(node) => node?.toggleAttribute('inert', readOnly)} className="contents">
            {tab === 'general' && (shownRepo ? <RepoBackgroundSection repo={shownRepo} /> : <GeneralPane />)}
            {tab === 'appearance' && <AppearancePane />}
            {tab === 'chat' && <ChatPane />}
            {tab === 'diffs' && <DiffsPane />}
            {tab === 'keybindings' && <KeybindingsPane />}
            {tab === 'notifications' && (
              <>
                <NotificationsSection />
                <ScreenReaderSection />
              </>
            )}
            {tab === 'accounts' && shownRepo && <RepoSessionDefaultsSection repo={shownRepo} />}
            {tab === 'accounts' && !shownRepo && (
              <>
                <AccountsPane />
                <div className="mt-8">
                  <AgentClisSection />
                </div>
              </>
            )}
            {tab === 'text' && <TextGenerationPane />}
            {tab === 'sessions' && (shownRepo ? <RepoAutoSettleSection repo={shownRepo} /> : <SessionsSettingsPane />)}
            {tab === 'worktrees' && <WorktreesPane />}
            {tab === 'git-hosts' && <GitHostsPane />}
            {tab === 'trackers' && <IssueTrackersPane />}
            {tab === 'browser' && <BrowserPane />}
            {tab === 'devices' && <DevicesPane />}
            {tab === 'secrets' && <SecretsPane />}
            {tab === 'storage' && <StoragePane />}
            {tab === 'archive' && <ArchivePane />}
          </div>
          {tab === 'remote' && <RemoteAccessPane />}
          {tab === 'mcp' && <McpClientsPane />}
          {tab === 'environments' && <EnvironmentsPane />}
          {tab === 'diagnostics' && <DiagnosticsPane />}
          {tab === 'about' && <AboutPane />}
          {tab === 'licenses' && <LicensesPane />}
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
