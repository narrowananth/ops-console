# Render Connector

**Status:** shipped
**Open:** no real Render account ran. Unverified: that a Read only key refuses the write tools, and the wording of Render's refusals. Proved with the real `mcp-remote` against a local stand-in server: `Authorization: Bearer <key>` reaches the MCP address from `RENDER_AUTH`. Not proved: on a 401 `mcp-remote` starts OAuth discovery and waits instead of exiting, so a refused key reads `fail` after the Probe's wait; Behavior 4's `auth` holds only for a failure whose text says 401, 403 or unauthorized. Claude Code expands `${RENDER_AUTH}` in registered args itself: while the variable is unset it leaves the text and warns "Missing environment variables".
**Design:** the Connector pane of Integrations (`design/ops-console.html`): New Relic's pane with its API key field is the model.

## Problem

The operator runs services on Render and wants a Session to read them: services, deploys, events, logs, metrics and
databases. A Session may also change them: set an environment variable, trigger a deploy. Render has a hosted MCP server,
but it signs in with an API key, and the console must not write that key into a config file (ADR 0004), so it has no
Connector today.

## Behavior

### Connector

1. Integrations lists Render as a Connector under Run & ship, with status `off`.
2. Render's pane has one step: an API key field and Connect. The operator creates the key in the Render dashboard and pastes
   it. Connect takes `{ api_key }`, refuses one under 8 characters, and stores it in the Keychain under the server's name. The key
   never appears in a response, event, log, config file or the agent's prompt.
3. Connect registers the `render` MCP Server in the Claude Code home and every Claude account, started through the launcher
   as a stdio command that reaches `https://mcp.render.com/mcp` with the header `Authorization: Bearer <key>`. The key
   reaches only that server's process, from the Keychain, at start. The status follows the server's.
4. A key Render refuses leaves the status `auth` with Render's reason. The pane offers Reconnect with a new key. A server
   turned off in Integrations reads `fail`, "render is turned off in MCP servers", and Connect turns it back on.
5. Disconnect removes the server and the stored key, and revokes nothing at Render. The pane says to delete the key in
   the dashboard.
6. Every Session's runs, a PR Session's Rounds included, can call every tool of Render's server. A Verification, a Fix and
   a Reply in thread do not start it.

### Calls

7. A Render call follows the Session's Access mode as any MCP tool's does. The console refuses no Render tool and asks
   nothing of its own.
8. Each Render call writes an Action Log row before it runs, with the tool and its main inputs (the service, the variable
   names without their values, the SQL text), capped in length and redacted. A call to Render's server under another
   name (a claude.ai connector, a plugin, in any case) is logged the same way.
9. The pane tells the operator which key to give: a key with Read only lets Sessions read, and a key with Read and write
   also lets them make changes, deploys and environment changes included. A call the key cannot make fails with Render's
   own message.
10. Render may refuse a call, and the agent receives Render's message. The Connector's status does not change.
11. What must not regress: the other Connectors, the MCP servers page, Sessions while Render is not connected (no server
    starts, nothing about Render in the prompt), and the launcher's secret handling for GitHub and the Connections.

## Settled

- **Stdio through `mcp-remote`.** The launcher starts `npx -y mcp-remote https://mcp.render.com/mcp --header
  Authorization:${RENDER_AUTH}` with `RENDER_AUTH=Bearer <key>` in its environment, so the key is in the Keychain and in
  one process's environment, as GitHub's token is. `mcp-remote` is the npm package that bridges a stdio client to an HTTP
  server with headers. It starts through the immutable versioned installs of [mcp-package-installs](mcp-package-installs.md).
- **API key, not OAuth.** Render documents OAuth only for its own plugins and clients it names. The manual route it
  documents is the key.
- **Env var carries the whole header value** (`Bearer <key>`), because a space in an argument is not safe through every
  launcher.
- **Render's tools have no delete.** Render says deletions are done in the dashboard or the REST API.
- **Server names**: a call to Render's server under the names a plugin or a claude.ai connector gives it, in any case, is
  logged as one to the console's `render` server is.

## Not required

- **OAuth sign-in** for Render.
- **A key picker or a workspace picker.** The agent chooses the workspace with `select_workspace`.
- **Showing which permissions the key has.** Render's answer to a refused call says.
- **A Render REST bridge.**

## Safety

The agent gains Render's tools in Session runs, and none in a Verification, a Fix or a Reply in thread. The credential is
the operator's key: with Read only it cannot write whatever the agent asks; with Read and write it can, as the Access mode
allows, with no ask of the console's own. In Full access, the default, text from a log, a service name or a pull request
can steer a deploy or an environment change. Every call has an Action Log row before it runs, with variable names and never
their values. The key is in the Keychain and in the one server process's environment while it runs. `mcp-remote` is a
community package; it runs as the operator like any other server.

## Database

```sql
INSERT INTO connectors (id, status, config) VALUES ('render', 'off', '{}') ON CONFLICT DO NOTHING;
```

One migration, as `0055_connector_notion`. Migration of existing rows: none.

## API

### `GET /connectors`

Returns Render in the fixed order, after Shortcut. Its `via` reads "Render MCP". Its config is an empty object, and a
`PATCH` with any field answers `validation_failed`. The key is never in a response.

### `POST /connectors/render/connect`

Body `{ "api_key": "<key>" }`, 8 to 200 characters. Answers 202. With no `api_key`, while the Connector is not off, the server is registered again with the key the Keychain holds, where an account or the Claude Code home lacks it, and checked. A blank, shorter or longer key answers `validation_failed`, as does a missing one while no key is held or the Connector is off.

### `DELETE /connectors/render/sign-in`, `DELETE /connectors/render/credentials`

Cancel and Disconnect, as for every Connector. Disconnect removes the stored key.

## UI

- **Connector pane**: Render's brand icon, a masked "Render API key" field with a link to the dashboard page that creates
  one, and Connect. A note: "Create the key with Read only to let Sessions read your services, deploys and logs, or with
  Read and write to let them make changes too, deploys and environment changes included." After Connect the field is
  empty and the pane shows Reconnect and Disconnect. Reconnect with the field empty keeps the key held; a key typed replaces it.
- **States**: off, connected, `auth` with the reason (a key Render refused), `fail` when the server is off.

## Rejected

- **The key in the server's registered headers.** It would sit in Claude Code's config file in the clear.
- **The key in the agent's environment for a header expansion.** Every command the agent runs would see it.
- **Render's local Go server.** It needs a binary the operator installs.
- **Tool classes**, where a write asks and a deploy or an environment change always asks: runs are never blocked or asked
  on the console's account ([runs-never-blocked](runs-never-blocked.md)).

## Glossary

None added or changed.

## ADR

- **Secrets in Keychain** (0004): no change. The key is held as GitHub's token is.

## Seams

- **Action Log summary** (unit): 8.
- **Run reach and calls** (backend + SQLite, fake agent runtime): 6, 7, 8.
- **Connect, key handling and Disconnect** (backend + SQLite, over HTTP, fake launcher and Keychain): 1 to 5, 11.
- **Header reaches the server** (real `mcp-remote` against a local stand-in HTTP server that records the header): 3.
- **Pane** (frontend e2e, API mocked): 2, 4, 9, UI states.
- **A real Render account** (by hand): 3, 9, 10.

## Out of scope

- OAuth, a REST bridge, a workspace picker, showing the key's permissions.
