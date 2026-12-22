# Base layer: daemon, install and setup

**Status:** shipped
**Design:** none for the install and CLI. The app shell follows `design/ops-console-sidebar.html`: a left sidebar with every page.

## Problem

The operator wants the console the way T3 Code and Monocode arrive: one `curl … | sh` line, then `ops-console start`, then `ops-console open`. Nothing should need a database server or sudo.

Every later spec needs the same footing: a daemon that launchd keeps running, a local SQLite file it migrates on start, one API and WebSocket convention, a session token, settings, a scheduler, and one way to reach outside systems. That way is Claude Code: forms collect config, secrets go to the Keychain, the console registers an MCP server with Claude Code, and Claude connects to it. This spec builds that footing and the app shell around the pages, and nothing a page shows.

## Behavior

Install

1. `curl -fsSL <install url> | sh` on macOS arm64 or x64 downloads `ops-console-darwin-<arch>.tar.gz` and `checksums.txt` from the GitHub Release (latest, or `OPS_CONSOLE_VERSION`), checks the SHA-256, extracts to `~/.ops-console/versions/<version>`, points `~/.ops-console/current` at it, and links `~/.local/bin/ops-console`. It runs without sudo and writes only under the home folder. When `~/.local/bin` is not on `PATH`, it prints the line to add. With `OPS_CONSOLE_NO_LINK` set it makes no link and prints no hint ([homebrew-tap](homebrew-tap.md)). A shell running under Rosetta on an Apple silicon Mac installs the arm64 build.
2. A missing checksum, or one that does not match, stops the script with a non-zero exit. Nothing is extracted, and `current` still points at the version it pointed at before.
3. Any other OS or CPU stops the script with a non-zero exit that names the platform. On macOS before 13.5 it stops with a non-zero exit that names the Mac's version.
4. Installing over an existing version adds the new folder and moves `current`. The current and the previous version stay; older version folders are removed.

CLI

5. `ops-console start` writes `~/Library/LaunchAgents/dev.ops-console.plist` (`RunAtLoad`, `KeepAlive`) pointing at `current`, enables and bootstraps it in `gui/<uid>`, and returns once the daemon answers `GET /api/health`. If the daemon does not answer within 15 seconds, it boots the agent out again, prints the last 20 log lines and exits non-zero. With the daemon already running, it says so and exits 0.
6. `ops-console stop` boots the agent out and disables it, so it stays stopped across logins until the next `start`.
7. `ops-console status` prints running or stopped, and for a running daemon its pid, version, port and health. It exits 0 when running and 3 when stopped.
8. `ops-console open` opens `http://127.0.0.1:<port>/#token=<token>` with the port and token from the runtime file, in the default browser, or with `ops-console open <app>` in that browser app, so a second browser signs in too. It never prints the token. Every signed-in browser works on the one daemon at once. With the daemon stopped, it says to run `ops-console start` and exits 1.
9. `ops-console logs` follows the daemon log.
10. `ops-console update` runs the installer for the latest version and, if the daemon was running, restarts it through launchd and returns once a new daemon answers. Migrations apply on that start (Behavior 17). The console also updates itself; see Updates below.
11. `ops-console uninstall` stops the daemon, removes the plist, `~/.ops-console` and the `~/.local/bin` link, and prints the data and log folders it left in place.
12. `ops-console --version` prints the installed version.

Updates

- The sidebar footer shows the installed version under the theme and collapse buttons. Clicking it opens the version panel. The panel shows the installed and latest versions, when the console last checked (with Check now), the new version's release notes, the Update automatically switch and Update.
- The daemon reads the newest GitHub release (`GET /updates`) 10 seconds after it starts and every 10 minutes after that. Each check asks `github.com/<repo>/releases/latest` for its redirect to the newest tag, which uses no API quota; GitHub's API is asked only for a tag not seen yet, for its date and notes, and without them the version alone is enough to update. It reads nothing in a development build. If GitHub can't be reached, the panel says so and keeps the last answer.
- Update automatically is on by default (setting `updates.auto_update`). With it on, a newer release installs by itself. With it off, an Update available card above the account card offers Update and What's new. While a release waits for agent runs, the card says so and offers Update now. While it installs, the card reads Updating to vX. After a failed install it shows the error and Try again. In the collapsed sidebar there is no card, and the version button is the bare version number, with a dot for a newer one.
- An update waits until no agent run is going, because a restart fails each run going. Auto-update always waits. In the card, Update with runs going asks first: Update anyway installs now, and Wait until idle installs once none goes. The version panel's button then reads "Update to vX when idle" and waits without asking. Update now in the waiting card installs at once.
- Installing runs the installed version's `install.sh` for the new version. The daemon then stops, and launchd starts it again from `current`. The page shows that the console is restarting, and reloads to the new version's UI once the daemon answers on it. A failed install leaves the old version running and says why. Auto-update does not try a failed install again; Try again does.
- The first start on a new version shows an Updated to vX notification bottom right. It says whether auto-update put it there, links to the release notes, and stays closed once closed.

Daemon

13. The daemon listens on `127.0.0.1:4545` only. `/api/*` is REST (other specs write paths without the `/api` prefix), `/ws` is the WebSocket, `/browser/<id>` (and `/browser/<id>/devtools`) and `/processes/<id>` are the WebSockets of a browser tab and a Session process, and every other path serves the built UI, with unknown client routes falling back to `index.html`. Each WebSocket path needs the token (Behavior 22).
14. If the port is taken, the daemon exits with a log line naming the port, and `start` reports it (Behavior 5).
15. On start the daemon writes the runtime file in the data folder with `pid`, `port`, `version`, `started_at` and a new session token, with mode `0600` so only the operator can read it. A clean stop removes it.
16. A daemon started on a data folder whose lock file another running daemon holds exits before it opens `state.db`, with a log line naming the folder and the other daemon's pid. A lock file left by a daemon that no longer runs is taken over. A clean stop removes the lock file.
17. On an empty data folder the daemon creates `state.db` and applies every migration. A later start applies only migrations not yet applied, and existing rows stay.
18. A migration that fails rolls back, the daemon exits, and the log names the migration. `state.db` is as it was before that start.
19. After migrations and before the port opens, the daemon runs every registered start-up recovery function in registration order. No request is served until they finish.
19a. Work a start could do all at once (the first MCP probe, the usage poll, a job's catch-up run) goes into a start-up queue. The queue opens 3 seconds after the port opens, runs two tasks at a time in the order they were added, and rests 1 second between a task's end and the next start, so the page's first requests answer first. A task that throws is logged, and the rest still run.
20. A scheduled job runs at each slot while the daemon runs. A job whose slot passed while the daemon was stopped runs once at start, however many slots were missed, through the start-up queue. A job that throws is logged and runs again at its next slot.
21. `GET /api/settings` returns every registered key with its stored value, or its default when none is stored. `PATCH /api/settings` validates each key with that key's schema. An unknown key or a bad value returns `validation_failed` naming the key, and nothing is written.
22. A REST request without the session token returns `unauthorized`. A WebSocket connection without it is refused.
23. List endpoints page with `limit` and `cursor`. `meta.next_cursor` is `null` on the last page.
24. Errors use the `{ error: { code, message } }` envelope. A bad body, query or param returns `validation_failed` with the field names in `message`. An unknown `/api` path returns `not_found`.
25. A WebSocket event goes out after its transaction commits. A change that rolls back sends no event.
26. The daemon log holds start, stop, migration and error lines. The session token and any value read from the Keychain adapter never appear in it.

Keychain

26a. Each Keychain `get`, `set` and `delete` waits at most 60 seconds, then fails with `keychain_timeout`. An answer that comes later is thrown away. A late `set` may still store its value in the Keychain; the console does not use the result.
26b. The daemon keeps every value it read or wrote in memory until it deletes or replaces it, and has at most two Keychain calls out to the Mac at a time. A call that starts while a Keychain wait already shows fails at once with `keychain_timeout`. The daemon starts with 16 libuv threads, so waiting calls cannot hold every thread its file and network work needs.
26c. A run that hits `keychain_timeout`, such as one that needs the CLIProxy key before it starts, ends failed with "Keychain is waiting for the Mac's password prompt". Its Session shows that message above the message box until its next run or a restart. The operator answers the prompt, then retries.
26d. A Keychain call pending past 10 seconds shows a banner above every page, "Keychain is waiting for the Mac's password prompt" with "Answer it on the Mac." under it, and the Keychain row on Accounts & Privacy reads waiting since the oldest pending call began. Both clear when every pending call has ended or timed out. A call that ends in under 10 seconds shows nothing. Every open browser shows the wait, a reload mid-wait shows it again, and a daemon restart clears it.
26e. No secret reaches the error text, the banner or a WebSocket payload. `pnpm dev`'s daemon keeps its items under the service `ops-console-dev`, apart from the installed app's.

App shell

27. Opening the URL from `ops-console open` stores the token in the browser's local storage and removes it from the address bar, so closing the tab and opening the console again stays signed in while the daemon runs. A token the daemon refuses, such as after a restart issued a new one, is cleared (`persist-selections-and-runs`). The shell shows the left sidebar with every page. A Session's browser tab opened in its own window at `/browser-window/<session>/<tab>` shows that tab without the sidebar (`session-browser`).
28. Without a token, or with a token the daemon refuses, the shell shows "Run `ops-console open` to sign in." A daemon that does not answer shows "The console daemon is not running. Run `ops-console start`."
28a. Each sidebar link of Sessions, Pull requests, Monitor, Integrations, Repos, Accounts & Privacy and Skills opens its page at the address it had when the operator last left it, picks in the address included. Opening `/`, or any path that is no page, goes to the last page visited among those, or Monitor the first time. The browser keeps both in local storage. Agent runs always opens at its own path. The old addresses `/devtools` and `/permissions` open Sessions, `/setup` opens Welcome, and `/workspace` opens Sessions or Pull requests by its `tab`.
28b. A sidebar item shows what waits there: Sessions the count of Sessions that wait on the operator; Monitor the count of Alerts it lists that are not resolved or dismissed; Integrations the count of Integrations failing their automatic check ([automatic-health-checks](automatic-health-checks.md)), or when none fails, the count of Connectors and of MCP Servers with no Connector that read `auth` or `fail` or still need a sign-in for a Claude account; Agent runs the count of runs that wait on the operator; Repos how many there are. A count of 0 shows no badge, and a collapsed sidebar shows none.
28c. The sidebar foot shows the Claude accounts card: the active Claude account's initial and name, how many accounts there are, and its 5-hour and weekly windows as labelled bars. A window past its mark turns its bar, its percent and the initial to the accent colour. The card opens a popover beside the sidebar, 512 px wide, with every account's usage and its actions ([accounts-refresh-and-sidebar-usage](accounts-refresh-and-sidebar-usage.md)); a collapsed sidebar shows the card as a gauge. With CLIProxy on, CLIProxy and whether it is connected stand in for the bars. With no Claude account and CLIProxy off it shows nothing.
28d. The theme switch moves between light and dark, and Collapse leaves icons only, each naming its page on hover. The browser keeps both. The first theme follows the system's. The tab's favicon follows the theme.
28e. A page scrolls inside its own body, never past the app: an absolutely placed element inside a scroll box, such as a label only screen readers read, stays within that box.
28f. Running, above the Claude accounts card in the sidebar foot, is a card with a pulse tile that pings while a run goes, "N running" for the Sessions of every kind whose run goes, `waiting_input` and `waiting_approval` included, and under it how many wait on the operator or ended. It is tinted while any run waits on the operator. Collapsed, it shows the count of runs going. It opens the run tray of [agent-runs-page](agent-runs-page.md) beside the sidebar: runs that need the operator first, then those going, then those ended, with the tabs All, Going, Needs you and Ended. A run shows its title (a `pr_review` run reads "Pull request #N"), its Repo ("No Repo" for an Anonymous Session, "Dev tools" for an older dev-tools Session), its state and time, and Pause, Stop, Play, Retry or Dismiss. A run opens in place to its facts, links and subagents. A title opens where the work shows: the pull request for a `pr_review`, the Session for any other. Moving to another page, Escape or a click outside closes the tray. With no run it says so and the label reads "No agent running".
28g. Each control, status, badge and count whose meaning its words leave open explains itself in a tip: what it means, what pressing it makes the agent do, or why it is off and what turns it on. A label with no control beside it gets a "?" that shows its tip. The tip shows after a short rest of the pointer or at once on keyboard focus, sits inside the window, and closes on leaving, a click, a scroll or Escape. Screen readers read it as the element's description.

Release and checks

29. Pushing a `v*` tag builds the arm64 and x64 tarballs on macOS runners, installs each with `install.sh` from the built files, runs `start`, `status`, `open` and `stop` against it, and only then attaches the tarballs and `checksums.txt` to the GitHub Release. The Homebrew formula follows in the same run ([homebrew-tap](homebrew-tap.md)).
30. `pnpm check` runs lint, typecheck and tests in every package.

## Settled

- **Layout**: pnpm workspace with `frontend/`, `backend/` and `shared/`, plus `cli/` for the `ops-console` command and `install.sh` at the repo root. This spec creates the backend's `common`, `db`, `auth`, `settings`, `scheduler`, `keychain` and `claude-cli` modules, and the MCP client (`mcp-exec`); feature modules arrive with their specs.
- **Stack**: NestJS on Node 24, React 18 with Vite, Drizzle with `better-sqlite3`, Zod at every boundary, Vitest, Biome. Coding rules stay in `CODING_STANDARDS.md`.
- **Port**: `127.0.0.1:4545` serves UI and API, or the port in `OPS_CONSOLE_PORT`. In development (`pnpm dev`) the backend runs on `4556` and Vite on `4555` proxies `/api`, `/ws`, `/terminals`, `/browser` and `/processes` to it, so the installed app keeps `4545`.
- **Install folder**: `~/.ops-console`, holding `versions/<version>` and `current`. The tarball holds a Node 24 runtime, the built backend and frontend, production `node_modules` with native modules (`better-sqlite3`, `node-pty`, `@napi-rs/keyring`) built for that platform, the Agent SDK with its platform binary, `bin/ops-console`, a launcher that runs the bundled Node, and `Ops Console.app`, that Node in an app bundle with the Ops Console name and logo, which launchd runs as the daemon, so macOS lists it as Ops Console when the operator grants it access. `node/bin/node` links to the bundle's binary. The system Node is never used.
- **Install URL**: `install.sh` is served from `raw.githubusercontent.com` until there is a domain. `OPS_CONSOLE_RELEASE_URL` points it at another release folder, which the release job and tests use.
- **launchd**: label `dev.ops-console`, stdout and stderr to the daemon log.
- **Data folder**: `~/Library/Application Support/ops-console`, or `OPS_CONSOLE_DATA_DIR` when set. It holds `state.db`, the runtime file, the lock file and the files the other specs name. Tests point it at a temporary folder. Updating and uninstalling leave it in place.
- **Runtime file**: `runtime.json` in the data folder, written once the port is open, mode `0600`. It holds the session token, so no other local user may read it.
- **Data folder lock**: `daemon.lock` in the data folder holds the daemon's pid. The daemon creates it with an exclusive create before opening `state.db`. When it exists and its pid still runs, the daemon refuses to start; when its pid no longer runs, the daemon replaces it. Two daemons on one `state.db` would race on migrations and overwrite each other's runtime file and token.
- **Daemon log**: `~/Library/Logs/ops-console/daemon.log`.
- **Store**: one SQLite file opened only by the daemon, with `journal_mode = WAL`, `foreign_keys = ON` and `busy_timeout = 5000`. Every table is `STRICT`. Ids are uuid text set by the daemon. Times are ISO 8601 UTC text with milliseconds and a `Z`. Booleans are `INTEGER` 0 or 1. JSON is `TEXT` with a `json_valid` check.
- **Enums**: in code only, as TypeScript string enums in `shared/`, used by the Drizzle column type, the Zod schemas and the API types. Columns are plain `TEXT` with no `CHECK` list. Each spec lists its enums in a table under its Database section. Only `NOT NULL`, keys, `UNIQUE`, partial unique indexes, `json_valid`, booleans and checks that tie two columns together stay in SQL.
- **Migrations**: Drizzle Kit generates them; the daemon applies them on start, each in a transaction. A spec adds columns to an earlier spec's table with `ALTER TABLE … ADD COLUMN`.
- **Transactions**: a state change and every row it writes commit together, and its WebSocket event goes out after the commit.
- **Start-up recovery**: a module registers a function; each spec says what it closes on start (rows left `running` and the like). This spec registers none.
- **Scheduler**: in-process timers, no queue of its own. A job registers a name, its slots and a handler. The last run time of each job is kept in memory and rebuilt from the owning spec's rows on start. A catch-up run goes through the start-up queue (Behavior 19a).
- **Start-up queue**: a service adds a named task on start; the daemon opens the queue 3 seconds after the port opens, with two tasks at a time and a 1-second rest after each. Tests open it at once with no rest.
- **Settings**: a key, a Zod schema and a default, registered by the spec that owns the key. A row exists only once the operator changes a value.
- **Token**: 32 random bytes, base64url, new on every start (ADR 0003). REST sends `Authorization: Bearer <token>`. The WebSocket sends it as the second subprotocol, `["ops-console", "<token>"]`, so it stays out of URLs.
- **Keychain adapter** (ADR 0004): `set`, `get` and `delete` by key in the login Keychain under service `ops-console`, through `@napi-rs/keyring`. A call the Mac does not answer within 60 seconds fails with `keychain_timeout` (503), and the wait shows after 10 seconds (Behaviors 26a to 26e). The timers sit in the daemon around each call, since the native call cannot be cancelled; the oldest pending call sets the wait's start, and two pending calls make one banner. Tests use a fake.
- **Claude CLI wrapper**: runs `claude` with an argument array, never a shell string, and parses each output with Zod. It covers `claude mcp add`, `remove`, `list` and `get`. Tests use a fake.
- **MCP client**: connects to a server registered with Claude Code, using the config `claude mcp get` returns, to call a tool directly for a fixed read with no model turn. Tests use a fake MCP server.
- **Integration layer** (ADR 0005): every outside system the console reaches is an MCP server or a CLI that Claude Code also uses. A form collects config, the secret goes to the Keychain adapter, and the console registers the server with `claude mcp add`. Fixed reads (PR lists, Scan counts, health checks) go through the MCP client or the CLI. Judgment work (Verification, Fix, Agent Review, a Session message) runs as an agent session; see `02-settings-agents`.
- **Docs**: `/ship` rewrites ADR 0001, adds ADR 0005, and updates `docs/architecture.md` (SQLite, one port, the integration layer), `README.md` and `AGENTS.md` (install, `ops-console` commands, development, `pnpm check`), `CODING_STANDARDS.md` (tests use a temporary SQLite file; lists return `{ data, meta }`), and the `backend/` and `frontend/` READMEs (ports, test folder).

## Not required

- **Linux and Windows**: `install.sh` refuses them (Behavior 3). A `systemd --user` unit comes later.
- **Signed or notarized builds**: files fetched with `curl` carry no quarantine flag, so Gatekeeper does not block the bundled Node.
- **Downgrade**: an older version started on a data folder a newer version migrated is not supported.
- **Backups**: none. The operator can copy `state.db` while the daemon is stopped.
- **Exact job timing**: a job runs within a few seconds of its slot.

## Safety

No agent runs in this change, so the agent's reach is unchanged.

- `install.sh` needs no sudo, writes only under the home folder, and installs nothing without a matching checksum.
- The daemon binds `127.0.0.1` only, and every REST call and WebSocket needs the token issued at that start (ADR 0003).
- The token reaches the browser through the URL fragment, which is never sent to the server, and leaves the address bar on load. The browser keeps it in local storage until the daemon refuses it.
- The daemon log never holds the token or a Keychain value.
- The runtime file, which holds the token, is readable only by the operator's own processes (mode `0600`). An agent run's commands are among them ([ADR 0003](../adr/0003-local-only-server.md)).

## Database

```sql
CREATE TABLE settings (
  key         TEXT PRIMARY KEY NOT NULL,         -- registered by the spec that owns it
  value       TEXT NOT NULL CHECK (json_valid(value)),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;
```

Drizzle keeps its own migrations table. This spec adds no enum columns.

Migration of existing rows: none. No data folder exists yet; the first start creates `state.db` and this table.

## API

### Common

REST lives under `/api`. Every route needs the token (Settled).

Success bodies are `{ data }`, `{ data, meta }` for lists, or 204 with no body. Lists take `limit` (default 50, max 200) and `cursor`.

```json
{
  "data": [ "..." ],
  "meta": { "next_cursor": "string | null" }
}
```

Errors:

```json
{ "error": { "code": "string", "message": "string" } }
```

`message` is safe to show and never holds a secret. The client branches on `code`.

| Status | Error code | When |
| ------ | ---------- | ---- |
| 400 | `validation_failed` | Body, query or params fail the schema. `message` lists the field names |
| 401 | `unauthorized` | Missing or wrong token |
| 404 | `not_found` | No row with that id, or no such `/api` path |
| 409 | `invalid_state` | The row's status or state does not allow this action |
| 409 | `duplicate` | A unique value already exists |
| 429 | `rate_limited` | An outside system rate limited the call; `message` names which |
| 503 | `keychain_timeout` | A Keychain call passed its limit (Behavior 26a) |
| 502 | `upstream_failed` | An outside system or the `claude` CLI failed |
| 500 | `internal` | The daemon hit an error it did not expect; the daemon log has it |

Later specs add their own codes to this table in their own Common section.

### `GET /api/health`

```json
{ "data": { "status": "ok", "version": "string", "started_at": "string" } }
```

### `GET /api/settings`

Returns `{ "data": { "<key>": <value> } }` for every registered key, stored value or default.

### `PATCH /api/settings`

Body `{ "<key>": <value> }`, one or more keys. Returns the same shape as `GET` after the write. Errors: `validation_failed` naming the first bad or unknown key.

### `GET /api/updates`

200 `UpdateState`: `current`, `latest` (`version`, `published_at`, `url`, `notes`, or null), `status`
(`dev | unknown | up_to_date | available | waiting | updating | failed`), `checked_at`, `error`, `auto_update`,
`runs_going` and `updated` (`from`, `at`, `automatic`, set on the first start of a new version).

### `POST /api/updates/checks`

Reads the newest release now. 200 `UpdateState`.

### `POST /api/updates`

Body: `{ "when": "now | idle" }`. `now` installs at once and stops the agent runs going; `idle` waits for them.
202 `UpdateState`. `invalid_state` in a development build, or when no newer release is known.

### WebSocket `/ws`

The server sends; the client sends nothing. Each event is sent once, after its transaction commits. After a reload the client refetches over REST and then applies events.

Envelope for every event:

```json
{ "event": "string", "at": "string", "data": {} }
```

### WebSocket `update.changed`

Server to client, when the update status moves.

```json
{ "status": "dev | unknown | up_to_date | available | waiting | updating | failed" }
```

### WebSocket `settings.updated`

Server to client, after a `PATCH /api/settings` commits.

```json
{ "keys": ["string"] }
```

### `GET /api/terminals/keychain-wait`

Answers from daemon memory:

```json
{ "data": { "waiting": false, "since": "ISO 8601 | null", "pending": 0 } }
```

- `waiting`: true once a call has been pending past 10 seconds.
- `since`: when the oldest pending call began.
- `pending`: calls still pending.

### WebSocket `keychain.wait_changed`

Server to client. Fires when the first call passes 10 seconds, when `pending` changes while `waiting` is true, and
once with `waiting` false when the last pending call ends or times out.

```json
{ "waiting": true, "since": "ISO 8601 | null", "pending": 1 }
```

## UI

- **Shell**: a left sidebar, as in `design/ops-console-sidebar.html`. Operate: Sessions, Pull requests, Monitor. Connect: Integrations, Repos. Claude: Accounts & Privacy, Agent runs, Skills. Each item is a route (`/sessions`, `/pull-requests`, `/monitor`, `/integrations`, `/repos`, `/agents`, `/agent-runs`, `/skills`) with a slim top bar only where the page has main actions (Agent runs and Skills): the title small on the left, its one line as the tooltip, the actions on the right. A page with no actions has no bar and a hidden h1. The active item is bold with its icon in the accent colour. Badges follow Behavior 28b. The foot holds Running, the Update card when one is due, the Claude accounts card, Dark or Light and Collapse, and the installed version; collapsed, the foot keeps Running's count, the accounts gauge, the two buttons and the version. Buttons, fields, cards, badges and switches are rounded.
- **No token**: one panel with "Run `ops-console open` to sign in."
- **Daemon down**: one panel with "The console daemon is not running. Run `ops-console start`."
- **Keychain wait banner**: above the page on every page while `waiting` is true, with "Keychain is waiting for the Mac's password prompt" and "Answer it on the Mac." under it. It has no close button. Accounts & Privacy's Keychain row, under On this machine, reads "asks each time" when idle and "waiting since" the time of the oldest call during a wait, with no control.
- Theme tokens are ported from the design, so every screen uses them (`CODING_STANDARDS.md`, Frontend).

## Rejected

- **Homebrew as the only route**: the operator asked for a single `curl` line, so `install.sh` stays the install. The tap in this repository adds a second route ([ADR 0008](../adr/0008-homebrew-installs-an-entry-command.md)).
- **The system Node**: its version would vary per machine, and native modules are built for one Node ABI.
- **`node:sqlite`**: still experimental in Node 24. The tarball already ships native modules.
- **Two ports in production**: one origin removes CORS and makes `ops-console open` a single URL.
- **Token in the WebSocket query string**: query strings end up in logs. The subprotocol carries it instead.
- **Per-service API clients**: each outside system would need its own client, auth and config next to what Claude Code already holds. See ADR 0005.
- **Running every read through the agent**: a PR list or health check would cost tokens and seconds and could vary between runs. See ADR 0005.

## ADR

- **0001, rewritten: SQLite file for console state**: the console runs as a daemon on one Mac and keeps the state only it knows in one SQLite file in its data folder. Messages stay in the Claude Code transcript, pull requests on the Git host, and MCP servers in the `claude` CLI. The trade-off: no offline pull request list, and no message history apart from Claude Code's.
- **0005, new: Claude Code is the integration layer**: every outside system is an MCP server or CLI registered with Claude Code. Connecting one hands off to the provider's own browser sign-in, with nothing typed before Connect; a secret the console holds goes to the Keychain, and the console registers the server with `claude mcp add`. Fixed reads call the same servers and CLIs directly, with no model turn. Judgment work runs as agent sessions. Considered: per-service API clients, which duplicate auth and config Claude Code already holds; and the agent running everything, which makes every refresh cost tokens and seconds, with results that can vary. The trade-off: the console depends on each MCP server's tools and the `claude` CLI's output format, and a server Claude Code cannot run is a server the console cannot use.

## Seams

- **Installer and CLI, shell tests** (Vitest spawning `sh install.sh` and `ops-console` with a temporary `HOME`, `OPS_CONSOLE_RELEASE_URL` pointing at a local release folder, and a fake `launchctl` on `PATH`): 1 to 12, 14.
- **Backend + SQLite, over HTTP** (Supertest, a temporary data folder per test, fakes for the Keychain adapter, the `claude` CLI and an MCP server; start-up cases close the app and open it again on the same folder): 13, 15 to 19, 21 to 24, 26. Updates: `backend/test/updates.test.ts` with a fake release source and installer.
- **Backend + SQLite, over WebSocket**: 22, 25.
- **Unit**: 19a, the start-up queue; 20, the scheduler with a fake clock.
- **Keychain** (unit with fake timers and a fake native call, `backend/test/keychain-timeouts.test.ts`; backend + SQLite, `backend/test/keychain-wait.test.ts`; browser, `frontend/e2e/keychain-wait.spec.ts`): 26a to 26e.
- **Browser** (Playwright against the built daemon): 27, 28, 28a, Collapse in 28d, the Updates section (`updates.spec.ts`), the tip of 28g and the Running tray of 28f (`agent-runs.spec.ts`). 28c, 28e and the theme have no test.
- **Release job on macOS runners**: 29, with real `launchctl`. It also runs the CLI checks for 5 to 8 once per tag.
- **CI**: 30, `pnpm check` on a runner.

## Out of scope

- Agent runtime, Sessions, session defaults, Accounts & Privacy, Action Log and Approvals: `02-settings-agents`.
- Integrations: MCP Servers in `03-settings-mcp-servers`, Connectors in `04-settings-connectors`. Connections: `sessions-set-up-connections`. Repos: `06-settings-repos`.
- Sessions, Git host adapter and pull requests: `07-workspace`. Monitor: `08-monitor-dashboard`.
- The Keychain handover to a new version and its check: `verify-keychain-handover-source`.
- A Linux `systemd --user` unit, a custom domain for `install.sh`, and a Tauri or Electron window around the daemon: later specs. The Homebrew tap is [homebrew-tap](homebrew-tap.md).
- `GLOSSARY.md`: this spec adds no terms.
