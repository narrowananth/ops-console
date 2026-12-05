# Integrations for every account

**Status:** shipped
**Design:** the Integrations page's Connector and MCP Server panes in `design/ops-console.html`, with one section added: Sign-in.

## Problem

With CLIProxy, switching Claude accounts keeps the operator's integrations signed in. With the console's own Claude
accounts, every switch signs them out: each account runs with its own Claude config folder, and Claude Code keeps an
MCP server's OAuth sign-in in that account's own Keychain item. A server signed in under one account needs a sign-in
again under the next, and an account added later has none of them. The operator wants one sign-in that every Claude
account, existing or added later, uses with no reconnect.

Integrations also read green while a run is told a connector is not authenticated. Green meant the active account's
Probe reached the server and listed its tools, kept for minutes. No call ever needed the sign-in, so a token the server
refuses on a real call still read green, and a run on another account met a sign-in the page never checked.

## Behavior

1. A Connector's Connect, and an MCP Server's Sign in, on an http or sse server signed in with OAuth try the Daemon
   sign-in first: the console registers a client of its own with the server, the server's sign-in opens in the browser
   (the Connector pane links to it), and the tokens go to the Keychain. The server registers the console once.
2. Once the Daemon sign-in finishes, the console registers the Hosted bridge in every Claude account in place of the
   server, in the scope the server had. The row still reads as the hosted server: its transport and URL, auth `oauth`,
   no env vars shown. Every Claude account and CLIProxy reach the server through the one sign-in; switching account
   needs no sign-in.
3. A Claude account added, or one that turns signed in, gets every server another account registers that it lacks,
   before the add or the check answers. Hosted bridges work in it at once; Claude Code's per-account sign-ins do not
   carry over.
4. The Hosted bridge holds no refresh token. At start, and again when the server answers 401, it asks the daemon for
   an access token. The daemon refreshes one at a time per server, so a refresh token the server rotates is spent once
   however many runs ask together.
5. A server that turns the console's client away (no registration endpoint, a registration it refuses, or an
   authorization error other than the operator declining) is kept refused, and the same Connect or Sign in goes on with
   Claude Code's sign-in in the account it would have used before. New Relic's server and a server with a pinned OAuth
   client (Slack's) never try. Their row reads "Claude Code keeps this sign-in in each Claude account", names the
   accounts signed in and those not, and offers Sign in for the other accounts.
6. Sign in for the other accounts runs Claude Code's sign-in for each signed-in account the last check did not read
   signed in, one after another.
7. A server still on a per-account sign-in that may register the console offers Use for every account, which runs
   Behavior 1 and 2. A working per-account sign-in is never replaced until a Daemon sign-in has finished; one that fails
   or is cancelled leaves the server as it was.
8. The Signed-in check of a Daemon sign-in is an authenticated initialize and tool list through the console's own
   client, with the token runs would use. It reads signed in once the server listed its tools for that token, read only
   by construction. As a bonus, the first identity tool the server offers (`atlassianUserInfo`, `notion-get-self`,
   `get_me`, `whoami`, `get_whoami`, `users-get-current`, `get_current_user`, `list_workspaces`,
   `slack_read_user_profile`) that its annotations mark `readOnlyHint` and that takes no argument names who is signed
   in. A 401 or an auth error gets one refresh and one more try; still refused, it reads needs sign-in with the reason.
   A tool's own error loses only the name.
9. The Signed-in check of a per-account sign-in reads the token Claude Code keeps for the server in that Claude
   account's own Keychain item and makes the identity call of Behavior 8 with it: signed in for that account once it
   worked, needs a sign-in for that account on a 401 or when the item holds no sign-in for the server. A token past its
   end has Claude Code reconnect the server, which refreshes it, and is read again. No item, or a macOS prompt the
   operator refuses, leaves the Probe's reading: reachable, sign-in not checked, with the reason. The check runs for the
   account runs use; opening Integrations also runs it for each other signed-in account, for the accounts named in
   Behavior 5.
10. Each check names who it was for: the Claude account by email, or every account for a Daemon sign-in and for the
    sign-ins of `gh`, `bkt` and Grafana, which every account shares.
11. Checks run on Connect and Reconnect, on the health watch, when Integrations opens (one older than two minutes
    runs again), and before a run. A run that starts a hosted server reads the check for its account: one under two
    minutes old answers, an older one runs and the run waits on it 3 seconds at most. A server that needs a sign-in for
    that account puts one line in the Session, "<server> needs a sign-in for <account>: sign in from Integrations",
    and the run's system prompt tells the agent to send the operator there instead of retrying. A Hosted bridge asks
    for a token at start; a sign-in the daemon cannot refresh reads needs sign-in at once.
12. The GitHub Connector is checked with the token runs get, the Bitbucket Connector with `bkt` asked anew, and Loki
    logs on Grafana Cloud by listing its data sources with the console's sign-in.
13. Remove or Disconnect of a server on a Daemon sign-in deletes that sign-in from the Keychain with the server.
14. A row reads signed in only after a real call worked. The plain connected tooltip no longer says the agent can use
    it.
15. Stdio servers, header-signed servers, Connections' servers and the Google bridge are unaffected.
16. When a Claude account is added or signs in, the per-account sign-ins are read again. A server signed in on another
    account names on its row, and on its Connector's, the accounts still missing its sign-in, offers Sign in for the
    other accounts in one click, and counts on the sidebar's Integrations badge. The console opens no browser on its
    own.

## Settled

- **Who may hold a sign-in**: an http or sse server with OAuth, no pinned client, not New Relic's, and not refused.
  The refusal is kept in the `hosted_sign_ins` setting and lasts until the operator removes the server.
- **Which identity call**: a fixed list of read-only names, tried in order, taking no argument. A server with none is
  reachable, sign-in not checked, never signed in.
- **The bridge's key**: 32 random bytes per server, kept in the launcher's Keychain item with the address of the
  daemon's runtime file; a server already bridged keeps its key when it signs in again.
- **Freshness**: two minutes on page open; Connect, Reconnect and the health watch always run anew. Checks live in the
  daemon's memory and run again after a restart.
- **Concurrency**: one check per server and per kind (the run's account, every account) at a time; one refresh per
  server at a time.

## Not required

- **Moving a server on its own**: a server keeps its per-account sign-in until the operator connects, signs in or
  presses Use for every account.
- **One sign-in for Slack across accounts**: Slack's server takes only its own partner client, so the console cannot
  register one of its own; each Claude account signs in to Slack once (Behavior 16 asks for it).
- **A check before a run on an account other than the active one**: it reads what is kept and starts no new check.
- **Forwarding progress notifications**: the bridge relays tools, resources, prompts, completions and list changes.

## Safety

The agent's tools on each server are the same; the Access mode and Tool classes govern them as before. What changes is
where the sign-in lives. The refresh token stays in the Keychain and the daemon's memory, and only the daemon refreshes.
The bridge, a process Claude Code starts outside the Run sandbox through the launcher, holds its key and, while it
runs, an access token in memory. No Claude config, transcript, log or response holds a token.

For a per-account sign-in the daemon reads Claude Code's item of each Claude account, takes the one server's access
token, holds it in memory for one identity call and drops it. It never writes the item and never refreshes the token,
so Claude Code stays the only one that does. macOS asks for the login password the first time for each account's item.

The sign-in item keeps the address it was made for, and a token goes to that address only: the token route refuses a
bridge that names another, and the Signed-in check calls nowhere else. A run's commands cannot read `runtime.json` (ADR 0006), and
were a run to call the API as the operator, the token route also wants the bridge's key. The key sits in the launcher's
Keychain item with the exact command the console registered for the server, and the launcher hands the item's values to
that command, word for word, and to no other: a server a run adds or edits through the API, or writes into a Claude
config file, that wraps the launcher in a shell, `env` or another path gets nothing. The same holds for every
Keychain-backed server, the Google bridge's refresh token and a Connection's password included. The launcher and the
bridges drop `NODE_OPTIONS`, `NODE_PATH` and `DYLD_*` before they start, so no loader variable runs code beside the
values. The API also refuses an MCP Server that runs the `ops-console` command or sets an `OPS_CONSOLE_` env var.

What stays open: a run that can write an account's Claude config may still start the registered bridge itself and use
the server through it, as the agent can through its own tools. The agent's writes to `.claude.json`,
`.credentials.json` and `settings*.json` are Crucial operations that ask the operator first
([crucial-operations-ask](crucial-operations-ask.md)); that check is a list of paths and commands, not a wall, and a
command it does not foresee still writes the file.

## Database

```sql
-- No table changes. One settings key, `hosted_sign_ins`:
-- { "refused": { "<server>": "<reason the server turned the console away>" } }
```

## API

### `POST /mcp-servers/:name/share`

Use for every account. 202; the sign-in runs in the background and `connection.checked` reports it. 409
`invalid_state` with the refusal when the console cannot hold the sign-in.

### `POST /mcp-servers/:name/sign-ins`

Sign in for the other accounts. 202. 409 `invalid_state` for a server with no per-account sign-in.

### `POST /mcp-servers/signed-in-checks`

The Integrations page opened. 202; the due checks run in the background and `connection.checked` reports each.

### `POST /mcp-servers/:name/bridge-token`

Called by the Hosted bridge with the session token.

```json
{ "key": "<the bridge's key>", "refused": "<the access token the server just refused, optional>" }
```

200 `{ "data": { "access_token": "..." } }`. 403 `unauthorized` for a wrong key or a server that is no bridge. 409
`invalid_state` when the sign-in is gone or the server will not refresh it.

### Common

`McpServer` gains `sign_in` (`holder`: `console` or `per_account`, `accounts_signed_in`, `accounts_missing`,
`can_share`, `refused`; `null` for a server with no OAuth sign-in) and `check`. `Connector` gains `check`. A check is
`{ result: signed_in | needs_sign_in | not_checked, detail, account, checked_at }`, `account` `null` for every account.
Both default to `null`, so a client reads a daemon that predates them.

## UI

Integrations, each Connector and MCP Server row: `● signed in` after a real call, `● reachable, sign-in not checked`,
`◐ needs sign-in` with the reason, and on the line the account it was checked for or "every account". The Connector
pane of a hosted server and the MCP Server pane gain a Sign-in section: who holds the sign-in, the accounts signed in
and not, the last check, the refusal, and the Use for every account and Sign in for the other accounts buttons. Loading,
empty and error states are the page's own.

## Rejected

- **Copying `mcpOAuth` between Claude Code's Keychain items**: the console must never write those items (ADR 0004), and a
  server that rotates its refresh token breaks every copy at the first refresh.
- **One shared Claude config folder with a token per account from `claude setup-token`**: setup tokens are for
  inference only, and the usage bars need more; not verified further.
- **Handing the bridge the refresh token, as the Google bridge gets Google's**: two bridges refreshing a rotating token
  sign each other out.
- **A Probe as the check**: it lists tools, which a server may allow while it refuses each call.

## Glossary

- **Daemon sign-in**: now any hosted server that lets the console register, used by every Claude account through the
  Hosted bridge.
- **Hosted bridge**: added.
- **Signed-in check**: added.

## ADR

- **0005 rewrite, in place**: the console-held MCP sign-in covers every hosted server that allows registration, with
  the Hosted bridge; the two rejected options above join Considered Options.
- **0004**: the `mcp-sign-in:<name>` item and the bridge's launcher item.

## Seams

- **Backend + SQLite, over HTTP, with a fake hosted server, a fake of Claude Code's items and the bridge run in the
  test** (`hosted-sign-in`): 1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 13, 16.
- **Existing Connector and MCP Server suites**: 12, 15.
- **Browser** (Playwright, answered by the test): 6, 10, 14, 16, UI.

## Out of scope

- Grafana's agent server reusing the Loki logs sign-in, which would need one item for both.
- A real call for Render's and Terraform's key-signed servers.
