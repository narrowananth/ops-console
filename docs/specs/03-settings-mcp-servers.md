# Settings: MCP servers

**Status:** shipped
**Design:** the design's MCP servers tab and its detail, shown as a pane beside the list, (Details, Tools, Reconnect, Disconnect, Remove), merged with Connectors into Integrations. The design's add and edit form is left out: Connectors and the agent add servers (Behaviors 17 and 21)

## Problem

The agent works through MCP Servers registered in Claude Code. The operator has no way to see which ones are connected, which need auth, and which failed to start, short of running `claude mcp list` in each Claude account. Adding a server by hand puts its API keys in Claude Code's config file in plain text, and a server added in one account is missing in the others.

This spec gives the operator one list across every account, and add, edit, authenticate, reconnect, disable and remove from the console. The console registers each server with the `claude` CLI so the agent connects on its own (ADR 0005, `01-base-daemon-setup`).

## Behavior

Through the Console relay, the Claude account hub's default ([console-relay](console-relay.md)), every run works in the
Claude Code home, so the home stands in for "the active account" below: it is probed, registered first and signed in,
and its sign-ins serve every Claude account. The per-account wording holds as written with Per-account folders.

1. Listing MCP Servers reads every Claude account's config (user and local scope), merged by name. Project-scoped servers from each Repo's `.mcp.json` join the list. Each entry shows transport, command or URL, scope, status, tool count, and the Connector using it (`used_by`) when one matches.
2. Servers that back a Connection are left out. `meta.connection_server_count` says how many there are; the agent lists their Connections with `list_connections` ([sessions-set-up-connections](sessions-set-up-connections.md)).
3. Status comes from a Probe of the active account. A server's status is the worst across the accounts that have a kept Probe (`fail`, then `auth`, then `ok`), except that `auth` counts only from the active account: the others sign in when they become active. `status_detail` names the account and the error. With no signed-in Claude account a server reads `fail`, "no signed-in Claude account". A disabled server reads `off`. Probe results are kept in memory. A Probe starts every server in its config and waits up to 30 seconds: a server still starting then reads "did not finish starting", and the others read as they stand. Probes run one at a time. Another account is first probed when it becomes active; its kept Probe is run again once it is 10 minutes old. The daemon queues the first Probe of the active account on its start-up queue, which opens shortly after the port, and the Probe waits for the Keychain handover to finish, since a server reads its secrets from the Keychain. A read never waits for a Probe: it answers in under 200 ms from the kept one, or `checking` before the first. The active account's kept Probe older than 5 minutes, or one taken before a server was added or a registration changed, is run again in the background. Listing Connectors, listing Connections and the health overview start no Probe. Each server whose reading moves sends `connection.checked`, and the list reads again. Add and edit answer with `checking` until the one-server read of Behavior 10 ends.
4. Adding a server takes name, transport, command or URL, scope, and env vars (stdio) or headers (http, sse). Env vars go to the Keychain adapter under `mcp:<name>`. A stdio server with env vars is registered as `ops-console mcp-exec <name> -- <command>`; at launch that wrapper reads the env vars from the Keychain and starts the command with them. A stdio server with none is registered as its own command. The console runs `claude mcp add` in the active account's config dir (user scope, or local scope in the folder `mcp-local` of the data folder) and copies the entry it wrote into every other account's `.claude.json`, or runs `claude mcp add` once in the Repo's folder, which writes its `.mcp.json` (project scope, with `repo_id`), then checks the server.
5. If registering a new server fails in any account, the accounts already done are rolled back, the Keychain entry is deleted, and the response is `upstream_failed`. An edit that fails part way is not rolled back; the operator edits again.
6. Headers for http and sse servers are passed to `claude mcp add --header`. Claude Code sends them itself, so it keeps them in its own config file in plain text. The API takes them, and so does the agent's `add_mcp_server` (Behavior 21); the page adds no server.
7. A name already used by a server, a removed server or a Connection is refused with `duplicate`.
8. Editing changes transport, command or URL, scope, env vars or headers; blank fields keep their value; the name cannot change. A change registers the server again in every account and checks it. A new transport without a new command or URL, and a move to or from project scope, are refused with `validation_failed`; a server changes project scope by being added again.
9. Authenticate runs `claude mcp login <name>` in the active account when its kept reading is `auth`, which opens one sign-in in the browser. With no reading kept yet, the console first connects that one server alone in the account, which takes a second or two where a Probe starts every server. It runs in a pseudo-terminal, because `claude mcp login` refuses to start without one. With Per-account folders each account keeps its own token, and after a switch the server reads `auth` until the operator signs in the new active account; through the Console relay the home's one token serves every account. On success the status is `ok` at once, and a one-server read brings the tools. A cancelled or failed sign-in leaves it `auth`, with Claude Code's reason when it gives one.
10. Reconnect connects that one server alone in the active account and reloads its tools, a second or two where a Probe starts every server; it does not Probe the others, in this or another account. A server registered in some folders but not others is first registered in the missing ones, the Claude Code home included whatever the hub, copied from a folder that has it. Reconnect on a removed server is refused with `invalid_state`; Authenticate adds it again (Behavior 13).
11. Disable keeps the server out of every agent run the console starts. Its config and login stay, and its status reads `off`. Enable undoes it.
12. Remove stores name, scope, transport and target in `removed_mcp_servers` and answers at once. The list shows it with `registered: false` and status `auth`. In the background, one Remove after another, it runs `claude mcp logout` and `claude mcp remove -s <scope>` in the Claude Code home and every account at the same time, once every registration or copy queued before it has written (a project scope server is removed once, in its Repo), deletes the `mcp:<name>` Keychain entry, then sends `connection.checked`. If that fails, the server lists as registered again, and the event carries `fail` with "not removed: …".
13. Authenticate on a removed server registers it again from that row, signs in, and deletes the row. A removed stdio server is refused with `invalid_state`, because its env vars were cleared and it has no sign-in; a Connector's server is added again by connecting its Connector.
14. A server added outside the console (in a terminal) shows up on the next list, and the next copy between folders (at start, on a change of hub, on Reconnect) gives it to every other folder. One removed outside the console drops out once no folder holds it; a folder that still holds it gives it back to the rest, and Remove in the console takes it out of every folder. A removed server whose name appears in an account's config again lists as registered, and its `removed_mcp_servers` row is deleted. One only the Claude Code home still holds is left from a Remove made before the home kept every server: it stays removed and leaves the home.
15. No response, event or log carries an env var value or a header value. Reads show `env_keys` (names only) and `has_headers`.
16. Every check, sign-in and Reconnect sends `connection.checked` with target `mcp_server`.
17. Integrations shows Connectors and MCP Servers as cards. A category list on the left holds All; Needs attention, with a count of the Connectors and servers that are signed out, failing or missing a sign-in for an account; the Services groups of Connectors (Code & tickets, Logs & monitoring, Docs & design, Run & ship, Chat, and More services for a Connector no group names); then Programs: On this Mac, Used by Connectors and Other MCP servers, each with its count and each shown when it holds any. Picking one shows only that group, and the pick lives in the address as `?group=`; All shows every group. An MCP Server gives Claude tools; a Connector signs the operator in to a service and registers that service's server (`04-settings-connectors`). The page adds no server itself. A Connector's card stands for its server (`used_by`), connected or not, so that server has no card of its own; any other server, including one registered by hand, by a Repo's `.mcp.json` or by the agent, has a card under Other MCP servers. Every card has the same parts: brand icon, name, a line under it, status, and one text action (Connect, Sign in, Reconnect or Manage). A Connector that is off reads "not connected".
18. The picked card lives in the address, `?open=connector:<id>` or `?open=mcp:<name>`, so Back, Forward, a reload, a copied link and the sidebar's Integrations link open the same pane. Close clears it.
19. The sidebar's Integrations badge counts the Integrations that fail their automatic check (`automatic-health-checks`), counting a Connector and the server it stands for as one. With none failing, it counts the Connectors and the listed MCP Servers (those no Connector stands for) that read `auth` or `fail`, removed servers included. With none, it shows no badge.
20. Adding refuses, with `validation_failed`, env vars on an http or sse server, headers on a stdio one, an http or sse target that is not a URL, a stdio target with no command, project scope with no `repo_id` or one that names no Repo, and a name with characters other than letters, digits, dot, dash and underscore.
21. The agent in a Session adds and signs in a remote MCP Server through the Setup tools ([sessions-set-up-connections](sessions-set-up-connections.md)), each at once. `add_mcp_server` takes a name, an http or sse URL and headers, a secret among them given as its Secret placeholder, which the daemon swaps back in, and adds the server in user scope as Behavior 4 does. `authenticate_mcp_server` runs Behavior 9. `list_mcp_servers` lists every registered server's name, scope, transport and URL, with no headers. The agent cannot edit, disable or remove a server.

## Settled

- **Probe**: an Agent SDK session started with one account's config dir. It asks Claude Code for each MCP Server's state, error and tools once none is pending, and stops before any model turn. No tokens are spent. Around a sign-in, a Reconnect or a Connector check it connects one server alone instead, with the account's stored token. A stdio server that fails on that first start is started once more, for up to 8 seconds, since `npx -y` may still be downloading it. A stop of the daemon ends every Probe.
- **Listing**: the servers an account registers are read from its `.claude.json`; `claude mcp list` starts every server, so it is never used. Signed-out accounts get registrations but no Probe.
- **Launcher**: `ops-console mcp-exec <name> -- <command>` is the stdio launch command for every server whose secrets the console holds, Connections included. It reads the Keychain at launch, so secrets reach the server process and nothing else. Its path comes from `OPS_CONSOLE_LAUNCHER`, and defaults to the installed `~/.ops-console/current/bin/ops-console`. A stdio target whose command is `ops-console` is registered with that path. The launcher waits while a start moves the Keychain items to its app, and runs from a small entry that holds the Keychain and the launcher only. An env key `@file:<name>` holds a file instead of an env var: the launcher writes it into a private folder under the data folder while the server runs, and the server's args and env values name that folder as `{{files}}`. An `npx -y <package>@latest` command runs the package from an immutable versioned install under the data folder (`mcp-package-installs`).
- **Env var storage**: all of a server's env vars are one JSON object under the Keychain key `mcp:<name>`.
- **Accounts**: adding, replacing or removing a server does it in the Claude Code home and every account in `02-settings-agents`, whichever hub runs use. An account added or signed in later gets every server another account registers ([integrations-for-every-account](integrations-for-every-account.md)), and at start and on a change of hub every folder gets each server another one holds ([console-relay](console-relay.md)).
- **Disable**: a console flag. Claude Code's own switch is per project, and the console wants one switch for all of its sessions. Agent runs pass it as `deniedMcpServers`.
- **Remove**: keeps the entry listed so the operator can Authenticate it again, as the design shows.
- **Status order**: `fail` is worse than `auth`, which is worse than `ok`. `off` only means disabled.
- **Design departure**: the design stores secrets in `~/.ops-console/secrets`; the Keychain holds them instead (ADR 0004).

## Not required

- **Fresh status**: a status can be 5 minutes old until the background Probe answers. Reconnect reads that one server again. Another account's reading can be 10 minutes old, and an account never active since the daemon started has none.
- **Every account signed in at once**: Authenticate signs in once, in the Claude Code home through the Console relay, so Connect opens one browser sign-in that serves every account. With Per-account folders it signs in the active account only, and a run that moves to another account finds the server needing auth there until the operator signs that account in, or the console holds a Daemon sign-in for it ([integrations-for-every-account](integrations-for-every-account.md)).
- **Disable outside the console**: a `claude` the operator starts in their own terminal still loads a disabled server.
- **Header secrets**: headers live in Claude Code's config in plain text (Behavior 6). The console cannot move them to the Keychain while Claude Code sends them.

## Safety

The agent reaches these endpoints only through the Setup tools of Behavior 21: it adds a remote server and starts a sign-in, and cannot edit, disable or remove one. Sessions the console starts get only enabled servers, and a run starts only the servers its purpose uses (`agent/mcp-scope.ts`). Env var values never reach `state.db`, logs or events.

## Database

```sql
CREATE TABLE removed_mcp_servers (
  name        TEXT PRIMARY KEY NOT NULL,         -- no longer in any account's config; still listed
  scope       TEXT NOT NULL,                     -- McpScope
  transport   TEXT NOT NULL,                     -- McpTransport
  target      TEXT NOT NULL,                     -- command or URL; env vars and headers are not kept
  removed_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE TABLE disabled_mcp_servers (
  name         TEXT PRIMARY KEY NOT NULL,        -- left out of every session the console starts
  disabled_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;
```

Enums live in code only (`01-base-daemon-setup`):

| Enum | Values | Used by |
| ---- | ------ | ------- |
| `McpScope` | `user`, `project`, `local` | `removed_mcp_servers.scope` |
| `McpTransport` | `stdio`, `http`, `sse` | `removed_mcp_servers.transport` |
| `HealthStatus` | `ok`, `auth`, `fail`, `off`, `checking` | `McpServer.status`; `connectors` and `connections` reuse it. `checking` is an MCP Server no Probe has read yet, never stored |
| `CheckTarget` | `mcp_server`, `connector`, `connection` | `connection.checked` |

Migration of existing rows: none; both tables are new.

## API

### Common

Envelopes, auth and shared error codes come from `01-base-daemon-setup`.

`McpServer`:

```json
{
  "name": "string",
  "scope": "user | project | local",
  "repo_id": "uuid | null",          // project scope: the Repo whose .mcp.json holds it
  "transport": "stdio | http | sse",
  "target": "string",                // command or URL, without the launcher prefix
  "config_file": "string",           // ~/.claude.json or <repo>/.mcp.json
  "auth": "none | oauth | headers",
  "status": "ok | auth | fail | off | checking",
  "status_detail": "string | null",  // env var and header values masked as ***
  "tools": ["string"],               // empty unless ok
  "tool_count": 0,
  "env_keys": ["string"],
  "has_headers": false,
  "enabled": true,
  "registered": true,
  "used_by": "string | null"         // Connector id
}
```

| Method and path | Body | Returns |
| --------------- | ---- | ------- |
| `GET /mcp-servers` | | `McpServer[]`; `meta.connection_server_count` |
| `POST /mcp-servers` | `{ name, transport, target, scope, repo_id?, env?, headers? }` | 201 `McpServer`; `duplicate`, `upstream_failed`; `validation_failed` when project scope has no `repo_id` (Behavior 20) |
| `PATCH /mcp-servers/:name` | `{ enabled?, transport?, target?, scope?, env?, headers? }` | `McpServer`; `validation_failed` (Behavior 8) |
| `POST /mcp-servers/:name/checks` | | `McpServer` as it reads now; a one-server read runs in the background (Reconnect). `invalid_state` for a removed server |
| `POST /mcp-servers/:name/auth` | | 202; `connection.checked` reports the result. `invalid_state` for a removed stdio server |
| `DELETE /mcp-servers/:name/credentials` | | `McpServer` with `registered: false`, `status: auth` (Remove) |
| `DELETE /mcp-servers/:name` | | 204; the server leaves every folder and the list (Delete, [integration-delete](integration-delete.md)) |

`env` is `{ "KEY": "value" }`; `headers` is `{ "Name": "value" }`. Neither is ever returned. Item responses are `{ "data": McpServer }`, as in the other specs; `DELETE …/credentials` answers 200 with the row. An unknown name answers `not_found`.

### WebSocket `connection.checked`

Server to client, after a check, sign-in or Reconnect of an MCP Server, Connector or Connection. `04-settings-connectors` and the Connection checks send it too.

```json
{
  "target": "mcp_server | connector | connection",
  "id": "string",
  "status": "ok | auth | fail | off | checking",
  "detail": "string | null",
  "latency_ms": "number | null"
}
```

## UI

Integrations, under Other MCP servers ("Servers you added yourself") after the Connectors (`04-settings-connectors`), A→Z by name: one card per server no Connector stands for, with its brand icon, the name, and under it scope, target, tool count, the account its last Signed-in check ran for and the accounts still missing a sign-in ([integrations-for-every-account](integrations-for-every-account.md)). The status reads ● connected, ◐ needs auth, ✕ failed, ○ disabled or ◐ removed, or the Signed-in check's reading. The action is Sign in for a server that needs auth or a removed http or sse one, Sign in for the other accounts for a connected one some account lacks, Reconnect for a failed one, and Manage otherwise. Picking a card opens a pane beside the list (Behavior 18) with Close, read-only Details (name, the Connector that signs it in, scope, transport, command or URL, config file, auth, status and its detail, env var names, and "set (values are never shown)" for headers), the Sign-in section, the tool list A→Z ("Tools are listed once the server is connected."), Reconnect, Disconnect or Enable, and Remove with a confirm that shows the `claude mcp remove` command. A removed server's pane has Details and Tools only. The list and the pane scroll on their own. A server that fails its automatic check shows a Failing pill and its reason on the card, under the page's check strip and problem banner (`automatic-health-checks`).

- Loading: "Loading integrations…" until both lists answer.
- Checking: a row reads "◌ checking" until the first Probe answers.
- Error: a row whose Probe failed shows the start error in place of scope and target. A list that does not load reads "Could not read MCP servers: <reason>".

## Rejected

- **Env vars passed to `claude mcp add -e`**: Claude Code would keep them in its config in plain text.
- **A copy of the server list in `state.db`**: the operator also edits servers with the CLI, so a copy drifts. Only removed and disabled names are stored.
- **`claude mcp list` for status**: it checks one account and spawns every server each time. A Probe gives status and tools per account in one pass.
- **Claude Code's per-project disable**: it would need one write per Repo per account, and misses sessions outside a Repo.

## Glossary

- **Probe**: A short Agent SDK session that reads which MCP Servers connect and which tools they give, then stops before the model runs.
- **MCP Server** (changed): A server registered in Claude Code that gives the agent tools (Slack, Atlassian, a database). The console registers it in the Claude Code home and in every Claude account.

## ADR

- **0004, amended: MCP headers stay with Claude Code**: secrets live in the Keychain, except headers for http and sse MCP servers. Claude Code sends those itself and keeps them in its own config file, so the console cannot hold them. The API and the agent's `add_mcp_server` take them (Behavior 6); the page adds none. Considered: refusing secret headers, which blocks servers that only take an API key header.

## Seams

- **Backend + SQLite, over HTTP** (fakes for the `claude` CLI wrapper, the Probe and the Keychain adapter): 1 to 15, 20.
- **Backend + SQLite, over WebSocket**: 16.
- **Launcher process**: 4, 15. Runs `ops-console mcp-exec` against a fake Keychain and a stub command, and asserts the child's env and that nothing is printed.
- **Browser** (Playwright, the lists answered by the test): 17 to 19.
- **Setup tools** (backend over HTTP, `backend/test/setup-tools.test.ts`): 21.

## Out of scope

- Servers that back a Connection: [sessions-set-up-connections](sessions-set-up-connections.md).
- Connector sign-in screens, which call these endpoints: `04-settings-connectors`.
- Copying registrations to a newly added account: `02-settings-agents`.
- Claude Code's approval prompt for project `.mcp.json` servers: shown as `auth` with the detail "pending approval in Claude Code"; approving stays in Claude Code.
