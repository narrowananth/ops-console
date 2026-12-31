import { CONNECTOR_SERVERS, HealthArea, HealthStatus, isFailing } from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useEnvironmentStage } from '../appearance/environment';
import { useAppearance } from '../appearance/settings';
import { useCommand, useShortcutLabel } from '../keybindings/commands';
import {
  useAlertSummary,
  useConnectors,
  useHealthWatch,
  useMcpServers,
  useNeedsYouCount,
  useRepos,
} from '../lib/queries';
import { writeStored } from '../lib/remember';
import { accountsToSignIn } from '../mcp/sign-in-section';
import { openPalette } from '../palette/palette-store';
import { useHiddenPagesValue } from '../settings/general-preferences';
import { useSessionNavigation } from '../workspace/session-navigation';
import { lastAddress } from './last-address';
import { ResourceNotice } from './resource-notice';
import { RunningTasks } from './running-tasks';
import { SidebarUsage } from './sidebar-usage';
import { consoleRect, useNarrow, useUi } from './ui-store';
import { UpdateEverythingButton } from './update-everything-button';
import { UpdateCard, VersionLine } from './updates';
import { useTrafficLights } from './window-frame';

/**
 * The sidebar's logo and name, marked when the console is a dev build or a nightly: a striped band behind them, or a
 * pill beside the name, as Settings › Appearance › Environment marker picks. The macOS traffic lights get a strip of
 * their own above, so the logo and the name keep to the columns of the rows below in every window.
 */
function Brand({ collapsed }: { collapsed: boolean }) {
  const stage = useEnvironmentStage();
  const marker = useAppearance((state) => state.settings.environmentMarker);
  const band = stage !== null && marker === 'band';
  const lights = useTrafficLights();
  return (
    <div
      data-environment-marker={stage !== null && marker !== 'none' ? marker : undefined}
      title={stage !== null ? `${stage === 'Dev' ? 'Dev build' : 'Nightly'} of Ops Console` : undefined}
      className={`window-drag relative flex-none ${lights ? 'pt-(--window-row)' : ''} ${
        band
          ? 'bg-[repeating-linear-gradient(135deg,var(--color-accent-100)_0_10px,transparent_10px_20px)] border-b border-accent-200'
          : ''
      }`}
    >
      <div className={`flex h-11 items-center gap-2 ${collapsed ? 'justify-center' : 'px-5.25'}`}>
        <Logo size={collapsed ? 36 : 24} />
        {!collapsed && (
          <div
            data-slot="sidebar-name"
            className="font-brand text-[17px] font-extrabold tracking-[-0.02em] whitespace-nowrap"
          >
            Ops Console
          </div>
        )}
        {stage !== null && marker === 'pill' && (
          <span
            className={`flex-none rounded-full bg-accent-100 px-1.5 text-[11px] font-semibold text-accent-700 ${
              collapsed ? 'absolute right-1 bottom-1' : ''
            }`}
          >
            {stage}
          </span>
        )}
      </div>
      {band && <span className="sr-only">{stage}</span>}
    </div>
  );
}

function Logo({ size }: { size: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      role="img"
      aria-label="Ops Console logo"
      className="block flex-none rounded-[22%]"
    >
      <rect width="32" height="32" className="fill-accent" />
      <path d="M8 9.5l7 6.5-7 6.5" fill="none" className="stroke-on-fill" strokeWidth="3.2" strokeLinecap="square" />
      <rect x="17" y="20" width="8" height="3.2" className="fill-on-fill" />
      <rect x="25" y="4" width="3" height="3" className="fill-on-fill" />
    </svg>
  );
}

const icon = (path: ReactNode) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    {path}
  </svg>
);

const ICONS = {
  monitor: icon(
    <>
      <path d="M12 3a9 9 0 1 0 9 9" />
      <path d="M12 7a5 5 0 1 0 5 5" />
      <path d="M12 12l7-7" />
    </>,
  ),
  sessions: icon(<path d="M4 5h16v11h-9l-4 3.5V16H4z" strokeLinejoin="round" />),
  pullRequests: icon(
    <>
      <circle cx="6" cy="5" r="2" />
      <circle cx="6" cy="19" r="2" />
      <circle cx="18" cy="19" r="2" />
      <path d="M6 7v10M18 17V10a3 3 0 0 0-3-3h-3M14 4l-2 3 2 3" />
    </>,
  ),
  integrations: icon(<path d="M9 7V3M15 7V3M7 7h10v5a5 5 0 0 1-10 0zM12 17v4" />),
  servers: icon(
    <>
      <rect x="3" y="4" width="18" height="7" rx="1.5" />
      <rect x="3" y="13" width="18" height="7" rx="1.5" />
      <path d="M7 7.5h.01M7 16.5h.01" strokeLinecap="round" />
    </>,
  ),
  repos: icon(<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />),
  settings: icon(
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
    </>,
  ),
  skills: icon(<path d="M12 3l2.4 5.6L20 10l-4.2 3.8L17 20l-5-3-5 3 1.2-6.2L4 10l5.6-1.4z" />),
  newSession: icon(<path d="M12 5v14M5 12h14" strokeLinecap="round" />),
  search: icon(
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M16.2 16.2 21 21" strokeLinecap="round" />
    </>,
  ),
  light: icon(
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>,
  ),
  dark: icon(<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />),
  collapse: icon(<path d="m15 6-6 6 6 6" strokeLinecap="round" strokeLinejoin="round" />),
  expand: icon(<path d="m9 6 6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />),
};

/**
 * Every row of the sidebar is 36 px high with an 18 px icon, and its icons and names share two columns. As icons, each
 * row is a 36 px square in the middle.
 */
const ROW = 'h-9 gap-2.75 px-3';
const TILE = 'mx-auto size-9 justify-center';

/** Where every view lives, in sidebar order. */
const PAGES = [
  { group: 'Work', path: '/sessions', label: 'Sessions', icon: ICONS.sessions },
  { group: 'Work', path: '/pull-requests', label: 'Pull requests', icon: ICONS.pullRequests },
  { group: 'Work', path: '/monitor', label: 'Monitor', icon: ICONS.monitor },
  { group: 'Set up', path: '/repos', label: 'Repos', icon: ICONS.repos },
  { group: 'Set up', path: '/integrations', label: 'Integrations', icon: ICONS.integrations },
  { group: 'Set up', path: '/servers', label: 'Servers', icon: ICONS.servers },
  { group: 'Set up', path: '/skills', label: 'Skills', icon: ICONS.skills },
] as const;

/** Settings, at the foot of the sidebar under the Activity and account cards; its quick menu lists every tab. */
const SETTINGS = { path: '/settings', label: 'Settings', icon: ICONS.settings } as const;

/** A count short enough for the corner of an icon: 7914 reads 7.9k. */
const short = (text: string) => {
  const n = Number(text);
  return Number.isFinite(n) && n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : text;
};

const NEEDS_ATTENTION: HealthStatus[] = [HealthStatus.Auth, HealthStatus.Fail];

/** The badge after a sidebar item: what is waiting there. */
function useBadges(): Record<string, Badge | undefined> {
  const connectors = useConnectors().data?.data ?? [];
  const servers = useMcpServers().data?.data ?? [];
  const repos = useRepos().data?.data;
  const watched = useHealthWatch().data?.items ?? [];
  const failingIn = (area: HealthArea) => watched.filter((item) => item.area === area && isFailing(item.status)).length;
  const brokenIntegrations = failingIn(HealthArea.Integrations);
  const brokenServers = failingIn(HealthArea.Servers);
  const open = useAlertSummary().data?.open ?? 0;
  const needYou = useNeedsYouCount();
  // A per-account sign-in another agent account still lacks counts too, on its Connector or its own row.
  const attention =
    connectors.filter(
      (connector) =>
        NEEDS_ATTENTION.includes(connector.status) ||
        accountsToSignIn(servers.find((server) => server.name === CONNECTOR_SERVERS[connector.id]?.name)).length > 0,
    ).length +
    servers.filter(
      (server) =>
        server.used_by === null && (NEEDS_ATTENTION.includes(server.status) || accountsToSignIn(server).length > 0),
    ).length;
  return {
    '/monitor':
      open > 0 ? { text: String(open), tip: `${open} Alerts not yet resolved or dismissed`, tone: 'alert' } : undefined,
    '/sessions':
      needYou > 0 ? { text: String(needYou), tip: `${needYou} Sessions wait on you`, tone: 'alert' } : undefined,
    '/integrations':
      brokenIntegrations > 0
        ? {
            text: String(brokenIntegrations),
            tip: `${brokenIntegrations} Integrations failing their automatic check`,
            tone: 'alert',
          }
        : attention > 0
          ? { text: String(attention), tip: `${attention} need you: sign in again or reconnect`, tone: 'attention' }
          : undefined,
    '/servers':
      brokenServers > 0
        ? { text: String(brokenServers), tip: `${brokenServers} Servers failing their automatic check`, tone: 'alert' }
        : undefined,
    '/repos': repos?.length
      ? { text: String(repos.length), tip: `${repos.length} imported Repos`, tone: 'count' }
      : undefined,
  };
}

const BADGE = {
  alert: 'rounded-full bg-accent px-1.75 text-on-fill',
  attention: 'rounded-full bg-accent-100 px-1.75 text-accent-700',
  count: 'text-neutral-700',
};

type Badge = { text: string; tip: string; tone: 'alert' | 'attention' | 'count' };

/** A sidebar entry: its icon, and its name and badge, or a corner count on the icon when the bar is collapsed. */
function NavItem({
  to,
  label,
  icon: glyph,
  badge,
  collapsed,
  onTip,
}: {
  to: string;
  label: string;
  icon: ReactNode;
  badge: Badge | undefined;
  collapsed: boolean;
  onTip: (tip: Tip | null) => void;
}) {
  const show = (event: { currentTarget: HTMLElement }) => {
    if (!collapsed) return;
    const at = consoleRect(event.currentTarget.getBoundingClientRect());
    onTip({ label, count: badge?.text ?? null, top: at.top + at.height / 2, left: at.right + 10 });
  };
  return (
    <NavLink
      to={to}
      data-slot="sidebar-row"
      aria-label={badge ? `${label}, ${badge.tip}` : label}
      onMouseEnter={show}
      onFocus={show}
      onMouseLeave={() => onTip(null)}
      onBlur={() => onTip(null)}
      className={({ isActive }) =>
        `group relative my-1.5 flex items-center rounded-md text-sm text-text no-underline transition-[background-color,box-shadow] duration-150 hover:text-text ${
          collapsed ? TILE : ROW
        } ${isActive ? 'bg-card font-extrabold shadow-sm' : 'hover:bg-text/6'}`
      }
    >
      {({ isActive }) => (
        <>
          <span className={isActive ? 'text-accent' : 'opacity-70'}>{glyph}</span>
          {!collapsed && <span className="min-w-0 flex-1 truncate">{label}</span>}
          {!collapsed && badge && (
            <span
              title={badge.tip}
              className={`min-w-5 text-center font-mono text-[11px] font-semibold ${BADGE[badge.tone]}`}
            >
              {badge.text}
            </span>
          )}
          {collapsed && badge && badge.tone !== 'count' && (
            <span
              aria-hidden
              className={`absolute top-0.5 left-[calc(50%+1px)] h-4 min-w-4 rounded-full px-0.75 text-center font-mono text-[9.5px] leading-4 font-bold shadow-[0_0_0_2px_var(--color-surface)] ${
                badge.tone === 'alert' ? 'bg-accent text-on-fill' : 'bg-accent-100 text-accent-700'
              }`}
            >
              {short(badge.text)}
            </span>
          )}
        </>
      )}
    </NavLink>
  );
}

type Tip = { label: string; count: string | null; top: number; left: number };

/** The name of a collapsed entry, beside it, on hover or focus. */
function SideTip({ tip }: { tip: Tip | null }) {
  if (!tip) return null;
  return (
    <div
      role="tooltip"
      style={{ top: tip.top, left: tip.left }}
      className="pointer-events-none fixed z-50 flex -translate-y-1/2 items-center gap-2 rounded-lg bg-neutral-900 px-2.5 py-1.5 text-[12.5px] font-semibold whitespace-nowrap text-neutral-100 shadow-lg"
    >
      {tip.label}
      {tip.count && <small className="font-mono text-[11px] opacity-70">{tip.count}</small>}
    </div>
  );
}

/** Opens the Sessions page with its list unfolded, where New Session and Search land. */
function useOpenSessions() {
  const navigate = useNavigate();
  return () => {
    // The list may be folded to its strip: unfold it, so the form or the search field is there.
    writeStored('sessions.pane-collapsed', false, true);
    if (window.location.pathname !== '/sessions') navigate(lastAddress('/sessions'));
  };
}

const TOP_BUTTON = 'flex cursor-pointer items-center rounded-md text-sm transition-colors';

const FOOT_BUTTON =
  'inline-flex cursor-pointer items-center border border-line bg-card text-xs text-text transition-colors hover:bg-neutral-200';

/**
 * New Session and Search at the top of the sidebar; collapsed, each is an icon. Search opens the Sessions list and
 * puts the cursor in its search field.
 */
function TopActions({ collapsed }: { collapsed: boolean }) {
  const openSessions = useOpenSessions();
  const requestNew = useSessionNavigation((state) => state.requestNew);
  const newKey = useShortcutLabel('session.new');
  const searchKey = useShortcutLabel('commandPalette.toggle');
  const search = () => openPalette();
  return (
    <div className="flex flex-none flex-col gap-1.5 px-3 pt-1 pb-1">
      <button
        type="button"
        onClick={() => {
          openSessions();
          requestNew();
        }}
        aria-label="New Session"
        title={`New Session: pick a Repo and a branch, or none${newKey ? `  ${newKey}` : ''}`}
        className={`${TOP_BUTTON} ${collapsed ? TILE : ROW} border-0 bg-accent font-semibold text-on-fill shadow-sm hover:bg-accent-600`}
      >
        {ICONS.newSession}
        {!collapsed && <span className="flex-1 text-left">New Session</span>}
      </button>
      <button
        type="button"
        onClick={search}
        aria-label="Search"
        title={`Search Sessions, Repos, files, settings and commands${searchKey ? `  ${searchKey}` : ''}`}
        className={`${TOP_BUTTON} ${collapsed ? TILE : ROW} border-0 bg-card inset-ring inset-ring-line text-neutral-700 hover:inset-ring-divider hover:text-text`}
      >
        {ICONS.search}
        {!collapsed && <span className="flex-1 text-left">Search</span>}
        {!collapsed && searchKey && (
          <kbd className="rounded border border-line bg-surface px-1.5 font-mono text-[10.5px] leading-4.5 text-neutral-600">
            {searchKey}
          </kbd>
        )}
      </button>
    </div>
  );
}

/**
 * The left sidebar: New Session and Search, then Work (Sessions, Pull requests, Monitor) and Set up (Repos,
 * Integrations, Servers, Skills); at its foot the Activity and account cards, Settings, and the theme and collapse
 * buttons.
 */
export function Sidebar() {
  const { theme, toggleTheme, collapsed: chosen, toggleCollapsed } = useUi();
  // A narrow window has no room for names: icons only, whatever the operator chose.
  const narrow = useNarrow();
  const collapsed = chosen || narrow;
  const badges = useBadges();
  const [tip, setTip] = useState<Tip | null>(null);
  // Pages this browser hid in Settings › General; their addresses and the palette still reach them.
  const hidden = useHiddenPagesValue();
  const shown = PAGES.filter((page) => !(hidden as string[]).includes(page.path));
  const groups = [...new Set(shown.map((page) => page.group))];
  // Each link goes back to its page's last address; moving re-reads them.
  useLocation();
  const sidebarKey = useShortcutLabel('sidebar.toggle');
  // A narrow window shows icons only, whatever the shortcut says.
  useCommand(
    'sidebar.toggle',
    narrow
      ? null
      : (event) => {
          // Ctrl+B in a terminal is tmux's prefix: the terminal keeps it. Cmd+B still works on macOS.
          if (event.ctrlKey && document.activeElement?.closest('.xterm')) return false;
          toggleCollapsed();
          setTip(null);
        },
  );
  return (
    <aside
      data-focus-area="sidebar"
      data-slot="sidebar"
      className={`flex min-h-0 flex-none font-brand flex-col border-r border-line bg-surface transition-[width] duration-(--panel-animation-ms) ${
        collapsed ? 'w-(--sidebar-icons)' : 'w-62'
      }`}
    >
      <Brand collapsed={collapsed} />
      <TopActions collapsed={collapsed} />
      <nav aria-label="Ops Console" className="min-h-0 flex-1 overflow-auto px-3 pb-3" onScroll={() => setTip(null)}>
        {groups.map((group) => (
          <div key={group}>
            {collapsed ? (
              <div aria-hidden className="mx-auto mt-4 mb-2 h-0.5 w-5.5 rounded bg-neutral-300" />
            ) : (
              <div className="px-3 pt-4.5 pb-1.5 text-[11px] font-semibold tracking-[0.08em] text-neutral-700 uppercase">
                {group}
              </div>
            )}
            {shown
              .filter((page) => page.group === group)
              .map((page) => (
                <NavItem
                  key={page.path}
                  to={lastAddress(page.path)}
                  label={page.label}
                  icon={page.icon}
                  badge={badges[page.path]}
                  collapsed={collapsed}
                  onTip={setTip}
                />
              ))}
          </div>
        ))}
      </nav>
      <div className="flex flex-none flex-col gap-3 px-3 py-3.5">
        <ResourceNotice collapsed={collapsed} />
        {!collapsed && <UpdateEverythingButton />}
        {!collapsed && <UpdateCard />}
        <RunningTasks collapsed={collapsed} />
        <SidebarUsage collapsed={collapsed} />
        <div className="border-t border-line pt-1.5">
          <NavItem
            to={lastAddress(SETTINGS.path)}
            label={SETTINGS.label}
            icon={SETTINGS.icon}
            badge={undefined}
            collapsed={collapsed}
            onTip={setTip}
          />
        </div>
        <div className={`flex ${collapsed ? 'flex-col gap-1.5' : 'gap-2'}`}>
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            className={`${FOOT_BUTTON} ${collapsed ? TILE : 'h-9 flex-1 justify-center gap-1.5'}`}
          >
            {theme === 'dark' ? ICONS.light : ICONS.dark}
            {!collapsed && (theme === 'dark' ? 'Light' : 'Dark')}
          </button>
          {!narrow && (
            <button
              type="button"
              onClick={() => {
                toggleCollapsed();
                setTip(null);
              }}
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              title={`${collapsed ? 'Expand sidebar' : 'Collapse sidebar'}${sidebarKey ? `  ${sidebarKey}` : ''}`}
              className={`${FOOT_BUTTON} ${collapsed ? TILE : 'h-9 flex-1 justify-center gap-1.5'}`}
            >
              {collapsed ? ICONS.expand : ICONS.collapse}
              {!collapsed && 'Collapse'}
            </button>
          )}
        </div>
        <VersionLine collapsed={collapsed} />
      </div>
      <SideTip tip={tip} />
    </aside>
  );
}
