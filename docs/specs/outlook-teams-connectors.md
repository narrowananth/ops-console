# Outlook and Teams Connectors

**Status:** shipped
**Open:** no real Microsoft tenant ran. Read from Softeria's `ms-365-mcp-server` package (0.205.1) on 2026-12-14, its README, `PRESETS.md` and code, not from a running server: `--preset outlook` exposes Outlook's mail, calendar and contacts tools only (97, 8 scopes); `--preset teams` exposes Teams's chats, channels, meetings and presence (71, 31 scopes) and needs `--org-mode`; `--login` asks only the scopes of the tools the preset leaves; `MS365_MCP_TOKEN_CACHE_PATH` and `MS365_MCP_SELECTED_ACCOUNT_PATH` move the token file and the selected-account file, and the folder is made on first save; `--logout` deletes those two files and leaves the encryption key; the key is kept once per Mac in the OS credential store through `keytar`, or in a `.cache-key` file beside the token file when `keytar` does not load. The rest is as Softeria's server was read on 2026-12-11 and 2026-12-12: device code sign-in through `--login`, `--verify-login` printing `{ success, message, userData }`, the built-in client `084a3e9f-a9f4-43f7-89f9-d229cf97853e` and tenant `common`. Unknown: whether `keytar` loads under `npx` on this Mac; whether macOS asks the login password when the server first reads its key; the wording of Graph's refusals.
**Design:** the Connector pane of Integrations (`design/ops-console.html`): GitHub's pane, which shows a one-time code and a link, is the model.

## Problem

The operator's team works in Microsoft 365: Teams chats and channels, Outlook mail and calendars. A Session cannot read a Teams thread about an incident or an email from a customer, and cannot post back. The operator wants Outlook and Teams as two Connectors, each connected on its own, not one Microsoft 365 Connector that loads every Microsoft app.

## Behavior

### Connectors

1. Integrations lists Teams and Outlook as Connectors under Chat, beside Slack and Gmail, each with status `off`.
2. Each pane has one step, "Sign in to Outlook" or "Sign in to Teams", with Connect. Outlook's pane has a "Microsoft account" card above the step: Work or school, the default, or Personal (outlook.com, hotmail.com, live.com, or a Microsoft account made on another address). The choice is disabled while a sign-in waits. Outlook's Connect takes `{ microsoft_account: 'work' | 'personal' }`, and left out it uses the kind kept; Teams's Connect takes no body and is always work or school. The daemon runs `npx -y @softeria/ms-365-mcp-server --org-mode --preset <outlook|teams> --login` with the app's token files (11), leaving out `--org-mode` for a personal Outlook account, whose sign-in Microsoft refuses in org mode, reads the device code and Microsoft's link from its output, and the pane shows both, with Copy on the code, "Code valid for about 15 minutes" under it, and "Open Microsoft ↗". `sign_in` holds `{ code, url }`, as GitHub's does.
3. When the operator finishes the sign-in, the server keeps the tokens in the app's token file, and the daemon runs `--verify-login`. Signed in: the console registers the `outlook` or `teams` MCP Server in the Claude Code home and every Claude account as `npx -y @softeria/ms-365-mcp-server --org-mode --preset <app>`, without `--org-mode` for a personal Outlook account, with the app's token file paths as its env, and the Connector reads connected with the account's email. Outlook keeps the account kind in its config once the sign-in lands, and a server registered in the other mode is registered again in place. A sign-in that does not land keeps the kind kept before.
4. The sign-in waits as long as Microsoft's code lives, 15 minutes from when the code shows. One not finished by then is stopped and reads `auth`, "<Outlook|Teams> sign-in did not finish within 15 minutes. That code has expired. Press Connect for a new code." In org mode Microsoft's page says the code expired as soon as a personal account enters it, so the line then adds that cause: for Outlook, to choose Personal and Connect again; for Teams, that it needs a work or school account. Cancel stops one that waits and keeps the status the Connector had. However the wait ends without a sign-in (the limit, Cancel, a refusal), `sign_in` is cleared and the pane drops the code, with Connect enabled. A Connect while a sign-in waits stops the waiting `--login` first, so only the new code can sign the console in.
5. A tenant that does not let users consent to the app ends the sign-in with Microsoft's reason, and the Connector reads `auth` with it. The pane says the tenant's admin must grant consent to the app, and that Connect works once they have.
6. The Health check runs `--verify-login` for the app. Signed in reads connected; not signed in, or a refresh Microsoft refused, reads `auth`, "<Outlook|Teams> needs signing in again", and Reconnect starts a new device code. A missing `npx` reads `fail` with the reason. A connected Connector is checked again in the background when its last check is older than 10 minutes, as the Google Connectors are.
7. One sign-in per Connector serves every Claude account and CLIProxy: the server keeps it for this Mac's user, not per Claude Code folder.
8. A server turned off in Integrations reads `fail`, "<outlook|teams> is turned off in MCP servers", and Connect turns it back on.
9. Disconnect runs `--logout` for the app, in the mode of its account kind, which clears that app's saved sign-in only, then removes the app's server from every account and sets the Connector `off`. The other app stays signed in and connected. Outlook's account kind stays. It revokes nothing at Microsoft; the pane says where to remove the app's access (My Apps, or the admin's Enterprise applications). A `--logout` that fails does not stop Disconnect, and the Connector says the saved sign-in may remain and which folder to delete.
10. Outlook's tools are Softeria's `outlook` preset: mail, calendars and contacts, writes included. Teams's are the `teams` preset: chats, channels, channel tabs, meetings and presence, writes included. Every Session's runs, a PR Session's Rounds included, can call the tools of each connected one. A Verification, a Fix and a Reply in thread start neither.
11. Each app's sign-in sits in a folder of its own: `~/Library/Application Support/ms-365-mcp-server/ops-console-outlook/` or `…/ops-console-teams/`, holding `.token-cache.json` and `.selected-account.json`. The console passes both paths as `MS365_MCP_TOKEN_CACHE_PATH` and `MS365_MCP_SELECTED_ACCOUNT_PATH` to every command it runs and in the registered server's env, which the launcher hands the server.
12. In any Session but a PR Session, the agent's Setup tool `connect_connector` starts an Outlook or Teams Connect, Outlook's with the account kind kept, and the code and link show in the pane and in the Session. The agent never sees a token.
13. On this Mac's Used by Connectors section lists Outlook and Teams under `npx`.

### Calls

14. An Outlook or Teams call follows the Session's Access mode as any MCP tool's does. The console refuses no tool and asks nothing of its own.
15. Each call writes an Action Log row before it runs, with the service (Outlook or Teams), the tool and its main inputs: the team, channel or chat, the mailbox and folder, the message, event or item id, a mail's or event's subject, a mail's recipients or an event's attendees, a search's text. Never a message's body, a chat or channel message's text, an attachment or a file's content. Capped in length and redacted. A call to Softeria's server under another name is logged the same way: `outlook-mcp` and the like as Outlook, `ms-teams`, `teams-mcp` and the like as Teams, and `ms365`, `ms-365`, `microsoft365` and the like as Microsoft 365.
16. Microsoft Graph may refuse a call: a permission the app or the user lacks, an item that does not exist, throttling. The agent receives the message as a tool error, and the Connector's status does not change.
17. The agent calling a server's `logout` or `remove-account` signs that Connector out: its next Health check reads `auth`.
18. What must not regress: the other Connectors, Slack and Gmail under Chat, the MCP servers page, and Sessions while neither is connected (no server starts, nothing about them in the prompt).

## Settled

- **Two Connectors on one server.** Softeria's community server, `@softeria/ms-365-mcp-server`, MIT, started with `npx` through [mcp-package-installs](mcp-package-installs.md), one app-scoped preset each: `outlook` and `teams`. Teams always runs with `--org-mode`; Outlook runs with it for a work or school account and without it for a personal one. Writes included.
- **Outlook's account kind**: `work` or `personal` in the Connector's config, `work` until chosen. It changes only through Connect, with the registered server, so the two never disagree.
- **A token file per Connector.** Without one, the two would share the server's one token file, and Disconnect of one (`--logout`) would sign the other out.
- **Device code sign-in with the server's built-in client**, run by the daemon at Connect, as `gh`'s device sign-in is for GitHub. The operator registers no app.
- **The server keeps its tokens.** The console stores nothing for these Connectors: no Keychain item of their own beyond the launcher's env entry with the two file paths, nothing in config. The server's store is an encrypted file per app; its key is in the login Keychain, or in a `.cache-key` file beside the tokens when the server's optional `keytar` does not load (ADR 0004).
- **Health check** is `--verify-login`, a daemon command with no model turn.
- **Server names**: `outlook` and `teams`.
- **Migration**: `0073_outlook_teams_gmail_google` deletes the `microsoft_365` row and its check history and seeds `outlook` and `teams`.
- **What reads `fail`, not `auth`**: a server signed in that cannot reach Graph, a sign-in the server could not save, and an `npx` that could not fetch or start the server. Each reads `fail` with the server's or npm's own words, with no path on this Mac. Only not signed in, a refresh Microsoft refused, or Microsoft refusing the sign-in reads `auth`.
- **How long the sign-in waits**: 15 minutes from when the code shows, the lifetime of Microsoft's device code. The count starts at the code, not at the command, because `npx` may first spend a minute installing the package.
- **A command that will not stop**: at its limit, on Cancel or on Disconnect, `npx` and the server get SIGTERM, then SIGKILL 2 seconds later.
- **Connect with no `npx`** answers `tool_missing` and starts nothing.
- **The code in the Session**: `connect_connector` answers with `sign_in`, the code and the link, once the command has printed both whole, waiting up to 10 seconds.
- **Reading `--login`'s output**: the console looks for the code and the link anywhere in what the command prints, on stdout or stderr, in any order. The link is the first whole `https://` address naming `devicelogin` or `/device`, or, when none does, the first on `microsoft.com` or `microsoftonline.com`. The code is the run of 6 to 12 capital letters and digits after the word "code", or, once the link is found, the first run of 8 to 12 holding both letters and digits.
- **Mark**: both use the Microsoft mark; the brand set has no Outlook or Teams mark.

## Not required

- **Teams with a personal Microsoft account.** Microsoft's API has no Teams for personal accounts.
- **A client of the operator's own** (`MS365_MCP_CLIENT_ID`), a tenant ID, GCC High and app-only sign-in.
- **Read-only mode.** All of each preset's tools load.
- **OneDrive, SharePoint, OneNote, To Do, Planner, Excel.** Each could be its own Connector on another preset.
- **Revoking the grant at Microsoft** on Disconnect.
- **Several Microsoft accounts per Connector.** The Connector shows the one `--verify-login` names.

## Safety

The agent gains Outlook's and Teams's tools in Session runs, and none in a Verification, a Fix or a Reply in thread. The credential is the operator's sign-in through the built-in app, with the delegated permissions that app declares for the preset's tools and the tenant allows. A call runs as the Access mode allows, with no ask of the console's own. In Full access, the default, text from an email, a Teams message, a document or a pull request can steer a write: a mail sent as the operator, a Teams message posted, an event created. Every call has an Action Log row before it runs, with no message body and no file content. The tokens sit in the server's own encrypted files, and a run's commands can read those files and the Keychain key as the operator (ADR 0006). When the server's optional `keytar` does not load, the key sits in a `.cache-key` file beside the tokens, so anything that reads the folder reads both; the operator accepted this, and the console adds no guard for it. The server is a community package with a client its maintainers registered; it runs as the operator like any other server.

## Database

```sql
DELETE FROM health_checks WHERE target = 'connector' AND target_id = 'microsoft_365';
DELETE FROM connectors WHERE id = 'microsoft_365';
INSERT INTO connectors (id, status, config) VALUES ('outlook', 'off', '{}') ON CONFLICT DO NOTHING;
INSERT INTO connectors (id, status, config) VALUES ('teams', 'off', '{}') ON CONFLICT DO NOTHING;
```

## API

### `GET /connectors`

Returns Outlook and Teams in the fixed order, after Azure DevOps and before Gmail. `via` reads "Outlook MCP (Softeria)" and "Teams MCP (Softeria)". Outlook's config is `{ "account": "work" | "personal" }`, `work` for a row that holds none; Teams's is an empty object. A `PATCH` with any field answers `validation_failed`: Outlook's account changes through Connect. `account_label` shows the signed-in email. While a sign-in waits, `sign_in` is `{ "code": "ABCD1234", "url": "https://microsoft.com/devicelogin" }`.

### `POST /connectors/{outlook,teams}/connect`, `DELETE /connectors/{outlook,teams}/sign-in`, `DELETE /connectors/{outlook,teams}/credentials`

Connect, Cancel and Disconnect, as for every Connector. Outlook's Connect takes `{ "microsoft_account": "work" | "personal" }`, optional; Teams's takes no body. Disconnect runs `--logout` for the app first (9).

## UI

- **Connector pane**: the Microsoft mark; for Outlook the "Microsoft account" card with Work or school and Personal and a line on each; one numbered step "Sign in to Outlook" or "Sign in to Teams" with Connect. Waiting: the code in large mono with Copy, "Code valid for about 15 minutes" under it, "Open Microsoft ↗", and Cancel. Outlook's note: "Uses Softeria's open-source server and its sign-in app, with Outlook's tools only. If your organization blocks apps users add themselves, ask your admin to grant consent first. Sessions can read and send mail, manage your calendar and read and change your contacts." Teams's note: "Uses Softeria's open-source server and its sign-in app, with Teams's tools only. Needs a work or school account: Microsoft's API has no Teams for personal accounts, and its sign-in page says the code expired if you use one. If your organization blocks apps users add themselves, ask your admin to grant consent first. Sessions can read and post in chats and channels, and manage meetings and your presence." Connected: the email, Reconnect and Disconnect. Disconnect's warning: "Signs the Outlook server out on this Mac. Teams stays signed in. Remove its access in My Apps to revoke it at Microsoft.", and Teams's the other way round.
- **Chat group**: Slack, Teams, Outlook and Gmail, listed A→Z as every group is. Its subtitle reads "Where your team talks: chat and mail".
- **States**: off, waiting with the code and Cancel, connected, `auth` with the reason (consent refused, sign-in expired, the code expired before the sign-in finished), `fail` with the reason (`npx` missing, the server turned off).

## Rejected

- **One Microsoft 365 Connector with every tool** (`--org-mode`, no preset): over 300 tools in every Session's tool list, and mail, Teams, OneDrive and SharePoint connected or not together. The operator asked for Outlook and Teams on their own.
- **Two Connectors sharing the server's one token file**: Disconnect of one would sign the other out.
- **Microsoft's Work IQ server**: it needs Copilot Credits billing, an Entra app of the operator's own and admin consent, and its Claude Code sign-in is broken (microsoft/work-iq issue #234).
- **Agent 365's per-app servers** (Mail, Calendar, Teams): Microsoft keeps them for backward compatibility only, and they need Agent 365 licensing.
- **Claude Code's own OAuth for an HTTP server**: Softeria's server runs on this Mac over stdio and signs in itself.
- **Copying the server's tokens into the console's Keychain**: the server reads its own store, and two copies of a refresh token Microsoft rotates break at the first refresh.
- **Tool classes**, where sending a mail or a Teams message asks: runs are never blocked or asked on the console's account ([runs-never-blocked](runs-never-blocked.md)).

## Glossary

- **Connector**: Outlook and Teams join the list; Microsoft 365 leaves it.

## ADR

- **Secrets in Keychain** (0004): a server that signs in itself may keep its own encrypted token file, with only the file's key in the Keychain, and the console stores nothing for it. Outlook and Teams each have their own file.
- **Claude Code is the integration layer** (0005): the server's own device code sign-in, run by the daemon, is one of the provider sign-ins the ADR lists beside `gh`'s.

## Seams

- **Action Log summary** (unit): 15.
- **Reading the code and link from `--login`'s output** (unit, recorded output): 2.
- **The command line and env per app** (unit, a scripted fake server): 2, 9, 11.
- **Run reach and calls** (backend + SQLite, fake agent runtime): 10, 14, 15, 17.
- **Connect, wait, Health check and Disconnect** (backend + SQLite, over HTTP and WebSocket, a scripted fake server answering `--login`, `--verify-login` and `--logout`): 1 to 9, 12, 13, 18.
- **Pane** (frontend e2e, API mocked): 2, 4, 5, 9, UI states.
- **A real tenant** (by hand, one that allows user consent and one that does not): 2, 3, 5, 7, 9, 16, and whether macOS asks for the login password.

## Out of scope

- A client of the operator's own, read-only mode, the other Microsoft apps, Teams for personal accounts, several accounts.
