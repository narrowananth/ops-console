import type { ReactNode } from 'react';

export type SettingsTab =
  | 'accounts'
  | 'usage'
  | 'privacy'
  | 'runs'
  | 'insights'
  | 'failures'
  | 'text'
  | 'general'
  | 'sessions'
  | 'diffs'
  | 'archive'
  | 'worktrees'
  | 'keybindings'
  | 'remote'
  | 'diagnostics'
  | 'about';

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

export const TABS: { id: SettingsTab; group: string; label: string; sub: string; icon: ReactNode }[] = [
  {
    id: 'accounts',
    group: 'Agent accounts',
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
    id: 'usage',
    group: 'Agent accounts',
    label: 'Usage',
    sub: 'what each account spent',
    icon: icon(<path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />),
  },
  {
    id: 'privacy',
    group: 'Agent accounts',
    label: 'Privacy',
    sub: 'what the console keeps',
    icon: icon(
      <>
        <rect x="5" y="11" width="14" height="9" rx="2" />
        <path d="M8 11V8a4 4 0 0 1 8 0v3" />
      </>,
    ),
  },
  {
    id: 'runs',
    group: 'Agents',
    label: 'Runs',
    sub: 'going now and just ended',
    icon: icon(<path d="M3 12h4l3-8 4 16 3-8h4" />),
  },
  {
    id: 'insights',
    group: 'Agents',
    label: 'Insights',
    sub: 'what the agents did',
    icon: icon(<path d="M3 3v18h18M7 15l4-4 3 3 5-6" />),
  },
  {
    id: 'failures',
    group: 'Agents',
    label: 'Failures',
    sub: 'every failed run, with why',
    icon: icon(<path d="M12 3l10 18H2zM12 10v5M12 18h.01" />),
  },
  {
    id: 'text',
    group: 'Agents',
    label: 'Text generation',
    sub: 'titles, branches, commits, pull requests',
    icon: icon(<path d="M4 6h16M4 12h10M4 18h7M17 15l2 2 3-4" />),
  },
  {
    id: 'general',
    group: 'Console',
    label: 'General',
    sub: 'display, notifications, this machine',
    icon: icon(
      <>
        <rect x="3" y="4" width="18" height="12" rx="2" />
        <path d="M8 20h8M12 16v4" />
      </>,
    ),
  },
  {
    id: 'sessions',
    group: 'Console',
    label: 'Sessions',
    sub: 'auto-settle, snooze presets, Working section',
    icon: icon(
      <>
        <path d="M4 6h16M4 12h16M4 18h10" />
        <path d="M18 16l2 2 3-4" />
      </>,
    ),
  },
  {
    id: 'diffs',
    group: 'Console',
    label: 'Diffs',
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
    id: 'archive',
    group: 'Console',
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
    id: 'worktrees',
    group: 'Console',
    label: 'Worktrees',
    sub: 'cleanup of Session worktrees',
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
    id: 'keybindings',
    group: 'Console',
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
    id: 'remote',
    group: 'Console',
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
    id: 'diagnostics',
    group: 'Console',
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
    id: 'about',
    group: 'Console',
    label: 'About',
    sub: 'version, Update track, Update everything',
    icon: icon(
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 11v5M12 8h.01" />
      </>,
    ),
  },
];

/** Where a tab of Settings lives. */
export const settingsTabPath = (tab: SettingsTab) => `/settings?${new URLSearchParams({ tab })}`;
