# ops-console

Ops Console is a local web app on top of Claude Code. It runs on your computer (macOS, Linux or Windows), shows how your services are doing, and
lets a Claude agent work on your code and tools. The agent reproduces a failing route and writes a report. You read
it. Only after you confirm does the agent fix the code and open a pull request. It is for developers who own services
in production and want an agent to investigate failures and fix them.

Website and user docs: [opsconsole.org](https://opsconsole.org), built from `site/`. Stack, modules and
diagrams: [docs/architecture.md](docs/architecture.md), with the drawings in [docs/diagrams](docs/diagrams). Decisions:
[docs/adr](docs/adr). Terms: [GLOSSARY.md](GLOSSARY.md). The screens come from
[design/ops-console.html](design/ops-console.html) and the layout from
[design/ops-console-sidebar.html](design/ops-console-sidebar.html); open them in a browser.

## What you can do with it

- **Monitor.** Read the failing requests of each Service from Datadog, an OpenTelemetry Log folder, CloudWatch logs,
  Loki or New Relic, one tab per source. Each kind of failure becomes an Alert with a severity and a Route. Verify an
  Alert in a scratch copy of your code, review the Report, and confirm it to start a Fix that ends in a pull request.
- **Sessions and Pull requests.** Start Sessions with the agent in your Repos, each in its own git worktree. The
  Sessions page shows which need you. The Pull requests page lists pull requests across your Git hosts, with checks, threads, a conflict
  check and merge checks. Review PR, Check replies and Address comments run in the pull request's one Session.
- **Browser panel and Terminals.** A Session has a Chrome page you and the agent both drive, with Chrome's DevTools,
  element pick and Local servers, and a Terminals dock for shells and long-running processes.
- **Connections in a Session.** Ask a question in plain words and have the agent query your databases. Every Session
  reaches every Connection you added with access, so it just uses the one your question needs. Answers come back as
  Results and a Comparison. To add, change or remove a Connection, ask the agent in a Session: it checks the login
  before it saves, and asks for a password in a masked field it never sees.
- **Triggers and Skills.** Each agent button runs the console's own skill for its work, in one run, with nothing to
  set up. Your own skills and the built-in packs run from a Session message with `$name`.
- **Integrations, Connections and MCP Servers.** Thirty Connectors sign in once, for every Claude account through the Console relay (Datadog,
  Jira, GitHub, GitLab, Bitbucket, Slack, Sentry, Shopify, slashdocs, Google Docs, Sheets, Drive and Gmail, the four log
  sources besides Datadog, Figma, Notion, Shortcut, Render, Terraform, Vercel, Cloudflare, Stripe, Jenkins, AWS, Azure DevOps, Outlook and Teams), each with a real signed-in check. CloudWatch logs has no MCP Server: the daemon reads it with the `aws` CLI, and Sessions reach CloudWatch through the AWS Connector. Connections are the databases the agent may use, each with an Access Level. Scheduled
  health checks say when any of them breaks, and a Session that used a failing Connection says so.
- **Set up from a Session.** Any Session but a pull request's can add Connections, MCP Servers and Connectors from what you type, or from
  what it finds in your files, other apps' Keychain items (macOS) and the databases running on your machine. Accounts & Privacy
  shows whether Full Disk Access and Start at login work.
- **Agent runs.** See each run's health, why it was slow or ended, where its time went on a timeline and every call it
  made; Insights add up what runs cost and how they ended, and Failures lists every failed run with a link to its
  Session. A run cut by a passing failure retries after 5 s, 30 s and 2 min, and one a restart cut off carries on while Auto-switch or Smart
  usage is on.
- **Accounts & Privacy.** Add several Claude accounts, see each one's usage in the sidebar and its tokens and cost, and
  let Auto-switch or Smart usage move work between them, then spend each to 100% and resume at the first reset. Runs
  reach Anthropic through the Console relay, which picks the account per request, or through CLIProxy while it is on;
  every MCP Server stays registered where runs work. Usage history stays on
  the Mac; run detail is kept 90 days.

## How the agent runs

- **As you.** A run's commands run as you, as in your own terminal, and nothing in a run blocks or asks on the console's
  account ([ADR 0006](docs/adr/0006-agent-runs-are-not-sandboxed.md)). The Access mode is Full by default; pick
  Supervised, Auto-accept edits or Auto to have Claude Code ask before edits and commands.
- **Secrets are masked.** A password or key the console keeps in the OS secret store shows as `[redacted]` on every page,
  in the transcript, the logs, Terminals output and the text the console posts to a Git host
  ([ADR 0004](docs/adr/0004-secrets-in-keychain.md)).
- **The console pushes.** It pushes branches, opens pull requests and posts replies with your git access, and records
  what it pushed ([ADR 0002](docs/adr/0002-console-pushes-and-opens-pull-requests.md)).
- **Local only.** The server and the Console relay listen on 127.0.0.1, and secrets stay in the OS secret store. The
  agent's requests go from your Mac to Anthropic; nothing goes to a server the project runs.

## Install

Ops Console runs on macOS 13.5 or later (Apple silicon or Intel), on Linux with glibc (x64 or arm64; Ubuntu 22.04 or
later is the reference) and on Windows 10 1809 or later (x64). The UI is the same web page in any browser. Neither
installer needs sudo or an administrator.

macOS and Linux:

```
curl -fsSL https://raw.githubusercontent.com/narrowananth/ops-console/main/install.sh | sh
ops-console start
ops-console open
```

Windows, in PowerShell:

```
irm https://raw.githubusercontent.com/narrowananth/ops-console/main/install.ps1 | iex
ops-console start
ops-console open
```

`OPS_CONSOLE_VERSION=<version>` installs a given release instead of the latest.

On macOS or Linux, with Homebrew instead:

```
brew tap narrowananth/ops-console https://github.com/narrowananth/ops-console
brew trust narrowananth/ops-console
brew install ops-console
ops-console start
ops-console open
```

Current Homebrew refuses a formula from a tap you have not trusted. If `brew trust` is not found, your Homebrew does not
ask for it: skip that line.

Homebrew installs the `ops-console` command. The first command you run installs the app into `~/.ops-console`, and
`brew upgrade` brings the app up to the formula's version on the next command. `ops-console update` still installs the
newest release. `brew uninstall` removes only the command: run `ops-console uninstall` first to remove the app.

On Windows, with Scoop instead:

```
scoop bucket add ops-console https://github.com/narrowananth/ops-console
scoop install ops-console
ops-console start
ops-console open
```

Scoop works the same way: the first command installs the app into `%LOCALAPPDATA%\ops-console`, `scoop update` brings
it up to the manifest's version on the next command, and `scoop uninstall` removes only the command.

The OS's Service manager starts the console at login and again if it stops: launchd on macOS, a systemd user unit
(`ops-console.service`) on Linux and a Task Scheduler task (`ops-console`) on Windows. macOS lists it as Ops Console
under System Settings › General › Login Items & Extensions › App Background Activity; keep it switched on there. On
Linux without a systemd user manager, such as in a container, `start` runs it in the background until logout.

Secrets go to the OS's secret store: the login Keychain on macOS, GNOME Keyring or KWallet (the Secret Service) on
Linux, and Credential Manager on Windows. On Linux one of those has to be running before you save a password. Several browsers can use
it at once: `ops-console open "Google Chrome"` signs in a browser other than the default.

| Command | What |
|---|---|
| `ops-console start` | Start the daemon under the Service manager and keep it running |
| `ops-console stop` | Stop it until the next `start` |
| `ops-console status` | Running or stopped, with pid, version, port and health |
| `ops-console open [app]` | Open the console signed in, in the default browser or the browser app named |
| `ops-console logs` | Follow the daemon log |
| `ops-console update` | Install the latest release; restarts a running daemon |
| `ops-console uninstall` | Remove the install; data and logs stay |
| `ops-console --version` | Print the installed version |

## Layout

| Folder | What |
|---|---|
| `frontend/` | React 18 + Vite web UI |
| `backend/` | NestJS daemon: API, WebSocket, agent runtime, terminals, scheduled jobs; SQLite store |
| `cli/` | The `ops-console` command |
| `shared/` | Zod schemas and types both sides import: REST bodies, WebSocket events |
| `install.sh`, `install.ps1` | The installers: macOS and Linux, Windows |
| `Formula/`, `bucket/` | The Homebrew formula and the Scoop manifest, which the release workflow commits |
| `scripts/` | `pnpm dev:open`, `pnpm package`, the Homebrew formula and Scoop manifest renders, and the DevTools build |
| `site/` | The opsconsole.org docs site, built by `pnpm site` into `site/dist` |
| `design/` | Claude Design export |
| `docs/` | Architecture, ADRs, diagrams, specs |
| `GLOSSARY.md` | Domain terms |

## Develop

Needs Node 24 and pnpm (`mise install`).

```
pnpm install
pnpm dev               # backend on 127.0.0.1:4556, UI on http://127.0.0.1:4555
pnpm dev:open          # open the UI signed in to the dev backend
```

It runs beside the installed app, which keeps 4545. The dev backend keeps its data in `backend/.data` and its
Keychain items under the service `ops-console-dev`, so it never reads or moves the installed app's. The tab reads
Ops Console (dev). On macOS launchd runs it as `Ops Console (dev).app`, so macOS
asks for Full Disk Access under that name, not the terminal's. The console's Keychain items move to each new build
of the app, so it reads them without asking. Its log streams into the `pnpm dev` terminal, and Ctrl+C stops it.
`OPS_CONSOLE_DEV_INLINE=1 pnpm dev` runs it in the terminal instead; macOS then asks for each Keychain item.

The Browser panel's Inspect button opens Chrome's DevTools, which `pnpm devtools-frontend` builds from the revision pinned
in `scripts/devtools-frontend.json` into `frontend/public/devtools-frontend`: a 3.4 GB download of build tools and 8 to 19
minutes the first time, then nothing until the pin changes. `pnpm package` and CI run it themselves; without it Inspect
opens an empty window in dev.

## Check

```
pnpm check             # lint, typecheck and tests in every package
pnpm db:generate       # write a migration after changing backend/src/db/schema.ts
pnpm package           # build out/ops-console-darwin-<arch>.tar.gz on this Mac
```

To try the install flow from your build (it replaces the installed app, and `pnpm dev` can keep running):

```
pnpm build && pnpm package
(cd out && shasum -a 256 ops-console-darwin-*.tar.gz > checksums.txt)
OPS_CONSOLE_RELEASE_URL="file://$PWD/out" sh install.sh
ops-console stop && ops-console start
```

Pushing a `v*` tag builds both tarballs on macOS runners, installs and runs each, then attaches them
to the GitHub Release.

Google Docs, Sheets, Drive and Gmail sign in with a Google OAuth client the build ships. The release reads it from the repo
secrets `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET`; `pnpm dev` reads `OPS_CONSOLE_GOOGLE_CLIENT_ID` and
`OPS_CONSOLE_GOOGLE_CLIENT_SECRET`. A build with neither cannot connect them.

## Making a change

1. `/spec <what you want>` in Claude Code writes `docs/specs/<slug>.md`.
2. `/ship <slug>` in a fresh session builds it, verifies it on the running app and opens a PR.
3. Review and merge the PR yourself.
