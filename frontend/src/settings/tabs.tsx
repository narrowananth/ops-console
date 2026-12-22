import type { ReactNode } from 'react';

export type SettingsTab =
  | 'general'
  | 'appearance'
  | 'chat'
  | 'diffs'
  | 'keybindings'
  | 'notifications'
  | 'accounts'
  | 'text'
  | 'sessions'
  | 'worktrees'
  | 'git-hosts'
  | 'trackers'
  | 'browser'
  | 'devices'
  | 'remote'
  | 'mcp'
  | 'secrets'
  | 'environments'
  | 'storage'
  | 'diagnostics'
  | 'archive'
  | 'about'
  | 'licenses';

const icon = (path: ReactNode) => (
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
    {path}
  </svg>
);

/**
 * A group of Settings tabs, as t3code groups them. A group with no heading is set apart by space alone; it still has
 * a name, for a screen reader.
 */
export type SettingsGroup = { name: string; heading: boolean };

const PREFERENCES: SettingsGroup = { name: 'Preferences', heading: false };
const AGENTS: SettingsGroup = { name: 'Agents', heading: true };
const CODE: SettingsGroup = { name: 'Code', heading: true };
const ACCESS: SettingsGroup = { name: 'Access', heading: true };
const MORE: SettingsGroup = { name: 'More', heading: true };

export const TABS: { id: SettingsTab; group: SettingsGroup; label: string; sub: string; icon: ReactNode }[] = [
  {
    id: 'general',
    group: PREFERENCES,
    label: 'General',
    sub: 'language, time format, confirmations, sidebar, background work, this machine',
    icon: icon(
      <>
        <rect x="3" y="4" width="18" height="12" rx="2" />
        <path d="M8 20h8M12 16v4" />
      </>,
    ),
  },
  {
    id: 'appearance',
    group: PREFERENCES,
    label: 'Appearance',
    sub: 'themes, fonts, contrast, Session rows, display size',
    icon: icon(
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 3v18M12 3a9 9 0 0 1 0 18" />
      </>,
    ),
  },
  {
    id: 'chat',
    group: PREFERENCES,
    label: 'Chat',
    sub: 'send shortcut, tool calls, streaming, follow-ups, handoff size',
    icon: icon(<path d="M4 5h16v11h-9l-4 3.5V16H4z" />),
  },
  {
    id: 'diffs',
    group: PREFERENCES,
    label: 'Diffs & pull requests',
    sub: 'layout, whitespace, file state, colors',
    icon: icon(
      <>
        <path d="M6 3v12M3 6h6" />
        <path d="M15 18h6" />
        <rect x="13" y="3" width="8" height="8" rx="1" />
      </>,
    ),
  },
  {
    id: 'keybindings',
    group: PREFERENCES,
    label: 'Keybindings',
    sub: 'shortcuts and when they apply',
    icon: icon(
      <>
        <rect x="2" y="6" width="20" height="12" rx="2" />
        <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" />
      </>,
    ),
  },
  {
    id: 'notifications',
    group: PREFERENCES,
    label: 'Notifications',
    sub: 'alerts, sound, screen reader',
    icon: icon(<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0" />),
  },
  {
    id: 'accounts',
    group: AGENTS,
    label: 'Accounts',
    sub: 'sign-ins, switching, defaults',
    icon: icon(
      <>
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21c0-4 4-6 8-6s8 2 8 6" />
      </>,
    ),
  },
  {
    id: 'text',
    group: AGENTS,
    label: 'Text generation',
    sub: 'titles, branches, commits, pull requests',
    icon: icon(<path d="M4 6h16M4 12h10M4 18h7M17 15l2 2 3-4" />),
  },
  {
    id: 'sessions',
    group: AGENTS,
    label: 'Sessions',
    sub: 'auto-settle, Working section',
    icon: icon(
      <>
        <path d="M4 6h16M4 12h16M4 18h10" />
        <path d="M18 16l2 2 3-4" />
      </>,
    ),
  },
  {
    id: 'worktrees',
    group: CODE,
    label: 'Worktrees',
    sub: 'layout, submodules, cleanup',
    icon: icon(
      <>
        <circle cx="6" cy="5" r="2" />
        <circle cx="6" cy="19" r="2" />
        <circle cx="18" cy="9" r="2" />
        <path d="M6 7v10M18 11c0 4-6 3-12 6" />
      </>,
    ),
  },
  {
    id: 'git-hosts',
    group: CODE,
    label: 'Git hosts',
    sub: 'accounts for pull requests: a token or CLI sign-in, per Repo',
    icon: icon(
      <>
        <circle cx="6" cy="6" r="2" />
        <circle cx="18" cy="18" r="2" />
        <path d="M6 8v4a4 4 0 0 0 4 4h6" />
        <path d="M14 4l2 2-2 2M16 6h-6" />
      </>,
    ),
  },
  {
    id: 'trackers',
    group: CODE,
    label: 'Issue trackers',
    sub: 'sign-ins for Jira, Linear, Shortcut, Azure Boards, Forgejo',
    icon: icon(
      <>
        <circle cx="12" cy="12" r="9" />
        <circle cx="12" cy="12" r="1.5" />
      </>,
    ),
  },
  {
    id: 'browser',
    group: CODE,
    label: 'Browser',
    sub: 'agent access, links, search, new tabs, cookie profiles',
    icon: icon(
      <>
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <path d="M3 9h18M7 6.5h.01M10 6.5h.01" />
      </>,
    ),
  },
  {
    id: 'devices',
    group: CODE,
    label: 'Devices',
    sub: 'simulators, emulators, Device sources, agent access',
    icon: icon(
      <>
        <rect x="7" y="2" width="10" height="20" rx="2" />
        <path d="M11 18h2" />
      </>,
    ),
  },
  {
    id: 'remote',
    group: ACCESS,
    label: 'Remote access',
    sub: 'other devices, pairing',
    icon: icon(
      <>
        <rect x="2" y="4" width="13" height="9" rx="1.5" />
        <rect x="16" y="9" width="6" height="11" rx="1.5" />
        <path d="M5 17h8M9 13v4" />
      </>,
    ),
  },
  {
    id: 'mcp',
    group: ACCESS,
    label: 'MCP clients',
    sub: 'outside agents, Client tokens, the MCP URL',
    icon: icon(
      <>
        <path d="M9 7 5 11l4 4M15 7l4 4-4 4" />
        <path d="M13 5l-2 14" />
      </>,
    ),
  },
  {
    id: 'secrets',
    group: ACCESS,
    label: 'Secrets',
    sub: '1Password references, checking one',
    icon: icon(
      <>
        <circle cx="8" cy="15" r="4" />
        <path d="M10.85 12.15 19 4M18 5l2 2M15 8l2 2" />
      </>,
    ),
  },
  {
    id: 'environments',
    group: ACCESS,
    label: 'Environments',
    sub: 'this machine, SSH hosts, WSL, other consoles',
    icon: icon(
      <>
        <rect x="2" y="3" width="9" height="7" rx="1.5" />
        <rect x="13" y="14" width="9" height="7" rx="1.5" />
        <path d="M6.5 10v4a3 3 0 0 0 3 3H13" />
      </>,
    ),
  },
  {
    id: 'storage',
    group: MORE,
    label: 'Storage & privacy',
    sub: 'what the console keeps, deleting it, cleanup rules, the database',
    icon: icon(
      <>
        <rect x="5" y="11" width="14" height="9" rx="2" />
        <path d="M8 11V8a4 4 0 0 1 8 0v3" />
      </>,
    ),
  },
  {
    id: 'diagnostics',
    group: MORE,
    label: 'Diagnostics',
    sub: 'daemon log, traces, CPU and memory, OTLP export',
    icon: icon(
      <>
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <path d="M7 12h2l2-4 2 8 2-4h2" />
      </>,
    ),
  },
  {
    id: 'archive',
    group: MORE,
    label: 'Archive',
    sub: 'archived Sessions, to unarchive or delete',
    icon: icon(
      <>
        <rect x="3" y="4" width="18" height="5" rx="1" />
        <path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4" />
      </>,
    ),
  },
  {
    id: 'about',
    group: MORE,
    label: 'About',
    sub: 'version, Update track, Update everything',
    icon: icon(
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 11v5M12 8h.01" />
      </>,
    ),
  },
  {
    id: 'licenses',
    group: MORE,
    label: 'Open-source licenses',
    sub: 'the packages the console ships and their notices',
    icon: icon(
      <>
        <path d="M4 4h12l4 4v12H4z" />
        <path d="M8 10h8M8 14h8M8 18h5" />
      </>,
    ),
  },
];

/** The tab `/settings` opens with none named. */
export const FIRST_TAB: SettingsTab = 'general';

/** The tab the address names; none, or one Settings no longer has, is General. */
export function tabOf(tab: string | null): SettingsTab {
  return TABS.find((one) => one.id === tab)?.id ?? FIRST_TAB;
}

/** The groups in order, each with its tabs; a group with no tab is left out. */
export const TAB_GROUPS = [...new Set(TABS.map((one) => one.group))]
  .map((group) => ({ group, tabs: TABS.filter((one) => one.group === group) }))
  .filter((entry) => entry.tabs.length > 0);

/** Where a tab of Settings lives, with an optional section after `#`. */
export const settingsTabPath = (tab: SettingsTab, section?: string) =>
  `/settings?${new URLSearchParams({ tab })}${section ? `#${section}` : ''}`;

/** Which tab now holds each section an old `/settings#…` or `?tab=general#…` link names. */
const SECTION_TABS: Record<string, SettingsTab> = {
  display: 'appearance',
  language: 'general',
  confirmations: 'general',
  'on-this-machine': 'general',
  background: 'general',
  chat: 'chat',
  handoff: 'chat',
  notifications: 'notifications',
  'screen-reader': 'notifications',
  maintenance: 'storage',
};

/**
 * Where an old Settings address goes now, or null when it is current. Usage left Settings for its own page, Runs,
 * Insights and Failures for the Activity page, Privacy for Storage & privacy; a section General
 * once held opens the tab that holds it now. Every other part of the address comes along.
 */
export function movedSettingsAddress(search: string, hash: string): string | null {
  const params = new URLSearchParams(search);
  const tab = params.get('tab');
  const section = hash.replace(/^#/, '');
  const rest = (drop: string[]) => {
    for (const key of drop) params.delete(key);
    const query = params.toString();
    return query ? `?${query}` : '';
  };
  if (tab === 'usage') return `/usage${rest(['tab'])}${hash}`;
  if (
    tab === 'runs' ||
    tab === 'insights' ||
    tab === 'failures' ||
    (tab === null && params.get('view') === 'failures')
  ) {
    if (tab === 'runs' || tab === null) params.delete('tab');
    return `/activity${rest([])}${hash}`;
  }
  if (tab === 'privacy') {
    params.set('tab', 'storage');
    return `/settings${rest([])}${hash}`;
  }
  const home = SECTION_TABS[section];
  if ((tab === null || tab === 'general') && home !== undefined && home !== 'general') {
    params.set('tab', home);
    return `/settings${rest([])}${hash}`;
  }
  return null;
}
