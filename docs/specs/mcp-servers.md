# MCP servers, Local tools and Managed policy

**Status:** current
**Screens:** Integrations (Other MCP servers, On this machine, the MCP Server pane), Settings (Managed by banner)

The agent works through MCP Servers registered in Claude Code. Integrations lists every registered server across the
Claude Code home and every Claude account, with its status and tools, and lets the operator sign it in, reconnect,
disable or remove it. On this machine lists the command line tools the machine already has set up, installs the
missing ones, and the console tells each run which ones it found. A Managed policy lets an administrator cap what the
console may do on every machine.

Connectors and the servers they register are in [connectors](connectors.md); servers that back a Connection are in
[connections](connections.md).

## Behavior

### Listing and status

1. `GET /mcp-servers` reads every folder's `.claude.json` (user and local scope; local scope belongs to the folder
   `mcp-local` in the data folder) and each Repo's `.mcp.json` (project scope, with `repo_id`), merged by name. A user
   or local server wins over a project one of the same name. `claude mcp list` is never run.
2. Servers that back a Connection are left out of the list; `meta.connection_server_count` counts them.
3. Each server's `used_by` names the Connector whose server it is (`CONNECTOR_SERVERS`), else null.
4. Status comes from the kept Probe of each signed-in account. A server reads the worst reading: `fail` from any
   account, then `auth` from the active account only (the others sign in when they become active), then `ok`. A
   Signed-in check the server refused makes it read `auth` whatever the Probe read. An account not yet probed reads
   `checking`. With no signed-in Claude account it reads `fail`, "no signed-in Claude account". A disabled server reads
   `off` with no tools. `status_detail` names the account and the error.
5. Through the Console relay the Claude Code home is the active account: it is probed and signed in, and its sign-ins
   serve every account.
6. A read never waits for a Probe. It answers from the kept one and starts one in the background when due: the active
   account's when it has none, a server is missing from it, the config changed since, or it is 5 minutes old; another
   account's once its kept Probe is 10 minutes old (its first comes when it becomes active).
7. Probes run one at a time across accounts, wait for the Keychain handover, and give servers 30 seconds to connect; a
   server still starting then reads `fail`, with Claude Code's own words or "did not finish starting". A Probe hands
   Claude Code the servers and their values over stdin, never on its command line. It sets `OPS_CONSOLE_MCP_START_NOW`,
   so every on-demand server really starts. Of a Repo's `.mcp.json` it starts only the servers the operator approved in
   their own Claude settings: the account's `settings.json`, or the Repo's `.claude/settings.local.json`, where Claude
   Code saves the answer to its approval question. A settings file git tracks came with the Repo: it approves nothing,
   and a Probe runs no program it names.
8. The first Probe of the active account runs on the Start-up queue, after every folder got the servers it lacks.
9. Each server whose reading moves sends `connection.checked` with target `mcp_server`, and the list reads again.
10. A project server Claude Code does not list for an account reads `auth`, "pending approval in Claude Code".
11. A change of hub (the `cliproxy` setting) copies missing servers into every folder, marks the kept readings stale,
    probes the folder runs now use at once, and runs the Signed-in checks again.

### Adding and editing

12. `POST /mcp-servers` takes name, transport, target (command line or URL), scope, `repo_id` for project scope, and
    `env` (stdio) or `headers` (http, sse). It refuses with `validation_failed`: env on http or sse, headers on stdio,
    an http or sse target that is not a URL, a stdio target with no command, project scope with no `repo_id` or an
    unknown one, a name with characters other than letters, digits, dot, dash and underscore or with two underscores in
    a row, an `OPS_CONSOLE_` env key, and a stdio command that is the console's own `ops-console` or launcher.
13. A name already listed, removed or used by a Connection is refused with `duplicate`.
14. A stdio server is registered as `ops-console mcp-exec <name> -- <command>` (the launcher), except a project
    server with no env vars, which keeps its own command in the shared `.mcp.json`. The console's own helpers
    (`mcp-exec`, `google-mcp`, `hosted-mcp`, `console-mcp`) are registered by the launcher's path.
15. Env vars go to the Keychain as one JSON object under `mcp:<name>`, and the exact registered command and arguments
    under `mcp-argv:<name>`.
16. The active account registers through `claude mcp add`; every other folder gets the entry it wrote copied into its
    `.claude.json`. Project scope runs `claude mcp add` once in the Repo. All config writes (registrations, copies,
    removals) run one after another, since each rewrites a whole `.claude.json`. Headers, and a URL's sign-in and query,
    stay off the `claude mcp add` command line, where `ps` shows them: the console writes them into the entry after.
    A Hosted bridge's URL is an argument of the bridge, so it stays on the command line whole.
17. A new server that fails to register in any folder is taken out of the folders already done and its Keychain item
    is deleted; the answer is `upstream_failed`. An edit that fails part way is not rolled back.
18. Add and edit answer at once with the server as it reads now (`checking` if unread) and read that one server in the
    background.
19. `PATCH /mcp-servers/:name` changes transport, target, scope, env or headers; a blank value keeps the stored one and
    the name cannot change. A new transport with no new target, and a move to or from project scope, are refused with
    `validation_failed`. Any config change registers it again in every folder.
20. Claude Code sends headers itself, so it keeps them in its config in plain text. The console writes them there after
    `claude mcp add`, which gets none on its command line.

### Sign-in, Reconnect, Disable

21. Authenticate (`POST /mcp-servers/:name/auth`, 202) on an http or sse server the console may hold the sign-in for
    signs in once through the Daemon sign-in and registers its Hosted bridge in every folder
    ([connectors](connectors.md)). Otherwise it runs `claude mcp login <name>` in a pseudo-terminal in the active
    account when its reading is `auth`, which opens the browser; `POST /mcp-servers/:name/sign-ins` signs in the
    accounts that lack it. A Daemon sign-in that still works is only checked again, with no browser. On success the
    reading turns `ok` at once and a one-server read brings the tools; a failed or cancelled sign-in leaves `auth` with
    Claude Code's reason.
22. `POST /mcp-servers/:name/share` moves a per-account server to the Daemon sign-in ("Use for every account"), or
    refuses with `invalid_state` and the server's refusal. `POST /mcp-servers/:name/sign-ins` runs Claude Code's
    sign-in in each signed-in account still missing one.
23. `POST /mcp-servers/signed-in-checks` (sent when Integrations opens) runs the Signed-in check of each hosted server
    whose last one is over 2 minutes old.
24. Reconnect (`POST /mcp-servers/:name/checks`) first registers the server in each folder that lacks it, the Claude
    Code home included, then connects that one server alone in the active account (a second or two). A stdio server
    that fails that first start is tried once more for up to 8 seconds. A removed server is refused with
    `invalid_state`.
25. Disable (`PATCH` `enabled: false`) sets `disabled` on the server's `mcp_server_states` row. Claude runs pass disabled names as
    `deniedMcpServers`; Codex and Cursor runs leave them out of the servers they start. Config and sign-in stay.

### Start with every Session

26. A stdio server the launcher starts has `on_demand: true`. With Start with every Session off (the default), the
    launcher answers the agent's `initialize` and `tools/list` from the tools the server listed at its last start, kept
    4 hours in `mcp-tools/<name>.json` in the data folder with a hash of its argv, and starts the server at the first
    call that needs it. With no kept tools, or kept tools older than 4 hours, it starts at once. Once the server is up,
    a changed tool list is kept and sent to the agent as `notifications/tools/list_changed`. A server that does not
    answer within Claude Code's `MCP_TIMEOUT` (30 seconds when unset) is stopped, the waiting calls get an error, and it
    is started once more in the background.
27. `PATCH` `start_with_session` sets the switch, kept in `mcp-start-with-session.json` in the data folder. On a server
    that is not on demand (http, sse, a Hosted bridge, the console's own helpers) it is refused with
    `validation_failed`.

### Remove and Delete

28. Remove (`DELETE /mcp-servers/:name/credentials`) sets `removed` on its `mcp_server_states` row and answers at once
    with `registered: false`, status `auth`. In the background, one Remove after another and after every queued config
    write, it runs `claude mcp logout` and `claude mcp remove -s <scope>` in every folder (a project server once, in its
    Repo), deletes `mcp:<name>`, `mcp-argv:<name>`, the Daemon sign-in with any kept refusal and the last Signed-in
    check, then sends `connection.checked`. A failure lists it as registered again, and the event carries `fail`, "not
    removed: …".
29. Authenticate on a removed http or sse server registers it again from its row, signs in and drops the row. On a
    removed stdio server it is refused with `invalid_state`.
30. `DELETE /mcp-servers/:name` (Delete) waits for the Remove, then drops every Keychain item for the server
    (`mcp:`, `mcp-argv:`, the Daemon sign-in), its refusal, its Removed and Disabled rows, its Start with every Session
    entry and its check history, so it leaves the list. A Connector's server is refused with `invalid_state` (the
    Connector's Delete clears it); a Connection's, or an unknown name, with `not_found`. A removal that fails answers
    `upstream_failed`.

### Servers changed outside the console

31. A server added in a terminal shows on the next list, and the next copy between folders (at start, on a change of
    hub, on Reconnect, when an account is added or signed in) gives it to every other folder. A folder that still holds
    a server gives it back to the rest; Remove takes it out of every folder.
32. A removed server whose name appears in a config again lists as registered and its row is deleted, except one only
    the Claude Code home holds, which stays removed and leaves the home on the next copy.

### Launcher

33. `ops-console mcp-exec <name> -- <command> [args]` reads `mcp:<name>` from the Keychain and starts the command with
    those env vars. It hands them only to the command `mcp-argv:<name>` names, word for word; any other command gets
    nothing and it exits 2. It drops `NODE_OPTIONS`, `NODE_PATH` and `DYLD_*` from the environment, and prints nothing
    on stdout, which belongs to the MCP protocol.
34. It waits while a start moves the Keychain items (the handover flag in the data folder).
35. An env key `@file:<name>` holds a file: the launcher writes it to a private folder under `mcp-files/` in the data
    folder (folder 700, file 600) while the server runs, fills `{{files}}` in args and env values with that folder, and
    removes it after. An env key `@secret` holds a Secret reference for a server that reads its secret inside an
    address, a config file or an `Authorization` header. The launcher fills the secret in at `{{secret}}`,
    `{{secret_url}}`, `{{secret_json}}` and `{{secret_basic:<user>}}` (the base64 of `user:secret`) in the other
    values. The server never gets the key, and `env_keys` leaves it out. An env key `@door` holds the Server a
    Connection goes through: the launcher opens a Server door while the server runs and fills its port in at
    `{{door_port}}` ([servers](servers.md) 28).
36. The launcher path is `OPS_CONSOLE_LAUNCHER`, else the installed `current/bin/ops-console`; on Windows the installed
    `node.exe`, which runs each helper's script.

### Package installs

37. A server whose command is `npx <package>`, `npx -y <package>@latest` or `npx -y <package>@<exact version>` runs
    from an installed version under `mcp-packages/<package>/<version>/` in the data folder, in the launcher and in the
    Connection check alike. An exact version has its own `mcp-packages/<package>@<version>/`. The bin is the package's
    `bin` (a string, else the entry named like the package, else the first). `cmd /c npx …`, the form Windows needs,
    counts as `npx …`. The other package commands in 42 start as it says, and any other command as written.
38. A `latest` install takes only releases that are three days old, of the package and of what it depends on, so a
    stolen release that npm takes down in that time is never installed. An exact version is taken at once: registering
    `npx -y <package>@<version>` is how the operator gets a newer one sooner. A start uses the version `current.json`
    names, with no network. When no release is old enough, the server does not start, and the error says how to register
    an exact version. A longer wait in the operator's npm settings wins. The first start installs under a lock folder
    every process shares; a second start waits, then uses that install.
39. A version folder is built in a temporary sibling and renamed into place, then never changes. A failed or killed
    install leaves no version folder and no `current.json`.
40. A lock held by a dead process or for over 10 minutes is taken over.
41. Once `current.json` is 24 hours old the next start refreshes it in the background (at most once a day, also on
    failure) and switches `current.json` after the new install; running servers keep their folder. The lock holder
    removes version folders older than the newest two. An exact version is never refreshed.
42. When npm is missing, nothing is installed and the registry is unreachable, the package has no `bin`, or the lock
    stays held for 120 seconds, the server starts with its own `npx` command, with no wait for a release's age. So does
    one with a version range, another tag or `--package`, and a `uvx` server has no such wait either. A failed install
    says why on the server's stderr, and in a Connection check in the daemon log. `npx` starts in the empty folder
    `mcp-packages/.empty/`, since it takes settings and programs from the folder it starts in, and a Repo's `.npmrc` and
    `node_modules` must not choose what gets the server's secrets. `npx` by its full path, `npm exec` and `npm x` start
    the same way. On macOS and Linux the server goes through `mcp-packages/.npx-shell`, which goes back to the Session's
    folder first and exits 1 when it cannot. On Windows the server stays in the empty folder, so a relative path in its
    arguments is read from there. So does a server started with `pnpm dlx`, `pnpx`, `bunx`, `bun x` or `yarn dlx`, on
    every OS. Its stderr says that it starts in an empty folder. A package named by its path (`./server`, `file:`) and a
    program named by a relative path start as written, in the Session's folder. An option with a value that comes before
    such a path is written with `=` (`npx --cache=/tmp/npm ./server`), or the path counts as its value.
43. A server that exits within 10 seconds, before answering, with `MODULE_NOT_FOUND` or `Cannot find module` on stderr
    has its install removed (the version folder, or the `_npx/<hash>` folder the error names) and is started once more
    with what it was sent. A second failure is the result.

### The agent's MCP tools

44. In any Session but a PR Session the Setup tools hold `add_mcp_server` (name, http or sse URL, headers with a secret
    as its Secret placeholder, which the daemon swaps back in; user scope as in 12 to 18), `authenticate_mcp_server`
    (21) and `list_mcp_servers` (name, scope, transport and URL, no headers). Each runs at once with no Approval,
    though in plan mode the agent asks before the first two. The agent cannot edit, disable or remove a server.
45. A run starts only the servers its purpose uses (`agent/mcp-scope.ts`): opening a pull request starts none, PR jobs
    keep the Git host and Atlassian servers of the Connectors, a Verification keeps the Alert's log source server, and a
    Fix keeps it with the Git host and Atlassian servers. Codex and Cursor runs get the registered stdio and http
    servers (`agent/run-mcp-servers.ts`); sse servers are left out for them.
46. Reads show `env_keys` and `has_headers`, never an env var or header value. `status_detail` is the server's own error
    and `target` the command or address as registered, so a value the server prints or the operator put there shows.

### Local tools

47. The daemon looks for the Local tools `docker`, `kubectl`, `helm`, `terraform`, `tofu`, `aws`, `gcloud`, `az` and
    `nginx`, then the Connector programs ([connectors](connectors.md)), on the operator's login PATH plus the OS's
    usual tool folders. On Windows the PATH is the registry's. It looks at start and on Sync
    (`POST /machine/local-tools/refresh`); one scan at a time. A missing tool is listed as not found.
48. For each tool found it reads the version and one fact with the tool's own commands, each within 8 seconds (45 for
    `gcloud` and `az`): Docker's context and whether its daemon answers ("installed, not running" when it does not);
    kubectl's context names with the current one first and marked; the AWS profile names; nginx's log folder, the first
    of `/opt/homebrew/var/log/nginx` and `/usr/local/var/log/nginx` on macOS, `/var/log/nginx` on Linux, that exists
    (only looked at, never opened). A check that fails shows "could not read: <reason>". No config file is read.
49. The list lives in memory only. Nothing is signed in or stored in the Keychain.
50. `POST /machine/local-tools/install` with `{ ids }` answers 202 and installs one program at a time in the
    background; a request during an install queues behind it, and an id already found or installing is skipped. A
    program with no route on this OS is refused with `validation_failed` and its hint; on macOS a missing Homebrew is
    refused with `invalid_state`, "Homebrew is missing: install it from brew.sh, then try again".
51. Each OS has a fixed route per program. macOS uses Homebrew (Docker as `docker` and `colima`, `kubernetes-cli`,
    `helm`, `hashicorp/tap/terraform`, `opentofu`, `awscli`, the `gcloud-cli` cask, `azure-cli`, `nginx`). Windows uses
    winget: for the user, or machine-wide where winget refuses that, as it does for portable packages while the daemon
    is elevated ([ADR 0015](../adr/0015-administrator-access-by-default.md)). When winget fails, a program with a release
    of its own installs from that, unless the operator cancelled or a policy blocks it. `pup`, `bkt` and
    `github-mcp-server` have no winget package and install from their release. Docker Desktop is never installed there.
    Linux uses Homebrew on Linux where the operator has it, else the distribution's package through the console's
    `sudo` while Administrator access is on, else AWS's installer or the program's own release into the user's bin
    folder. A program with no route shows how to get it, and every row carries the vendor's own commands for this OS to
    run in a terminal.
52. While a program installs its row reads `installing`, the others waiting read `queued`, and the installer's last 8
    lines (300 characters each) reach the page over `local_tool.changed` as they print.
53. When the install ends well, that program alone is looked at again before its row stops reading installing. A Sync
    whose scan began before keeps that newer row.
54. A non-zero exit, a run past 10 minutes (the process group gets SIGTERM, then SIGKILL after 2 seconds) or a missing
    package manager reads "install failed: <reason>": the installer's last `Error:` line, else what winget's exit code
    means, else what went wrong. The failure and its lines stay until the next install of it or Sync.
55. When Docker runs and the console found databases in its containers that are not Connections yet, a line under the
    tiles counts them and says to ask the agent in any Session to set them up.
56. Claude and Codex runs get a note in the system prompt when any Local tool is found: each tool's version and state,
    Docker's context, nginx's `nginx -t` and `nginx -T` and its log folder, and, for runs of the operator's own chat,
    the kube contexts with the current one. It says they run with the operator's own logins, and asks the agent to read
    a cluster or a container before changing it and to say which context a kubectl command uses. Cursor runs get only
    the Administrator access line. Connector programs are never named.
57. A command of these tools is a shell command like any other (ADR 0006): nothing sorts or asks about it, and it gets
    an Action Log row: before it runs on Claude Code, as it starts on Codex and Cursor. A nginx on a server is reached
    over `ssh` with the operator's own config.

### Managed policy

58. The daemon reads the Managed policy once at start, from `/Library/Application Support/OpsConsole/policy.json`, a
    configuration profile for `dev.ops-console.desktop` (macOS), `/etc/ops-console/policy.json` (Linux), or
    `C:\Program Files\OpsConsole\policy.json` or `HKLM\SOFTWARE\Policies\OpsConsole` (Windows).
    `OPS_CONSOLE_POLICY_FILE` names another file. A policy deployed later applies at the next start.
59. A policy that does not parse, has a key this build does not know, or manages a setting no Settings key takes or a
    value it does not accept stops the daemon with exit code 78 and a message naming the source and the first problem.
    So do two policy sources at once.
60. A managed setting with `locked: true` reads as the policy says and refuses changes with 409 `setting_locked`, a
    Repo's own value included; one not locked replaces the default until the operator changes it.
61. Limits: `maxAccessMode` caps every Session's Access mode (a new Session starts lowered to it, and a Session set
    above it, or a run of one left above it, answers 409 `access_mode_above_ceiling`); `agents.allowed` keeps the other
    agents out of pickers, runs and moves (403 `policy_denied`); `agents.accounts` pins Program, Launch arguments and
    Environment on an agent's accounts, locked (a change answers 409 `setting_locked`) or as a default; `otlpExport:
    false` turns OTLP export off; `updates` turns updates off, points them at an HTTPS mirror, or keeps installs on
    Stable.
62. `GET /policy` names the organization, support link, source and fingerprint (12 hex digits of the document's
    SHA-256), the locked settings and each limit, never a feed URL or an agent's environment values. Every Settings
    tab starts with a banner: "Managed by <organization>", then "Its policy limits what this console may do." when
    nothing is locked, or "Its policy locks N settings; they show Managed by beside them.", and Get help when the
    policy has a support link.
63. `ops-console policy show | check <file> | settings | templates <folder>` shows the installed policy and whether the
    running daemon loaded it, checks a draft (`POST /policy/check`; with no daemon running, its format only) and exits 1
    when the daemon would refuse it, lists the manageable settings (`GET /policy/settings`), and writes ADMX, ADML and a
    configuration profile, filled from `--policy <file>` or an example.

## Settled

- **Probe**: an Agent SDK session in one account's config dir with a prompt that never arrives; it reads each server's
  state and tools and stops before any model turn, so it spends no tokens.
- **Launcher for every stdio server**: the Keychain values reach only the server process, and only the command bound
  in `mcp-argv:<name>`, so a config file a run rewrote cannot borrow them.
- **Disable is a console flag**: Claude Code's own switch is per project; the console wants one switch for every run.
- **Remove keeps the row**: the operator can sign the server in again from the list.
- **Status order**: `fail` is worse than `auth`, which is worse than `ok`; `off` only means disabled.
- **Package installs**: `npx -y <pkg>@latest` rewrites one npm cache folder in place, and a start that overlaps the
  rewrite dies on a half-written `node_modules`. Immutable version folders end that.
- **Local tools are found, not connected**: they use the operator's own logins, so there is nothing to sign in to.
- **The tool's own command, not its config file**: `kubectl config get-contexts -o name` prints names;
  `~/.kube/config` holds tokens and certificates.
- **Managed policy fails closed**: a key this build does not know may be a restriction it cannot enforce, and starting
  anyway would look managed without being managed. Two sources at once are refused.

## Not required

- **Fresh status**: a reading can be 5 minutes old (10 for another account) until the background Probe answers;
  Reconnect reads one server now.
- **Every account signed in at once**: with Per-account folders a server signed in through Claude Code needs a sign-in
  per account; "Sign in for the other accounts" and the Daemon sign-in cover it.
- **Disable outside the console**: a `claude` started in the operator's terminal still loads a disabled server.
- **Header secrets in the Keychain**: Claude Code sends headers itself and keeps them in its config.
- **Latest package on day one**: a start uses the installed version for up to a day after a release.
- **A Delete button on the MCP Server pane**: the API is there; the pane offers Remove.
- **A schedule for Local tools**: they are read at start and on Sync. Starting a tool after install (`colima start`)
  is the operator's or a Session's job.
- **Custom nginx log paths**: only the OS's usual folders are looked at; `nginx -T` tells the agent the rest.

## Safety

- The agent adds and signs in remote servers with the Setup tools only; it cannot edit, disable, remove or delete one,
  install a Local tool, or change the policy.
- Env var values never reach `state.db`, logs, events or responses. Header values stay in Claude Code's config.
- The Local tools scan reads names only: no kube config, token or certificate reaches the daemon, a page or a prompt.
  An install is the operator's click, with a fixed command per program.
- `nginx -T` output and access logs reach the transcript as any command's output does (ADR 0004).

## Database

`backend/src/db/schema.ts`:

- `mcp_server_states`: one row per server the operator disabled or removed, keyed by `name`; a server with neither has
  none. `disabled`: left out of every run. `removed` (JSON: `scope`, `transport`, `target`, a command or URL with no env
  or headers): a server no folder registers that still lists.

Files in the data folder: `mcp-local/` (local scope folder), `mcp-files/`, `mcp-packages/<pkg>/<version>/` with
`current.json` (`version`, `checkedAt`), `mcp-packages/.empty/` and `mcp-packages/.npx-shell` (42),
`mcp-tools/<name>.json` (kept tool lists), `mcp-start-with-session.json`.
Keychain: `mcp:<name>` (env JSON), `mcp-argv:<name>` (bound argv). Local tools and the Managed policy keep nothing.

## API

`McpServer` (`shared/src/mcp.ts`):

```json
{ "name": "string", "scope": "user | project | local", "repo_id": "uuid | null",
  "transport": "stdio | http | sse", "target": "command or URL, no launcher prefix",
  "config_file": "string", "auth": "none | oauth | headers",
  "status": "ok | auth | fail | off | checking", "status_detail": "string | null",
  "tools": ["string"], "tool_count": 0, "env_keys": ["string"], "has_headers": false,
  "enabled": true, "on_demand": false, "start_with_session": true, "registered": true,
  "used_by": "Connector id | null", "sign_in": "McpSignIn | null", "check": "SignedInCheck | null" }
```

| Method and path | Body | Returns |
| --------------- | ---- | ------- |
| `GET /mcp-servers` | | `McpServer[]`, `meta.connection_server_count` |
| `POST /mcp-servers` | `{ name, transport, target, scope, repo_id?, env?, headers? }` | `McpServer`; `duplicate`, `validation_failed`, `upstream_failed` |
| `PATCH /mcp-servers/:name` | `{ enabled?, start_with_session?, transport?, target?, scope?, env?, headers? }` | `McpServer`; `validation_failed` |
| `POST /mcp-servers/:name/checks` | | `McpServer` now; one-server read follows. `invalid_state` when removed |
| `POST /mcp-servers/:name/auth` | | 202; `invalid_state` for a removed stdio server |
| `POST /mcp-servers/:name/share` | | 202; `invalid_state` when the console cannot hold it |
| `POST /mcp-servers/:name/sign-ins` | | 202; `invalid_state` with no per-account sign-in |
| `POST /mcp-servers/signed-in-checks` | | 202 |
| `POST /mcp-servers/:name/bridge-token` | `{ key, url, refused? }` | `{ access_token }`; for the Hosted bridge only ([connectors](connectors.md)) |
| `DELETE /mcp-servers/:name/credentials` | | `McpServer` with `registered: false` (Remove) |
| `DELETE /mcp-servers/:name` | | 204 (Delete); `not_found`, `invalid_state`, `upstream_failed` |
| `GET /machine/local-tools`, `POST /machine/local-tools/refresh` | | `LocalTool[]` (`shared/src/local-tools.ts`) |
| `POST /machine/local-tools/install` | `{ ids }` | 202 `LocalTool[]`; `validation_failed`, `invalid_state` |
| `GET /policy`, `GET /policy/settings` | | `PolicySummary`, `ManageableSetting[]` |
| `POST /policy/check` | `{ text }` | `{ ok, reason }` |

An unknown server name answers `not_found`. Item responses are `{ "data": … }`.

`LocalTool` carries `id`, `name`, `found`, `version`, `detail`, `installing`, `queued`, `items` (names with a `note`:
`context`, `current`, `logs`), `kind` (`tool` or `connector`), `used_by`, `installable`, `hint`, `commands` (label and
command), `output` and `install_failed`. No field holds a token, a credential path or a certificate.

WebSocket:

- `connection.checked` `{ target: "mcp_server" | "connector" | "connection", id, status, detail, latency_ms }`, after a
  check, sign-in, Reconnect or Remove, or a Probe that moved a reading.
- `local_tool.changed` `{ tool }`: one row, on each installer line, when an install ends and when it fails.

## UI

- **Integrations**: a group list on the left (All; Needs attention with its count; the Services groups; then On this
  machine, and Used by Connectors and Other MCP servers when they hold any), picked by `?group=`. The open card lives in
  `?open=mcp:<name>`, or `?open=connector:<id>` for a Connector, so Back, reload and a copied link open the same pane;
  Close clears it.
- **Other MCP servers** ("Servers you added yourself"): one card per server no Connector stands for, A to Z, with brand
  icon, name, and a line of scope, target, tool count, the last Signed-in check and the accounts still missing a sign-in
  (or the failure detail). Status: connected, needs auth, failed, disabled or removed. One action: Sign in for `auth` or
  a removed http or sse server, Sign in for the other accounts when some account lacks it, Reconnect when failed, else
  Manage. A removed stdio server shows Manage.
- **MCP Server pane**: Details (name, the Connector that signs it in, scope, transport, command or URL, config file,
  auth, status and detail, env var names, "set (values are never shown)" for headers), the sign-in section, Tools A to Z
  ("Tools are listed once the server is connected."), Reconnect, Start with every Session (on-demand servers only),
  Disconnect or Enable, and Remove with a confirm naming the `claude mcp remove` command. A removed server shows Details
  and Tools only.
- **On this machine** ("Programs already on this machine. Nothing to sign in to."): nine tiles in fixed order with Sync
  and "Install N missing". A found tile shows version and facts as chips; a missing one "Not installed", Install and a
  folded "Or run it yourself" with the vendor's commands (shown open when the console cannot install it). Installing
  shows "Installing…" and the last lines; queued shows Queued; a failure shows "install failed: <reason>" and Try again.
- **States**: "Loading integrations…" until both lists answer; "Could not read MCP servers: <reason>" or "Could not read
  Connectors: <reason>"; a row reads "checking" until its first Probe; On this machine reads "Reading…" then "Could not
  read: <reason>" on failure.
- **Sidebar badge**: counts Integrations failing their automatic check, a Connector and its server as one; with none
  failing, the Connectors and listed servers reading `auth` or `fail`, or with accounts still to sign in.
- **Settings**: a Managed by banner with the support link; a locked setting shows "Managed by <organization>" and takes
  no change.

## Tests

- `backend/test/mcp-servers.test.ts`: 1 to 32, 46.
- `backend/test/mcp-remote-header.test.ts`: 33 (a key reaches the server through the real launcher and is printed nowhere).
- `backend/test/mcp-exec.test.ts`: 33 to 35, 37, 42, 43.
- `backend/test/mcp-on-demand.test.ts`: 26, 27.
- `backend/test/npm-packages.test.ts`: 37 to 42.
- `backend/test/setup-tools.test.ts`: 12, 44.
- `backend/test/local-tools.test.ts`: 47 to 54, 56.
- `backend/test/managed-policy.test.ts`: 58 to 63.
- `frontend/e2e/integrations-groups.spec.ts`, `frontend/e2e/integrations-sign-in.spec.ts`: Integrations UI.
- `frontend/e2e/local-tools.spec.ts`: On this machine, 52 to 55.
- `frontend/e2e/managed-policy.spec.ts`: Managed by banner, 60.

## Rejected

- **Env vars through `claude mcp add -e`**: Claude Code would keep them in its config in plain text.
- **A copy of the server list in `state.db`**: the operator also edits servers with the CLI, so a copy drifts.
- **`claude mcp list` for status**: it checks one account and starts every server each time.
- **Claude Code's per-project disable**: one write per Repo per account, and it misses runs outside a Repo.
- **A Connector per Local tool**: nothing to sign in to, and a status that would only mean installed.
- **Refusing writes, or asking for every command, of Local tools**: the operator uses them to change things, and a
  Session reading pods would stop at each `get`.
- **Nginx UI's MCP server**: a community project with a config-injection RCE and an unauthenticated message endpoint.
- **F5's NGINX MCP server**: needs NGINX Plus with Instance Manager or NGINX One.
- **Merging two policy sources**: which one wins would surprise one administrator.
