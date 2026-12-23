# Settings

Settings sits at the foot of the sidebar. Its tabs come in five groups; `/settings` opens General. With the sidebar collapsed, hover Settings for a menu of every tab.

## Preferences

| Tab | What it holds |
| --- | ------------- |
| General | Interface language, time format, the quit shortcut and what the desktop app confirms, [background work](/docs/maintenance/), and On this machine: Administrator access, Local tools and programs |
| Appearance | [Theme](/docs/themes/) and display size. See [Appearance and language](/docs/appearance/) |
| Chat | Follow-up behaviour while the agent works, math and code wrapping, and [Handoff size](/docs/handoffs/) |
| Diffs & pull requests | The [Diff panel](/docs/diffs/)'s layout, whitespace, file state and colours, and where a pull request link opens |
| Keybindings | Every [shortcut](/docs/keyboard-shortcuts/) and when it applies |
| Notifications | [Alerts, sounds and screen reader announcements](/docs/notifications/) |

## Agents

| Tab | What it holds |
| --- | ------------- |
| Accounts | [Agent accounts](/docs/claude-accounts/): sign-ins, Auto-switch, defaults and each [account's settings](/docs/account-settings/) |
| Sessions | [Auto-settle](/docs/session-list/#auto-settle) and Auto-resume |

## Code

| Tab | What it holds |
| --- | ------------- |
| Browser | The [Browser panel](/docs/browser/)'s agent access, links, search, new tabs and cookie profiles |

## More

| Tab | What it holds |
| --- | ------------- |
| Storage & privacy | What the console keeps and [deleting it](/docs/privacy-and-cleanup/), how long old logs and browser data stay, and the database |
| Diagnostics | The daemon log, Trace spans, CPU and memory, child processes and OTLP export. See [Diagnostics](/docs/diagnostics/) |
| Archive | Archived Sessions, to unarchive or delete |
| About | The version, the [Update track](/docs/update/) and Update everything |

## Where a setting is kept

Most settings live in the console's database and apply to every browser. Theme, display size, language and how the inbox groups Sessions are kept per browser, so a laptop and a phone can differ. A [managed policy](/docs/managed-policy/) can manage updates and cap the Access mode for the whole machine.

An old Settings address still works: it opens the tab that holds that setting now. Usage moved to its own page, and Runs, Insights and Failures to the [Activity page](/docs/agent-runs/).
