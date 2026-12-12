# Gmail Connector

**Status:** shipped
**Open:** no real Gmail sign-in ran. Read from Google's "Configure the Google Workspace MCP servers" guide on 2026-12-11 and 2026-12-12, and not checked against a sign-in: streamable HTTP; no dynamic client registration; the client must have "Use this client for an AI-powered agent" ticked or Google answers with `invalid token`; the scopes `gmail.readonly`, `gmail.compose`, `gmail.modify` and `gmail.settings.basic`, the last for `create_filter`. Read from the server's own `tools/list`, which answers with no sign-in, on 2026-12-12: `/mcp/v1` has 30 tools, `send_message`, `reply`, `forward`, `apply_sensitive_thread_label` and `apply_sensitive_message_label` among them; `/mcp/v1self` has 25 and no send; the tool and input names in Behavior 13. The guide does not say the server is GA; that it is comes from the operator's research. Read from Claude Code's MCP docs and its 2.1.326 binary and not run: `claude mcp add-json` with an `oauth` object (`clientId`, `callbackPort`, `scopes` as one space-separated string) and `--client-secret` reading `MCP_CLIENT_SECRET`, the secret kept in Claude Code's Keychain item and not its config, and settable only when the server is added. Unknown, and each changes what the operator sees: (1) Google calls `/mcp/v1` the address for hosts that answer form elicitation, and may ask a form-elicitation confirmation before a sensitive action, such as a send. Console runs answer no elicitation, so such a call may fail with Google's message; how often, and for which tools, is unverified until a real sign-in. (2) Whether Claude Code's sign-in gets a refresh token from Google: Claude Code adds `offline_access` only when the server advertises it, and Google says a Web client defaults to online access. Without one the Connector reads `auth` every hour. (3) That a Desktop client with a loopback callback works through Claude Code; Google's guide says Claude needs a Web application client, which this spec uses. (4) Whether a consent screen In production with restricted scopes, used only by the project's own owner, signs in without Google's verification. (5) Google lists tools with no sign-in and asks for one only at `tools/call`, so Claude Code may read the server connected before any sign-in, and an ended sign-in may still read connected (7) until a call fails.
**Design:** the Connector pane of Integrations (`design/ops-console.html`): Slack's Your own app card, with its Client ID field, setup steps and redirect URL with Copy, is the model, with a client secret field added.

## Problem

The operator's mail is in Gmail: alerts, customer reports, vendor notices. A Session cannot read a thread, find the mail about an outage, or draft a reply. Google runs a hosted Gmail MCP server, but it takes no client the console could register itself, and Gmail's scopes are restricted: a client the console shipped would need Google's verification and possibly a security assessment. So the operator brings their own Google OAuth client, and the console has no Connector that takes one.

## Behavior

### Connector

1. Integrations lists Gmail as a Connector under Chat, with status `off`.
2. Gmail's pane has a Your Google client step above the sign-in step: the setup steps, the redirect URL `http://localhost:3119/callback` with Copy, a Client ID field and a masked Client secret field. Connect stays off until the Client ID ends in `.apps.googleusercontent.com` and a secret is typed or held.
3. Connect takes `{ client_id, client_secret }`. It keeps the client ID in the Connector's config and the secret in the Keychain under `mcp-client-secret:gmail`. The secret never appears in a response, event, log, Claude Code config or the agent's prompt.
4. Connect registers the `gmail` MCP Server in the Claude Code home and every Claude account: HTTP at `https://gmailmcp.googleapis.com/mcp/v1`, with the client ID, callback port 3119 and the scopes `gmail.readonly gmail.compose gmail.modify gmail.settings.basic`, by running `claude mcp add-json … --client-secret` once per folder with `MCP_CLIENT_SECRET` set in that one command's environment from the Keychain. Claude Code keeps the secret in its own Keychain item for that folder. A folder that lacks the server later, an account added after Connect or one whose config Claude Code rewrote, gets it the same way.
5. The sign-in is Claude Code's, as for Slack's own app: a newly added server opens Google's sign-in in the active account, or in the Claude Code home through the Console relay. The pane shows "Open Google ↗" and Cancel while it waits; Claude accounts not active sign in from the pane's per-account section. The status follows the server's.
6. A sign-in Google refuses (a redirect URL not registered, the AI-powered agent box not ticked, an API not enabled, a user not on the test list, a Workspace that blocks the app) leaves the status `auth` with the reason Claude Code gave. The client ID and secret stay held, so Reconnect tries again once the operator fixes the client.
7. A sign-in that ends later reads `auth` at the next check, "Gmail needs signing in again". The pane adds: "A client whose audience is External and in Testing ends its sign-in after 7 days. Set the audience to Internal (Google Workspace) or publish it, then Reconnect."
8. Reconnect with the same client signs in again and registers nothing. A changed client ID or a new secret removes the server from every folder and adds it again, since Claude Code takes a secret only when a server is added. This drops the old sign-in, and Google's sign-in opens.
9. A server turned off in Integrations reads `fail`, "gmail is turned off in MCP servers", and Connect turns it back on.
10. Disconnect removes the server from every folder and the held secret, and keeps the client ID for the next Connect. It revokes nothing at Google; the pane says to remove the app's access at myaccount.google.com/permissions, and that the client stays in the operator's Cloud project.
11. Every Session's runs, a PR Session's Rounds included, can call every tool of Gmail's server. A Verification, a Fix and a Reply in thread do not start it.

### Calls

12. A Gmail call follows the Session's Access mode as any MCP tool's does. The console refuses no Gmail tool and asks nothing of its own.
13. Each Gmail call writes an Action Log row before it runs, with the tool and its main inputs: the thread, message, draft or label id (`threadId`, `messageId`, `draftId`, `labelId`, `replyToMessageId`, `replyThreadId`), a search's `query`, the label ids added or removed (`labelIds`, `addLabelIds`, `removeLabelIds`), a sensitive label's `labelOption`, a new label's `displayName`, a mail's `subject` and its recipients (`to`, `cc`, `bcc`), and a filter's sender, recipient, subject and query. Never a mail's `body`, `htmlBody` or `forwardText`, or an attachment. The summary relies on `/mcp/v1`'s 30 tools: `send_message`, `reply`, `forward`, `create_draft`, `update_draft`, `get_draft`, `list_drafts`, `get_thread`, `get_message`, `search_threads`, `label_thread`, `unlabel_thread`, `label_message`, `unlabel_message`, `update_message_labels`, `apply_sensitive_thread_label`, `apply_sensitive_message_label`, `trash_thread`, `untrash_thread`, `trash_message`, `untrash_message`, `mark_thread_spam`, `unmark_thread_spam`, `mark_message_spam`, `unmark_message_spam`, `list_labels`, `create_label`, `update_label`, `create_filter` and `list_filters`; a tool Google adds later is logged by the same inputs. Capped in length and redacted. A call to Google's Gmail server under another name (a claude.ai connector, a plugin, in any case) is logged the same way.
14. Google may refuse a call: a message that does not exist, a quota, a form-elicitation confirmation the run cannot answer (Open 1). The agent receives Google's message as a tool error, and the Connector's status does not change.
15. What must not regress: the Google Docs, Sheets and Drive Connectors and their bridge, Slack, the other Connectors, the MCP servers page, and Sessions while Gmail is not connected (no server starts, nothing about Gmail in the prompt).

## Settled

- **Group: Chat**, beside Slack and Microsoft 365: mail is where the team and its vendors talk. Google Docs, Sheets and Drive stay under Docs & design. The Chat group's subtitle reads "Where your team talks: chat and mail".
- **Order**: after Microsoft 365, last in the list.
- **Google's hosted server** at `https://gmailmcp.googleapis.com/mcp/v1`, reached by Claude Code over HTTP: the operator wants full access, and only this address has the send tools, `send_message`, `reply` and `forward`, and the sensitive-label tools. Google may ask a confirmation through form elicitation before a sensitive action, which console runs cannot answer (Open 1).
- **The operator's own client.** The console ships no Gmail client: `gmail.readonly`, `gmail.modify` and `gmail.compose` are restricted scopes, and a shared client would need Google's verification and possibly a CASA assessment.
- **Web application client** with the redirect `http://localhost:3119/callback`. Callback port 3119, one above Slack's.
- **The secret in the Keychain, never in Claude Code's config.** The console holds it as `mcp-client-secret:gmail` so it can add the server to a folder that lacks it; Claude Code holds its own copy per folder. It reaches a `claude` command only through `MCP_CLIENT_SECRET` in that command's environment, never its arguments.
- **Scopes pinned** with `oauth.scopes`: read, compose, modify and basic settings, so a sign-in reaches everything its rights allow, `create_filter` included.
- **Sign-in per Claude Code folder**, as Slack's: one sign-in in the home serves every run through the Console relay.
- **Client ID**: not a secret; kept in config and shown.
- **Server name**: `gmail`. A call to Google's Gmail server under another name, in any case, is logged as one to the console's is.
- **Migration**: one, `0070_connector_gmail`.

## Not required

- **Checking the client with Google before the sign-in.** A wrong client shows as Google's refusal.
- **Keeping a sign-in alive past a Testing client's 7 days.** The operator sees `auth` and the reason (7).
- **Creating the Cloud project, enabling the APIs or the client** for the operator. The pane lists the steps.
- **Signing in the Claude accounts that are not active**, as for Slack.

## Safety

The agent gains Gmail's tools in Session runs, and none in a Verification, a Fix or a Reply in thread. The credential is the operator's sign-in through their own client, with read, compose, modify and basic settings on the mailbox: it can read every mail, send, reply and forward as the operator, write drafts, label, trash or mark spam, and create filters, which can forward or delete mail that arrives later. A call runs as the Access mode allows, with no ask of the console's own. In Full access, the default, text in a mail, which anyone can send the operator, can steer a send, a forward, a trash or a filter. Every call has an Action Log row before it runs, with no body. The client secret is in the console's Keychain item and Claude Code's; the tokens are Claude Code's.

## Database

```sql
INSERT INTO connectors (id, status, config) VALUES ('gmail', 'off', '{"client_id":""}') ON CONFLICT DO NOTHING;
-- config.client_id: the operator's Google OAuth client ID; not a secret
```

Migration of existing rows: none.

## API

### `GET /connectors`

Returns Gmail in the fixed order, after Microsoft 365. Its `via` reads "Gmail MCP · your own Google client". Its config is `{ client_id }` and a `secret_stored` flag. A `PATCH` with any field answers `validation_failed`. The secret is never in a response.

### `POST /connectors/gmail/connect`

```json
{ "client_id": "123456789012-abc.apps.googleusercontent.com", "client_secret": "<secret>" }
```

- `client_id`: ends in `.apps.googleusercontent.com`, up to 200 characters; left out keeps the kept one.
- `client_secret`: 8 to 200 characters; left out keeps the held one.

Answers 202.

| Status | Error code          | When                                                     |
| ------ | ------------------- | -------------------------------------------------------- |
| 400    | `validation_failed` | A client ID or secret of the wrong shape                 |
| 400    | `validation_failed` | No client ID sent and none kept, or no secret sent and none held |

### `DELETE /connectors/gmail/sign-in`, `DELETE /connectors/gmail/credentials`

Cancel and Disconnect, as for every Connector. Disconnect removes the held secret and keeps the client ID.

## UI

- **Connector pane**: the Gmail brand icon, then a "Your Google client" step:
  - Steps: in a Google Cloud project, enable the Gmail API and the Gmail MCP API; set up the consent screen, Internal for a Google Workspace or External with yourself as a test user; create an OAuth client of type Web application with the redirect URL below and "Use this client for an AI-powered agent" ticked.
  - The redirect URL `http://localhost:3119/callback` with Copy.
  - "Client ID" (mono) and a masked "Client secret".
  - A note: "An External client in Testing signs you out after 7 days. Sessions can read your mail, send, reply and forward as you, write drafts, label, trash or mark spam, and create filters."
- Then "Sign in to Google" with Connect; waiting shows "Open Google ↗" and Cancel. Connected shows Reconnect and Disconnect, the client ID filled and the secret field empty.
- **States**: off, waiting with Cancel, connected, `auth` with the reason (refused sign-in, ended sign-in with the 7-day line), `fail` when the server is off.

## Rejected

- **A Gmail client shipped in the build**, as the Google Docs, Sheets and Drive Connectors have: restricted scopes need Google's verification and possibly CASA.
- **Gmail through the console's Google bridge**, as [google-workspace-connector](google-workspace-connector.md) planned: the console would write and keep Gmail's tools, where Google's server has them.
- **`https://gmailmcp.googleapis.com/mcp/v1self`**: Google's address for hosts that answer no form elicitation. It has no `send_message`, `reply` or `forward`, so Sessions could only draft, short of the full access the operator wants.
- **The console's Daemon sign-in and a Hosted bridge with the operator's client**: one sign-in for every folder, but the Daemon sign-in takes only clients it registers itself; a static client there is a larger change, as for Slack.
- **The secret on `claude`'s command line**: any process can read a command line.
- **A Desktop client**: Google's guide says Claude needs a Web application client, and the loopback route through Claude Code is unproved (Open).
- **Tool classes**, where a send, a trash or a filter asks: runs are never blocked or asked on the console's account ([runs-never-blocked](runs-never-blocked.md)).

## Glossary

- **Connector**: Gmail joins the list.

## ADR

- **Claude Code is the integration layer** (0005), contradicted, approved by the operator: the ADR reached Google through the console's bridge with a client the build ships, and listed "the operator brings their own Google OAuth client", "Claude Code's own OAuth for Google's servers" and "Google's remote MCP servers" as Considered Options that lost. Gmail takes all three. The ADR is rewritten in place: Docs, Sheets and Drive keep the bridge; Gmail uses Google's hosted server with the operator's own client through Claude Code's sign-in, because its restricted scopes rule out a shipped client. The replaced design, one route for every Google product, joins Considered Options with why it lost.
- **Secrets in Keychain** (0004): no contradiction. The secret is a console Keychain item, `mcp-client-secret:gmail`, which joins the ADR's list, and Claude Code's copy is in Claude Code's Keychain item, not its config. [slack-own-app](slack-own-app.md) rejected a client secret for Slack for the per-folder `claude mcp add` this Connector accepts.

## Seams

- **Action Log summary** (unit): 13.
- **Run reach and calls** (backend + SQLite, fake agent runtime): 11, 12, 13.
- **Connect, the secret's path to `claude`, Reconnect with a changed client, Disconnect** (backend + SQLite, over HTTP, the fake Claude CLI recording each folder's add and the environment it got, fake Keychain): 1 to 10, 15.
- **Pane** (frontend e2e, API mocked): 2, 6, 7, 8, UI states.
- **A real Google account** (by hand, a Workspace Internal client and an External Testing client): 4 to 7, 14, and Open items 1 to 5.

## Out of scope

- Google Calendar and Chat's hosted servers, the Daemon sign-in for a static client.
