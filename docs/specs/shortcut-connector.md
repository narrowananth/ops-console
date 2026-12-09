# Shortcut Connector

**Status:** shipped
**Open:** no real sign-in, read or write ran.
**Design:** the Connector pane of Integrations (`design/ops-console.html`), as for Notion and Sentry: a numbered sign-in step and Disconnect.

## Problem

The operator tracks stories, epics and iterations in Shortcut and wants a Session to read them, and to write back: a story
created from a review, a comment on an epic, a story moved. Today the operator pastes text into the Session. Shortcut
offers a hosted MCP server, but the console has no Connector for it, so it has no one-click sign-in and no status.

## Behavior

### Connector

1. Integrations lists Shortcut as a Connector under Code & tickets, with status `off`.
2. Connect takes no body. It registers the `shortcut` MCP Server at `https://mcp.shortcut.com/mcp` in the Claude Code home
   and every Claude account if it is missing, turns it on if it was turned off, and signs in as
   [integrations-for-every-account](integrations-for-every-account.md) describes: the Daemon sign-in first, and Claude
   Code's browser sign-in when Shortcut turns the console's client away. The operator types nothing in the console. The
   status follows the server's, as for Notion.
3. A sign-in the operator does not finish within 5 minutes is stopped and reads `auth`. Cancel stops one that waits.
   Disconnect removes the server and the stored state, the console's own sign-in included, and signs the operator out of
   nothing at Shortcut. A Shortcut server turned off in Integrations reads `fail`, "shortcut is turned off in MCP
   servers", and Connect turns it back on.
4. Every Session's runs, a PR Session's Rounds included, can call every tool of Shortcut's server, and any tool Shortcut
   adds later. A Verification, a Fix and a Reply in thread do not start the server.

### Calls

5. A Shortcut call follows the Session's Access mode as any MCP tool's does. The console refuses no Shortcut tool and asks
   nothing of its own.
6. Each Shortcut call writes an Action Log row before it runs, with the tool and its main inputs (the story, epic or
   iteration it acts on, in either id style, the title or text, whether it archives), capped in length and redacted. A
   call to Shortcut's server under another name (a claude.ai connector, a plugin, in any case) is logged the same way.
7. Shortcut may refuse a call: an item the account cannot reach, a rate limit (200 requests a minute on the REST API).
   The agent receives Shortcut's message and the Connector's status does not change.
8. What must not regress: the other Connectors, the MCP servers page, and Sessions while Shortcut is not connected (no
   server starts and the agent is told nothing about Shortcut).

## Settled

- **Hosted server, no bridge.** Shortcut's own repository of a local MCP server is archived. The hosted server signs in
  with OAuth, so no API token is asked for.
- **Server names**: a call to Shortcut's server under the names a plugin or a claude.ai connector gives it, in any case, is
  logged as one to the console's `shortcut` server is.

## Not required

- **A Shortcut token and the REST API.** No bridge is built.
- **A list of Shortcut's tools** in the pane.
- **Enforcing Shortcut's rate limit.** The console shows what Shortcut answers.

## Safety

As for [notion-connector](notion-connector.md): the agent gains Shortcut's tools in Session runs, and none in a
Verification, a Fix or a Reply in thread. A call runs as the Access mode allows, with no ask of the console's own: in Full
access, the default, a story's or a comment's text can steer a write or a delete. Every call has an Action Log row before
it runs. The sign-in is the console's Daemon sign-in in the Keychain, or Claude Code's own; the console keeps no other
credential.

## Database

```sql
INSERT INTO connectors (id, status, config) VALUES ('shortcut', 'off', '{}') ON CONFLICT DO NOTHING;
```

One migration, as `0055_connector_notion`. Migration of existing rows: none.

## API

### `GET /connectors`

Returns Shortcut in the fixed order, after Notion. Its `via` reads "Shortcut MCP". Its config is an empty object, and a
`PATCH` with any field answers `validation_failed`.

### `POST /connectors/shortcut/connect`, `DELETE /connectors/shortcut/sign-in`, `DELETE /connectors/shortcut/credentials`

Connect, Cancel and Disconnect, as for every Connector.

## UI

- **Connector pane**: Shortcut's brand icon, one numbered step "Sign in to Shortcut" with Connect, then status and
  Disconnect. A note under the step: "Sessions can read and change your stories, epics and iterations. Shortcut's own
  limit is 200 requests a minute."
- **States**: off, waiting for sign-in (with Cancel), connected, `auth` with the reason, `fail` when the server is off.

## Rejected

- **A console bridge on the REST API with an API token.** Needed while Shortcut had only a local server. The hosted server
  signs in with OAuth and needs no credential from the console.
- **The archived local server** (`npx @shortcut/mcp`): archived, takes a full-access token.
- **Tool classes by a rule on the words of a tool's name**, where a write asks and a delete always asks: runs are never
  blocked or asked on the console's account ([runs-never-blocked](runs-never-blocked.md)).

## Glossary

Shortcut joins the list of Connectors.

## ADR

None.

## Seams

- **Action Log summary** (unit): 6.
- **Run reach and calls** (backend + SQLite, fake agent runtime): 4, 5, 6.
- **Connector list and Connect** (backend + SQLite, over HTTP, fake MCP server): 1, 2, 3, 8.
- **Pane** (frontend e2e, API mocked): 1, UI states.
- **Sign-in, a real read and a real write** (the operator's Shortcut account, by hand): 2, 4, 6, 7.

## Out of scope

- A REST API bridge, a tool list in the pane, enforcing Shortcut's limit.
