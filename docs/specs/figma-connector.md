# Figma Connector

**Status:** shipped
**Open:** Behaviors 2, 3, 7 and 8 are checked against a fake server only. The sign-in and a real read against Figma wait for the operator's account.
**Design:** the Connector pane of Integrations (`design/ops-console.html`), as for Sentry: a numbered sign-in step and Disconnect. No new screen.

## Problem

The operator works from Figma designs and wants a Session to read them: look at a frame, take its layout, text, variables and
styles, read the comments, and then change the code. Today they describe the design in words or paste screenshots. Figma has
an MCP server for this, but the console has no Connector for it, so it is not one click away and has no status.

## Behavior

1. Integrations lists Figma as a Connector under Docs & design, with status `off`.
2. Connect takes no body. It registers the `figma` MCP Server at Figma's hosted address in the Claude Code home and every
   Claude account if it is missing, turns it on if it was turned off, and signs in as
   [integrations-for-every-account](integrations-for-every-account.md) describes: the Daemon sign-in first, and Claude
   Code's browser sign-in when Figma turns the console's client away. The operator types nothing in the console. The
   Connector's status follows the server's.
3. Every Session's runs, a PR Session's Rounds included, can call every tool of the Figma server, writes included, and
   any tool Figma adds later. The console refuses none and asks nothing of its own; a call follows the Session's Access
   mode as any MCP tool's does.
4. Each call writes an Action Log row before it runs, with the tool and its main inputs, capped and redacted, never the
   whole call. A call to Figma's server under another name (the desktop server `figma-desktop`, a claude.ai connector, a
   plugin, in any case) is logged the same way.
5. While Figma is connected and the run starts its server, the agent is told what to do when Figma refuses a call
   (Behavior 8).
6. A Verification, a Fix and a Reply in thread do not start the Figma server and are told nothing about it.
7. Each Figma call shows in the Session as a step naming the tool, as other MCP tools do.
8. Figma may refuse a call: no edit access, no seat that allows it, a plan without access, a rate limit (Professional
   seats get 200 calls a day and 10 a minute; View and Collab seats 20 a month; Starter plans none). The agent receives
   Figma's own message and the Connector's status does not change. The agent calls `whoami` once, tells the operator the
   account, plan, tier and seat it reports and what that seat gets, and does not retry the call. The pane says what the
   plans allow.
9. When Figma turns away the client the console registers, the console keeps that refusal and the same Connect goes on
   with Claude Code's sign-in. A sign-in that fails there leaves the status `auth` with the reason, and the pane shows it.
10. A sign-in the operator does not finish within 5 minutes is stopped and reads `auth`. Cancel stops one that waits.
11. Disconnect removes the `figma` server and clears the Connector's stored state, as for any server Connector, the
    console's own sign-in included. It signs the operator out of nothing at Figma.
12. A Figma server the operator turned off in Integrations reads `fail`, "figma is turned off in MCP servers". Connect
    turns it back on.
13. No token appears in a response, event, log or the agent's prompt.
14. Two Sessions with Figma connected both read it, and each Session's calls are its own.
15. What must not regress: the other Connectors, the MCP servers page, Sessions while Figma is not connected (no server
    starts and the agent is told nothing about Figma), and Disconnect of Jira or Bitbucket, which share another server.

## Settled

- **Other names of Figma's server** (a claude.ai connector, a plugin, the desktop server, in any case) are logged as the
  console's `figma` server is. A server of another vendor is left alone.
- **Remote server only.** Figma's desktop server needs the Figma desktop app and Dev Mode and has fewer tools. It is not
  part of this release.
- **Reach**: every Session's runs. A Verification, a Fix and a Reply in thread leave it out, by the scope rule that keeps
  Connector servers out of jobs.
- **Status follows the server**, as for Sentry, Slack and Jira: Figma has no CLI.
- **No account label** is required: the pane shows a label only if the server reports one.

## Not required

- **Figma's limits enforced by the console.** The console shows what Figma answers; it counts no calls.
- **The desktop server and Dev Mode selection.** The remote server reads a file by its link.
- **Reading a file the operator's Figma account cannot open.** Figma refuses it, and the agent says so.

## Safety

The agent gains every tool of one service in Session runs, writes included, as the Access mode allows. In Full access,
the default, a Figma file's text, a comment or a link in a design can steer a write, as any text the agent reads can.
Every call has an Action Log row before it runs. The server starts in no job. The sign-in is the console's Daemon
sign-in in the Keychain, or Claude Code's own when Figma turns the console's client away; the console keeps no other
credential.

## Database

```sql
INSERT INTO connectors (id, status, config) VALUES ('figma', 'off', '{}') ON CONFLICT DO NOTHING;
```

One migration, as `0040_connector_google` seeded the Google Connectors. Migration of existing rows: none.

## API

### `GET /connectors`

Returns Figma in the fixed order, after the log sources. Its `via` reads "Figma MCP". Its config is an empty object, and a
`PATCH` with any field answers `validation_failed`.

### `POST /connectors/figma/connect`, `DELETE /connectors/figma/sign-in`, `DELETE /connectors/figma/credentials`

Connect, Cancel and Disconnect, as for every Connector. Connect takes no body and answers 202. Errors:
`connector_not_connected` when an action needs Figma and it is not connected.

## UI

- **Connector pane**: Figma's brand icon, one numbered step "Sign in to Figma" with Connect, then status and Disconnect, as
  for Sentry. A note under the step: "Sessions can read your designs and call Figma's other tools. Figma's own limits
  apply: Dev and Full seats on a paid plan get 200 calls a day on Professional, View and Collab seats 20 a month, and
  Starter plans none."
- **States**: off, waiting for sign-in (with Cancel), connected, `auth` with the reason, `fail` when the server is off.
- **Session transcript**: Figma calls as steps, with Figma's message when it refuses one.

## Rejected

- **A read list, with every other tool refused.** Runs are never blocked on the console's account
  ([runs-never-blocked](runs-never-blocked.md)).
- **The desktop server first.** It needs the desktop app and offers fewer tools.
- **A REST API bridge.** It cannot give the agent `get_design_context`, which is the tool that makes design to code work.

## Glossary

Figma joins the list of Connectors.

## Seams

- **Connector list and Connect** (backend + SQLite, over HTTP, fake MCP server): 1, 2, 9, 10, 11, 12, 15.
- **Run reach and the agent's note** (backend with a fake agent runtime; the Action Log summary as a unit): 3, 4, 5, 6, 14.
- **Pane** (frontend e2e with the API mocked): 1, 8, 9, UI states.
- **Sign-in and a real read** (the operator's Figma account, run by hand): 2, 3, 7, 8. Neither the agent nor CI can sign in
  to Figma, so this is the closing check.

## Out of scope

- The desktop server, a REST API bridge, and enforcing Figma's rate limits.
