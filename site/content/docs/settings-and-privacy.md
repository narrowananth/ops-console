# Settings and privacy

Change how the console looks and behaves, find what it keeps on your machine, and clean up. Settings sits at the foot of the sidebar.

## Settings tabs

| Tab | Holds |
| --- | ----- |
| General | Language and time format, which pages the sidebar shows, Background work, and On this machine: Start at login, Administrator access and programs |
| Appearance | Theme, display size, fonts, contrast and chat width |
| Chat | The send shortcut, Follow-up behaviour while the agent works, which tool calls show, and Handoff size |
| Diffs & pull requests | The Diff panel's layout and colours, and where pull request links open |
| Keybindings | Every shortcut |
| Notifications | Alerts, sounds and screen reader announcements |
| Accounts | [Agent accounts](/docs/connections-and-integrations/#agent-accounts), switching and defaults for new Sessions |
| Sessions | Auto-settle |
| Browser | The Browser panel's access, links and cookies |
| Storage & privacy | What the console keeps, Cleanup rules and the database |
| Diagnostics | Problems, the daemon log, traces, CPU and memory, and child processes |
| Archive | Archived Sessions |
| About | The version, the Update track and Update everything |

Theme, display size and language are kept per browser. Everything else applies to every browser.

## Appearance and language

- **Theme**: System, Light or Dark. The button at the foot of the sidebar, or `mod+alt+shift+a`, switches between light and dark.
- **Display size**: Small (80%), Medium (90%, the default) or Large (100%).
- **Language**: System default or one of eleven: English, Deutsch, Español, Français, 日本語, 한국어, Polski, Português (Brasil), Русский, Svenska and 中文（简体）. The ten other than English are machine translated.
- **Time format**: System default, 12-hour or 24-hour.

## Keyboard shortcuts

`mod` is Cmd on macOS and Ctrl on Linux and Windows. A button with a shortcut names it in its tip.

| Shortcut | Does |
| -------- | ---- |
| `mod+k` | Command palette |
| `mod+n` | New Session |
| `mod+shift+[`, `mod+shift+]` | Previous or next Session |
| `escape` | Stop the run |
| `mod+enter` | While a run goes, send the other way (Steer or Queue) |
| `mod+s` | Stash the prompt |
| `mod+shift+m` | Pick the model |
| `mod+shift+a` | Pick the Access mode |
| `mod+b` | Show or hide the sidebar |
| `mod+p` | Find a file |
| `mod+d` | Diff panel |
| `mod+j` | Terminals |
| `mod+shift+j` | Browser panel |
| `mod+u` | Usage |

Settings › Keybindings lists every command. Click a row and press keys to change its shortcut. Your changes live in `keybindings.json` in the data folder:

```json
[
  { "key": "mod+shift+l", "command": "session.settle", "when": "!terminalFocus" }
]
```

## Notifications

Settings › Notifications › Session notifications picks Off (the default), Notifications only, Sound only, or both. They fire when a turn finishes, the agent waits for an Approval or an answer, a run hits a usage limit, or a run fails. The count of Sessions with unread notifications shows on the browser tab and the desktop app's icon.

Alert when a connection, integration or server breaks sends a desktop alert when a check finds one broken, and again when it recovers. A screen reader setting picks how much of the open Session is announced.

## Background work

Settings › General › Background work:

- **Keep awake while agents work**: on by default. The machine does not sleep until 60 seconds after the last run ends.
- **Carry on runs after a restart**: starts again the runs a console restart cut off.
- **Background activity**: Performance, Balanced (the default) or Battery saver. It sets how often the console fetches your Repos and checks your accounts.

The sidebar warns when the machine runs low on memory or disk. To free disk, delete Sessions you no longer need and pick Delete worktree.

## What stays on your machine

The console runs on your machine and listens on `127.0.0.1` only, so other devices on your network cannot reach it. It sends no telemetry. The only requests tied to the project go to GitHub, to check for and download updates.

What leaves your machine goes where you send it:

| Data | Goes to |
| ---- | ------- |
| The agent's prompts, the files it reads, tool results | The provider of the Session's agent, under your account |
| Rows the agent reads from a database | The same provider |
| The agent's calls to a Connector | That service, with your sign-in. What it returns goes to the agent's provider |
| Commands, checks and terminals on a [Server](/docs/servers/) | That machine, over SSH. What the agent reads there goes to its provider |
| The console's own checks, Scans and pull request lists | That service. The results stay on your machine |
| Log lines from a Scan | Stay on your machine. They reach the provider only as Samples in a Verification or Fix |

| Agent | Provider |
| ----- | -------- |
| Claude Code | Anthropic |
| Codex | OpenAI |
| Cursor | Cursor |
| Google Gemini, Antigravity | Google |
| Grok | xAI |
| DeepSeek | DeepSeek |

A run's commands run as you. They can read what you can in a terminal, including `~/.ssh`, your cloud credentials, and the console's own session token in the data folder's `runtime.json`, and reach any host. In Full access, a run steered by text it read could act with no click from you. Pick the [Access mode](/docs/sessions/#access-modes) for what a Session can reach. The [privacy policy](/privacy/) has the full statement.

## Privacy and cleanup

Settings › Storage & privacy lists how much each kind of data takes: Session worktrees, transcripts, attachments, files the agent made, the database and browser data.

| Row | Its button removes |
| --- | ------------------ |
| Ended Sessions | Every Session with no run going |
| Delete every Session | Every Session, after stopping its runs. Type DELETE to confirm |
| Clear what no Session holds | Files left behind by deleted Sessions |
| Shrink the Monitor's saved log lines | Log lines of resolved Alerts older than 7, 30 or 90 days |

A deleted Session takes its worktree, conversation, files and browser tabs, and cannot come back. Your Git host and branches are not touched. For a Session on Cursor, its commands' output and its subagents' conversations stay in the Cursor account's folder until you remove that account.

To have the console do it once a day, pick an age next to Delete ended Sessions by itself or Clear resolved Alerts' log lines by itself. Both are off until you do.

Cleanup rules, all off until you turn them on, run when the console starts and every hour. They delete old rotated logs and unused browser data, and remove worktrees that are idle, already on the default branch, or merged in a pull request. A worktree with uncommitted changes always stays, and so do the branch and its commits.

On its own, the console trims Monitor history after 30 days, run details after 90 days, and transcripts no Session holds after 14 days.

## Diagnostics

Settings › Diagnostics opens on Problems, the latest errors. Its other views show the daemon log, trace spans, CPU and memory per process, and the process tree, where you can stop a process the console started. It can also send traces and logs to an OpenTelemetry collector you name. Nothing is sent until you set a URL.
