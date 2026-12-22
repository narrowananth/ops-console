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
    blurb: 'Install on macOS, Linux or Windows, with the installer, Homebrew or Scoop.',
  },
  {
    slug: 'quick-start',
    title: 'Quick start',
    group: 'Get started',
    blurb: 'Your first ten minutes: an agent account, a Repo, a Session and a Connector.',
  },
  {
    slug: 'update',
    title: 'Update and uninstall',
    group: 'Get started',
    blurb: 'Move to a new release, change the port, or remove the console.',
  },
  {
    slug: 'faq',
    title: 'FAQ',
    group: 'Get started',
    blurb: 'Short answers on cost, accounts, privacy, other devices and what the console does not do.',
  },

  {
    slug: 'sessions',
    title: 'Sessions',
    group: 'Work with the agent',
    blurb: 'Work with the agent in a worktree: Access modes, files, other Repos and moving agents.',
  },
  {
    slug: 'session-list',
    title: 'The Sessions list',
    group: 'Work with the agent',
    blurb: 'Pin, settle, archive and group Sessions, and let old ones settle by themselves.',
  },
  {
    slug: 'composer',
    title: 'Messages and context',
    group: 'Work with the agent',
    blurb: 'Skills, files, Sessions and pull requests in a message, attachments, the stash, steering and the queue.',
  },
  {
    slug: 'approvals-and-questions',
    title: 'Approvals and questions',
    group: 'Work with the agent',
    blurb: 'What the agent asks you, where it shows, and what happens when you dismiss it.',
  },
  {
    slug: 'plan-mode',
    title: 'Plan mode and goals',
    group: 'Work with the agent',
    blurb: 'Have the agent plan before it edits, set a goal it works toward, and compact or clear a conversation.',
  },
  {
    slug: 'edit-and-rewind',
    title: 'Edit, rewind and fork',
    group: 'Work with the agent',
    blurb: 'Edit an earlier prompt, put the files back as they were, delete the last prompt, or fork a Session.',
  },
  {
    slug: 'diffs',
    title: 'Diffs',
    group: 'Work with the agent',
    blurb: "The Diff panel: a branch's changes, each turn, each commit, and review comments for the agent.",
  },
  {
    slug: 'subagents',
    title: 'Subagents and spawned Sessions',
    group: 'Work with the agent',
    blurb: 'Watch the subagents of a run, and let the agent start a Session in each of several Repos.',
  },
  {
    slug: 'handoffs',
    title: 'Moving between agents',
    group: 'Work with the agent',
    blurb: 'What a Session takes with it to another agent, and how Handoff size limits it.',
  },
  {
    slug: 'output-files',
    title: 'Output files and the Viewer',
    group: 'Work with the agent',
    blurb: 'Files the agent writes for you, and the Viewer that draws Markdown, tables, diagrams and more.',
  },
  {
    slug: 'browser',
    title: 'Browser panel',
    group: 'Work with the agent',
    blurb: 'A Chrome page you and the agent share, devices, DevTools and element pick.',
  },
  {
    slug: 'terminal',
    title: 'Terminals',
    group: 'Work with the agent',
    blurb: 'Shells and long-running processes under a Session, scripts, splits and the agent’s own processes.',
  },

  {
    slug: 'repos',
    title: 'Repos',
    group: 'Repos and code',
    blurb: 'Import a folder or clone an address, and what a Repo card shows.',
  },
  {
    slug: 'project-file',
    title: 'Project file and Actions',
    group: 'Repos and code',
    blurb: 'ops-console.json: Actions, Setup and Settle scripts, submodules, sparse checkouts and worktree layout.',
  },
  {
    slug: 'worktrees',
    title: 'Worktrees',
    group: 'Repos and code',
    blurb: 'Where each Session works, the branch it follows, and the rules that clean worktrees up.',
  },
  {
    slug: 'source-control',
    title: 'Commits and pull requests',
    group: 'Repos and code',
    blurb: 'Commit, push and open a pull request from a Session, with the Repo’s own hooks.',
  },
  {
    slug: 'pull-requests',
    title: 'Pull request review',
    group: 'Repos and code',
    blurb: 'Review PR, Check replies and Address comments, then merge.',
  },
  {
    slug: 'issues',
    title: 'Issues',
    group: 'Repos and code',
    blurb: 'Issue trackers next to your Repos.',
  },

  {
    slug: 'monitor',
    title: 'Monitor and Fix',
    group: 'Services and data',
    blurb: 'Scan your logs, verify an Alert, and confirm a Fix that opens a pull request.',
  },
  {
    slug: 'connections',
    title: 'Connections',
    group: 'Services and data',
    blurb: 'Let the agent query your databases, with an Access Level on each.',
  },
  {
    slug: 'connectors',
    title: 'Connectors',
    group: 'Services and data',
    blurb: 'The thirty Connectors, the log sources, and Disconnect against Delete.',
  },
  {
    slug: 'google',
    title: 'Google Connectors',
    group: 'Services and data',
    blurb: 'Docs, Sheets, Drive and Gmail with one Google sign-in.',
  },
  {
    slug: 'mcp-servers',
    title: 'MCP Servers',
    group: 'Services and data',
    blurb: 'Add, sign in, disable and remove MCP Servers for every agent account.',
  },
  {
    slug: 'health-checks',
    title: 'Automatic checks',
    group: 'Services and data',
    blurb: 'How often Connections and Integrations are checked, retries, and alerts when one breaks.',
  },

  {
    slug: 'claude-accounts',
    title: 'Agent accounts',
    group: 'Agents and accounts',
    blurb: 'Seven agents, Auto-switch and Smart usage, the Console relay and CLIProxy.',
  },
  {
    slug: 'account-settings',
    title: 'Account settings',
    group: 'Agents and accounts',
    blurb: 'Per account: a name and colour, a custom endpoint, the program, launch arguments, variables and models.',
  },
  {
    slug: 'text-generation',
    title: 'Text generation',
    group: 'Agents and accounts',
    blurb: 'A model of your choice for Session titles, commit messages, branch names and pull request text.',
  },
  {
    slug: 'skills-and-triggers',
    title: 'Skills and Triggers',
    group: 'Agents and accounts',
    blurb: 'The buttons that start the agent, Skill packs, and your own skills.',
  },
  {
    slug: 'usage',
    title: 'Usage',
    group: 'Agents and accounts',
    blurb: 'What each account spent, by day, and the usage card in the sidebar.',
  },
  {
    slug: 'agent-runs',
    title: 'Activity and Insights',
    group: 'Agents and accounts',
    blurb: 'What each run is doing, what runs cost, and why one failed.',
  },

  {
    slug: 'settings',
    title: 'Settings',
    group: 'Customize',
    blurb: 'Every Settings tab and what it holds.',
  },
  {
    slug: 'appearance',
    title: 'Appearance and language',
    group: 'Customize',
    blurb: 'Theme, display size, the eleven interface languages and the time format.',
  },
  {
    slug: 'themes',
    title: 'Themes',
    group: 'Customize',
    blurb: 'Colour themes beyond light and dark.',
  },
  {
    slug: 'keyboard-shortcuts',
    title: 'Keyboard shortcuts',
    group: 'Customize',
    blurb: 'Every default shortcut, keybindings.json, when clauses and moving around by keyboard.',
  },
  {
    slug: 'notifications',
    title: 'Notifications',
    group: 'Customize',
    blurb: 'Alerts and sounds when a Session needs you, badges, and screen reader announcements.',
  },

  {
    slug: 'platforms',
    title: 'Platforms',
    group: 'Your machine',
    blurb: 'What differs on macOS, Linux and Windows: start at login, secrets and tool installs.',
  },
  {
    slug: 'desktop',
    title: 'Desktop app',
    group: 'Your machine',
    blurb: 'The console in a window of its own: updates, the ops-console command, Custom frontends and links.',
  },
  {
    slug: 'remote-access',
    title: 'Remote access and devices',
    group: 'Your machine',
    blurb: 'Reach the console from another device over your network or Tailscale, with pairing and Scopes.',
  },
  {
    slug: 'secrets',
    title: 'Secrets',
    group: 'Your machine',
    blurb: 'Where secrets live, the Masked field, Secret placeholders and masking.',
  },
  {
    slug: 'administrator-access',
    title: 'Administrator access',
    group: 'Your machine',
    blurb: 'Let the agent run admin commands, the risk, and how to turn it off.',
  },
  {
    slug: 'managed-policy',
    title: 'Managed policy',
    group: 'Your machine',
    blurb: 'A machine-wide policy file for updates and the highest Access mode.',
  },
  {
    slug: 'diagnostics',
    title: 'Diagnostics',
    group: 'Your machine',
    blurb: 'The daemon log, traces, CPU and memory, child processes, OTLP export and ops-console doctor.',
  },
  {
    slug: 'maintenance',
    title: 'Background work',
    group: 'Your machine',
    blurb: 'Keep awake, background fetches, resource notices, the service and reclaiming database space.',
  },
  {
    slug: 'privacy-and-cleanup',
    title: 'Privacy and cleanup',
    group: 'Your machine',
    blurb: 'See what the console keeps, delete Sessions, and clean up by itself.',
  },

  {
    slug: 'cli',
    title: 'CLI and files',
    group: 'Reference',
    blurb: 'Every ops-console command, environment variable and folder.',
  },
  {
    slug: 'safety',
    title: 'Safety',
    group: 'Reference',
    blurb: 'What a run can reach, what you confirm, and how secrets are masked.',
  },
  {
    slug: 'data-flow',
    title: 'Data flow',
    group: 'Reference',
    blurb: "What moves between your machine, each agent's provider and each Connector.",
  },
  { slug: 'glossary', title: 'Glossary', group: 'Reference', blurb: 'The words the console uses, each in a line.' },
  {
    slug: 'troubleshooting',
    title: 'Troubleshooting',
    group: 'Reference',
    blurb: 'Common messages by symptom, with the fix.',
  },
  {
    slug: 'develop',
    title: 'Run from source',
    group: 'Reference',
    blurb: 'Build and run the console from the repository.',
  },
];

/** Old docs addresses and where they moved, written to `_redirects` so a link from before still lands. */
export const MOVED = [['/docs/browser-and-terminals/', '/docs/browser/']];
