import {
  AGENT_CLI_AUTO_UPDATE,
  AGENT_RUNTIME_SETTING,
  BACKGROUND_ACTIVITY_SETTING,
  HANDOFF_TOKENS_SETTING,
  KEEP_AWAKE_SETTING,
  MERGE_METHOD_SETTING,
  PRIVACY_SETTING,
  type RepoSettingId,
  STORAGE_CLEANUP_SETTING,
  WORKTREE_CLEANUP_SETTING,
  WORKTREE_SUBMODULES_SETTING,
} from '@ops-console/shared';
import { ALERT_HEALTH_KEY } from '../agent-runs/alerts';
import { OPEN_PULL_REQUESTS_KEY } from '../app/web-links';
import { LANGUAGE_KEY, TIMESTAMP_FORMAT_KEY } from '../i18n/settings';
import { RENDER_MATH_KEY, WRAP_CODE_KEY } from '../lib/chat-display';
import { VOLUME_KEY } from '../lib/chime';
import {
  COMPOSER_RICH_TEXT_KEY,
  OPEN_AT_LAST_MESSAGE_KEY,
  RESIZE_IMAGES_KEY,
  RESPONSE_STREAMING_KEY,
  SEND_SHORTCUT_KEY,
  SKILLS_IN_SLASH_KEY,
  TOOL_CALLS_KEY,
} from '../lib/composer-settings';
import { FOLLOW_UP_KEY } from '../lib/follow-up';
import { IN_APP_KEY, MODE_KEY, SCREEN_READER_KEY, WINDOW_TITLE_KEY } from '../notifications/settings';
import { DIFF_SETTINGS } from '../workspace/diff-settings';
import { WORKING_SECTION_KEY } from '../workspace/inbox-settings';
import { SIDE_CHAT_OPEN_IN_KEY } from '../workspace/side-chats';
import { type SettingsTab, TABS } from './tabs';

/**
 * Where a setting's value lives, so Reset and Restore defaults can put it back: a value this browser keeps under a key
 * (`lib/remember`), a daemon setting or one field of it (`GET /settings`), the theme or display size, or nowhere a reset
 * reaches (an action, a list, a choice made through its own flow such as Remote access).
 */
export type SettingStore =
  | { kind: 'browser'; key: string }
  | { kind: 'daemon'; setting: string; field?: string }
  | { kind: 'theme' }
  | { kind: 'display-size' }
  | { kind: 'none' };

/** One setting as Settings search, Reset, Restore defaults and the Repo picker know it. */
export type SettingEntry = {
  /** The row's anchor: `#setting-<id>` on its tab. */
  id: string;
  tab: SettingsTab;
  /** The section title the row sits under. */
  section: string;
  label: string;
  /** Other words search finds it by. */
  keywords?: string;
  store: SettingStore;
  /** The Repo settings it holds (docs/specs/settings-scopes.md): a Repo can set its own value. */
  repo?: RepoSettingId[];
  /** Shown only where it applies, such as the desktop app; search leaves it out elsewhere. */
  available?: () => boolean;
};

const browser = (key: string): SettingStore => ({ kind: 'browser', key });
const daemon = (setting: string, field?: string): SettingStore =>
  field === undefined ? { kind: 'daemon', setting } : { kind: 'daemon', setting, field };
const NONE: SettingStore = { kind: 'none' };
const desktop = () => 'opsConsoleDesktop' in window;

/** Every setting Settings shows, in the order its tabs and sections show them. */
export const SETTINGS: SettingEntry[] = [
  // General
  { id: 'language', tab: 'general', section: 'Language and time', label: 'Language', store: browser(LANGUAGE_KEY) },
  {
    id: 'time-format',
    tab: 'general',
    section: 'Language and time',
    label: 'Time format',
    keywords: '12-hour 24-hour clock',
    store: browser(TIMESTAMP_FORMAT_KEY),
  },
  {
    id: 'quit-shortcut',
    tab: 'general',
    section: 'Confirmations',
    label: 'Quit shortcut',
    keywords: 'cmd+q hold double press',
    store: NONE,
    available: desktop,
  },
  {
    id: 'background-activity',
    tab: 'general',
    section: 'Background work',
    label: 'Background activity',
    keywords: 'battery power profile performance',
    store: daemon(BACKGROUND_ACTIVITY_SETTING),
  },
  ...(
    [
      ['pause-locked', 'Pause when this machine is locked'],
      ['pause-low-power', 'Pause in Low Power Mode'],
      ['pause-battery', 'Pause on battery'],
    ] as const
  ).map(
    ([id, label]): SettingEntry => ({
      id,
      tab: 'general',
      section: 'Background work',
      label,
      keywords: 'advanced background activity',
      store: NONE,
    }),
  ),
  {
    id: 'git-fetch-interval',
    tab: 'general',
    section: 'Background work',
    label: 'Git fetch interval',
    keywords: 'advanced',
    store: NONE,
  },
  {
    id: 'agent-check-interval',
    tab: 'general',
    section: 'Background work',
    label: 'Agent check interval',
    keywords: 'advanced',
    store: NONE,
  },
  {
    id: 'keep-awake',
    tab: 'general',
    section: 'Background work',
    label: 'Keep awake while agents work',
    keywords: 'sleep caffeinate',
    store: daemon(KEEP_AWAKE_SETTING),
  },
  {
    id: 'continue-after-restart',
    tab: 'general',
    section: 'Background work',
    label: 'Carry on runs after a restart',
    keywords: 'resume crash reboot update',
    store: daemon('continue_after_restart'),
    repo: ['continue_after_restart'],
  },
  {
    id: 'on-this-machine',
    tab: 'general',
    section: 'On this machine',
    label: 'Full Disk Access, Start at login, Administrator access, Keychain',
    keywords: 'permissions sudo login items',
    store: NONE,
  },
  // Appearance
  {
    id: 'theme',
    tab: 'appearance',
    section: 'Theme',
    label: 'Theme',
    keywords: 'dark light mode',
    store: { kind: 'theme' },
  },
  {
    id: 'display-size',
    tab: 'appearance',
    section: 'Display',
    label: 'Display size',
    keywords: 'zoom scale',
    store: { kind: 'display-size' },
  },
  // Chat
  {
    id: 'send-shortcut',
    tab: 'chat',
    section: 'Composer',
    label: 'Send shortcut',
    keywords: 'enter new line multiline',
    store: browser(SEND_SHORTCUT_KEY),
  },
  {
    id: 'rich-text',
    tab: 'chat',
    section: 'Composer',
    label: 'Rich text composer',
    keywords: 'markdown lists code blocks bold italic',
    store: browser(COMPOSER_RICH_TEXT_KEY),
  },
  {
    id: 'resize-images',
    tab: 'chat',
    section: 'Composer',
    label: 'Resize image attachments',
    keywords: 'pictures screenshots 2000px',
    store: browser(RESIZE_IMAGES_KEY),
  },
  {
    id: 'skills-in-slash',
    tab: 'chat',
    section: 'Composer',
    label: 'Skills in the / menu',
    keywords: 'slash commands',
    store: browser(SKILLS_IN_SLASH_KEY),
  },
  {
    id: 'follow-up',
    tab: 'chat',
    section: 'Composer',
    label: 'Follow-up behaviour',
    keywords: 'steer queue',
    store: browser(FOLLOW_UP_KEY),
  },
  {
    id: 'side-chats',
    tab: 'chat',
    section: 'Composer',
    label: 'Open side chats in',
    store: browser(SIDE_CHAT_OPEN_IN_KEY),
  },
  {
    id: 'open-at-last-message',
    tab: 'chat',
    section: 'Conversation',
    label: 'Open Sessions at your last message',
    keywords: 'scroll jump',
    store: browser(OPEN_AT_LAST_MESSAGE_KEY),
  },
  {
    id: 'tool-calls',
    tab: 'chat',
    section: 'Conversation',
    label: 'Tool calls in chat',
    keywords: 'hide steps commands edits zen',
    store: browser(TOOL_CALLS_KEY),
  },
  {
    id: 'response-streaming',
    tab: 'chat',
    section: 'Conversation',
    label: 'Response streaming',
    keywords: 'paragraph turn live',
    store: browser(RESPONSE_STREAMING_KEY),
  },
  {
    id: 'render-math',
    tab: 'chat',
    section: 'Conversation',
    label: 'Render math',
    keywords: 'latex katex',
    store: browser(RENDER_MATH_KEY),
  },
  { id: 'wrap-code', tab: 'chat', section: 'Conversation', label: 'Wrap code', store: browser(WRAP_CODE_KEY) },
  {
    id: 'handoff-size',
    tab: 'chat',
    section: 'Handoff',
    label: 'Handoff size',
    keywords: 'tokens move agent',
    store: daemon(HANDOFF_TOKENS_SETTING),
  },
  // Diffs & pull requests
  { id: 'diff-layout', tab: 'diffs', section: 'Diffs', label: 'Diff layout', store: browser(DIFF_SETTINGS.layout.key) },
  {
    id: 'diff-wrap',
    tab: 'diffs',
    section: 'Diffs',
    label: 'Wrap long lines',
    store: browser(DIFF_SETTINGS.wrap.key),
  },
  {
    id: 'diff-whitespace',
    tab: 'diffs',
    section: 'Diffs',
    label: 'Hide whitespace changes',
    store: browser(DIFF_SETTINGS.ignoreWhitespace.key),
  },
  {
    id: 'diff-file-state',
    tab: 'diffs',
    section: 'Diffs',
    label: 'Default diff file state',
    keywords: 'expanded collapsed',
    store: browser(DIFF_SETTINGS.filesCollapsed.key),
  },
  {
    id: 'diff-colors',
    tab: 'diffs',
    section: 'Diffs',
    label: 'Diff colors',
    keywords: 'red green blue orange',
    store: browser(DIFF_SETTINGS.colors.key),
  },
  {
    id: 'diff-proactive',
    tab: 'diffs',
    section: 'Diffs',
    label: 'Open Changes proactively',
    store: browser(DIFF_SETTINGS.proactive.key),
  },
  {
    id: 'merge-method',
    tab: 'diffs',
    section: 'Pull requests',
    label: 'Default merge method',
    keywords: 'squash rebase merge commit',
    store: daemon(MERGE_METHOD_SETTING),
  },
  {
    id: 'open-pull-requests',
    tab: 'diffs',
    section: 'Pull requests',
    label: 'Open pull requests in Ops Console',
    keywords: 'links',
    store: browser(OPEN_PULL_REQUESTS_KEY),
    available: desktop,
  },
  // Keybindings
  {
    id: 'keybindings',
    tab: 'keybindings',
    section: 'Keybindings',
    label: 'Keyboard shortcuts',
    keywords: 'keys hotkeys',
    store: NONE,
  },
  // Notifications
  {
    id: 'notify-mode',
    tab: 'notifications',
    section: 'Notifications',
    label: 'Session notifications',
    keywords: 'alerts sound',
    store: browser(MODE_KEY),
  },
  {
    id: 'notify-in-app',
    tab: 'notifications',
    section: 'Notifications',
    label: 'In-app notifications',
    keywords: 'toast',
    store: browser(IN_APP_KEY),
  },
  {
    id: 'notify-volume',
    tab: 'notifications',
    section: 'Notifications',
    label: 'Volume',
    keywords: 'sound chime',
    store: browser(VOLUME_KEY),
  },
  {
    id: 'notify-health',
    tab: 'notifications',
    section: 'Notifications',
    label: 'Alert when a connection or integration breaks',
    store: browser(ALERT_HEALTH_KEY),
  },
  {
    id: 'screen-reader',
    tab: 'notifications',
    section: 'Screen reader',
    label: 'Screen reader announcements',
    keywords: 'accessibility',
    store: browser(SCREEN_READER_KEY),
  },
  {
    id: 'window-title',
    tab: 'notifications',
    section: 'Screen reader',
    label: 'Screen reader window title',
    keywords: 'accessibility',
    store: browser(WINDOW_TITLE_KEY),
  },
  // Accounts
  {
    id: 'agent-accounts',
    tab: 'accounts',
    section: 'Agent accounts',
    label: 'Agent accounts',
    keywords: 'sign in claude codex cursor',
    store: NONE,
  },
  {
    id: 'auto-switch',
    tab: 'accounts',
    section: 'Account switching',
    label: 'Auto-switch accounts',
    keywords: 'threshold',
    store: daemon('agent_accounts', 'auto_switch'),
  },
  {
    id: 'smart-usage',
    tab: 'accounts',
    section: 'Account switching',
    label: 'Smart usage',
    store: daemon('agent_accounts', 'smart_usage'),
  },
  { id: 'default-agent', tab: 'accounts', section: 'Defaults for new sessions', label: 'Default agent', store: NONE },
  {
    id: 'default-model',
    tab: 'accounts',
    section: 'Defaults for new sessions',
    label: 'Default model',
    store: daemon('session_defaults', 'model'),
    repo: ['session_defaults.model'],
  },
  {
    id: 'default-effort',
    tab: 'accounts',
    section: 'Defaults for new sessions',
    label: 'Default effort',
    keywords: 'thinking',
    store: daemon('session_defaults', 'effort'),
    repo: ['session_defaults.effort'],
  },
  {
    id: 'default-access',
    tab: 'accounts',
    section: 'Defaults for new sessions',
    label: 'Default access',
    keywords: 'permissions supervised full access',
    store: daemon('session_defaults', 'access_mode'),
    repo: ['session_defaults.access_mode'],
  },
  {
    id: 'model-preferences',
    tab: 'accounts',
    section: 'Models',
    label: 'Models: favourites, hidden and order',
    store: daemon('model_preferences'),
  },
  {
    id: 'agent-cli-updates',
    tab: 'accounts',
    section: 'Agent CLIs',
    label: 'Update agent CLIs automatically',
    store: daemon(AGENT_CLI_AUTO_UPDATE),
  },
  // Text generation
  {
    id: 'text-generator',
    tab: 'text',
    section: 'Text generation',
    label: 'Text generator',
    keywords: 'titles model api',
    store: daemon('text_generation', 'generator_id'),
    repo: ['text_generation.generator_id'],
  },
  {
    id: 'source-control-generator',
    tab: 'text',
    section: 'Text generation',
    label: 'Source control generator',
    keywords: 'commit branch pull request',
    store: daemon('text_generation', 'source_control_generator_id'),
    repo: ['text_generation.source_control_generator_id'],
  },
  {
    id: 'writing-style',
    tab: 'text',
    section: 'Text generation',
    label: 'Writing style',
    keywords: 'conventional commits',
    store: daemon('text_generation', 'style'),
    repo: ['text_generation.style', 'text_generation.custom_instructions'],
  },
  {
    id: 'title-instructions',
    tab: 'text',
    section: 'Text generation',
    label: 'Session title instructions',
    store: daemon('text_generation', 'title_instructions'),
    repo: ['text_generation.title_instructions'],
  },
  {
    id: 'prompt-suggestions',
    tab: 'text',
    section: 'Text generation',
    label: 'Prompt suggestions',
    keywords: 'next message predict',
    store: daemon(AGENT_RUNTIME_SETTING, 'prompt_suggestions'),
  },
  // Sessions
  {
    id: 'settle-after-days',
    tab: 'sessions',
    section: 'Auto-settle',
    label: 'Settle after inactivity',
    store: daemon('session_lifecycle', 'auto_settle_after_days'),
    repo: ['session_lifecycle.auto_settle_after_days'],
  },
  {
    id: 'settle-on-merge',
    tab: 'sessions',
    section: 'Auto-settle',
    label: 'Settle when the pull request merges',
    store: daemon('session_lifecycle', 'auto_settle_on_merge'),
    repo: ['session_lifecycle.auto_settle_on_merge'],
  },
  {
    id: 'settle-keep-pull-requests',
    tab: 'sessions',
    section: 'Auto-settle',
    label: 'Keep Sessions with a pull request',
    store: daemon('session_lifecycle', 'auto_settle_keep_pull_requests'),
    repo: ['session_lifecycle.auto_settle_keep_pull_requests'],
  },
  {
    id: 'working-section',
    tab: 'sessions',
    section: 'Inbox',
    label: 'Working section',
    store: browser(WORKING_SECTION_KEY),
  },
  { id: 'session-groups', tab: 'sessions', section: 'Inbox', label: 'Session groups', store: NONE },
  {
    id: 'auto-resume',
    tab: 'sessions',
    section: 'Usage limits',
    label: 'Auto-resume',
    keywords: 'limit reset',
    store: daemon(AGENT_RUNTIME_SETTING, 'auto_resume_limited'),
  },
  {
    id: 'idle-compaction',
    tab: 'sessions',
    section: 'Compaction',
    label: 'Compact idle Sessions',
    store: daemon(AGENT_RUNTIME_SETTING, 'idle_compaction'),
  },
  {
    id: 'background-compaction',
    tab: 'sessions',
    section: 'Compaction',
    label: 'Background compaction',
    store: daemon(AGENT_RUNTIME_SETTING, 'background_compaction'),
  },
  {
    id: 'auto-compact-window',
    tab: 'sessions',
    section: 'Compaction',
    label: 'Auto-compact after',
    keywords: 'tokens window',
    store: daemon(AGENT_RUNTIME_SETTING, 'auto_compact_window'),
  },
  {
    id: 'remembered-approvals',
    tab: 'sessions',
    section: 'Remembered approvals',
    label: 'Remembered approvals',
    keywords: 'always allow',
    store: NONE,
  },
  // Worktrees
  {
    id: 'worktree-cleanup',
    tab: 'worktrees',
    section: 'Cleanup',
    label: 'Automatic worktree cleanup',
    keywords: 'delete merged inactive settled unchanged',
    store: daemon(WORKTREE_CLEANUP_SETTING),
    repo: ['worktree_cleanup'],
  },
  {
    id: 'cleanup-settled',
    tab: 'worktrees',
    section: 'Cleanup',
    label: 'Delete settled worktrees',
    keywords: 'advanced',
    store: daemon(WORKTREE_CLEANUP_SETTING, 'settled_after_days'),
  },
  {
    id: 'cleanup-unchanged',
    tab: 'worktrees',
    section: 'Cleanup',
    label: 'Delete unchanged worktrees',
    keywords: 'advanced',
    store: daemon(WORKTREE_CLEANUP_SETTING, 'unchanged'),
  },
  {
    id: 'cleanup-keep-changes',
    tab: 'worktrees',
    section: 'Cleanup',
    label: 'Keep worktrees with local changes',
    keywords: 'advanced untracked',
    store: daemon(WORKTREE_CLEANUP_SETTING, 'keep_when'),
  },
  {
    id: 'worktree-submodules',
    tab: 'worktrees',
    section: 'Submodules',
    label: 'Submodules',
    keywords: 'recursive git',
    store: daemon(WORKTREE_SUBMODULES_SETTING),
    repo: ['worktree_submodules'],
  },
  { id: 'worktree-layout', tab: 'worktrees', section: 'Worktree layout', label: 'Worktree layout', store: NONE },
  // Remote access
  {
    id: 'remote-access',
    tab: 'remote',
    section: 'Remote access',
    label: 'Who can reach the console',
    keywords: 'network tailscale lan port',
    store: NONE,
  },
  {
    id: 'paired-devices',
    tab: 'remote',
    section: 'Paired devices',
    label: 'Paired devices',
    keywords: 'pairing phone scopes',
    store: NONE,
  },
  // Storage & privacy
  {
    id: 'privacy',
    tab: 'storage',
    section: 'What this machine keeps',
    label: 'Delete ended Sessions by itself',
    keywords: 'retention privacy',
    store: daemon(PRIVACY_SETTING),
  },
  {
    id: 'storage-cleanup',
    tab: 'storage',
    section: 'Cleanup rules',
    label: 'Delete old rotated logs',
    keywords: 'cleanup',
    store: daemon(STORAGE_CLEANUP_SETTING),
  },
  { id: 'database', tab: 'storage', section: 'Database', label: 'Database file', keywords: 'reclaim', store: NONE },
  // More
  {
    id: 'otlp-export',
    tab: 'diagnostics',
    section: 'OTLP export',
    label: 'OTLP export',
    keywords: 'opentelemetry traces',
    store: NONE,
  },
  { id: 'archive', tab: 'archive', section: 'Archive', label: 'Archived Sessions', store: NONE },
  {
    id: 'update-track',
    tab: 'about',
    section: 'Ops Console',
    label: 'Update track',
    keywords: 'stable nightly version',
    store: NONE,
  },
];

export const settingEntry = (id: string): SettingEntry | undefined => SETTINGS.find((one) => one.id === id);

/** A setting Reset and Restore defaults can put back. */
export const resettable = (entry: SettingEntry): boolean => entry.store.kind !== 'none';

/** The tabs holding a setting a Repo can set for itself: the Repo picker shows on these. */
export const REPO_SCOPED_TABS: SettingsTab[] = [
  ...new Set(SETTINGS.filter((one) => one.repo !== undefined).map((one) => one.tab)),
];

const tabLabel = (tab: SettingsTab) => TABS.find((one) => one.id === tab)?.label ?? tab;

/**
 * Settings search: every setting whose label, section, tab or keywords hold each word typed, best first: a label that
 * starts with the words, then one that holds them, then the rest. A setting that does not apply here is left out.
 */
export function searchSettings(query: string): SettingEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const rank = (entry: SettingEntry) => {
    const label = entry.label.toLowerCase();
    const phrase = words.join(' ');
    return label.startsWith(phrase) ? 0 : label.includes(phrase) ? 1 : 2;
  };
  return SETTINGS.filter((entry) => entry.available?.() ?? true)
    .filter((entry) => {
      const text = `${entry.label} ${entry.section} ${tabLabel(entry.tab)} ${entry.keywords ?? ''}`.toLowerCase();
      return words.every((word) => text.includes(word));
    })
    .map((entry, index) => ({ entry, index, rank: rank(entry) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((one) => one.entry);
}
