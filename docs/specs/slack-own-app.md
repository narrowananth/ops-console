# Slack Connector: your own Slack app

**Status:** shipped
**Open:** no real Slack sign-in ran; the fake Claude CLI stands in. Unverified: that Slack's MCP server takes an internal
app with PKCE on; and that a Claude account other than the active one stops using the old app's sign-in once the client
changes, since Claude Code keeps its tokens per folder and only the active account signs in again.
**Design:** the Connector pane of Integrations (`design/ops-console.html`). New Relic's pane, with a choice card above the
sign-in step, is the model.

## Problem

The Slack Connector always signs in to Slack's MCP server through Claude's Slack app, the one Claude Code's Slack plugin
uses. The operator's workspace has its own Slack app for the console, and wants Sessions to reach Slack through that
app: under its name, with the scopes and the admin approval the workspace gave it. Today the client ID is fixed in code,
and a Slack server registered by hand with another client is put back to Claude's app on the next Connect.

## Behavior

1. Slack's pane has a Slack app card above the sign-in step: Claude's app or Your own app. Claude's app is the default,
   and a Connector that never chose reads Claude's app. Its sign-in works as before.
2. Your own app shows a Client ID field, the steps to set the app up in Slack, and the redirect URL
   `http://localhost:3118/callback` with a Copy button. Connect stays off until the field holds a Slack client ID: digits,
   a dot, digits.
3. Connect and Reconnect send the choice: `{ slack_app: 'claude' }` or `{ slack_app: 'own', client_id }`. The console
   keeps both in the Connector's config before the sign-in starts. Your own app with no client ID sent and none kept is
   refused with `validation_failed` and nothing changes. A client ID of any other shape is refused the same way, and so
   is a config saved with your own app and no client ID.
4. The `slack` MCP Server is registered in the Claude Code home and every Claude account with the chosen app's client ID
   and callback port 3118. A choice that differs from the registered one registers the server again, which opens Slack's
   sign-in in the active account, as a server newly added does. The same choice registers nothing and signs in as before.
5. The sign-in is Claude Code's, per account, as before: your own app signs in with PKCE and the client ID alone. The
   console asks for, keeps and passes no client secret.
6. A sign-in Slack refuses (PKCE off, a redirect URL missing, an app the admin has not approved) leaves the status `auth`
   with the reason Claude Code gave. The choice stays kept, so the pane shows it, and the operator can switch back to
   Claude's app and Reconnect.
7. Switching back to Claude's app keeps the typed client ID in config, so switching to Your own app again fills the field.
8. Once the Connector is not off, a choice in the card that differs from the kept one changes the sign-in step's line to
   say that the step's button, Reconnect while connected and Connect otherwise, moves Slack to that app in every Claude
   account and opens Slack's sign-in.
9. While a sign-in waits, the choice and the field are disabled.
10. With your own app kept, the Connector's `via` reads `Slack MCP · your own Slack app`: the row and the pane's
    "Reached through" line show it. With Claude's app it reads `Slack MCP`.
11. Disconnect removes the server as before and keeps the choice and the client ID for the next Connect. Its warning
    says so.
12. The server keeps the name `slack`, so the agent's tools stay `mcp__slack__*` and nothing that names them changes.

## Settled

- **Slack app**: the term for the app the Slack Connector signs in through; two values, `claude` and `own`.
- **PKCE only**: your own app must have PKCE turned on in Slack (OAuth & Permissions). Turning it on is one-way at Slack,
  and Slack ends a PKCE app's refresh tokens after 30 days; the Connector then reads `auth` and Reconnect signs in.
- **Callback port**: 3118 for both apps; Claude Code builds the redirect as `http://localhost:<port>/callback`.
- **When the choice applies**: at Connect or Reconnect only. A config change alone registers nothing.
- **No migration**: a stored Slack config without the new fields reads `slack_app: 'claude'` and `client_id: ''`.

## Not required

- **Checking the client ID with Slack before the sign-in**: a wrong ID shows as Slack's refusal in the sign-in.
- **Signing in the accounts that are not active**: as today, they sign in from the pane's per-account section.

## Safety

No change. The agent reaches Slack through the same `slack` server and the same tools.

## Database

No schema change. The Connector's config JSON gains two fields:

```sql
-- connectors.config for id 'slack' (JSON):
--   slack_app: 'claude' | 'own', default 'claude'
--   client_id: '' or '<digits>.<digits>', the operator's own Slack app's client ID; not a secret
```

## API

### `POST /connectors/slack/connect`

Body adds two optional fields:

```json
{ "slack_app": "own", "client_id": "1234567890.1234567890123" }
```

- `slack_app`: `claude` or `own`; left out keeps the kept choice.
- `client_id`: digits, a dot, digits; left out keeps the kept one.

| Status | Error code          | When                                                       |
| ------ | ------------------- | ---------------------------------------------------------- |
| 400    | `validation_failed` | `client_id` of another shape, or `slack_app` not a value |
| 400    | `validation_failed` | Your own app with no client ID sent and none kept      |

### `GET /connectors`

Slack's `config` always carries `slack_app` and `client_id`; `via` follows Behavior 10.

## UI

Integrations › Slack pane:

- A Slack app card above "Sign in to Slack", with a segmented choice: Claude's app, Your own app.
- Claude's app: one line, it signs in through the app Claude Code's Slack plugin uses, with nothing to set up in Slack.
- Your own app: the Client ID field (mono), where to find it, the setup steps (Agents: Slack MCP Server on; OAuth &
  Permissions: PKCE on and the redirect URL; user token scopes; install; admin approval), the redirect URL with Copy, and
  the 30-day note.
- States: not connected (Connect), connected (Reconnect), choice changed while connected (Behavior 8), signing in
  (disabled), needs auth with the reason (the sign-in step's alert, as today).

## Rejected

- **Replace Claude's client ID with the operator's app in code**: Slack lets only internal and Marketplace apps use its
  MCP server, so an internal app in code breaks Slack for every other install of the console.
- **Client secret (confidential OAuth)**: Claude Code keeps a client secret in its private store per account folder,
  which the console's copy of a registration between folders does not carry. It needs a Keychain item, masking and a
  `claude mcp add` in every folder. PKCE needs none of them.
- **The console's own Daemon sign-in for Slack**: needs a fixed `localhost:3118` redirect and a static client in the
  Daemon sign-in; a larger change than the operator asked for.

## Glossary

- **Slack app**: the Slack app the Slack Connector signs in through: Claude's app, the one Claude Code's Slack plugin
  uses, or the operator's own, named by its client ID and signed in with PKCE.

## Seams

- **Backend + SQLite** (HTTP against the daemon, with the fake Claude CLI writing each account's config): 3, 4, 5, 6, 7,
  10, 11, 12.
- **Browser** (Playwright, the API routed): 1, 2, 3, 8, 9, 10.

## Out of scope

- A client secret for apps that cannot turn PKCE on: its own spec if one is needed.
- Choosing the Slack app per Claude account.
- Authenticate on a `slack` server removed from the MCP list registers it again with no OAuth client, as before this
  change; the next Connect of the Slack Connector registers the chosen app.
