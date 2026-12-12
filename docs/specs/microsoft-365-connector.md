# Microsoft 365 Connector

**Status:** shipped
**Open:** no real Microsoft 365 tenant ran. Read from Softeria's `ms-365-mcp-server` README on 2026-12-11, and from its published package (0.204.1) on 2026-12-12, not from a running server: MIT; Node 20 or later; `--org-mode` turns on Teams, SharePoint, shared mailboxes and the rest; device code sign-in through `--login`, checked with `--verify-login` and ended with `--logout`; the built-in client and tenant `common` by default; tokens kept in an encrypted file (AES-256-GCM) under `~/Library/Application Support/ms-365-mcp-server/`, with only the 32-byte key in the OS credential store through `keytar`. The package's code adds: the built-in client's ID is `084a3e9f-a9f4-43f7-89f9-d229cf97853e`; `--login` prints MSAL's device code message, then the `--verify-login` JSON; the message does not say how long the code lives, and the `expires_in` of Microsoft's answer (900 seconds by default) stays inside MSAL; `--verify-login` prints `{ success, message, userData: { displayName, userPrincipalName } }` and exits 0 either way; a failed `--login` prints the reason on stderr and exits 1; `keytar` is an optional dependency, and when it does not load the key is written to a `.cache-key` file beside the encrypted file; the operator accepted that, and the console adds no guard for it. Unknown: whether `keytar` loads under `npx` on this Mac; whether macOS asks the login password when the server's `keytar` first reads its key, and again after an `npx` update; whether 300 and more tools in every Session's tool list cost too much context, in which case `--enabled-tools` or one of the README's presets narrows them. Unknown: the wording of Graph's refusals.
**Design:** the Connector pane of Integrations (`design/ops-console.html`): GitHub's pane, which shows a one-time code and a link, is the model.

## Problem

The operator's team works in Microsoft 365: Teams chats and channels, Outlook mail and calendars, files in SharePoint and OneDrive. A Session cannot read a Teams thread about an incident, an email from a customer, or a runbook in SharePoint, and cannot post back. There is no Connector for Microsoft 365.

## Behavior

### Connector

1. Integrations lists Microsoft 365 as a Connector under Chat, with status `off`.
2. Microsoft 365's pane has one step, "Sign in to Microsoft 365", with Connect. Connect takes no body. The daemon runs `npx -y @softeria/ms-365-mcp-server --org-mode --login`, reads the device code and Microsoft's link from its output, and the pane shows both, with Copy on the code, "Code valid for about 15 minutes" under it, and "Open Microsoft ↗". `sign_in` holds `{ code, url }`, as GitHub's does.
3. When the operator finishes the sign-in, the server keeps the tokens in its own store, and the daemon runs `--verify-login`. Signed in: the console registers the `ms365` MCP Server in the Claude Code home and every Claude account as `npx -y @softeria/ms-365-mcp-server --org-mode`, and the Connector reads connected with the account's email.
4. The sign-in waits as long as Microsoft's code lives, 15 minutes from when the code shows. One not finished by then is stopped and reads `auth`, "Microsoft 365 sign-in did not finish within 15 minutes. That code has expired. Press Connect for a new code." Cancel stops one that waits and keeps the status the Connector had. However the wait ends without a sign-in (the limit, Cancel, a refusal), `sign_in` is cleared and the pane drops the code, with Connect enabled. A Connect while a sign-in waits stops the waiting `--login` first, so only the new code can sign the console in, and only it shows in the pane.
5. A tenant that does not let users consent to the app ends the sign-in with Microsoft's reason, and the Connector reads `auth` with it. The pane says the tenant's admin must grant consent to the app, and that Connect works once they have.
6. The Health check runs `--verify-login`. Signed in reads connected; not signed in, or a refresh Microsoft refused, reads `auth`, "Microsoft 365 needs signing in again", and Reconnect starts a new device code. A missing `npx` reads `fail` with the reason. A connected Microsoft 365 is checked again in the background when its last check is older than 10 minutes, as the Google Connectors are.
7. One sign-in serves every Claude account and CLIProxy: the server keeps it for this Mac's user, not per Claude Code folder.
8. A server turned off in Integrations reads `fail`, "ms365 is turned off in MCP servers", and Connect turns it back on.
9. Disconnect runs `--logout`, which clears the server's saved sign-in, then removes the server from every account and sets the Connector `off`. It revokes nothing at Microsoft; the pane says where to remove the app's access (My Apps, or the admin's Enterprise applications). A `--logout` that fails does not stop Disconnect, and the pane says the saved sign-in may remain.
10. Every Session's runs, a PR Session's Rounds included, can call every tool of the server: mail, calendar, OneDrive, SharePoint, Teams chats and channels, meetings, Excel, OneNote, To Do, Planner, contacts and the rest. A Verification, a Fix and a Reply in thread do not start it. The server's own `login`, `logout`, `select-account` and `remove-account` tools are among them.
11. In any Session but a PR Session, the agent's Setup tool `connect_connector` starts a Microsoft 365 Connect, and the code and link show in the pane and in the Session. The agent never sees a token.
12. On this Mac's Used by Connectors section lists Microsoft 365 under `npx`.

### Calls

13. A Microsoft 365 call follows the Session's Access mode as any MCP tool's does. The console refuses no tool and asks nothing of its own.
14. Each call writes an Action Log row before it runs, with the tool and its main inputs: the team, channel or chat, the mailbox and folder, the message, event, drive item or site id, a mail's or event's subject, a mail's recipients, a search's text. Never a message's body, a chat or channel message's text, an attachment or a file's content. Capped in length and redacted. A call to Softeria's server under another name (a hand-added `ms365` server, a plugin, in any case) is logged the same way.
15. Microsoft Graph may refuse a call: a permission the app or the user lacks, an item that does not exist, throttling. The agent receives the message as a tool error, and the Connector's status does not change.
16. The agent calling the server's `logout` or `remove-account` signs the Connector out: the next Health check reads `auth`.
17. What must not regress: the other Connectors, Slack under Chat, the MCP servers page, and Sessions while Microsoft 365 is not connected (no server starts, nothing about it in the prompt).

## Settled

- **Group: Chat.** Teams and Outlook are where the team talks, beside Slack; the files in SharePoint and OneDrive come along with the same sign-in. The Chat group's subtitle reads "Where your team talks: chat and mail".
- **Softeria's community server**, `@softeria/ms-365-mcp-server`, MIT, started with `npx` through [mcp-package-installs](mcp-package-installs.md), always with `--org-mode`, all tools, writes included.
- **Device code sign-in with the server's built-in client**, run by the daemon at Connect, as `gh`'s device sign-in is for GitHub. The operator registers no app.
- **The server keeps its tokens.** The console stores nothing for this Connector: no Keychain item of its own, nothing in config. The server's store is an encrypted file in its own folder, its key in the login Keychain, or in a `.cache-key` file beside the tokens when the server's optional `keytar` does not load (ADR).
- **Health check** is `--verify-login`, a daemon command with no model turn.
- **Server name**: `ms365`. A call to Softeria's server under another name, in any case, is logged as one to the console's is.
- **Migration**: one, `0069_connector_microsoft_365`.
- **What reads `fail`, not `auth`**: a server signed in that cannot reach Graph (offline, throttled, a 5xx), a sign-in the server could not save, and an `npx` that could not fetch or start the server. Each reads `fail` with the server's or npm's own words, with no path on this Mac. Only not signed in, a refresh Microsoft refused, or Microsoft refusing the sign-in reads `auth`.
- **How long the sign-in waits**: 15 minutes from when the code shows, the lifetime of Microsoft's device code. A shorter wait stops `--login` while the code on screen still looks usable, so a sign-in finished at Microsoft's page after that never reaches the console. The count starts at the code, not at the command, because `npx` may first spend a minute installing the package. `--login` does not print the lifetime, so the console uses Microsoft's default.
- **A command that will not stop**: at its limit, on Cancel or on Disconnect, `npx` and the server get SIGTERM, then SIGKILL 2 seconds later.
- **Connect with no `npx`** answers `tool_missing` and starts nothing, as CloudWatch logs does with no `aws`.
- **The code in the Session**: `connect_connector` answers with `sign_in`, the code and the link, once the command has printed both whole, waiting up to 10 seconds; it answers without them when they have not shown by then. GitHub's device code is answered the same way, and any other Connector's sign-in page as soon as it shows.
- **Reading `--login`'s output**: the console looks for the code and the link anywhere in what the command prints, on stdout or stderr, in any order. The link is the first whole `https://` address naming `devicelogin` or `/device`, or, when none does, the first on `microsoft.com` or `microsoftonline.com`. The code is the run of 6 to 12 capital letters and digits after the word "code", or, once the link is found, the first run of 8 to 12 holding both letters and digits. Output that names neither leaves the pane waiting with Cancel. The account comes from `--verify-login`'s JSON, not from `--login`'s.

## Not required

- **Personal Microsoft accounts.** Org mode targets work and school accounts. A personal account may sign in, and what Graph refuses it fails.
- **A client of the operator's own** (`MS365_MCP_CLIENT_ID`), a tenant ID, GCC High and app-only sign-in.
- **Read-only mode** and tool presets. All tools load.
- **Revoking the grant at Microsoft** on Disconnect.
- **Several Microsoft accounts.** The server can hold more than one; the Connector shows the one `--verify-login` names.

## Safety

The agent gains Microsoft 365's tools in Session runs, and none in a Verification, a Fix or a Reply in thread. The credential is the operator's sign-in through the built-in app, with the delegated permissions that app declares and the tenant allows. A call runs as the Access mode allows, with no ask of the console's own. In Full access, the default, text from an email, a Teams message, a document or a pull request can steer a write: a mail sent as the operator, a Teams message posted, an event created, a file changed or deleted. Every call has an Action Log row before it runs, with no message body and no file content. The tokens sit in the server's own encrypted file, and a run's commands can read that file and the Keychain key as the operator (ADR 0006). When the server's optional `keytar` does not load, the key sits in a `.cache-key` file beside the tokens, so anything that reads the folder reads both; the operator accepted this, and the console adds no guard for it. The server is a community package with a client its maintainers registered; it runs as the operator like any other server.

## Database

```sql
INSERT INTO connectors (id, status, config) VALUES ('microsoft_365', 'off', '{}') ON CONFLICT DO NOTHING;
```

Migration of existing rows: none.

## API

### `GET /connectors`

Returns Microsoft 365 in the fixed order, after Azure DevOps. Its `via` reads "Microsoft 365 MCP (Softeria)". Its config is an empty object, and a `PATCH` with any field answers `validation_failed`. `account_label` shows the signed-in email. While a sign-in waits, `sign_in` is `{ "code": "ABCD1234", "url": "https://microsoft.com/devicelogin" }`.

### `POST /connectors/microsoft_365/connect`, `DELETE /connectors/microsoft_365/sign-in`, `DELETE /connectors/microsoft_365/credentials`

Connect, Cancel and Disconnect, as for every Connector. Connect takes no body. Disconnect runs `--logout` first (9).

## UI

- **Connector pane**: the Microsoft 365 brand icon, one numbered step "Sign in to Microsoft 365" with Connect. Waiting: the code in large mono with Copy, "Code valid for about 15 minutes" under it, "Open Microsoft ↗", and Cancel. A note: "Uses Softeria's open-source server and its sign-in app. If your organization blocks apps users add themselves, ask your admin to grant consent first. Sessions can read and send mail, read and post in Teams, manage your calendar, and read and change files in OneDrive and SharePoint." Connected: the email, Reconnect and Disconnect. Disconnect's warning: "Signs the server out on this Mac. Remove its access in My Apps to revoke it at Microsoft."
- **Chat group**: its subtitle reads "Where your team talks: chat and mail".
- **States**: off, waiting with the code and Cancel, connected, `auth` with the reason (consent refused, sign-in expired, the code expired before the sign-in finished), `fail` with the reason (`npx` missing, the server turned off).

## Rejected

- **Microsoft's Work IQ server**: it needs Copilot Credits billing, an Entra app of the operator's own and admin consent, and its Claude Code sign-in is broken (microsoft/work-iq issue #234).
- **Agent 365's per-app servers**: Microsoft keeps them for backward compatibility only.
- **Claude Code's own OAuth for an HTTP server**: Softeria's server runs on this Mac over stdio and signs in itself.
- **Copying the server's tokens into the console's Keychain**: the server reads its own store, and two copies of a refresh token Microsoft rotates break at the first refresh.
- **Tool classes**, where sending a mail or a Teams message asks: runs are never blocked or asked on the console's account ([runs-never-blocked](runs-never-blocked.md)).

## Glossary

- **Connector**: Microsoft 365 joins the list.

## ADR

- **Secrets in Keychain** (0004), approved by the operator: a server that signs in itself may keep its own encrypted token file, with only the file's key in the Keychain, and the console stores nothing for it. Copying the tokens into the console's Keychain is a Considered Option there.
- **Claude Code is the integration layer** (0005): the server's own device code sign-in, run by the daemon, joins the provider sign-ins the ADR lists beside `gh`'s. No Considered Option is reversed.

## Seams

- **Action Log summary** (unit): 14.
- **Reading the code and link from `--login`'s output** (unit, recorded output): 2.
- **Run reach and calls** (backend + SQLite, fake agent runtime): 10, 13, 14, 16.
- **Connect, wait, Health check and Disconnect** (backend + SQLite, over HTTP and WebSocket, a scripted fake server answering `--login`, `--verify-login` and `--logout`): 1 to 9, 11, 12, 17.
- **Pane** (frontend e2e, API mocked): 2, 4, 5, UI states.
- **A real tenant** (by hand, one that allows user consent and one that does not): 2, 3, 5, 7, 15, and whether macOS asks for the login password.

## Out of scope

- A client of the operator's own, read-only mode, tool presets, personal accounts, several accounts.
