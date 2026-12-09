# Notion Connector

**Status:** shipped
**Open:** the sign-in and a real read and write against Notion are not run: Behaviors 2, 4, 6 and 7 are checked against a fake server and a fake agent runtime only.
**Design:** the Connector pane of Integrations (`design/ops-console.html`), as for Sentry and Figma: a numbered sign-in step and Disconnect.

## Problem

The operator keeps specs, notes and meeting records in Notion and wants a Session to read them, and to write back: a page
created from a design, a comment on a spec, a database row updated. Today the operator pastes text into the Session.
Notion has an MCP server, but the console has no Connector for it, so it has no one-click sign-in and no status.

## Behavior

### Connector

1. Integrations lists Notion as a Connector under Docs & design, with status `off`.
2. Connect takes no body. It registers the `notion` MCP Server at `https://mcp.notion.com/mcp` in the Claude Code home and
   every Claude account if it is missing, turns it on if it was turned off, and signs in as
   [integrations-for-every-account](integrations-for-every-account.md) describes: the Daemon sign-in first, and Claude
   Code's browser sign-in when Notion turns the console's client away. The operator types nothing in the console. The
   status follows the server's, as for Sentry.
3. A sign-in the operator does not finish within 5 minutes is stopped and reads `auth`. Cancel stops one that waits.
   Disconnect removes the server and the stored state, the console's own sign-in included, and signs the operator out of
   nothing at Notion. A Notion server turned off in Integrations reads `fail`, "notion is turned off in MCP servers", and
   Connect turns it back on.
4. Every Session's runs, a PR Session's Rounds included, can call every tool of Notion's server: reads, writes, deletes and
   any tool Notion adds later. A Verification, a Fix and a Reply in thread do not start the server.

### Calls

5. A Notion call follows the Session's Access mode as any MCP tool's does. The console refuses no Notion tool and asks
   nothing of its own.
6. Each Notion call writes an Action Log row before it runs, with the tool and its main inputs (the page or database it
   acts on, the title or text, the command of an update such as `replace_content`, whether it archives), capped in length
   and redacted, and no page content beyond that. A call to Notion's server under another name (a claude.ai connector, a
   plugin, in any case) is logged the same way.
7. Notion may refuse a call: a page the account cannot reach, a rate limit (180 requests a minute on other plans, 600 on
   Business and Enterprise). The agent receives Notion's message and the Connector's status does not change.
8. What must not regress: the other Connectors, the MCP servers page, and Sessions while Notion is not connected (no
   server starts and the agent is told nothing about Notion).

## Settled

- **Server names**: a call to Notion's server under the names a plugin or a claude.ai connector gives it, in any case, is
  logged as one to the console's `notion` server is.
- **Sign-in**: OAuth with PKCE and dynamic client registration. A Notion MCP token (Business and Enterprise) is not used.

## Not required

- **A Notion API bridge** or the older `/sse` address, which Notion retires on 2027-02-23.
- **Read-only Notion.** Notion has no read-only mode.
- **Enforcing Notion's limits.** The console shows what Notion answers.

## Safety

The agent gains Notion's tools in Session runs, and none in a Verification, a Fix or a Reply in thread. A call runs as the
Access mode allows, with no ask of the console's own: in Full access, the default, text from a Notion page, a comment or a
pull request can steer a write or a delete. Every call has an Action Log row before it runs. The sign-in is the console's
Daemon sign-in in the Keychain, or Claude Code's own; the console keeps no other credential.

## Database

```sql
INSERT INTO connectors (id, status, config) VALUES ('notion', 'off', '{}') ON CONFLICT DO NOTHING;
```

One migration, as `0054_connector_figma`. Migration of existing rows: none.

## API

### `GET /connectors`

Returns Notion in the fixed order, after Figma. Its `via` reads "Notion MCP". Its config is an empty object, and a `PATCH`
with any field answers `validation_failed`.

### `POST /connectors/notion/connect`, `DELETE /connectors/notion/sign-in`, `DELETE /connectors/notion/credentials`

Connect, Cancel and Disconnect, as for every Connector.

## UI

- **Connector pane**: Notion's brand icon, one numbered step "Sign in to Notion" with Connect, then status and Disconnect. A
  note under the step: "Sessions can read and change your workspace. Notion's own limits apply: 180 requests a minute, 600
  on Business and Enterprise."
- **States**: off, waiting for sign-in (with Cancel), connected, `auth` with the reason, `fail` when the server is off.

## Rejected

- **Refuse every Notion write**: the operator wants to write back.
- **Tool classes**, where a write asks except in Full access and a delete always asks: runs are never blocked or asked on
  the console's account ([runs-never-blocked](runs-never-blocked.md)).

## Glossary

Notion joins the list of Connectors.

## ADR

None.

## Seams

- **Action Log summary** (unit): 6.
- **Run reach and calls** (backend + SQLite, fake agent runtime): 4, 5, 6.
- **Connector list and Connect** (backend + SQLite, over HTTP, fake MCP server): 1, 2, 3, 8.
- **Pane** (frontend e2e, API mocked): 1, UI states.
- **Sign-in and a real read and write** (the operator's Notion account, by hand): 2, 4, 6, 7.

## Out of scope

- A REST API bridge, and enforcing Notion's limits.
