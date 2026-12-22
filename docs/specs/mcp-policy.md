# Managed policy and outside MCP clients

**Status:** shipped
**Design:** none. Settings › MCP clients sits in the Access group beside Remote access. The approval page and the
Managed by notes use the existing Settings rows and the `components/ui` kit.

## Problem

An administrator who rolls the console out to a team had no way to set what it may do on every machine. They could not
cap Access modes, keep an agent out, keep Remote access closed, turn off OTLP export or updates, or lock a setting. The
operator saw nothing saying a control was managed.

An agent outside the console (Claude Desktop, Cursor, a script) could not reach the console's Sessions. It could not list
them, read one, start one, send a message, or catch up on what finished while it was away. t3code serves an MCP endpoint
with its own sign-in for this; the console served Console tools only to its own runs.

## Behavior

### Managed policy

1. **Where it comes from.** The daemon reads the Managed policy once at start: a policy file
   (`/Library/Application Support/OpsConsole/policy.json`, `C:\Program Files\OpsConsole\policy.json`,
   `/etc/ops-console/policy.json`), a macOS configuration profile for `dev.ops-console.desktop`, or the
   `HKLM\SOFTWARE\Policies\OpsConsole` registry key Group Policy writes. Two sources at once are refused, not merged.
   A policy deployed later applies at the next start.
2. **Fail closed.** A policy that does not parse, holds a key this build does not know, or manages a setting no
   Settings key takes stops the daemon with exit code 78 and a message naming the file and the first problem. The CLI
   and the Desktop app keep running with such a policy, with updates off and a line saying why.
3. **Managed settings.** A setting the policy marks `locked` reads as the policy says everywhere, shows "Managed by
   <organization>" and takes no change (409 `setting_locked`). One not locked replaces the default until the operator
   changes it.
4. **Limits.** The Access ceiling caps every Session's Access mode. `agents.allowed` leaves the other agents out of
   pickers, runs and moves; `agents.accounts` pins Program, Launch arguments and Environment on every account of an
   agent, locked or as a default. `remoteAccess` limits the Remote access modes, forces Require approval for new
   devices, and caps the Scopes a Pairing code grants (Read is always granted). `otlpExport: false` turns OTLP export
   off; `worktreeLayoutCommands: false` keeps every Repo's layout commands from running; `updates` turns updates off,
   points them at a mirror, or keeps installs on Stable.
5. **Outside MCP clients switch.** `mcpClients: false` closes the MCP endpoint and every OAuth route with 403
   `policy_denied`, refuses Client tokens and Device tokens on it, ends every MCP client's sign-in at start, and greys
   out Settings › MCP clients with the Managed by note.
6. **What clients learn.** `GET /policy` names the organization, the support link, the source and a fingerprint, the
   locked settings and each limit, never a value such as a feed URL or an agent's environment. Settings shows a Managed
   by banner with the support link.
7. **`ops-console policy`** shows the installed policy and whether the running daemon loaded it (by fingerprint),
   checks a draft as a start would (with the running daemon checking its managed settings), lists the manageable
   settings with their defaults, and writes the ADMX, ADML and a configuration profile for a policy.

### Outside MCP clients

8. **MCP endpoint.** The daemon serves MCP over Streamable HTTP at `/mcp`, on its own port and on the Remote port. Every
   request carries `Authorization: Bearer`. On the daemon's own port that is an MCP client's access token or a Client
   token; on the Remote port it is a Device token, and nothing else. A request without one answers 401 with a
   `WWW-Authenticate` header that names the resource metadata on the daemon's own port.
9. **Tools.** `list_sessions` lists Sessions newest active first, archived ones when asked, with a search and a cursor.
   `read_session` reads a Session's conversation as the `read_session` Console tool does. `start_session` starts a
   Session in a Repo (by name or id, on its default branch unless one is named) or with no Repo, and sends its first
   message. `send_message` sends a message to a Session as the operator would, a slash command included.
   `get_milestones` reads the Milestone feed after a cursor. `tool_search` finds tools by words and returns their
   schemas.
10. **Tool exposure.** `/mcp` lists every tool. `/mcp?tools=deferred` lists only `tool_search`; a client finds the
    others through it and calls them by name.
11. **Scopes on the Remote port.** A Device token's Scopes apply: Read for `list_sessions`, `read_session`,
    `get_milestones` and `tool_search`; Sessions for `start_session` and `send_message`. A tool the device lacks the
    Scope for answers an error naming the Scope; a Pending device gets 403 `approval_pending`.
12. **Milestones.** A Milestone is written when a Session's run ends (done, failed, stopped, usage limit) and when it
    needs the operator (an Approval, an Agent question, a Masked field). The daemon keeps the last 1,000 in memory.
    Each has a cursor; `get_milestones` and `GET /milestones` return those after a cursor, oldest first. A cursor from
    an earlier start, or one older than the oldest kept, answers `reset: true` with the oldest kept.
13. **Sign-in by OAuth.** The daemon is its own OAuth 2.1 authorization server on its own port: protected resource
    metadata, authorization server metadata, dynamic client registration, an authorization endpoint, a token endpoint
    with PKCE (S256 only) and refresh, and revocation. A client may register only `https` redirect addresses or `http`
    ones on a loopback host.
14. **Approval page.** The authorization endpoint sends the browser to the console's approval page, which names the
    client and where it sends the browser back. Allow sends the browser back with a code; Deny sends it back with
    `access_denied`. Only a Loopback client may see or answer it: on the Remote port the authorization endpoint
    answers 403 `loopback_only`, and the page says to approve on the console's machine. A request waits 10 minutes.
15. **Tokens.** An access token lasts one hour; its refresh token turns it into a new pair and lasts 30 days unused.
    Each refresh replaces both. The daemon keeps only SHA-256 hashes.
16. **Client tokens.** Settings › MCP clients makes a Client token for a client that cannot sign in by OAuth: a name,
    then the token shown once with a Copy button and the MCP URL. It does not expire; Revoke ends it.
17. **Connected clients.** Settings › MCP clients lists every signed-in client and Client token A→Z by name, with when
    it was made and last used, and Revoke, which ends it at once. The tab shows the MCP URL with Copy.
    `ops-console mcp url` prints it.
18. **Action Log.** Allowing a client, making a Client token and revoking either write an Access row to the Action Log.
    A message an MCP client sends runs as the operator's.

## Settled

- **MCP client**: an agent or program outside the console that calls `/mcp`, signed in by OAuth or with a Client token.
- **Client token**: a long-lived MCP credential made in Settings; shown once.
- **Milestone**: a Session event an MCP client catches up on: run ended, or needs the operator.
- Clients and their token hashes are SQLite rows. Approval requests and authorization codes stay in memory; a restart
  drops them and the client asks again.
- The endpoint is stateless: each request gets its own MCP server. No server-sent stream on `GET /mcp`.
- The Remote port takes Device tokens on `/mcp` and no OAuth sign-in, so ADR 0003's rule that the Remote port trusts
  only Device tokens and Socket tickets holds.
- A Device token reaches `/mcp` with the Scopes it paired with; a Client token and an OAuth token act as a Loopback
  client limited to the six tools.

## Not required

- **Push of Milestones.** A client polls `get_milestones`; no SSE stream or webhook.
- **Milestones across restarts.** A restart answers `reset: true` and the client reads Sessions again.
- **Per-client Scopes.** Every MCP client gets the six tools.

## Safety

An MCP client starts and messages Sessions as the operator. Runs it starts take the Session's Access mode and the
Access ceiling, and every action of the agent writes its usual Action Log rows. Sign-in needs the operator's click on
this machine. The Remote port's Scopes still apply. A Managed policy can close the endpoint.

## Database

```sql
CREATE TABLE mcp_clients (
  id text PRIMARY KEY NOT NULL,         -- the OAuth client_id
  name text NOT NULL,
  kind text NOT NULL,                   -- 'oauth' or 'token'
  redirect_uris text DEFAULT '[]' NOT NULL, -- JSON array; empty for a Client token
  access_hash text,                     -- SHA-256 of the access token or Client token
  access_expires_at text,               -- null for a Client token
  refresh_hash text,
  approved_at text,                     -- null for a registration not yet allowed
  last_used_at text,
  created_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE UNIQUE INDEX mcp_clients_access_hash_unique ON mcp_clients (access_hash);
CREATE UNIQUE INDEX mcp_clients_refresh_hash_unique ON mcp_clients (refresh_hash);
```

A registration not allowed within a day is deleted at the next registration.

## API

### Common

```json
// McpClient
{
  "id": "mcpc_…",
  "name": "Claude Desktop",
  "kind": "oauth",              // or "token"
  "redirect_host": "127.0.0.1:53682", // null for a Client token
  "created_at": "…",
  "last_used_at": "…"           // null before first use
}
```

| Status | Error code       | When                                                   |
| ------ | ---------------- | ------------------------------------------------------ |
| 403    | `policy_denied`  | The Managed policy turned outside MCP clients off      |
| 403    | `loopback_only`  | A Paired device called a Loopback-only route           |
| 404    | `not_found`      | No such client or approval request, or it timed out    |

### `GET /mcp-clients`

`{ data: McpClient[], meta: { url, allowed, message } }`: signed-in clients and Client tokens; `url` is the MCP URL,
`allowed` false with `message` when the policy closes the endpoint. Read.

### `POST /mcp-clients/tokens`

Body `{ "name": "CI script" }`. 201 `{ data: { client: McpClient, token } }`. Loopback only.

### `DELETE /mcp-clients/:id`

Revokes the client or Client token. 204. Loopback only.

### `GET /mcp-clients/requests/:id`, `POST /mcp-clients/requests/:id/approve`, `POST /mcp-clients/requests/:id/deny`

The approval page's request: `{ client_name, redirect_uri, expires_at }`. Approve and Deny answer
`{ redirect_url }` the page sends the browser to. Loopback only.

### `GET /milestones?after=&limit=`

`{ data: Milestone[], meta: { next_cursor, reset } }`. Read.

```json
// Milestone
{
  "cursor": "k2x9a:42",
  "kind": "ended",              // or "needs_input"
  "session_id": "…",
  "at": "…",
  "detail": "done"              // done, failed, stopped, rate_limited, approval, question, secret
}
```

### Outside `/api`

`POST /mcp`, `GET /.well-known/oauth-protected-resource`, `GET /.well-known/oauth-authorization-server`,
`POST /oauth/register`, `GET /oauth/authorize`, `POST /oauth/token`, `POST /oauth/revoke`, as MCP's authorization
spec and RFC 7591, 8414, 9728 and 7009 describe them. OAuth errors use OAuth's `{ error, error_description }`.

### WebSocket `mcp_clients.changed`

Server to Loopback clients, `{}`, when a client signs in, a Client token is made, or either is revoked.

## UI

- **Settings › MCP clients** (Access group): the MCP URL with Copy, a line on `?tools=deferred`, New Client token
  (name, then the token once with Copy), and the list with Revoke. Empty: "No MCP client has signed in." Loading and
  error states as every pane. A Paired device sees the list read only. Policy off: the Managed by note, no list
  actions.
- **Approval page** (`/mcp-authorize/:id`): the client's name, where it sends the browser back, Allow and Deny. A
  request that timed out says so. On a Paired device it says to approve on the console's machine.
