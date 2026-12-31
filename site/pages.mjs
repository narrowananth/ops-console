/**
 * The docs pages, in the order the sidebar lists them. Each is `site/content/docs/<slug>.md`, with its sidebar group
 * and its line on the docs home and in `llms.txt`. To add a page: write the Markdown file, then add one entry here in
 * the group it belongs to. A group is made by the first page that names it.
 */
export const DOCS = [
  {
    slug: 'install',
    title: 'Install',
    group: 'Get started',
    blurb: 'Install, start, update and uninstall on macOS, Linux or Windows, and the desktop app.',
  },
  {
    slug: 'quick-start',
    title: 'Quick start',
    group: 'Get started',
    blurb: 'Your first ten minutes: an agent account, a Repo, a Session and a Connector.',
  },
  {
    slug: 'sessions',
    title: 'Sessions',
    group: 'Use the console',
    blurb: 'Work with the agent: Access modes, messages, approvals, plan mode, terminals and the browser.',
  },
  {
    slug: 'repos-and-pull-requests',
    title: 'Repos and pull requests',
    group: 'Use the console',
    blurb: 'Add Repos, worktrees, diffs, commits, and reviewing pull requests with the agent.',
  },
  {
    slug: 'monitor',
    title: 'Monitor and Fix',
    group: 'Use the console',
    blurb: 'Connect a log source, scan for failures, verify an Alert and confirm the Fix.',
  },
  {
    slug: 'connections-and-integrations',
    title: 'Connections and integrations',
    group: 'Use the console',
    blurb: 'Connectors, MCP Servers, databases, secrets in the Keychain and agent accounts.',
  },
  {
    slug: 'servers',
    title: 'Servers',
    group: 'Use the console',
    blurb: 'Add a machine over SSH, watch it, read its logs, open terminals and set what the agent may do.',
  },
  {
    slug: 'settings-and-privacy',
    title: 'Settings and privacy',
    group: 'Settings and help',
    blurb: 'Settings, themes, shortcuts, notifications, what stays on your machine and cleanup.',
  },
  {
    slug: 'troubleshooting',
    title: 'Troubleshooting',
    group: 'Settings and help',
    blurb: 'Common messages with their fix, and a short FAQ.',
  },
];

const REPO = 'https://github.com/narrowananth/ops-console';

/**
 * Old docs addresses and where they moved, written to `_redirects` so a link from before still lands. A browser keeps
 * the `#section` of the old link, so a target page keeps the anchors that outside links use, such as
 * `/docs/desktop/#custom-frontend`, which the desktop app opens.
 */
export const MOVED = [
  ['/docs/browser-and-terminals/', '/docs/sessions/'],
  ['/docs/update/', '/docs/install/'],
  ['/docs/platforms/', '/docs/install/'],
  ['/docs/desktop/', '/docs/install/'],
  ['/docs/cli/', '/docs/install/'],
  ['/docs/administrator-access/', '/docs/install/'],
  ['/docs/managed-policy/', '/docs/install/'],
  ['/docs/faq/', '/docs/troubleshooting/'],
  ['/docs/session-list/', '/docs/sessions/'],
  ['/docs/composer/', '/docs/sessions/'],
  ['/docs/approvals-and-questions/', '/docs/sessions/'],
  ['/docs/plan-mode/', '/docs/sessions/'],
  ['/docs/edit-and-rewind/', '/docs/sessions/'],
  ['/docs/subagents/', '/docs/sessions/'],
  ['/docs/handoffs/', '/docs/sessions/'],
  ['/docs/output-files/', '/docs/sessions/'],
  ['/docs/browser/', '/docs/sessions/'],
  ['/docs/terminal/', '/docs/sessions/'],
  ['/docs/skills-and-triggers/', '/docs/sessions/'],
  ['/docs/repos/', '/docs/repos-and-pull-requests/'],
  ['/docs/project-file/', '/docs/repos-and-pull-requests/'],
  ['/docs/worktrees/', '/docs/repos-and-pull-requests/'],
  ['/docs/diffs/', '/docs/repos-and-pull-requests/'],
  ['/docs/source-control/', '/docs/repos-and-pull-requests/'],
  ['/docs/pull-requests/', '/docs/repos-and-pull-requests/'],
  ['/docs/connections/', '/docs/connections-and-integrations/'],
  ['/docs/connectors/', '/docs/connections-and-integrations/'],
  ['/docs/google/', '/docs/connections-and-integrations/'],
  ['/docs/mcp-servers/', '/docs/connections-and-integrations/'],
  ['/docs/health-checks/', '/docs/connections-and-integrations/'],
  ['/docs/secrets/', '/docs/connections-and-integrations/'],
  ['/docs/claude-accounts/', '/docs/connections-and-integrations/'],
  ['/docs/account-settings/', '/docs/connections-and-integrations/'],
  ['/docs/usage/', '/docs/connections-and-integrations/'],
  ['/docs/agent-runs/', '/docs/connections-and-integrations/'],
  ['/docs/settings/', '/docs/settings-and-privacy/'],
  ['/docs/appearance/', '/docs/settings-and-privacy/'],
  ['/docs/themes/', '/docs/settings-and-privacy/'],
  ['/docs/keyboard-shortcuts/', '/docs/settings-and-privacy/'],
  ['/docs/notifications/', '/docs/settings-and-privacy/'],
  ['/docs/maintenance/', '/docs/settings-and-privacy/'],
  ['/docs/diagnostics/', '/docs/settings-and-privacy/'],
  ['/docs/privacy-and-cleanup/', '/docs/settings-and-privacy/'],
  ['/docs/safety/', '/docs/settings-and-privacy/'],
  ['/docs/data-flow/', '/docs/settings-and-privacy/'],
  ['/docs/glossary/', '/docs/'],
  ['/docs/develop/', REPO],
];
