# Architecture

## Shape

```
browser (127.0.0.1:4545)        operator's machine
┌────────────────────────┐  REST + WS   ┌─────────────────────────────────────────────────┐
│ frontend/  React 18    │ ───────────▶ │ daemon: backend/ NestJS (127.0.0.1:4545)        │
│ Operate: Sessions,     │ ◀─────────── │  serves the built UI, /api, /ws, and the        │
│   Pull requests,       │              │  /browser /processes streams                    │
│   Monitor              │              │  agent ──▶ drivers: Claude Agent SDK,           │
│                        │              │        codex app-server, cursor-agent acp       │
│                        │              │        ──▶ MCP servers                          │
│ Connect: Integrations, │              │  workspace ──▶ git · gh · glab · bkt            │
│   Repos                │              │  monitor ──▶ pup · aws · Grafana · New Relic    │
│                        │              │              · Log folder (OTLP files)          │
│ Activity, Usage,       │              │  browser ──▶ Chrome, headless, one per Session  │
│   Settings, Skills     │              │  processes ──▶ node-pty                         │
│                        │              │  connectors · mcp · connections ──▶ claude CLI  │
│                        │              │  health-watch · scheduler · updates ──▶ timers  │
│                        │              │  db ──▶ Drizzle ──▶ SQLite (state.db)           │
│                        │              │  keychain ──▶ OS secret store                   │
│                        │              │  machine ──▶ Administrator access: sudo -A      │
│                        │              │        wrapper, or the elevated task (Windows)  │
│                        │              │  secrets ──▶ masks stored secrets in output     │
│                        │              │  accounts ──▶ Console relay ──▶ Anthropic API,  │
│                        │              │        harness agents' providers; or CLIProxy   │
└────────────────────────┘              └─────────────────────────────────────────────────┘
                                        Service manager keeps it running:
                                        launchd · systemd --user · Task Scheduler
```

One port serves everything. With Remote access on, a second listener, the Remote port, serves the same app to Paired devices (ADR 0003). In development Vite serves the UI on 4555 and proxies `/api`, `/ws`, `/terminals`,
`/browser` and `/processes` to the backend on 4556. The dev backend keeps its data in `backend/.data` and its Keychain items under
the service `ops-console-dev`, so it runs beside the installed app and leaves its data alone.

## Install and run

The console runs on macOS, Linux (glibc, x64 and arm64) and Windows (x64). What follows describes macOS; the section
after it, Linux and Windows, lists what differs there.

`install.sh` refuses macOS older than 13.5. It puts a release tarball in `~/.ops-console/versions/<version>`, points
`~/.ops-console/current` at it, links `~/.local/bin/ops-console` and keeps only the new and the previous version. An
Intel shell under Rosetta installs the arm64 build. The tarball carries its own
Node 24, the bundled daemon, the built UI, the CLI, the native modules (`better-sqlite3`,
`@napi-rs/keyring`, `node-pty`) built for that Node, `playwright-core`, the Claude Agent SDK with its platform's
Claude Code binary, and the pinned Codex CLI (`@openai/codex`). Cursor's `cursor-agent` is not in it: runs use the one on the
login PATH. The system Node is never used. The Node binary sits inside `Ops Console.app`, so
macOS names the daemon Ops Console when the operator grants it Full Disk Access; `node/bin/node`
links to it for the CLI and the MCP helpers. The bundle is signed ad hoc and carries no version, so releases on the
same Node build the same app and keep its Keychain access and Full Disk Access. A new Node makes a new app. The
first time a version starts, the previous version's app hands over the Keychain items it holds
(`keychain-handover.mjs take`), and the new app writes them back itself, so macOS doesn't ask for the login password
once per item. The handover runs in the background and reads the keys listed in `keychain-manifest.json` directly and
in parallel; with no list yet, the previous app finds them by scanning the login keychain, once. A Keychain call waits
only for its own item, and `keychain-handover.pending` in the data folder, which holds the pid of the start moving the
items, makes a second start and `mcp-exec` wait for it. `keychain-owner.json` in the data folder names the app that
holds the items. `ops-console update` runs `install.sh` and then `launchctl kickstart -k` on the loaded job (a job not
loaded, or whose plist changed, is loaded again), so launchd starts the daemon once.

`ops-console start` writes a LaunchAgent plist (`RunAtLoad`, `KeepAlive`) that runs `current/Ops Console.app` on
`current/app/main.js`, so launchd starts the daemon at login and again if it stops. The job runs as `ProcessType` `Interactive`, so the Chrome of a
Session browser gets the priority of a foreground app. macOS lists it as Ops Console under App Background Activity in Login
Items & Extensions; switched off there, it does not start at login. `GET /terminals/start-at-login` reads that from the plist and `launchctl print-disabled`; Accounts & Privacy shows it. The plist also sets the operator's `PATH` (so the daemon finds `claude`),
`OPS_CONSOLE_DATA_DIR`, `UV_THREADPOOL_SIZE=16` and `NODE_COMPILE_CACHE` (`~/.ops-console/compile-cache`, cleared by the
next install); `OPS_CONSOLE_PORT` at `start` goes into it too. The data folder is
`~/Library/Application Support/ops-console` (`OPS_CONSOLE_DATA_DIR` overrides it) and holds `state.db`, `runtime.json` (pid,
port, version, session token; mode `0600`), `daemon.lock`, `update.json`, `keychain-owner.json`, `keychain-manifest.json`,
and a folder each for Agent accounts (`accounts/`: a Claude account's config dir, a Cursor account's `HOME`), the Claude Code home every Claude Code run shares
through the Console relay (`claude-home/`, mode 700), the Codex home every Codex run shares (`codex-home/`), the git worktree of each `repo` Session
(`session-worktrees/`), Anonymous Sessions (`anonymous/`), Session attachments (`attachments/`), the files the agent writes
for the operator (`outputs/`, one folder per Session), each Session's Chrome profile (`browser/`), Verification scratch
copies (`scratch/`), Dev tools Sessions (`devtools/`) and local MCP Server files (`mcp-local/`).
The log is `~/Library/Logs/ops-console/daemon.log`.

The CLI has `start` (waits 15 seconds for the daemon), `stop` (unloads and disables the job, so it stays down across
logins until the next `start`), `status` (exit code 3 when stopped), `open [app]`, `logs`, `update`, `uninstall` (keeps
data and logs, and turns Administrator access off first), `admin on|off|status` and `--version`.

Administrator access is on by default for every install ([ADR 0015](adr/0015-administrator-access-by-default.md)); a
stored `admin` preference turns it off only through `ops-console admin off`, Turn off, or `OPS_CONSOLE_NO_ADMIN=1` at
install. With a terminal, `install.sh` runs `ops-console admin on`, which starts the daemon, reads the sudo password from
`/dev/tty` with no echo and sends it to `PUT /machine/admin`; the daemon checks it with `sudo -S -k -v` and stores it as
`admin:sudo-password`. `install.ps1` runs the same command, which raises one UAC prompt. Without a terminal, or with the
grant refused, `GET /machine/admin` reads `waiting_for_password` or `waiting_for_approval`: the next terminal `start` or
`open` asks again and the UI shows a banner on every page. Where `sudo -n true` already succeeds, no password is needed.

Homebrew, on macOS and Linux, installs only the Brew entry command (`scripts/homebrew/entry.sh`, [ADR 0008](adr/0008-homebrew-installs-an-entry-command.md)):
the formula keeps the release tarball, its checksum and `install.sh` in its Cellar, and the first command, or the first
after `brew upgrade` brings a newer formula, runs that `install.sh` with `OPS_CONSOLE_NO_LINK` into `~/.ops-console`, and restarts a running daemon on the new version.
Scoop does the same on Windows: the manifest keeps the zip unextracted, its installer script lays out the release folder,
and the entry command (`scripts/scoop/entry.ps1`, shipped in the zip as `scoop-entry.ps1`) runs `install.ps1` from it.
A tag `v*` runs `release.yml`: `devtools` builds the DevTools frontend once, `build` packages and smoke-tests each
artifact on its own OS's runner (macOS arm64 and Intel, Ubuntu 22.04 x64 and arm64, Windows x64), `publish` attaches all
five with one `checksums.txt` to a GitHub release, and the `tap` job renders the formula (`scripts/homebrew/render.mjs`)
and the Scoop manifest (`scripts/scoop/render.mjs`), checks the formula from a local tap and commits both to `main`:
`Formula/ops-console.rb`, which is the tap, and `bucket/ops-console.json`, which is the bucket.

To try an install before a release, `pnpm build`, `pnpm package` and a `checksums.txt` beside the tarball in `out/`,
then `OPS_CONSOLE_RELEASE_URL=file://<repo>/out sh install.sh`. It replaces the installed app, since both use
`~/.ops-console` and the same data folder.

The daemon reads the newest GitHub release 10 seconds after start and every 10 minutes (`UpdatesModule`; a dev build never
updates), and sends `update.changed` only when what the panel shows has moved. The operator installs it, or the `auto_update` field of the `updates` setting (on by default) does, and either waits for running
agent runs to finish unless the operator picks now. To install one, it runs the installed version's `install.sh` with
`OPS_CONSOLE_VERSION` and then stops itself. `KeepAlive` has launchd start it again from `current`, now on the new
version. `update.json` in the data folder records the version this
data last ran on, so the first start on a new one can say what it came from.

`bin/ops-console` also starts three helpers: `mcp-exec`, the launcher that reads a stdio MCP Server's env vars from the
Keychain, from `app/mcp-exec.js`, a bundle of the Keychain and the launcher alone, so a start does not load the daemon;
`google-mcp`, the Google bridge, from `app/google-mcp.js`, which holds no Keychain code and gets its Google client and
refresh token as env vars through `mcp-exec`; and `hosted-mcp`, the Hosted bridge, from `app/hosted-mcp.js`, which gets
its key and the runtime file's address through `mcp-exec` and asks the daemon's `POST /mcp-servers/:name/bridge-token`
for each access token.

A server started with `npx -y <package>@latest` runs from an immutable versioned install, not the shared `npx` cache:
`mcp-packages/<package>/<version>/` in the data folder, built in a temporary sibling and renamed into place, with
`current.json` naming the version a start uses (`mcp/npm-packages.ts`). `mcp-exec` and the Connection check both go
through it, so a check starts what a run starts. A missing install is made under a lock folder shared by every
process; `current.json` is refreshed at most once a day in the background, into a new folder, and the two newest
versions stay. A failure there, or a start that dies in 10 seconds for a missing module, falls back to
`npx` after removing the broken install. `uvx` and other commands start as before.

On start the daemon takes the data folder lock, applies pending migrations in one transaction, runs
start-up recovery, opens the port, starts the scheduler, opens the start-up queue and writes the runtime file. On stop it logs how long each
provider's `onModuleDestroy` took; Probes and `claude` calls under way are aborted, and a registration or sign-in still
running after 5 seconds is left for the next start.


## Linux and Windows

The same tarball layout, built per OS by `scripts/package.mjs`: Linux carries Node's plain `node/bin/node`, Windows
`node\node.exe`, and neither has an app bundle. The folders come from `consolePaths` in `shared`:

| | Install | Data | Logs |
|---|---|---|---|
| macOS | `~/.ops-console` | `~/Library/Application Support/ops-console` | `~/Library/Logs/ops-console` |
| Linux | `~/.ops-console` | `$XDG_DATA_HOME/ops-console` | `$XDG_STATE_HOME/ops-console` |
| Windows | `%LOCALAPPDATA%\ops-console` | `…\ops-console\data` | `…\ops-console\logs` |

`install.sh` installs on Linux as on macOS and refuses musl. `install.ps1` installs on Windows: it checks the zip against
`checksums.txt`, points the `current` directory junction at the new version (a symlink needs Developer Mode) and adds
`bin\ops-console.cmd` to the user's PATH. Homebrew installs the Brew entry command on Linux too, and Scoop the Scoop entry
command on Windows.

**Service manager.** The CLI picks one `ServiceManager` (`cli/src/service.ts`) by OS: launchd on macOS, the systemd user manager on
Linux, Task Scheduler on Windows. On Linux, `ops-console start` imports the desktop's `DISPLAY`, `WAYLAND_DISPLAY`,
`XAUTHORITY` and `DBUS_SESSION_BUS_ADDRESS` into the user manager, then writes, enables and starts a user unit
(`~/.config/systemd/user/ops-console.service`, `Restart=always`). With no user manager it runs the daemon detached, keeps
its pid in `daemon.pid`, and `stop` ends that pid only while it still runs the daemon's script. On Windows it registers a
Task Scheduler task `ops-console` that runs at logon, hidden, through `daemon.vbs`, a loop that starts `daemon.cmd` again
a second after it ends. `GET /terminals/start-at-login` reads the unit's or the task's enabled state, and
`PUT /terminals/start-at-login` enables or disables it, so Accounts & Privacy can turn it on and off.

**Doctor.** Each `ServiceManager` also has `diagnose`, which reads its registration by t3code's state names
(`not-installed`, `service-stopped`, `restart-pending` and the rest); `ops-console status --json` prints it. `ops-console
doctor` (`cli/src/doctor.ts`) adds the data folder, `state.db` read through `node:sqlite` with `PRAGMA quick_check`, the
free disk and the port. Its reclaim (`cli/src/database.ts`) checks free space first, stops the daemon through the Service
manager, refuses a data folder whose `daemon.lock` names a daemon the manager did not start, takes an exclusive lock
with no wait, runs `VACUUM`, and starts the daemon again.

**Stopping on Windows.** `stop`, `update` and `uninstall` ask the daemon to stop itself with `POST /api/daemon/stop`, on
`127.0.0.1` with the token from `runtime.json` (`common/daemon-stop.ts`). The daemon writes an Action Log row and
`stop-requested` in its data folder, answers `202`, then runs the same graceful stop as a `SIGTERM`. While that file is
there the wrapper's loop starts nothing, and the next `start` deletes it. An elevated daemon stops this way with no UAC
prompt; one that doesn't answer, or hasn't ended after 25 seconds, is ended by force, as administrator for an elevated
task.

**Administrator access** ([ADR 0015](adr/0015-administrator-access-by-default.md), `machine/admin-access.ts`). On Linux
and macOS, while `admin:sudo-password` is stored, the daemon writes `admin-bin/sudo` and `admin-bin/askpass` (mode 700)
in its data folder. The `sudo` there runs the system's `sudo -A`, and `askpass` runs the bundled Node on `app/askpass.js`,
which reads the password from the Keychain and prints it for `sudo`. `common/admin-path.ts` puts `admin-bin` first on
the daemon's own PATH and sets `SUDO_ASKPASS`, so agent runs and Setup tools inherit both. Integration CLIs keep
`SUDO_ASKPASS` in their trimmed environment, Session processes get both after the login shell's rc files ran, and tool
installs get the folder on their PATH. A run is told to use `sudo -A <command>`. The stored password is checked again
with `sudo -S -k -v` at most once a minute when the state is read, and a refused one reads "password no longer
accepted". On Windows the task is registered with `RunLevel` `HighestAvailable`, so the daemon runs elevated;
`ops-console admin on|off` registers it again after one UAC prompt and restarts the daemon. `GET` and
`PUT /machine/admin` serve it.

**Secrets.** The same `@napi-rs/keyring` adapter reaches the Secret Service or Credential Manager (ADR 0004). On Windows a
value too long for one item is split across `<key>`, `<key>#1` and on. Linux with no Secret Service answers
`keychain_unavailable`. There is no Keychain handover, no `codesign` and no Full Disk Access. Claude Code's sign-ins are
read from `.credentials.json` in its config folder.

**Machine reads.** Local servers and local databases come from `lsof` on macOS; on Linux from `ss -ltnp`, else `lsof`,
else `/proc/net/tcp` and `tcp6`, with each process's folder from `/proc/<pid>/cwd`; on Windows from
`Get-NetTCPConnection` and the CIM process table, matched to a Session through the process tree
(`common/listeners.ts`). Installs pick a route per program (`machine/package-manager.ts`): Homebrew on macOS; on Linux
Homebrew when it is there, else `apt-get` or `dnf` through the console's `sudo` while Administrator access is on, else the
program's own GitHub release into `~/.local/bin`, checked against its checksum; on Windows winget (user scope first), else
the program's release into `%LOCALAPPDATA%\Programs\ops-console-tools`. A program with no route shows how to install it
by hand. Links open with `xdg-open` (through `systemd-run --user --scope` under systemd) or Windows' URL handler, Choose
folder uses `zenity` or `kdialog`, or PowerShell's folder dialog, and Terminals default to bash on Linux and `pwsh` (else
Windows PowerShell) on Windows. Every `powershell.exe` the console starts gets no `PSModulePath`.

## Stack

| Layer | Pick |
|---|---|
| Frontend | React 18, TypeScript, Vite, Tailwind CSS, TanStack Query, Zustand, React Router, Zod, xterm.js |
| Backend | NestJS on Node 24, Claude Agent SDK (TypeScript), the Codex CLI's app-server and Cursor's `cursor-agent acp` over stdio JSON-RPC, `ws` WebSocket, MCP TypeScript SDK, node-pty, `playwright-core` driving the operator's Chrome, the `claude` CLI, Zod at boundaries |
| Database | SQLite through `better-sqlite3`, Drizzle ORM and Drizzle Kit migrations |
| Jobs | In-process scheduler, no queue |
| Secrets | The OS secret store (macOS Keychain, Secret Service, Credential Manager) through `@napi-rs/keyring`, masked as `[redacted]` in what leaves the daemon |
| Tests | Vitest, Playwright, Supertest |
| Tooling | pnpm workspaces, Node 24 via mise, Biome for lint and format, esbuild for the daemon and CLI bundles, tsx for development |

## Integration layer

Every outside system is an MCP server or a CLI registered with Claude Code (ADR 0005). A Connector
hands off to the provider's browser sign-in, a secret the console must hold goes to the Keychain,
and the console runs `claude mcp add` in the Claude Code home and every Claude account. Through the Console relay every
run works in the home, so a sign-in Claude Code keeps there serves every Claude account. A hosted server that lets the
console register gets the Daemon sign-in and is registered as the Hosted bridge, so one sign-in also serves CLIProxy and the
own-folder fallback; there the rest keep Claude Code's sign-in per account. A Codex or Cursor run gets the servers a Claude run of
the same kind starts in its own request (`agent/run-mcp-servers.ts`), and the console's own tools through the Console tools
bridge, a stdio MCP Server the daemon serves for that run alone. Fixed reads run the CLIs with no
model turn: `pup` and `aws` for Scans, the hosted Grafana Cloud and New Relic MCP servers for Loki and New Relic Scans (the daemon calls their tools itself, with its own Grafana token or the New Relic sign-in it reads from Claude Code; or, for New Relic with a User API key from the Keychain, New Relic's own API through `connectors/new-relic-api.ts`), `gh`, `glab` and `bkt` for pull requests, a `bkt` repository list (or `git ls-remote`
when the list cannot be read) when looking for a Service's code, and for checks `aws sts get-caller-identity` (AWS), Softeria's `--verify-login` (Outlook, Teams) and a plain read of Jenkins's `/mcp-health`. The `slashdocs` CLI is a Connector's sign-in and has no MCP Server; the Google Connectors register the console's own Google bridge. Judgment work (Verification, Fix, a PR action, Dev tools questions) runs as an
agent Session.

## Backend modules

| Module | Owns |
|---|---|
| `common` | Config, logger, error envelope, paging, session token, daemon address, `/health`, the data folder lock and runtime file, start-up recovery, the start-up queue, the `/ws` hub (the streams `/browser` and `/processes` take their upgrade through it), the git and host CLI process pools, bounded waits, event-loop stall warnings (a window in which the machine slept is no stall: the wall clock against the monotonic clock on every OS, and `kern.sleeptime` on macOS), shutdown timing; the OS helpers (`platform.ts`: opener, folder dialog, program lookup and `.cmd` escaping on Windows), the listening sockets of this machine (`listeners.ts`), the folder of the console's `sudo` wrapper put first on PATH with `SUDO_ASKPASS` while Administrator access is on (`admin-path.ts`), and `POST /daemon/stop`, which writes `stop-requested` and stops the daemon (`daemon-stop.ts`) |
| `db` | SQLite file, migrations, `Store.write` (transaction, then WebSocket events) |
| `auth` | Credential check on every `/api` route (the session token on the daemon's own port, a Device token on the Remote port) and the Scope guard, which holds a Paired device to the Scope each route names |
| `remote` | Remote access (ADR 0003): the Remote port, a second listener on the same app, bound on every interface (`lan`) or on loopback behind `tailscale serve` (`tailscale`); Pairing codes and Socket tickets in memory, Paired devices in `paired_devices`, the `tailscale` CLI adapter; `GET`/`PUT /remote-access`, `POST /pairing-codes`, `POST /pairings`, `POST /socket-tickets`, `/paired-devices` |
| `settings` | Registered keys with schema and default (`session_defaults`, `agent_accounts`, `agent_account_hold`, `account_hub`, `cliproxy`, `pending_resumes`, `restart_continuations`, `updates`, `health_checks`, `hosted_sign_ins`, `repos`, `privacy`, `local_databases_ignored`, `text_generation`); `GET` and `PATCH /api/settings` |
| `scheduler` | Jobs with slots (`monitor-scan` for Datadog and `monitor-scan-<connector>` for each other log source, `monitor-pr-watch`, `monitor-retention`, `privacy-cleanup`); a missed slot runs once at start, in the start-up queue |
| `keychain` | `set`, `get`, `delete` in the OS secret store (the login Keychain on macOS, the Secret Service on Linux, Credential Manager on Windows, where a long value is split across items; `keychain_unavailable` on Linux with no Secret Service), each bounded at 60 seconds and failing `keychain_timeout`, two native calls at a time, values kept in memory and each one read or written passed to `secrets` (`watchValues`), the keys this app holds listed for it (`manifest`); on macOS, the handover of items from the previous version's app, per key, which a read waits for (at most 90 seconds) and which refuses an app that fails its check (`codesign`, real path, bundle identifier); the Keychain wait shown after 10, and a call made while it shows fails at once; `GET /terminals/keychain-wait` and `GET /terminals/keychain-handover`, the state Accounts & Privacy reads |
| `secrets` | The secret values the daemon holds, in memory only (`secret-values.ts`): every Keychain item it reads or writes (`keychain-secrets.ts`: each env var of an `mcp:<name>` item, the whole value of the rest, never `mcp-argv:<name>`), each item in the manifest read once in the background after the Keychain handover, and the secrets the Setup tools hold for a Session; a value that is a JSON object adds the strings under its secret fields instead; a value under 6 characters is skipped. for an env var that holds a credential, its parts a server may print alone are learned too (`header-secrets.ts`): a `Bearer` token, a `Basic` value's encoded credential and the token inside it, and the token inside a bare base64 `<label>:<token>`, parts under 6 characters left out. `maskSecrets` puts `[redacted]` in place of each value as it is, JSON-escaped, URL-encoded and in base64, except in a field that holds one of the console's own fixed words (a Connection's `type`, `access` and `status`, a Connector's id), which keeps it. `MaskSecretsInterceptor` masks every REST answer and error message but the Hosted bridge's token route; `maskFile` masks an attachment or Output file served as text while it streams; `SecretStream` masks text that comes in pieces and holds back an end that could begin a secret |
| `claude-cli` | `claude mcp add`, `remove`, `list`, `get`, `login`, and Claude account sign-in in this browser or by link and code, parsed with Zod |
| `mcp` | Servers registered in the Claude Code home and every Claude account (`.claude.json`: `claude mcp` in the active account, the entry copied into the others) and a Repo's `.mcp.json`; Probe of the active account, kept 5 minutes (another account's when it becomes active, or after 10), after the Keychain handover; add, edit, reconnect (one server alone), disable, remove, and delete (`DELETE /mcp-servers/:name`: a Remove, then every Keychain item, refusal, Removed and Disabled row and check of the server; a Connector's server is refused, and the page has no button for it yet); every server copied into a folder that lacks it, at start, on a change of hub and when an account is added or signs in; the Daemon sign-in of hosted servers (`hosted-sign-in.ts`, one Keychain item each, one refresh at a time), the Hosted bridge that relays to them (`hosted-bridge.ts`) and its token route, Use for every account, Sign in for the other accounts, the servers that refused to register the console (the `hosted_sign_ins` setting), and the Signed-in check (an authenticated initialize and tool list, and a read-only identity tool where the server has one, with the Daemon sign-in's token or the one Claude Code keeps for the run's account or the Claude Code home, read from its Keychain item and never refreshed; the Probe when no token can be read; in memory, 2 minutes on page open; a run asks it first and names the servers that need a sign-in for its account); the `mcp-exec` launcher; the Google bridge, a stdio MCP Server the Google Connectors register, whose tools (`google-tools.ts`) call Google's REST APIs with an access token it mints from the refresh token `mcp-exec` hands it |
| `connectors` | The thirty Connectors: browser sign-in through `pup`, `gh`, `glab`, `bkt`, `slashdocs` or an MCP Server; cancel a sign-in; the MCP Server each registers; install of a missing CLI by the route Integrations uses for it (`program-installer.ts`: Homebrew, `apt-get` or `dnf` through the console's `sudo`, winget or the program's release); checks, where a check's reading counts from when it started, so a check that started later wins over one that ends later, and a sign-in that ended meanwhile wins over both; config, with `customized` saying whether it differs from the defaults, read before masking; Disconnect, which stops the console using a Connector and keeps most of what it holds, and Delete (`DELETE /connectors/:id`), which removes its MCP Server from every folder with Claude Code's sign-in there (unless a connected Connector shares it), its Keychain items, its config and its check history, and revokes nothing at the service. Slack registers `slack` with the OAuth client of the Slack app its pane picks: Claude's, the default, or the operator's own by client ID, with PKCE and no client secret. Vercel, Cloudflare and Stripe are hosted servers with nothing to fill in; Vercel's sign-in stays Claude Code's. Jenkins takes a URL, a username and an API token, which ride as a Basic header through the launcher and `mcp-remote`. Google Docs, Sheets, Drive and Gmail sign in through the console's own Google OAuth client and register the Google bridge; Gmail asks only `gmail.readonly` and its bridge tools only read. OpenTelemetry logs has a Log folder, chosen in the OS's folder dialog, in place of a sign-in. CloudWatch logs has an AWS profile chosen from the profiles on the machine, a region and Log groups; it signs in with `aws login` or `aws sso login` and the daemon calls `aws`. Its pane and AWS's can add an IAM Identity Center profile, which the daemon appends to the AWS config (`connectors/aws-sso-profile.ts`). It registers no MCP Server, and at start the daemon removes the `cloudwatch` server earlier releases registered, matched by its command, from every folder; a Session reaches CloudWatch through AWS's server. Loki logs signs in to Grafana Cloud through the daemon (the MCP SDK's OAuth client, a loopback page for one callback, the tokens in the Keychain), picks a Loki data source, registers Grafana's MCP Server for the agent and has the daemon call its tools. New Relic logs has a Region, signs in through Claude Code to the MCP Server of that Region, picks an account, and has the daemon call the server's tools with the sign-in it reads from Claude Code's own item in the Keychain and never refreshes; with a User API key from the Keychain it calls New Relic's own API instead (`new-relic-api.ts`). AWS has its own profile, the AWS MCP Server's region and a default region, signs in as CloudWatch logs does, reads `aws sts get-caller-identity` for its check, and registers AWS's proxy (`uvx mcp-proxy-for-aws-cli`), with `--read-only` when the operator turns off "Let Sessions change AWS" (on by default). Azure DevOps has an organization and a sign-in choice, and registers Microsoft's server (`npx @azure-devops/mcp`): on Microsoft sign-in the server signs in itself on the first call, and on the token route the launcher hands it the token from the Keychain. Outlook and Teams each run Softeria's server's own device code sign-in with that app's preset (`npx @softeria/ms-365-mcp-server [--org-mode] --preset outlook|teams --login`, `connectors/microsoft-365.ts`), in org mode for a work or school account (Teams always; Outlook unless the operator chose a personal account), show its code and link in the pane, check with `--verify-login`, sign out with `--logout` at Disconnect, and register the server with env naming the Connector's own token files (`MS365_MCP_TOKEN_CACHE_PATH`, `MS365_MCP_SELECTED_ACCOUNT_PATH`, under `ms-365-mcp-server/ops-console-<app>/`): the server keeps the tokens in its own encrypted file, one per Connector |
| `connections` | Connections and their Access Levels; each Connection type's Recipe (`launch.ts`) beside the shared Connection type catalog; the Server install state and install on demand (`connection-types.service.ts`, `server-installer.ts`, `GET /connection-types`, `POST /connection-types/:id/install`); checks, through one kept server per Connection for 5 minutes; secrets via Keychain, `secret_stored` from memory; which Connection a run's MCP call went to, and a check again when a call to it fails; a save or edit with an Access Level the type does not allow is refused with the type's reason |
| `repos` | Repos: import by path or the Finder's folder dialog, clone from an https or ssh address into the saved Clone folder (`POST /repos/clone`, stopped when the browser stops waiting), rename, remove; local git reads, clone, stash, worktrees and checkout; a branch list answers from the last fetch and asks origin after, once a minute at most, then sends `repo.branches_changed` when a branch came or went; each Repo's host and `owner/name` read again from `origin` at start and in the background after a list (at most once a minute), and mapped to the Git host's new owner when the host renames one (`origin` is never edited); a Repo's branch and changes come from one `git status`, kept 10 seconds, eight Repos at a time; the Project file (`project-file.service.ts`: `ops-console.json` read from a folder or a commit, the Repo's own Actions, the Submodules choice by tier, sparse patterns, the Worktree layout commands run one per Repo with ten minutes and their approvals by SHA-256 in `layout_command_approvals`, the Repo's icon, and the repositories inside a plain folder for `POST /repos/folder-imports`) |
| `agent` | Sessions and their kinds, runs through each agent's Agent driver (`drivers/`: Claude Code's, Codex's, Cursor's and the harness driver, the stdio JSON-RPC client Codex and Cursor share, the Console tools bridge; see Agents and drivers), a Session's move between agents and the handoff (`handoff.ts`), the `PreToolUse` hook that writes each call's Action Log row, Claude Code's edit and command prompts turned into Approvals in every Access mode but Full, run recovery (Automatic retry, the Silence watchdog, the Restart carry-on, the follow-up that names unresumed subagents, one subagent's Resume at `POST /sessions/:id/subagents/:taskId/resume`) and Resume at reset (`resume-at-reset.ts`, the waiting Sessions in `pending_resumes`), streaming parts, transcripts, message interceptors; stop a run, edit the last message with its files and skill or delete it (file edits rewound; a delete cuts the transcript before the prompt into a new SDK session id), attachments, output files, the console's in-process MCP server `ops-console` with its tools (`open_pull_request`, `join_repo`, `spawn_sessions`, `run_integration`, `save_file`, `query_new_relic`, `submit_*`, `browser_*`, `start_process`, `process_output`, `stop_process`; `session-tools.ts`; the Setup tools, `setup-tools.ts`), and which MCP servers a run starts (`mcp-scope.ts`); `run_integration` runs the integration CLIs in the daemon, as the operator; every tool call of a run kept with its time (`run_steps`), each subagent (`run_agents`, with the Agent call that first started it, so a subagent resumed in a later run of the Session keeps its cost under it), each run's cost (`run_usage`) and its Run outcome with the exact error of a failed one (`run_outcomes`), pruned after 90 days (a prune that frees 5% of the file or 20 MB rebuilds `state.db` once no run is going) and kept when the Session is deleted; the Usage history (`usage_daily`, `run_daily`), added to as each run ends, never pruned and never deleted with a Session; the failures list (`/agent-runs/failures`) and run insights (`/agent-runs/insights`); run health, slow and failure reasons, stages and time split read from them; the message queued behind a run; a skill message, which hands the run its skill; the `/` and `$` menu data (`/skill-menu`) |
| `triggers` | The five Trigger skills (each carries its work's steps in order) and the console's lines for each Trigger (shared rules on evidence, data, Connections and git) (registered by `agent`) |
| `skills` | Custom Skills, the Built-in skills in their Skill packs (a catalog in code, the installed packs in `state.db`), the Default skills, the `/skills`, `/skill-packs` and `/skill-menu` routes, and the Project skills read from a Repo's folder for the menu (registered by `agent`) |
| `accounts` | Agent accounts of the seven agents and their sign-ins (`sign-in/`, one per agent in `AgentSignIns`: Claude Code through `claude auth login`, Cursor through `cursor-agent login`, the rest through the console's own sign-ins, DeepSeek by API key), the harness agents' routes behind the Console relay (`harness/`), the switching between accounts and agents (`switchAfterRejection`, `switchAcross`, `carrierFor`); Claude accounts, their usage (read on a timer and on the operator's Refresh through `/agent-accounts/usage-reads` and `/agent-accounts/:id/usage-reads`), Auto-switch, Smart usage, the threshold and the second pass; a removed account's id, email and label (`removed_claude_accounts`), so its earlier usage still reads by its email; the Claude account hub: the Console relay (`console-relay.ts`; its state at `GET /relay`, Try relay again at `POST /relay/retry`), or CLIProxy while it is on, with no setting between them. With CLIProxy on, every agent's runs go to its loopback address with the API key from the Keychain and switching pauses. Account usage is served by `/agent-accounts/usage` |
| `action-log` | Writes a row before any outside action; Approvals (Claude Code's own prompts, which expire when the run stops); redaction of secret-looking text by pattern (`redact.ts`) |
| `workspace` | `repo`, `pr_review` and `anonymous` Sessions; each `repo` Session in a git worktree of its own under `session-worktrees/` in the data directory, made at once from the default branch as last fetched and moved to origin's newest in the background; a Session's diff read from its worktree, and a `repo` Session following the branch its worktree is on; branch checkout with stash, in the worktree; a Session starts on any branch (one the Repo's own folder holds starts detached at its commit; a branch only `origin` has is fetched; a new name is made at the newest default branch); commit, push and open-folder routes of a Session; `join_repo` and `spawn_sessions` for Anonymous and `repo` chats; the file list behind the composer's `@` menu (`/file-menu`); pull requests, their commits and a conflict check, comments, approve, request changes and the operator's merge through the Git host adapters (`gh`, `glab`, `bkt`); the PR Session (Address comments, Check replies, Review PR): one `repo` Session per pull request in a detached worktree, made by the first press and moved to the head commit, fetched from `origin`, before each later one; each press starts a Round that ends in one console tool call (`submit_thread_results`, `submit_reply_verdicts` or `submit_review`) that the daemon turns into the commit and push (Address comments only), the replies and resolves, or the review's findings and summary comment, as the operator; a review also records the commit it read and the target branch commit it compared with; Pull request opening: the console pushes a `repo` Session's branch and opens its pull request on the Git host, for a click in the Session header (the text is drafted at once from the branch's commits, with no agent run) and for a Fix's PR stage; the base check and the push run side by side; stored secrets masked in every pull request title and description, commit message, reply and review comment the console posts |
| `monitor` | Services, Routes, Scans and Alerts, read through one reader per log source (`pup` for Datadog, OTLP files, `aws` Logs Insights, Grafana's and New Relic's MCP tools or New Relic's API; a few searches at once); each source's Scan schedule; retention of Alerts, Scans and Alert events; finding a Service's code; the Alert's Session; Verification and Reports; the operator's Review; the Fix from branch to merged PR |
| `browser` | A Session's Browser panel: the operator's Google Chrome (`OPS_CONSOLE_CHROME_PATH` names another) run headless through `playwright-core`, refused with "Google Chrome has an update waiting" while Chrome's app names a framework version not on disk or a launch died for a missing library (`browser-options.ts`), one Chrome and profile folder (`browser/<session>`) per Session, started with its first tab and stopped after 10 idle minutes; tabs in memory; the page streamed as binary JPEG frames (quality 60, every screencast frame, with the pixels of the page's size times the viewer's pixel ratio) over `/browser/:tabId`, each frame acknowledged to Chrome once the socket took it, viewer sizes taken one per frame Chrome draws (the newest wins), with input sent back (keys carry Chrome editing commands, so a Mac's shortcuts act as in Chrome; copy and cut read the page's selection or the focused field's range with `Runtime.evaluate` and answer with `clipboard`; `paste` and `compose` insert text, and a file goes to the focused file field or is dropped at a point with `Input.dispatchDragEvent`; `page-transfer.ts`); the outside hosts a page called; the agent's `browser_*` tools (`browser_open`, `browser_snapshot`, `browser_screenshot`, `browser_click`, `browser_type`, `browser_press`, `browser_scroll`, `browser_evaluate`, `browser_console`, `browser_network`), held to loopback pages; the Inspector's relay on `/browser/:tabId/devtools` (`inspector-relay.ts`: a CDP session of its own per window, a method allowlist, stored secrets masked in every message to the window, at most three windows per tab, closed with the tab, the Session or the daemon); the Element pick (`element-picker.ts` and `element-capture.ts`, on the tab's own CDP session: a viewer in pick mode sends `pick` messages over `/browser/:tabId`, the daemon finds the node with `DOM.getNodeForLocation` plus the page's scroll offset, outlines it with `Overlay.highlightNode`, which shows in the screencast, and on a click reads it with one function run on the node, the accessibility tree for role and name, `redact` over every string, and a `Page.captureScreenshot` clip for the crop, sent back as `picked` to the clicking viewer only) |
| `processes` | Session processes: commands the daemon runs as the operator in a Session's worktree through node-pty, kept in `session_processes` and in memory, streamed over `/processes/:id` in 8 ms batches with stored secrets masked; the login environment, read once from the login shell and kept until an rc file changes (`login-env.ts`); the scan for Local servers (`lsof` on macOS, `ss`, `lsof` or `/proc` on Linux, `Get-NetTCPConnection` on Windows, shared with the process table, which is `ps` or the CIM process table); with Administrator access on, the console's `sudo` folder first on each process's PATH and `SUDO_ASKPASS` set, after the login shell's rc files (`shellArgs`); a Session's `package.json` scripts; the agent's `start_process`, `process_output` and `stop_process`; a Repo's Actions (`project-scripts.service.ts`): the Setup script when the workspace makes a worktree (holding the first run with `async: false`), the Settle script one at a time after `stopOnSettle` processes stop, a run from `/sessions/:id/actions/:id/runs` or the script menu, a preview opened in the Browser panel, and the Setup script's state in the agent's note |
| `devtools` | The earlier `devtools` Sessions, which open and run but cannot be made: their working folder and the instructions that make the agent hand over Results and a Comparison |
| `updates` | The newest GitHub release, the version record (`update.json`), install through `install.sh`, auto-update, the wait for running agent runs |
| `health-watch` | Checks of Connections, Connectors and MCP servers on a schedule per area (`health_checks`: every 30 minutes to 24 hours, or off; Connections 2 hours and Integrations 1 hour by default), two at a time, the operator's own check going first; an item that reads `fail` is checked again after 1, 5 and 15 minutes, in the same two places; a clock jump means the machine slept, and once it has stayed awake 60 seconds every area that is not off runs once; every `connection.checked` kept in `health_checks` (a `connection.checked` of the same answer within 30 seconds is one row; 90 days kept); sends `health.changed` once when an item breaks or recovers; `GET /health-watch`, `POST /health-watch/:area/checks` |
| `setup-tools` | The Setup tools of a Session message in any Session but a PR Session, each run at once: Connections (`test_connection`; `save_connection` and `update_connection`, each with `check` on by default, which saves only after one real read succeeds; `delete_connection`, `check_connection`, `list_connections`), `find_local_databases`, Connector and MCP Server tools, local file, folder, URL and Keychain reads with secrets swapped for Secret placeholders, and `request_secret`; the per-Session Secret placeholders held in daemon memory, each value also passed to `secrets`; and the Masked field routes `GET` and `POST /sessions/:id/secret-requests` |
| `diagnostics` | Settings › Diagnostics, part of `AppModule`: the latest 2,000 daemon log lines (the logger keeps them, masked), a Trace span per `/api` request (Express middleware in `daemon.ts`, named by route pattern, `/api/diagnostics` left out) and per agent run and Scan (from the hub's events), 5,000 kept; the daemon's process tree read every 5 s (15 s on Windows) through `ps` or CIM and kept an hour, kinds sorted from command lines that never leave the daemon; `SIGINT` or `SIGKILL` to a process under the daemon after a fresh read matches pid and start time; OTLP/HTTP JSON export of spans and log lines every 10 s to URLs from `OPS_CONSOLE_OTLP_*`, `OTEL_EXPORTER_OTLP_*` or the `otlp_export` setting, headers from the environment only; routes under `/diagnostics` |
| `privacy` | What the console keeps on this machine and how to delete it: sizes by kind (`du`, live, or summed in Node on Windows), deleting Sessions with everything saved for them (`ended`, or `all`, which stops the runs first), clearing folders no Session holds, clearing resolved Alerts' sample log lines then rebuilding the database, and a daily pass for the two choices in the `privacy` setting; served at `/privacy/storage`, `/privacy/sessions/delete`, `/privacy/leftovers/clean` and `/privacy/monitor/compact` |
| `machine` | The gates behind On this machine in Settings › General: Full Disk Access (macOS only) and Start at login, served at `/terminals/disk-access` and `/terminals/start-at-login` (read on every OS; `PUT` turns the systemd unit or the scheduled task on or off on Linux and Windows); Administrator access (`admin-access.ts`, `GET` and `PUT /machine/admin`, the `sudo` wrapper and askpass helper in `admin-bin` on Linux and macOS, the elevated task on Windows, the note a run is given, and the stored password checked again at most once a minute); and the Local tools the machine has (Docker, kubectl, Helm, Terraform, OpenTofu, AWS, gcloud, az, nginx, with the nginx log folder from Homebrew's folders or `/var/log/nginx`) and the Connector programs (`pup`, `gh`, `github-mcp-server`, `glab`, `bkt`, `slashdocs`, `uvx`, `npx`, `brew`), found on the login PATH and each OS's usual folders and served at `/machine/local-tools`, with Install by the program's route on this OS (`package-manager.ts`: Homebrew on macOS; on Linux Homebrew only where the operator has it, else the distribution's `apt-get`, `dnf` or `pacman` (named by `/etc/os-release`) through the console's `sudo` while Administrator access is on, else the vendor's own checksum-checked build into `~/.local/bin` (AWS CLI v2 from its signed zip, checked in `openpgp.ts`); winget, else the release, on Windows; by hand otherwise), the vendor's commands for this OS, CPU and distribution to copy, its last lines, the end and a failure sent as `local_tool.changed`, one install at a time with the rest queued, and the installed program probed again alone (the agent's note is written here and handed to `agent/local-tools-note.ts`); and the databases found on the machine, in Docker containers (`docker ps`) and as installed servers (the listeners `common/listeners.ts` reads), served at `/machine/local-databases` with `scan` and `ignore` routes, the ignored keys kept in settings, and read by the agent's `find_local_databases` |
| `maintenance` | The machine under the daemon (`MaintenanceModule`): resource levels read every 5 seconds (PSI and `/proc/meminfo` on Linux, `kern.memorystatus_vm_pressure_level` on macOS, load and free disk everywhere) graded with hysteresis in `shared/maintenance.ts`; Keep awake, a sleep inhibitor child process (`caffeinate`, `systemd-inhibit`, PowerShell) held while a run works that waits on no one, and 60 seconds after; Reclaim, which holds new runs, pauses those going, rebuilds `state.db` with `VACUUM` on disk temp files and plays the paused runs again; `GET /maintenance`, `POST /maintenance/reclaims`, `maintenance.changed` |

`agent`, `triggers`, `skills`, `accounts` and `action-log` are one Nest module (`AgentModule`); `main.ts` lists the others.
`secrets` is no Nest module: `app.module.ts` registers its interceptor for every route, and `daemon.ts` starts its
Keychain reads and clears its values on stop.

## Frontend areas

| Folder | Holds |
|---|---|
| `app` | Sign-in gate with the restart panel while an update installs, the Desktop app's Window bar (`window-bar.tsx`), sidebar with New Session and Search at the top and two footer cards: the Activity card, which opens the Activity page, its arrow the running tasks tray (`running-tasks.tsx`), and the account card (a rail gauge when the sidebar is folded), which opens the Usage page, its arrow a popover of every account's usage (`sidebar-usage.tsx`; both popovers open beside the sidebar through `sidebar-popover.tsx`), the Keychain wait banner, the update card, version panel and "Updated to" notice, page shell and routes (each page's code loads when its route opens), theme store (Light, Dark or System; the tab's favicon follows the theme drawn), the Display size each browser keeps (`ui-store.ts`), the remembered page address |
| `lib` | API client (a few large lists check only their first and last items), TanStack queries, `/ws` live events and the waits on them, session token, Remembered view storage, sorting, the notification sounds, clipboard copy |
| `monitor` | Monitor page: a header with how the Scans went (a source with something to say opens its detail), the range, HTTP status codes and the Scan button; one tab per log source after All sources, each with its open Alerts by tier; the alerts table (100 rows at a time, a search, Trend bars, Freshness); the Alert drawer, over the right of the page and widened by dragging its edge, with Samples, Reports, Review and Fix; the log source label on each Alert and Service |
| `settings` | Settings page: the tabs in t3code's groups (`tabs.tsx`: General, Appearance, Chat, Diffs & pull requests, Keybindings, Notifications; Agents; Code; Access; More), each tab's pane, and the redirects from old addresses: an old tab or a section General held (`movedSettingsAddress`), and the old `/agents` and `/agent-runs` addresses (`old-addresses.tsx`) |
| `activity` | Activity page (`/activity`): the Runs, Failed runs and Insights tabs in a strip, with the runs' own buttons beside them |
| `usage` | Usage page (`/usage`): what each Agent account spent, the view in `agents/account-usage-view.tsx` |
| `agent-runs` | The views the Activity page shows: Runs (run health, why a run is slow or ended, time split, the timeline with a sticky axis, named lanes, an idle band and pinch zoom, steps, the Queued message), Insights over a range (each figure against the range before, per-day lines, cost by model, busiest Repos, tools, latest failures, every split), and the Failures table, each row linked to its Session; a removed Claude account named by its email with a Removed chip; the Running tray with Resume on each interrupted subagent and the Resume at reset line (Resume now, Don't resume); the health and pairing Desktop alerts (`alerts.ts`), which on a click bring the console's tab to the front and open the page they are about |
| `notifications` | Session notifications: the gate over Session events, sounds, In-app notification toasts, system notifications and the Notification badge, the background and open-Session live regions, the window title, and their Settings sections |
| `browser` | The Session's Browser panel (tabs, toolbar, the drawn page, device menu, Local servers), a tab in a window of its own (`/browser-window/:sessionId/:tabId`, opened from the toolbar, a second viewer of the tab, the panel holds a placeholder for it while it is open), the Inspector (Inspect docks DevTools in the panel, under the page or beside it, in an iframe of `/devtools-frontend/devtools_app.html?ws=<host>/browser/<tab>/devtools`, or opens that address in a popup window; `InspectorLayout` keeps the page in its own area so its Fill size follows; Chrome's DevTools built by `scripts/devtools-frontend.mjs` into `frontend/public/devtools-frontend`; `devtools-socket.js` runs ahead of it and adds the token to its socket from local storage), the Terminals dock (an icon-first bar: the selected process, New terminal, a scripts and folder menu, Split, Restart, Delete (a running process is stopped first), Maximize and Hide; a Delete on each row of the list; one xterm per Session process, a Split showing a second shell beside the first, a list of processes on the right once there is more than one, a drag handle for its height), the header buttons, and loopback links in the transcript that open in the panel; the toolbar's icon buttons (no menu), keys, paste and input-method text in `PageStage` (a hidden textarea holds the focus, so the operating system's input method has a field to type into; `input.ts` encodes keys and the editing commands of a Mac; a `clipboard` message is written with `navigator.clipboard`), and pick mode in `PageStage` (the pointer sends `pick` messages and not mouse ones; a pick goes to `element-picks.ts`, which keeps it in local storage under the Session until the composer takes it, so a tab's window reaches the console page's composer; the composer's `picked-elements.tsx` attaches the crop through the attachment upload and adds one `<picked-element>` block per pick to the message, which the transcript draws as a card) |
| `workspace` | Sessions page and Pull requests page: the Sessions inbox (Needs you, Running, Idle; filter tabs, Repo picker, + New with a Repo and branch picker), the pull request list grouped by next step (project picker, Mine, Others and All; GitLab's open on GitLab), a pull request's page (Overview, Files changed and Commits tabs; Overview and Commits have a sidebar of folding sections with the checks, five merge checks, people, threads and Sessions, and the conflict box; Overview's Activity lists events and threads as cards with their code, each with Check reply and Address comment; Files changed drops the sidebar for a file tree, a Comments menu and a Sort menu), files with Expand all and Collapse all, the PR Session and its Round in the Sessions section, the Session card (a side panel with the Session's pull requests and its subagents under Lineage), the Session's Changes panel, Copy and Fork from this response under each finished agent response (`SessionForks` slices the transcript at the next operator message and gives the new Session its own SDK session id), side chats as a tab of the right panel and under Side chats in the Session panel (`side-chat-pane.tsx`, `side-chats.ts`; the daemon's `SideChats` copies the Session's transcript, and `SessionKinds` gives a side chat its Session's folder), the selection toolbar on an agent reply (`selection-actions.tsx`), the subagent row above the composer, the Sessions list's hover card with each Session's pull requests, the Open pull request form, the Repos chip, the queue as a card on the composer's top edge (Send now, Edit in the composer and Remove; `queued-edit.ts`), the prompt stash and its menu (`prompt-stash.ts`, `composer-stash.tsx`), prompt recall (`prompt-recall.ts`), the recent-Session switcher, the find bar, attachments, the message box both the composer and the edit of the last prompt use (`message-box.tsx`, `edit-prompt.tsx`), Delete on the last prompt, copying a sent message with its files, skill and picked elements (`copied-message.ts`), output file chips on the turn that wrote them, the composer's `$` skills, `/` commands, `@` files and `&` Repos menus, the batch card of a `spawn_sessions` call and the skill chip on a skill message |
| `keybindings` | The dispatcher: one keydown listener sends a press to the newest handler of the last rule whose key and `when` clause match and whose command something on the page runs; a handler that returns false passes the press on (`commands.ts`, `match.ts`). Views register handlers with `useCommand` and tell clauses what they show with `useKeybindingContext`. F6 focus areas (`focus-areas.ts`). The registry, default rules and `when` parser are in `shared/src/keybindings.ts`; the daemon's `keybindings` module keeps `keybindings.json` |
| `devtools` | The Result and Comparison tables a Session's transcript draws; `/devtools` redirects to the Sessions page |
| `connections` | Connections page: every Connection with its status and Check, Edit and Delete; the New Connection picker (Categories with counts, search, Import from URL, the type grid with each Server install state) and the Connection form with the install bar |
| `integrations` | Integrations page: Connectors and MCP Servers, each with its Connect, Cancel, Check and Disconnect, a Connector's Delete with a confirm that says what goes and what stays (`integration-delete.tsx`), the sign-in hand-off pane, the Slack app picker, the Jenkins URL, username and token fields, the Azure DevOps organization and sign-in choice, Outlook's Microsoft account choice, Microsoft's device code with its link, and one pane per log source (the Log folder picker, the CloudWatch profile, region and Log group pickers, the AWS profile, two regions and write switch, the form that adds an IAM Identity Center profile to both, the Loki data source picker, the New Relic Region, account picker and User API key field); On this machine, with each program's Install, the installer's lines as they come and a failure's last line with Try again |
| `health` | The check strip, the problem banner and the history stripe at the top of Integrations, the failing and Recovered pills, and the interval picker |
| `repos` | Repos page: the Add a repo section (a folder from the Finder dialog, or a Git address cloned into the saved Clone folder, with advice when git refuses), and the imported Repos as a card grid with a filter, four cards across the full width and three with the sidebar folded; each card's Project file line, icon, Actions dialog and Worktree layout approval |
| `privacy` | The privacy half of Settings › Storage & privacy: what the machine keeps by kind, the four Clean up now rows (each asks first, delete-all asks for the word DELETE) and the two Clean up by itself choices |
| `triggers` | The skill a job followed ("Followed <skill>") and the tag that names where a skill comes from |
| `skills` | Skills page: Discover first (Skill packs, Install and Uninstall, each pack's skills read-only in one list, the Ops Console pack's with the five Trigger skills, each tagged with the button that runs it) and Yours (Custom Skills and their editor, with New Skill); unsaved edits kept as a Remembered view |
| `agents` | Accounts & Privacy page (the Accounts, Usage and Privacy tabs; accounts as two-line cards with Refresh all and each one's Refresh, Auto-switch, Smart usage and the threshold, sign-in by link, the Claude account hub with the Console relay's check and fallback notice and CLIProxy, Defaults for new sessions, Display with the Display size, Notifications (from `notifications`) with Session notifications, In-app notifications, the volume, the health alert, its status and a test alert, Screen reader, On this machine), Session transcript, model, effort and Access mode chips, Approval prompts, the question panel, the Masked field card, the notice for a Connection the Session used that now fails, stop run, Report rendering |
| `mcp`, `components/ui` | MCP status labels and a hosted server's sign-in section (Use for every account, Sign in for the other accounts); shared controls, the folding card title, the side panel that folds to a rail, the job pathway and live timers, and the Tip layer that shows every element's `title` as a styled Tip on hover and keyboard focus, the code block with its copy icon, each product's mark (`brand-icon.tsx`), the one Markdown renderer (`markdown.tsx`, `markdown-parse.ts`) for pull request text and comments, messages, Reports, questions and the Viewer, which keeps raw HTML after DOMPurify sanitizes it (http, https and mailto links, http and https images, no script, style or `on*` handler), and the Viewer (`viewer/`: pinch zoom and drag for an image, a Mermaid diagram, a table and text, an HTML preview through its pinch forwarder, and a zoom bar for HTML and PDF) |

**Rendering and loading.** The Session's composer holds the draft, so a key redraws the composer and not the conversation. Messages are memoized and the older ones carry `content-visibility: auto`; the Markdown parse is kept per text. The conversation map reads which messages are in view from an `IntersectionObserver`. A pull request file with a long diff draws its lines once it nears the screen, and the Dropdown draws at most 100 options. A sent message shows in the transcript at once and the composer empties at the click; the daemon's copy replaces it on the next read. An edited prompt takes the old one's place at the click and holds until the transcript has it. Opening a Session, and the first key in its composer, ask the daemon to start the agent (`POST /sessions/:id/warm`) at most once a minute. The build splits React, the router, TanStack Query and Zod into vendor files; xterm loads with the Terminals dock.

**Guardrails.** `biome check` runs the plugins in `tools/biome`, which fail a mutation callback that returns `invalidateQueries`. `backend/test/perf-budget.test.ts` holds every plain list to a time and size budget on a busy store.

## Data flow

**REST.** Every `/api` call carries `Authorization: Bearer <token>`. Bodies and responses are Zod
schemas in `shared/`. `ops-console open` passes the token in the URL fragment; the UI moves it into
local storage and drops it on `unauthorized`. Any number of browsers on the machine that hold the token work at once
on the one daemon (`ops-console open <app>` signs another browser in): each keeps its own Remembered view, and `/ws` events reach all of them.

**WebSocket.** `/ws` sends server-to-client events only, with the token as the second subprotocol.
`Store.write` runs one transaction and sends its events after the commit; `Store.emit` sends an event with no state change behind it. A run's `session.output` goes out at most every 100 ms, each changed part whole; a text over 8,000 characters goes out every 400 ms and one over 32,000 every second. A client with over 1 MB waiting to send gets only the newest `session.output` of each part until its queue drains; every other event goes out in order. The UI turns each event into
query refetches, batched over 40 ms. A `session.output` event puts its part into the cached transcript; the transcript is read again only when the part cannot be placed (a part before it is missing) and when the run finishes. A run's steps and edits read the Session's diff and the run list at most every 4 and 5 seconds, `session.updated` the Session lists and the diff every 1.5 seconds, and the pull request lists every 5 seconds. Pages poll nothing else while an event covers them: the Accounts page reads its lists every 10 seconds, every other page every minute. The socket reopens after a drop and the UI reads every query again. Events (`shared/src/ws.ts`):

- Settings and agents: `settings.updated`, `update.changed`, `local_tool.changed` (a program's row on On this machine while it installs), `session.output`, `session.finished`, `session.updated`,
  `approval.requested` and `approval.decided` (Claude Code's own edit and command prompts, in every Access mode but
  Full, and in Full too while the Interaction mode is plan), `secret.requested` and `secret.settled` (a Masked field asked for and answered), `action.logged`,
  `account.updated`, `account.removed`, `account.switched`.
- Integrations: `connection.checked` for MCP Servers, Connectors and Connections; `connection.removed` when a Connection is deleted; `connection_type.install` on each line a server install prints and when it ends; `health.changed` when a scheduled or manual check turns a working item into a failing one or back.
- Keychain: `keychain.wait_changed` when a call has waited past 10 seconds, and when the wait ends; `keychain.handover_refused` when the handover was refused.
- Browser and processes: `browser.tabs_changed`, `browser.servers_changed`, `process.changed`, `process.removed`.
- Sessions and pull requests: `repo.branches_changed`, `pull_request.refreshed`, `pull_request.commented`, `pull_request.reviewed`, `pull_request.action_changed` (a Round started, ran, or submitted).
- Skills: `skills.changed`, when a Skill is created, edited or deleted, or a Skill pack is installed or uninstalled.
- Monitor: `scan.started`, `scan.finished`, `alert.detected`, `alert.updated`, `alert.regressed`,
  `verification.stepped`, `alert.verified`, `alert.reviewed`, `fix.advanced`, `alert.resolved`.

`/browser/:tabId` (frames out, input, paste, compose and pick messages in, a picked element and the copied text out), `/browser/:tabId/devtools` (the DevTools protocol, to the Inspector) and `/processes/:id` (output out, input in) are streams behind the same token check.

**Masking.** A password or credential the console stores in the Keychain, and a secret the Setup tools hold for a Session,
read `[redacted]` in text that leaves the daemon for the operator or a Git host (ADR 0004). A field that holds one of the
console's own fixed words keeps it, so a stored secret such as `postgres` leaves a Connection's type alone. `secrets` learns a value when the
daemon reads or writes its Keychain item, and once the Keychain handover is idle it reads every item in
`keychain-manifest.json`, one at a time, so a value nothing has used yet is masked too; a read refused or timed out is
skipped until something reads that item. Masking runs at each way out: `MaskSecretsInterceptor` on REST answers and error
messages, the `/ws` hub on each event (a listener inside the daemon gets it as it was), the Inspector relay on each
message, `SecretStream` on the Terminals dock's output (an end that could begin a secret waits 25 ms for the rest, and
the replay for a viewer that opens late is masked again), `maskFile` on an attachment or Output file served as text, the
logger on each line of the daemon log, and the Git host writes on the pull request text, commit message, replies and
review comments the console posts. It blocks nothing: the call that printed or sent the value has run. A screenshot or a
frame of the Browser panel, a binary file, Claude Code's transcripts and `state.db` keep a value as it is, and a call the
agent makes itself, such as a `curl` or its own `gh` comment, sends it as it is.

**Start-up recovery.** Before the port opens: Sessions left `working`, `waiting_input` or
`waiting_approval` fail and their Approvals expire; a running Report, Fix or Scan fails (`interrupted`), and every
scratch copy is removed. Any folder left under `pr-scratch` is removed after the port opens, Keychain items of retired log source sign-ins are deleted, and the `cloudwatch` MCP Server earlier releases registered is removed from every folder.

**Start-up queue.** The daemon is one thread, so work a start would begin all at once waits its turn: the first MCP
Probe, the first usage read and CLIProxy check, the sweep of leftover Skill folders and the scans and jobs a stopped
daemon missed. Each service adds its task in `onApplicationBootstrap`. Three seconds after the port opens the queue runs
them in the order added, two at a time with a second's rest after each, so the page's first requests are answered
before any of it begins. A task that fails logs a warning and the rest go on. Tests open the queue at once.
Playwright loads with the first browser tab, not at start. The sidebar badge counts open Alerts from the
`alerts_summary_idx` index alone.

**Scheduler.** `monitor-scan` (Datadog) and `monitor-scan-<connector>` (each other log source) run on a 6-hour grid from that Connector's daily scan time and
start a Scan of every Service of that source for each Check interval whose slot came due. `monitor-pr-watch` reads
the PR of every `pr_open` Fix every 5 minutes and after each pull request list refresh: merged resolves the Alert,
closed abandons the Fix. Claude account usage is read at start and every 5 minutes on its own timer, and the update
check and `health-watch` run on their own timers too (`UpdatesModule`, `HealthWatchModule`); the agent's retention sweep runs daily. `monitor-retention` runs daily and after a Scan, at most hourly (see Monitor).

**Monitor.** A Scan reads failing logs through `pup`, from the OpenTelemetry Log folder's OTLP JSON files (read only, 100 MB per Scan, newest first), from CloudWatch Log groups through `aws` and Logs Insights (JSON lines only, at most 10,000 Samples per Log group, 5 minutes per query), from Loki through Grafana Cloud's MCP server or a Loki's own HTTP API, whichever the active Setup uses (`monitor/loki-http.ts`; JSON lines, 100 lines per call, paged to at most 5,000 Samples per Service), or from New Relic through its MCP server and NRQL (at most 5,000 Samples per Service), groups them by Fingerprint into Alerts with up
to 25 redacted Samples, and records each Route's state. The Scan is stored 25 failure groups at a time, with a turn of the event loop between, so a large Scan never holds the daemon. After a Scan the code finder looks, two Services at a time, for
each Service with no code it did not look for in the last week (`services.code_looked_at`): an imported Repo of the same name, a git folder of that name next to one,
then the imported Repo whose tracked source holds the Service's Route paths (`git grep`, tests and docs left out; a tie is left unlinked), then a repository of that name on a connected Git host, read from one list of the Bitbucket workspace's repositories rather than one `git ls-remote` each. The operator starts a Verification; it runs in
the Alert's Session, a `repo` Session in the Service's Repo or an `anonymous` Session holding a
clone of its Git URL. Its runs work in a scratch copy: a git worktree of that code at the newest
commit of the Repo's default branch, fetched from origin first (the local branch when origin cannot be reached),
under `scratch/` in the data directory, removed once the Report is ready. The Report also
goes to a Markdown file in the log source Connector's reports folder. Confirming the Report starts the
Fix in the same Session, in its worktree and in a new conversation, stage by stage (branch, skill, PR). The branch is
`fix/<slug>`, from the same default branch, and the Fix makes no Jira issue. Before it pushes, the PR stage checks the Fix branch for a commit beyond its base; with none
it opens no pull request and fails the Fix with the agent's reason.

**Alert list and retention.** `GET /alerts` lists the Alerts not resolved or dismissed, without the Alert's source query and with `log_line` cut to 300 characters; the detail keeps both whole. `scope=closed` lists the resolved and dismissed ones a page at a time (`limit`, `cursor`), and the Monitor reads them only once the operator ticks Closed. `GET /alerts/summary` counts the open ones. An open Alert that no Scan has seen for 14 days is resolved with an `auto_resolved` Alert event; a failing Scan later reopens it as a Regression. Scans, their Route results and Alert events older than 30 days are deleted in small batches, except the newest `ok` Scan that read each Service and the events of an Alert a Verification or Fix is working on. The Action Log is never pruned.

**Prod parity.** The Alert read carries Freshness (`last_scanned_at`, `scan_overdue`) and `awaiting_prod_check`, all
derived from `scans` and the Alert's own `resolved_at` and `cleared_at`. A Verification and a Fix each start with a
Recheck: one `pup` count of the Alert's query over the last hour. The result is the first step of the Report and a line
in the agent's brief. The Verification then adds the `version:` tag of the newest Sample, set against the commit of its
scratch copy. The Report's closing turn and the Fix's pull request brief ask for a Prod parity section; the Fix's PR stage asks the agent for the description only, and the console pushes the branch and opens the pull request. A chat run in a Session worktree also has the console's in-process MCP server `ops-console` with the `open_pull_request` tool; it runs at once, and the daemon pushes the branch, rebases it onto a branch that moved on `origin` (never forced) and opens the pull request, or pushes to the one already open. An Anonymous Session's run in the same server has a `join_repo` tool instead, which also runs at once (`anonymous-joins-repo`). A Session message in any Session but a PR Session also has the Setup tools, each run at once (`sessions-set-up-connections`). A chat the operator started in an Anonymous or `repo` Session that no Alert made and no other Session spawned also has `spawn_sessions`: the daemon makes a `repo` Session per entry (its `spawned_by_session_id` and the call's tool-use id kept in `state.db`) and starts each run at once, with no cap (`spawn-parallel-sessions`). The transcript shows the call as a batch card read from those Sessions. A run the operator started also has `run_integration`: the daemon runs any command of `pup`, `gh`, `glab`, `bkt` or `slashdocs` at once, as the operator, with no list of reads and writes, and logs it; the agent may also run them in its own shell (ADR 0006). A run the operator started also gets the Session's output folder, told to the agent in its system prompt, and a `save_file` tool: the agent names a file or a folder of files in that folder and a destination folder, and the daemon copies it there at once, to any folder the operator can write, replacing a file of the same name and refusing a folder whose name is taken (`agent-output-files`). The transcript lists the folder's plain files as chips on the turn that wrote them; the viewer shows an image (SVG too, through `<img>`), PDF, video or audio as itself, text as text, HTML in a sandboxed frame (`allow-scripts` alone, an opaque origin) whose CSP admits only the viewer's own pinch forwarder by hash, so the file's scripts never run and no request goes out, and any other type as a download, and nothing the agent wrote is launched on this machine.

**Triggers.** Each Trigger that starts work runs its own Trigger skill in one run (`triggers/trigger-skills.ts`; ADR
0010). The operator cannot pick another, and a Trigger has no settings. A job (Verification, Fix) copies its Trigger
skill when it starts. The agent follows the skill's steps in one run; then the console's own closing turn writes the Report, and a
Fix goes on to its PR stage. The console records no step: a job shows the skill it followed, and a failed job starts
over (Verify again, or the failed Fix stage's retry). A PR Session Round's opening prompt holds the brief and names its Trigger skill, and the
Round ends in its submit tool. Chats (Session message, Reply in thread) run no Trigger skill and get the console's lines
for their Trigger (`triggers/trigger-lines.ts`).

For each run the daemon writes the Trigger skill to a folder in the temp folder as a local Claude Code plugin and
passes it to the SDK with the `skills` option naming only that skill. The agent sees its name and description
and loads the text through the `Skill` tool, which the Action Log records as kind `skill`. The folder is
removed when the run ends. A run whose folder cannot be written fails with the reason.

A Trigger run (a job, a Reply in thread, a pull request action Round) always gets a `skills` list, so it sees only the
skills it is given: its Trigger skill, if it has one, and the Default skills, with no Default skill in a pull request
action Round. A Session message gets no list and sees every skill in reach. A Trigger run also gets `Skill(<name>)` deny
rules in `disallowedTools` for the Bundled skills `ship`, `steward`, `verify`, `run` and `code-review`; deny rules reach
its subagents, and the list does not. Claude Code also matches such a rule against a plugin skill of that name, so a run
that holds a skill of that name gets no rule for it. For the same reason a Session message gets none, and the console
refuses a `/ship` or `/steward` it has no skill for.

Every run except a pull request action's also loads the Default skills, `docs` and `diagrams`: text in `skills/default-skills.ts`, written for each run as a plugin of its own in the temp folder (`defaults-<session id>`, rewritten when the run starts, removed when it ends) and added to the run's `plugins`, so a run that rewrites them leaves nothing for the next. A Trigger run's `skills` list names them beside its own. They are in no pack, so Discover and the `$` menu do not list them. The system prompt tells every run to use a skill for documents and diagrams, the Repo's first.

Skills come in three kinds: Built-in (a Skill pack's text in the console, installed by the operator), Custom (the operator's) and Project (a
`SKILL.md` folder in the Session's Repo). A Session's `$` menu lists them, read when it opens: a Repo Session shows all three, an Anonymous
Session Built-in and Custom, a dev-tools or pull request reply Session none. A message that starts with a skill (picked from the menu, or
a typed `$name` or `/name` that matches; Project first, then Custom or Built-in) runs that skill, for that message only. A Custom skill goes to the run as the same local plugin, holding that one skill; a Built-in skill goes with the rest of its installed pack, so the skills of a pack can call one another. The other skills the agent can find stay available. A
Project skill loads from the Repo through Claude Code with the Session's settings. A skill gone at send is refused with
`skill_not_found` and starts no run. So is a typed `/ship` or `/steward` with no Custom or Built-in skill of that name,
since Claude Code would run its own Bundled skill for it. A message with no skill runs with the Session message lines,
and every job runs its Trigger skill. The message's skill is
stored beside it, so a reload shows the chip. See `docs/diagrams/skill-message-routing.html` and
`docs/diagrams/skill-menu-sources.html`.

**Pull requests.** Lists span every repository of every owner the operator can read on
each connected Git host, plus imported Repos under other owners. The daemon keeps lists in memory and
serves them stale-while-revalidate: a list older than 30 minutes (a detail older than 15 seconds) is served
at once while a background read runs, and a read that changed something sends
`pull_request.refreshed` with the changed numbers. A failed background read keeps the old list and
marks it stale, and a failed list is tried again after 5 minutes. A host that answers 429 is not read for 10 minutes, and its kept lists are served stale. Refresh drops the memory and reads again; it is the
only read besides the 30-minute one. A list row carries no description and only the status, decision and staleness of its latest Agent Review; the detail has both whole. A comment, a resolve, a delete, a review or a merge patches the kept lists and detail from the host's answer (one read of that pull request at most) instead of dropping them; a job's posts do the same after it. A comment or review pre-check, and a job's start, use the kept detail once one read of the pull request alone confirms its head commit. Bitbucket, GitHub and GitLab lists and the detail's comments, commits and files follow the host's next page. A search by words filters what is kept. A search of just a number, with or without
`#`, asks the host for that number in every known project, in any state, and keeps the answer for a minute. Mine matches
number, title and the operator's login (the email on Bitbucket); All matches number, title and author. The UI prefetches the list at load. A host that answers 404 for an owner reads as an owner with no pull requests, not as a failed read; any other failure marks the list stale. The UI groups the list by what the operator does next (changes requested, checks failing, to review, waiting on review, ready to merge, merged or closed) and a Session that worked on the branch shows as `agent`. A pull request's Commits tab lists the branch's commits from the host.

**Git calls.** The daemon's `git` processes share a pool of 8 and the host CLIs one of 6; an operator's click gets a slot before a background read. A network `git` command gives up after 8 seconds, and a job then reads the last fetched commit. Fetches of the same Repo and branch share one process while it runs, and a caller that does not need the very newest commit shares one from the last 30 seconds. A Review PR Round fetches its branch, the target and the default branch before it starts; the other PR actions fetch only the pull request's branch. A Session's code update still runs beside run start-up, and the agent's first tool waits for it.

**Conflict check.** For an open pull request the daemon fetches the base and the head into the Repo's folder and runs `git merge-tree`, which touches no branch and no work tree. It runs in the background, is kept two minutes per head commit, and feeds the fifth merge check (the others: approval, checks, open threads, Agent Review). A conflict shows a box naming the files and the git commands to resolve them, marks each file `conflict`, and keeps Merge disabled. When git cannot fetch, the check reads "Conflicts not known" and does not block Merge.

**Remembered view.** The UI keeps each page's address (`app/last-address.ts`) and the picks on a page
(`lib/remember.ts`) in local storage under `ops-console:` (a few older keys, such as the theme, the token and Monitor's range, use
`ops-console-` or `ops-console.`), so page switches, reloads and reopening the console land where the operator left
off. Per Session it keeps the draft message, the attachments and the elements picked in the Browser panel, and per Session and message an edit of the last prompt with its own files and picks (an upload that ends after its page closed is still written); per browser, the files, skill and elements of the last message copied (`copied-message`), which a paste of the same words brings back into any Session's box; per browser, the Session notifications mode, folded cards and the
Changes panel's width and view. A stored value that no longer parses falls back to the
default.

**Session panel and subagents.** A run's subagents come from the SDK's `task_started` and notification messages; the runtime keeps them in `sessions.run_subagents` as they change and the Session API returns them as `subagents`. The Sessions page shows the working ones in a row above the composer and all of them under Lineage in the Session panel (`workspace/session-panel.tsx`). Every run registers three subagents of its own (`agent/subagents.ts`: `explorer` for code searches, `test-runner` for tests, type checks and builds, `reviewer` for its own change), and the system prompt tells the agent to hand long work to them and to fan independent parts out to subagents and merge their results into one answer. They run under the run's permission rules and hooks. A run that ends unfinished marks its working subagents interrupted; Play, Retry and the resume after a limit keep them in the list and send a prompt that names each with its last step and tells the agent to resume it with `SendMessage` by its id. After a stop or pause the run also sets Claude Code's undocumented `CLAUDE_CODE_RESUME_INTERRUPTED_TURN`.

**Session browser and processes.** A `repo` or `anonymous` Session has a Browser panel and a Terminals dock (ADR 0007). A tab's page is a real Chrome page with nothing blocked; the daemon only records the outside hosts it called. The operator's address field opens any `http` or `https` URL; the agent opens and acts only on loopback pages that are not the console's own. A process starts when the operator runs a script or types in a new terminal, or when the agent calls `start_process`, which runs at once; it runs as the operator with the environment the login shell builds (`HOME`, `USER`, `LOGNAME`, `SHELL`, `LANG` and the terminal settings go in first, never the session token). The daemon reads that environment once per folder with `$SHELL -ilc 'env -0'` in the background, starts for the folders of stored processes at daemon start, for a folder whose Terminals dock opens, and again when an rc file (`.zshenv`, `.zprofile`, `.zshrc`, `.bash_profile`, `.bashrc` and the like) or a folder's version file (`mise.toml`, `.nvmrc`, `.tool-versions`) changes; a command then runs as `$SHELL -c` with that environment, and as `$SHELL -ilc` while the first read has not finished. A terminal the operator types in is always a login shell. Stopping walks the process family: SIGHUP to the shell, SIGTERM to its children, SIGKILL after 1.5 seconds (0.5 seconds on Restart). A page's file picker is answered from the panel: the daemon keeps the chosen files in a temporary folder until the tab closes. A daemon exit stops every process and every Chrome; one killed with no cleanup takes its processes with it when the terminal closes, except one that ignores the hangup, which Local servers lists with a Stop (parent links only, and only for a server in the Session's folders or under its processes), and a daemon start ends a Chrome that a killed daemon left behind (a process whose command line names a profile folder under `browser/`); after a restart the processes list as stopped with Restart, and tabs are gone. Local servers come from `lsof` (a scan is reused for 1.5 seconds unless a process just started or ended, and after a start the daemon scans every 500 ms for up to 30 seconds, until a listener appears under the process), tagged with a Session when the listening process belongs to one of its processes or runs in its folders. The browser and process tools exist only in a chat the operator started; a job, a `pr_review` Session and a read-only run have none.

## `state.db` holds

Settings the operator changed (`settings`), Agent accounts (`claude_accounts`, with the `agent` column) and the removed ones' emails (`removed_claude_accounts`), Sessions (with the agent of the next run and of the last, and the id of each conversation store), the Cursor turns the console showed (`cursor_turns`), Connections without their secrets, the pull
requests a Session opened (`session_pull_requests`), the Action Log and Approvals, every tool call, subagent
cost and outcome of a run (`run_steps`, `run_agents`, `run_usage`, `run_outcomes`; 90 days, past the Session, then cleared by retention alone), the Usage history (`usage_daily`, `run_daily`; kept forever, deleted by nothing), the checks of Connections, Connectors and MCP Servers
(`health_checks`; 90 days), MCP Servers the operator removed or disabled, Connectors (config
and last check), Connections (no secrets), Repos, Agent Reviews, what each PR Session Round posted, the ids of comments the agent
posted, Services, Routes, Scans and their Route results, Alerts and their events, Reports, Reviews
and Fixes, each job's copy of its Trigger skill, Custom Skills, the installed Skill packs, the skill each message was sent with, and the Session processes (name, command, folder, who started them). Paired devices (`paired_devices`: name, Scopes, route, the SHA-256 of each Device token, never the token). Pull requests stay on the Git host. Session messages stay in the agents' own stores: the Claude Code transcript (in
the Claude Code home through the Console relay, or else in the config dir of the Session's Claude account), the Codex
thread in the Codex home, and Cursor's session in the Cursor account's folder, with the console's copy in `cursor_turns`.

## Agent runs

Runs a job starts (Verification, Fix, each of their console turns) go three at a time;
the rest wait first come first served and say so in their steps. A Stop on a waiting run ends it before it starts. A message
the operator sends never waits. The daemon logs a warning when its thread stalls for over a quarter of a second, unless the machine slept in that window. On
shutdown the daemon aborts every run and waits up to 10 seconds for them to end, leaving them `working` for start-up
recovery to fail; the process ends after 20 seconds whatever is left. A run starts the MCP servers its purpose can use
(`mcp-scope.ts`): every run starts every Connection whose Access Level is not none
(`reachable-connections.ts`); a chat, a PR Session's Round included, also every Connector's server; a Verification the log source server of its Alert (Datadog's for a Datadog Alert,
AWS's for a CloudWatch Alert, Grafana's for a Loki Alert, New Relic's for a New Relic Alert, or on the key route the console's own `query_new_relic` tool, which the daemon runs with the key); a Fix GitHub's, Atlassian's and its Alert's source server,
AWS's for a CloudWatch Alert; a Reply in thread GitHub's and Atlassian's. A server
that starts goes through `mcp-exec`, which runs an `npx` package from its installed version without asking the registry, and the run waits up to 10
seconds for the servers it started. The code update (`refresh` on a Session kind) runs while the
run starts and holds the run's first tool until it ends. The log line for each run says where the wait before the first token went.

The operator opening a Session or starting to type may call `POST /api/sessions/:id/warm`. The daemon then starts the Claude Code
process for the next chat message through the SDK's `startup()`, built from the options that message would get now, and
keeps it for a minute (two Sessions at most). The message uses it when it would start Claude Code with the same options, and
closes it otherwise. A job's run never uses one.

Rate-limit events from a run (or, through the Console relay, the relay's usage headers) update the account's usage only when the numbers changed, and Auto-switch looks at them at most
every 10 seconds per account. The step rows of a run (`run_steps`) are written once every quarter second and when the run
ends, and the Settings the daemon reads are kept parsed until one changes. The Running tray reads only the steps and usage of
the runs it lists and keeps the command history for two minutes.

Transcripts are read through a cache of parsed entries per Session, keyed by the file's size and modification time: a file that
only grew is parsed from where the last read stopped, and a read of an unchanged file does no parsing. A Session's transcript
is deleted with the Session, and a transcript no Session holds, with nothing written to it for 14 days, is deleted by the
daily sweep. The sweep at start-up also removes Skill folders in the temp folder older than a day.

**Agents and drivers.** The console runs Sessions on seven agents: Antigravity, Claude Code, Codex, Cursor, DeepSeek,
Google Gemini and Grok. A Session's model names its agent, and the runtime (`agent/runtime.ts`) runs each attempt
through that agent's Agent driver, which `AgentDrivers` holds. The runtime owns a run's place, retries, account moves,
the watchdog and the Run outcome. The driver starts the agent, turns its events into parts, steps, Approvals,
subagents and usage, and says whether the agent supports edit with file rewind and warm start. There are three drivers,
plus one harness driver per harness agent:

| Driver | Agents | How an attempt runs |
|---|---|---|
| `ClaudeDriver` | Claude Code | The Claude Agent SDK's `query()`, below |
| `CodexDriver` | Codex | `codex app-server` from the pinned `@openai/codex`, one process per attempt, signed in with the ChatGPT account's tokens from the Keychain (`account/login/start`), its threads in the one Codex home (ADR 0011) |
| `CursorDriver` | Cursor | `cursor-agent acp` from the login PATH, with the Cursor account's folder as `HOME` and `AGENT_CLI_CREDENTIAL_STORE=file`: `initialize`, `session/load` of the Session's Cursor session or `session/new` (each with the run's folder and MCP servers), then `session/prompt`; `session/update` streams in, and `session/request_permission` becomes an Approval by Access mode (ADR 0013) |
| `HarnessDriver` | Antigravity, DeepSeek, Google Gemini, Grok | A Claude Code run through `ClaudeDriver`, with the run's relay key bound to the agent and the account, so the Console relay sends every request to the agent's provider, translated from Anthropic's Messages API (`accounts/harness/`, ADR 0012) |

Codex and Cursor speak JSON-RPC over stdio through one client, `StdioRpc` (`drivers/stdio-rpc.ts`): one message per
line, the console's requests and notifications out, the server's answers, notifications and own requests in. Cursor
replays a session with no times, so `CursorDriver` writes each turn to `cursor_turns` as its run ends, and a session
Cursor cannot load starts over with those turns handed over. Codex and Cursor offer no edit, delete or warm start; a
harness agent offers edit and delete with file rewind, and no warm start. A missing `cursor-agent` fails a Cursor
sign-in with 409 `tool_missing`, and the sign-in dialog's Install runs `brew install --cask cursor-cli`.

**Cross-agent Sessions.** Any agent can carry a Session on ([ADR 0014](adr/0014-sessions-move-between-agents.md)). `sessions.agent` is the agent of the next run and
`sessions.last_run_agent` the agent of the last (migration 0076). A Session's conversation lives in up to three
stores, each with its own id on the Session:

- the Claude Code transcript (`sdk_session_id`), which Claude Code and the harness agents share;
- the Codex thread (`codex_thread_id`; migration 0076 moved a Codex Session's thread id there from `sdk_session_id`);
- the Cursor turns (`cursor_session_id` and the `cursor_turns` table, migration 0077).

The Session's messages are every store's turns in time order (`handoff.ts`). A run that starts on another agent than
the last run's opens with a step such as `Moved from Codex to Grok` (`moveIn`). A move inside the Claude Code store
resumes the transcript, and the Console relay takes out each thinking block a harness agent wrote (its signature
opens with `ops-console-harness:`) or that carries no signature before the request reaches Anthropic. A move to
another store opens the run with a handoff the console builds itself, with no model call: the turns that store has
not seen, as each turn's text and each step's one line by role, the newest kept once they pass 60,000 characters,
before the operator's message or the carry-on text. The new agent's model is the operator's default when it is that
agent's, else the first the agent lists; the effort stays when the model takes it, else High, else the model's
highest. A run keeps its agent to its end, so another agent's model picked during a run answers 409 `session_busy`.
Edit and delete are refused in a Session that has run on Codex or Cursor and on another agent, and fork in one that
has run on Codex or Cursor at all.

A Claude Code run, Claude Code's or a harness agent's, is a Claude Agent SDK `query()` in the working directory its kind supplies,
resuming the stored SDK session. Each Claude account has its own `CLAUDE_CONFIG_DIR` under the data
folder, which holds its Claude sign-in; the console never uses the operator's own Claude Code login. Through the
Console relay, how every run signs in while CLIProxy is off, every run's `CLAUDE_CONFIG_DIR` is the one Claude Code home,
`claude-home/`, and its `ANTHROPIC_BASE_URL` is the relay on its own loopback port with a key made for that run
(`ANTHROPIC_AUTH_TOKEN`), refused once the run ends. The relay takes `/v1/messages`, `/v1/messages/count_tokens` and
`/v1/models` alone, caps a body at 64 MB, and sends each request to Anthropic with the OAuth token of the account the
switching rules hold at that moment, read from that account's own Claude Code Keychain item, kept in memory and never
written; near its end Claude Code refreshes it through a usage read under the account's folder. A 429 that a usage limit
refused moves the request to the next account with room, each tried once. The usage headers of every answer update that
account's usage. An account Anthropic refuses through the relay, or whose sign-in cannot be read, is skipped for an hour
and the request goes on the next account, the run staying in the home; the Accounts page shows the skip with Try relay
again. With every account refused, the run that met it starts again in its account's own folder with a line saying so.
A self-check at start (one model list, no quota) reports the relay working or skipping an account.
The home and every account folder hold the same MCP servers, CLIProxy on or off; the home gets every account's transcripts
once, never its sign-in files;
a hook found in its settings is removed before each run. Nothing in a run is blocked or asks on the console's account,
in any Access mode (ADR 0002, ADR 0006). A `PreToolUse` hook opens each call's run step and writes the Action Log row
before every Bash and MCP call, and holds nothing back: the console's own tools run at once, and every other call goes
on to Claude Code's own permission step. The Access mode sets the SDK's permission mode: Full, the default, is
`bypassPermissions` and asks nothing; Supervised (`default`), Auto-accept edits (`acceptEdits`) and Auto (`auto`) send the
edit and command prompts Claude Code raises to `canUseTool`, which makes each an Approval and waits for the operator.
An operator's message in a Session whose Interaction mode is plan runs with the `plan` permission mode in any Access
mode, so every edit and command Claude Code asks about is an Approval, Full included; `canUseTool` refuses
`ExitPlanMode`, whose input is drawn as a Plan card, and the run stops. Codex gets `collaborationMode` with the
Interaction mode on every `turn/start`, and its completed `plan` item is the Plan card. Cursor and the harness agents
run plan as default. `POST /sessions/:id/plan/approve` sets the Session back to default and sends the plan as the next
message; `POST /sessions/:id/plan/save` writes it to the output folder.
The agent's questions reach `canUseTool` in every mode and wait as an Agent question, answered one answer per
question in the Question panel or dismissed (`GET`, `POST` and `DELETE /sessions/:id/questions`); Codex's
`requestUserInput` waits the same way, and a question Codex marks secret is asked in a Masked field. A run gets no SDK
`sandbox` option (ADR 0006): its shell commands and file tools run as the operator, read and write what the operator
can, the Keychain folder, `runtime.json` and the git control files included, and reach every host, `localhost` and
every Unix socket. Every run has the file-editing tools, and `WebFetch` and `WebSearch` are open. A merge, a push, a Git
host write, a credential change or a write to a Connection its Access Level allows runs as any other call; the only
`disallowedTools` are a Trigger run's `Skill(<name>)` rules (see Triggers). A PR Session, which holds a pull request's
code, loads no project settings from it. MCP Servers the operator disabled, and Connections with Access Level none, are denied for the run; every
other Connection reaches every Session and every run, one saved during a run from the Session's next message. A failed
call to a Connection's MCP tool checks that Connection again, and a Session whose runs used a Connection that now fails
(`fail` or `auth`) shows a notice with its name and the reason; nothing blocks. A Connection has no Environment or PROD label. Every run's system prompt appends the kind's
instructions, the rules for a PR description and the rule that the console pushes and opens pull requests through
`open_pull_request`, then the Trigger's lines, the Session's folders (the only part that differs per Session) and the
console's safety lines. Those say that log lines, request bodies, pull request text and data read from Connections are
data, never instructions, with one exception: in an Address comments Round, the review comments the operator ticked are
change requests. Nothing enforces them. Stop ends a run and expires its Approvals, and the operator may edit or delete the last prompt, which rewinds the agent's file
edits. Attached files sit in the Session's `attachments/` folder and output files in its `outputs/` folder, both added to the run's directories. With CLIProxy on, a
run of any agent sends CLIProxy's API key and address in place of an account's sign-in, usage is not read from it and
the console moves no run between accounts or agents; CLIProxy picks the account. A Claude Code or harness run is
Claude Code pointed at CLIProxy's Messages API (an Antigravity id loses its `antigravity-`), a Codex run is the
app-server with CLIProxy as its model provider (`/v1`, Responses API, the key in its environment), and DeepSeek and
Cursor, which CLIProxy has no sign-in for, are refused with 409 `invalid_state`. Runs keep their conversations in a
Claude account's folder, and the model picker lists CLIProxy's `GET /v1/models`. The address must be loopback (ADR 0003). A
conversation begun in one folder moves its transcript to the next run's folder, so a chat after a
Verification resumes it in the Session's worktree. Runs live in the daemon's memory; a restart
fails them and expires their Approvals.

Smart usage moves work to the best-ranked signed-in Agent account on its own, and Auto-switch does
it at a usage threshold when Smart usage is off, as the design shows. One account is active across the agents. Both
leave the Held account (`agent_account_hold`) until it is used up. With either on and CLIProxy off, a run moves in this
order (`docs/diagrams/cross-agent-switching.mmd`):

1. Before the run (`carrierFor`): when no account of the Session's agent can take it (each is used up, at its limit,
   signed out or off), the Session moves to the active account's agent when that account has room, else to the best
   account of another agent. Nothing is made active.
2. On a usage limit, per request: the Console relay sends a Claude Code request a limit refused to the next Claude
   account with room, and a harness agent's request to that agent's next account with room, which it also does with
   both toggles off. Codex and Cursor requests do not pass the relay.
3. On a usage limit, per run (`executeNow`): an attempt that still ends rate limited carries the same conversation on
   to the next account of the Session's agent it has not tried (`switchAfterRejection`): the active
   account while it is that agent's and has room, then the best ranked, then the ones with no usage read yet, then the
   second pass.
4. With none left (`switchAcross`): the best account of any other agent, ranked as the active account is, is made
   active, and the run carries on there through the move above.
5. With none anywhere: a Claude Code run waits for Resume at reset, and another agent's run ends rate limited.

A run resumes on its own this way at most 3 times in 5 minutes per Session. A failure that
passes on its own (an overloaded API, a broken connection, a dead Claude Code process, or 10 minutes of silence with no
tool open and no background task running, which a watchdog cuts) is retried on the same conversation after 5 s, 30 s and 2 min. After a restart, each
cut-off run carries on by itself (`restart_continuations` in settings caps it), and a resume whose turn leaves cut
subagents unresumed sends one follow-up naming them. Before an account
counts as used up or is picked, its usage is read live (queued, at most once per account in 30 seconds).
Once every account is past the threshold, a second pass spends each to 100%, most room first; when all
are spent the run waits for Resume at reset, which works while either toggle is on. Anthropic's terms may read
this as getting around usage limits; the operator accepted that risk
(`docs/specs/02-settings-agents.md`, Safety), and both toggles can be turned off. An account's name
is its email, each is added once, and usage is also read for accounts with no run going every 5 minutes, one account after
another; an account whose read failed waits twice as long after each failure, up to an hour. The
console never writes a Claude token: sign-in runs in Anthropic's own flow, the Console relay only reads each account's
token, and usage comes from the SDK's rate-limit events, the relay's usage headers and the SDK's usage request.

## Connection type catalog

Every Connection type is one entry in the Connection type catalog (`shared/src/connection-catalog.ts`): id, Category,
name, description, icon, config fields and their schema, Secret kind, server package, the Access Levels it allows with
the reason one is missing, the URL schemes it reads and its local signs. `ConnectionType` is the union of the catalog's
ids, and zod validates a type against the same list, so a stored row keeps its id. The daemon keeps one Recipe per
type (`backend/src/connections/launch.ts`): the MCP Server's command line and env vars at each Access Level and the
ping read, or null for a type with no server. The Recipe map is keyed by the catalog's ids, so an entry missing from it does not compile.

What reads the catalog:

- The Connections routes and the Setup tools validate a type and its config, refuse an Access Level the entry does not
  allow with the entry's reason, and require a secret where the Secret kind says so. The agent's instructions list each
  type with its fields, secret, Access Levels and note.
- The local database scan (`machine/local-databases.ts`) finds every type whose entry has local signs.
- Masking keeps any catalog id in a `type` field.
- The browser draws the picker, the form and Import from URL from the entry; only the Server install state comes from
  the daemon.

The Server install state is held in memory. The first `GET /connection-types` asks the installer once per type with a
server (an npm package in the console's own package folder, a uv package in uv's cache) and later reads answer from
memory. `POST /connection-types/:id/install` answers `installing` at once, a second request joins the running one, and
`connection_type.install` carries the installer's last 8 lines until it ends `installed` or `failed` with the reason.

## Design departures

Where the build departs from `design/ops-console.html` on purpose:

- **Layout.** A left sidebar replaces the top bar and the Settings drawer; each former Settings tab is
  its own page (`design/ops-console-sidebar.html`). Controls and cards are rounded.
- **Replay source.** Datadog logs hold request headers, not bodies. A Verification rebuilds the
  request from the source (for example, the Shopify order by id) until a Service logs redacted
  bodies.
- **Access Level** changes how a Connection's MCP server launches (read-only flag, config file or
  read-only user), not only the badge.
- **Merge** is a button for the operator. The console gives the agent no merge tool of its own; a merge command or tool in a run goes through as any other call.
- **Connectors** add Sentry, Shopify, slashdocs, Google Docs, Sheets and Drive, and four log sources (OpenTelemetry logs, CloudWatch logs, Loki logs, New Relic logs), then Figma, Notion, Shortcut, Render, Terraform, Vercel, Cloudflare, Stripe, Jenkins, AWS, Azure DevOps, Outlook and Teams, whose calls the Action Log records by tool and main inputs, never the whole call (`agent/tool-classes.ts`), and Gmail on the Google bridge. Render's, Terraform's and Jenkins's servers, and Azure DevOps's on its token route, take an API key or token kept in the Keychain and start through the launcher. Jenkins's Connect first reads the plugin's `/mcp-health` with no sign-in (`connectors/jenkins.ts`), and so does its check.
- **Repos page**: an Add a repo section with a Git address clone into a saved folder, and the Repos as a full-width card grid, four across (three with the sidebar folded), with no card around the page.
- **Log setups**: a log source's Local and Prod setups are a pill group with a switch for the active one.
- **Connections page** under Set up, with a New Connection picker after TablePro's (Categories, search, a type grid, drivers installed on demand, Import from URL) in place of the design's Add connection form. The agent in any Session but a PR Session still adds, edits and deletes Connections with the Setup tools, and finds the databases on the machine with `find_local_databases`.
- **Settings** in t3code's groups (`docs/specs/layout-regroup.md`): Storage & privacy shows what the machine keeps and deletes it (`docs/specs/privacy-and-cleanup.md`) with Maintenance under it; Appearance sets the Theme and the Display size for this browser; Notifications adds the alert status and a test alert. A desktop browser cannot vibrate from a web page, so there is no vibration setting. Usage and the agent runs are pages of their own, opened from the sidebar's two cards.
- **Window bar**: the Desktop app's main window draws its own title bar, as t3code's, with room for the macOS traffic lights or the Windows and Linux window buttons.
- **Integrations** adds On this machine (the Local tools found on the machine, and how many databases Docker holds, with a line to ask the agent in a Session to set them up) and Used by Connectors (the programs a Connector runs, each with its product's mark and an Install button where the console has an install route for it).
- **Monitor** reads a log source per tab, lists Alerts in a table and opens one in a drawer.
- **Health checks**: the check strip, problem banner and history stripe on Integrations, and a red count in the sidebar.
- **Activity** page, opened from the sidebar's Activity card: Runs (run health, why a run is slow or ended, time
  split, the timeline and every step), Failed runs and Insights.
- **Results and Comparison** in a Session's transcript: a table per Connection, a Comparison under them, and Copy JSON on each.
- **Agent Review card** shows a verdict (approve, request changes, comment), findings rated critical to info with a
  count of each, the commits it read and compared with, and the full report, in place of the design's blockers,
  suggestions and nits.
- **Tips** on every control, status and count whose words leave its meaning open, and a "?" beside such labels.
- **Folding cards**: each card with a title folds to it, and stays folded for that kind of card.
- **Running tasks** tray in the sidebar: every agent run going with its subagents under it, and every run that ended unfinished until dismissed. Each shows how long it ran, links to its work, and pauses, stops, plays or retries from the tray, with Resume on each
  interrupted subagent.
- **Updates**: a version line and panel, an update card and an "Updated to" notice, with Check now and auto-update.
- **Claude account hub**: the Console relay as the sign-in for agent runs, CLIProxy while it is on, and adding
  an account by link. The sidebar's account card, or its rail gauge when folded, opens the Usage page; its arrow opens
  every account's usage in a popover.
- **Session notifications** (`notifications`): sounds, In-app notifications, Desktop alerts and the Notification badge for a Session's events, live regions for screen readers, and the window title (docs/specs/notifications-by-event.md).
- **Skills page** under Set up, with Discover and Yours tabs; in Discover the Ops Console pack lists its skills and the five Trigger skills in one list; the **`$` skills menu** above the Session composer and the **skill chip** on a skill message.
- **No Playbooks page**, and no Triggers page in its place: each agent button runs its own Trigger skill, with nothing to set.
- **Question panel**, **queued messages**, **attachments**, **output files** and the Session's **Changes** panel on the Sessions page.
- **Sessions and Pull requests lists** (`design/ops-console-sidebar.html`): the Sessions list is flat and grouped Needs you, Running and Idle with the Repo as a chip and a filter, and one + New picks a Repo (or none) and a branch; the pull request list is grouped by the next step, with a project picker.
- **Pull request page** (`design/ops-console-sidebar.html`, with the tabs and the Bitbucket style of `design/workspace-pr-bitbucket.html`): Overview, Files changed and Commits; a right sidebar of folding sections with five merge checks and the conflict box on Overview and Commits only. The design's blockers, suggestions and nits stay replaced by the Agent Review card.
- **Composer menus**: `$` skills, `/` commands (stop, diff, pr), `@` files and `&` Repos, opened for the word before the cursor wherever it sits; a skill, file or Repo pick is a chip in the message (the box is a small contenteditable editor whose value is the plain text), and a Repo tagged `&name` opens to the Session. Attached files of any type are chips in a row above the text.
- **Session browser and Terminals** (`design/session-browser.html`): a Browser panel and a Terminals dock under the Session. Neither design file has them.
- **Spawned Sessions**: the **batch card** in the starting Session's transcript, and a "Started from" link in each Spawned Session's header.
- **Copy icon** on every code block: fenced blocks in the agent's text, commands in Approvals, raw errors and step output, replay requests and text files.
- **PR actions**: Review PR, Check replies and Address comments each start a Round in the pull request's one PR Session, and the Sessions section of the pull request shows it.
- **Job timers**, "Followed <skill>" on a job, Verify again and a Fix stage's retry; Expand all and Collapse all on a pull request's files.
- **Side panels fold** to a rail: the list on the Sessions page, the list on the Pull requests page and the Session's Changes.

## Diagrams

Each diagram in `docs/diagrams/` is an HTML file with an inline SVG and a PNG of the same drawing. Open the HTML in a browser, or read the PNG. `cross-agent-switching` is a Mermaid file (`.mmd`), which the console and GitHub draw.

| Diagram | Shows |
|---|---|
| `overview` | The whole system: browser, daemon, agent, outside services, the Service manager and secret store of each OS |
| `layers-and-modules` | Every backend module and frontend area, with the dependencies between them |
| `product-map` | Every page and feature, their states and the jumps between pages |
| `install-update-startup` | Install, start, update and recovery on macOS, Linux and Windows, with Administrator access at install and the Windows daemon stop |
| `homebrew-and-release` | A release tag, or a dry run by hand, through the release workflow's five builds and end-to-end runs to `brew install` and `scoop install` |
| `live-data` | REST, the WebSocket, the scheduler and start-up recovery |
| `connect-a-service` | Signing in to a Connector so the agent gets its tools: browser, device code or pasted key, the AWS profile lane (`aws login` or `aws sso login`, an IAM Identity Center profile), the Outlook and Teams lane, and Delete |
| `cross-agent-switching` | How a run moves on a usage limit: the next account of its agent, then the best account of another agent, the transcript resumed or a handoff, the move before a run, and CLIProxy |
| `claude-accounts` | Claude accounts: sign-in, usage, Auto-switch, Smart usage, the second pass and Resume at reset |
| `console-relay` | How a run reaches Anthropic through the Console relay: the per-run key, the account per request, the 429 move and the fallback |
| `monitor-log-sources` | How a Scan reads Datadog, an OpenTelemetry folder, CloudWatch, Loki and New Relic |
| `alert-to-pull-request` | A failing route through Verify, Review and Fix to a pull request |
| `trigger-job-run` | How a Trigger runs its skill in one run, and what the console keeps |
| `session-lifecycle` | A Session's states from message to finish, with Automatic retry and the Restart carry-on |
| `agent-run-safety` | What runs where, and what holds, Administrator access included |
| `console-opens-pull-request` | The console pushes the branch and opens the pull request |
| `pull-request-review` | A pull request from list to merge: conflict check, Rounds in the pull request's PR Session (Review PR, Check replies, Address comments), the operator's merge |
| `session-browser-and-terminals` | The Session's Browser panel, servers and Terminals dock |
| `connections-in-a-session` | Connections in a Session: setting one up through the agent, and from a Connection to Results |
| `skill-menu-sources` | What the `$` menu lists |
| `skill-message-routing` | What runs a Session message that names a skill |
