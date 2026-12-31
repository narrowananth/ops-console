# ops-console

Ops Console is a local web app on top of Claude Code. It runs on your computer (macOS, Linux or Windows), shows how your services are doing, and
lets a Claude agent work on your code and tools. The agent reproduces a failing route and writes a report. You read
it. Only after you confirm does the agent fix the code and open a pull request. It is for developers who own services
in production and want an agent to investigate failures and fix them.

Website and user docs: [opsconsole.org](https://opsconsole.org), built from `site/`. How the system works today, one
spec per area: [docs/specs](docs/specs), starting at [docs/specs/system.md](docs/specs/system.md). Decisions:
[docs/adr](docs/adr). Terms: [GLOSSARY.md](GLOSSARY.md).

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
- **Servers.** Connect any machine you reach over SSH: a box at home, a cloud VM or one behind a proxy. See whether it
  is online, how its CPU, memory, disk and network did over the last hour to 30 days, and what needs a look. Its
  containers, Kubernetes workloads, Terraform folders, services and open ports are listed, with their logs and Restart.
  Open terminals on it, split them, and save its databases as Connections. The agent can run commands there, up to the Access Level
  you give it.
- **Triggers and Skills.** Each agent button runs the console's own skill for its work, in one run, with nothing to
  set up. Your own skills and the built-in packs run from a Session message with `$name`.
- **Integrations, Connections and MCP Servers.** Thirty Connectors sign in once, for every Claude account through the Console relay (Datadog,
  Jira, GitHub, GitLab, Bitbucket, Slack, Sentry, Shopify, slashdocs, Google Docs, Sheets, Drive and Gmail, the four log
  sources besides Datadog, Figma, Notion, Shortcut, Render, Terraform, Vercel, Cloudflare, Stripe, Jenkins, AWS, Azure DevOps, Outlook and Teams), each with a real signed-in check. CloudWatch logs has no MCP Server: the daemon reads it with the `aws` CLI, and Sessions reach CloudWatch through the AWS Connector. Connections are the databases the agent may use, each with an Access Level. Scheduled
  health checks say when any of them breaks, and a Session that used a failing Connection says so.
- **Set up from a Session.** There is no Connections page. Any Session but a pull request's saves a database as a
  Connection without asking once a check reads ok, from what you type or what it finds in your files, other apps' saved
  passwords in the OS secret store and the databases running on your machine. It adds MCP Servers and Connectors too. Settings › General shows Start at login, Administrator access and, on macOS, Full Disk Access.
- **Agent runs.** See each run's health, why it was slow or ended, where its time went on a timeline and every call it
  made; Insights add up what runs cost and how they ended, and Failures lists every failed run with a link to its
  Session. A run cut by a passing failure retries after 5 s, 30 s and 2 min, and one a restart cut off carries on while Auto-switch or Smart
  usage is on.
- **Agent accounts.** Add several Claude accounts, see each one's usage in the sidebar and its tokens and cost, and
  let Auto-switch or Smart usage move work between them, then spend each to 100% and resume at the first reset. Runs
  reach Anthropic through the Console relay, which picks the account per request, or through CLIProxy while it is on;
  every MCP Server stays registered where runs work. Usage history stays on
  this machine; run detail is kept 90 days.

## How the agent runs

- **As you.** A run's commands run as you, as in your own terminal, and nothing in a run blocks or asks on the console's
  account ([ADR 0006](docs/adr/0006-agent-runs-are-not-sandboxed.md)). The Access mode is Full by default; pick
  Supervised, Auto-accept edits or Auto to have Claude Code ask before edits and commands.
- **With administrator access.** On by default, a run can also run commands as the machine's administrator: `sudo -A`
  with no prompt on macOS and Linux, from your sudo password in the OS secret store, and an elevated console on Windows
  ([ADR 0015](docs/adr/0015-administrator-access-by-default.md)). Programs you start outside the console still ask.
- **What a run prints shows as it is.** The console keeps your passwords and keys in the OS secret store and never puts
  them on a page itself, but it does not look for secrets in output. One that a command prints shows in plain text in
  the Session, the logs and Terminals, and in a commit or a pull request that holds it
  ([ADR 0004](docs/adr/0004-secrets-in-keychain.md)).
- **The console pushes.** It pushes branches, opens pull requests and posts replies with your git access, and records
  what it pushed ([ADR 0002](docs/adr/0002-console-pushes-and-opens-pull-requests.md)).
- **Local only.** The server and the Console relay listen on 127.0.0.1, and secrets stay in the OS secret store. The
  agent's requests go from your machine to Anthropic; nothing goes to a server the project runs.

## Install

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

Homebrew, Scoop, Administrator access, updates and every command are in the user docs:
[Install](https://opsconsole.org/docs/install/), [CLI and files](https://opsconsole.org/docs/install/#commands) and
[Platforms](https://opsconsole.org/docs/install/#platform-notes).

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
| `docs/` | ADRs and specs |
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
pnpm check:site        # lint and the site's tests
pnpm db:generate       # write a migration after changing backend/src/db/schema.ts
pnpm package           # build out/ops-console-<os>-<arch>.tar.gz (.zip on Windows) for this machine
```

`pnpm install` sets up a husky pre-push hook that runs `pnpm check` before every push, or `pnpm check:site` when only the
site and docs changed. GitHub runs no check by itself; `gh workflow run ci.yml --ref <branch>` runs them on macOS, Linux
and Windows.

To try the install flow from your build (it replaces the installed app, and `pnpm dev` can keep running):

```
pnpm build && pnpm package
(cd out && shasum -a 256 ops-console-*.tar.gz > checksums.txt)
OPS_CONSOLE_RELEASE_URL="file://$PWD/out" sh install.sh
ops-console stop && ops-console start
```

Pushing a `v*` tag builds the five packages (macOS arm64 and Intel, Linux x64 and arm64, Windows x64), each on its own
OS's runner, installs and starts each with its own installer, turns Administrator access on and drives it end to end,
then attaches them to the GitHub Release and commits the Homebrew formula and the Scoop manifest. Running the workflow by
hand (`gh workflow run release.yml --ref <branch>`) is a dry run: the same builds and checks, with nothing published. Add `-f nightly=true`
to publish a nightly from that branch.

A change to the site alone deploys when it reaches `main`. One that changed the app too deploys after the release that
ships it.

Google Docs, Sheets, Drive and Gmail sign in with a Google OAuth client the build ships. The release reads it from the repo
secrets `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET`; `pnpm dev` reads `OPS_CONSOLE_GOOGLE_CLIENT_ID` and
`OPS_CONSOLE_GOOGLE_CLIENT_SECRET`. A build with neither cannot connect them.

## Making a change

1. `/spec <what you want>` in Claude Code writes `docs/specs/<slug>.md`.
2. `/ship <slug>` in a fresh session builds it, verifies it on the running app and opens a PR.
3. Review and merge the PR yourself.
