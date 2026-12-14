# Gmail Connector

**Status:** shipped
**Open:** no real Gmail sign-in ran. The Gmail API calls are read from Google's REST reference for `users.messages.list`, `users.messages.get`, `users.threads.get` and `users.labels.list`, and checked against a stand-in for Google, not against Google. The shipped client's Cloud project lists `gmail.readonly` under its restricted scopes (the operator's screenshot, 2026-12-14); until Google verifies it, the sign-in shows Google's unverified-app warning and serves the project's test users only, as Drive's `drive.readonly` does.
**Design:** the Connector pane of Integrations (`design/ops-console.html`), unchanged: Google Docs's one sign-in step.

## Problem

A Session cannot read the mail an incident or a customer sends: an alert email, a vendor's notice, a thread with a customer. The operator wants Gmail connected with one click and one Google account, as Google Docs, Sheets and Drive are, and wants Sessions to read mail without being able to send it.

## Behavior

1. Integrations lists Gmail as a Connector under Chat, beside Slack, Teams and Outlook, with status `off`. Its `via` reads "Gmail API · read only".
2. Gmail is a Google Connector ([google-workspace-connector](google-workspace-connector.md)): Connect takes no body and runs Google's sign-in with the client the build ships, a loopback redirect and PKCE; the refresh token goes to the Keychain; the bridge `ops-console google-mcp gmail` is registered as the MCP Server `gmail` in the Claude Code home and every Claude account; the check mints an access token; Disconnect revokes at Google unless another connected Google Connector uses the same account. Every behavior of that spec holds for Gmail.
3. The sign-in asks `openid`, `email` and `https://www.googleapis.com/auth/gmail.readonly`, nothing wider.
4. The bridge offers four tools, each with `readOnlyHint: true`:
   - `search_messages`: Gmail's search syntax in `query`, up to 50 messages (20 by default), newest first, one line each: id, thread id, date, sender, subject.
   - `read_message`: one message by id or Gmail link: its id, thread, labels, From, To, Cc, Date and Subject, the name, type and size of each attachment, and its text. The text is the plain part, or else the HTML part with the tags taken out. An attachment's content is never read.
   - `read_thread`: every message of a thread, oldest first, each as `read_message` shows it.
   - `list_labels`: each label's id, name and kind.
   Text is cut at 100,000 characters.
5. No tool sends, drafts, replies, forwards, labels, archives, trashes or deletes, and the scope does not allow it: no Access mode, `full` included, can change the mailbox.
6. The pane's note reads: "Read only. Sessions can search and read your mail and threads and list your labels. They cannot send, draft, label, archive or delete."
7. Every Session's runs, a PR Session's Rounds included, get Gmail's tools while it is connected. A Verification, a Fix and a Reply in thread do not.
8. What must not regress: the other Google Connectors, Slack, Teams and Outlook under Chat, and Sessions while Gmail is not connected.

## Settled

- **Route**: the console's Google bridge and the shipped client, the route of Google Docs, Sheets and Drive. One sign-in flow and one client for all of Google.
- **Scope**: `gmail.readonly`. The operator asked for read only.
- **Server name**: `gmail`, stdio, `ops-console google-mcp gmail`.
- **Keychain** (ADR 0004): `mcp:gmail`, holding the client id, the client secret and the refresh token, as the other Google Connectors hold theirs.
- **Action Log**: Gmail's calls are not summarized by the console, as Google Docs's are not; Claude Code's own transcript holds them.
- **Migration**: `0073_outlook_teams_gmail_google` sets Gmail's row back to `off` with the config `{}`.
- **Group: Chat.** Mail sits with chat, beside Slack, Teams and Outlook.

## Not required

- **Sending, drafts, labels, filters.** A later change could add a write scope and tools; it would need Google's restricted-scope review for `gmail.modify` or `gmail.compose`.
- **Attachments' content.** The agent sees names and sizes only.
- **Google's hosted Gmail MCP server.** See Rejected.

## Safety

The agent gains Gmail's four read tools in Session runs, and none in a Verification, a Fix or a Reply in thread. It reads every mail the account can read, and that mail goes to the agent and then to Anthropic's API. It cannot change the mailbox: the scope Google grants is read only, and the bridge has no write tool. Text in a mail can still steer what the agent does with its other tools. The refresh token stays in the Keychain; the bridge holds an access token in memory for an hour at most.

## Database

```sql
UPDATE connectors SET status = 'off', config = '{}', status_detail = NULL, account_label = NULL, login = NULL WHERE id = 'gmail';
```

## API

`GET /connectors` returns Gmail with `via` "Gmail API · read only" and the config `{}`; a `PATCH` with any field answers `validation_failed`. `POST /connectors/gmail/connect`, `DELETE /connectors/gmail/sign-in` and `DELETE /connectors/gmail/credentials` are Connect, Cancel and Disconnect, as for the other Google Connectors.

## UI

- **Connector pane**: the Gmail mark, one step "Sign in to Gmail" with Connect, "Opens Google in your browser. Pick the Google account to use; every Claude account uses it.", and the note (6). Connected: the email, Reconnect and Disconnect. Disconnect's warning is the Google Connectors' own.
- **States**: off, waiting with Open Google and Cancel, connected, `auth` with the reason, `fail` when Google does not answer.

## Rejected

- **Google's hosted Gmail MCP server with the operator's own Google client**: a Session could send, reply, forward, label and filter, but the operator had to create a Google Cloud client, paste its ID and secret, and sign in through Claude Code in each Claude account. It lost to one-click sign-in and read only.

## Glossary

- **Connector**: Gmail stays in the list.

## ADR

- **Claude Code is the integration layer** (0005): Gmail joins the Google bridge route. The hosted-server route with the operator's client is a Considered Option there.

## Seams

- **Gmail tools** (unit, a stand-in for Google): 4, 5.
- **Connect, check and Disconnect** (backend + SQLite, a fake Google): 2, 3.
- **Pane** (frontend e2e, API mocked): 1, 6, UI states.
- **A real Google account** (by hand): the unverified-app warning, 3, 4.

## Out of scope

- Writes, attachments' content, several Gmail accounts.
