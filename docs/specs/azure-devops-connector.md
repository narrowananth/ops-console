# Azure DevOps Connector

**Status:** shipped
**Open:** no real Azure DevOps organization ran. Read from the `microsoft/azure-devops-mcp` README and getting-started guide on 2026-12-11 and not checked against the running server: `npx -y @azure-devops/mcp <org>`, Node 20 or later, the domains (core, work, work-items, search, test-plans, repositories, wiki, pipelines, advanced-security; all load when `-d` is left out), `-a interactive` as the default with a browser sign-in on first use, and `-a pat` reading `PERSONAL_ACCESS_TOKEN` as the base64 of `<email>:<pat>`, where "the email can be any non-empty value". Unknown, and the first thing to check by hand: whether the interactive sign-in is kept between server starts. The guide says nothing about a token cache, and issues on the project report sign-ins kept in memory only, a Windows broker in 2.10.0 that loops, and `AADSTS70007` failing the interactive sign-in before a browser opens. If nothing is kept, every run that calls an Azure DevOps tool opens Microsoft's sign-in again; the PAT route, or `-a azcli` (Rejected), is then the way out. Unknown: the server's tool names, so the Action Log inputs below name fields, not tools.
**Design:** the Connector pane of Integrations (`design/ops-console.html`): Slack's pane, with a choice card above the sign-in step, is the model.

## Problem

The operator's code, boards and pipelines live in Azure DevOps, and a Session cannot read them: a work item, a pull request in Azure Repos, a failed pipeline run, a wiki page, a test plan. Microsoft ships an MCP server for Azure DevOps that runs on this Mac, and the console has no Connector for it.

## Behavior

### Connector

1. Integrations lists Azure DevOps as a Connector under Code & tickets, with status `off`.
2. Azure DevOps's pane has an Organization field and a Sign-in card with two choices: Microsoft sign-in (the default) and Personal access token. The Organization field takes the name as it appears in `https://dev.azure.com/<name>`, and a pasted `https://dev.azure.com/<name>` or `https://<name>.visualstudio.com` URL is cut to the name.
3. Microsoft sign-in: Connect takes `{ organization, auth: 'interactive' }` and registers the `azure-devops` MCP Server in the Claude Code home and every Claude account as `npx -y @azure-devops/mcp <organization>`. The console types, holds and passes no credential. The first Azure DevOps call in a Session opens Microsoft's sign-in in the operator's browser, and the server keeps what it keeps (Open). The pane says so.
4. Personal access token: Connect takes `{ organization, auth: 'pat', pat }`, refuses a token under 20 characters, and stores `base64("ops-console:" + pat)` in the Keychain under the server's name. It registers the server as `npx -y @azure-devops/mcp <organization> -a pat`, started through the launcher with `PERSONAL_ACCESS_TOKEN` in its environment. The token never appears in a response, event, log, config file or the agent's prompt. The pane says this route is for an organization backed by Microsoft accounts, or for an operator who does not want a browser sign-in, and which scopes to give the token.
5. The status follows the server's. A server that starts reads connected; with Microsoft sign-in this says the server runs, not that the operator signed in, and the pane says the sign-in comes with the first call.
6. A token Azure DevOps refuses, or a Microsoft sign-in the operator declined, reaches the agent as a tool error. The Connector reads `auth` when the server's start fails with a message that says 401, 403 or unauthorized, and Reconnect offers a new token or the browser sign-in again.
7. A server turned off in Integrations reads `fail`, "azure-devops is turned off in MCP servers", and Connect turns it back on.
8. Reconnect with a changed organization or sign-in choice registers the server again. Switching from token to Microsoft sign-in deletes the held token. Reconnect on the token route with the field empty keeps the held token.
9. Disconnect removes the server, the held token if any, and the organization, and revokes nothing at Azure DevOps. The pane says to revoke the token in User settings › Personal access tokens. A Microsoft sign-in the server kept stays where the server keeps it (Not required).
10. Every Session's runs, a PR Session's Rounds included, can call every tool of the server, in every domain. A Verification, a Fix and a Reply in thread do not start it.
11. On this Mac's Used by Connectors section lists Azure DevOps under `npx`.

### Calls

12. An Azure DevOps call follows the Session's Access mode as any MCP tool's does. The console refuses no tool and asks nothing of its own.
13. Each call writes an Action Log row before it runs, with the tool and its main inputs: the project, the repository, the work item, pull request, pipeline, build, wiki page or test plan id, a work item's or pull request's title, the branch names, and a query's text. Never a work item's description, a comment's text, a wiki page's content or a pipeline variable's value. Capped in length and redacted. A call to Microsoft's server under another name (a hand-added `ado` server, a plugin, in any case) is logged the same way.
14. Azure DevOps may refuse a call: a permission the user or the token lacks, a project that does not exist, a rate limit. The agent receives the message as a tool error, and the Connector's status does not change.
15. What must not regress: the other Connectors, the Git hosts' pull request lists (Azure Repos does not join them), the MCP servers page, and Sessions while Azure DevOps is not connected (no server starts, nothing about it in the prompt). The `az` Local tool is unchanged.

## Settled

- **Group: Code & tickets**, beside GitHub, GitLab, Bitbucket and Jira: Azure DevOps holds repositories, pull requests and work items.
- **Microsoft's local server**, `@azure-devops/mcp`, started with `npx` through [mcp-package-installs](mcp-package-installs.md). All domains.
- **Two sign-ins**: `interactive`, the default, which the server runs itself; and `pat`, whose token the console keeps in the Keychain and the launcher hands the server. The token is the whole variable value, the base64 of a fixed `ops-console` label, a colon and the token, as Microsoft's guide allows any non-empty email.
- **Sign-in on first use.** The console does not drive the interactive sign-in at Connect: the server opens it when a run first needs it.
- **What the Microsoft sign-in keeps is the server's.** The console holds, copies and re-checks none of it and adds no cache of its own. If the server keeps nothing between starts, each start that a call needs asks again, and the token route is the way out. Checking it by hand is still Open.
- **Organization**: one per Connector, kept in config; it is not a secret. It starts and ends with a letter or digit, as Azure DevOps names do, so it never reads as a flag on the server's command line.
- **Server name**: `azure-devops`. A call to Microsoft's server under another name, in any case, is logged as one to the console's is.
- **Migration**: one, `0068_connector_azure_devops`.

## Not required

- **The remote server** at `https://mcp.dev.azure.com/{org}`: in preview, and it needs a Microsoft Entra app registration.
- **Several organizations** in one Connector.
- **Clearing the server's own sign-in on Disconnect.** The console does not know where it is kept, if anywhere.
- **Azure Repos in the Pull requests page**: a Git host change of its own.
- **A domain picker.** All domains load.

## Safety

The agent gains Azure DevOps's tools in Session runs, and none in a Verification, a Fix or a Reply in thread. The credential is the operator's Microsoft sign-in or token, with that user's or that token's permissions: what they cannot do fails. A call runs as the Access mode allows, with no ask of the console's own. In Full access, the default, text from a work item, a build log or a pull request can steer a write: a work item changed, a pull request commented on or completed, a pipeline run started. Every call has an Action Log row before it runs, with no description, comment or variable value. A token is in the Keychain and in the one server process's environment while it runs; the Microsoft sign-in is the server's own.

## Database

```sql
INSERT INTO connectors (id, status, config) VALUES
  ('azure_devops', 'off', '{"organization":"","auth":"interactive"}')
ON CONFLICT DO NOTHING;
-- config.organization: the Azure DevOps organization name; not a secret
-- config.auth: 'interactive' | 'pat'
```

Migration of existing rows: none.

## API

### `GET /connectors`

Returns Azure DevOps in the fixed order, after AWS. Its `via` reads "Azure DevOps MCP", and on the token route "Azure DevOps MCP · token". Its config is `{ organization, auth }`. A `PATCH` with any field answers `validation_failed`; they change through Connect. The token is never in a response.

### `POST /connectors/azure_devops/connect`

```json
{ "organization": "example-org", "auth": "pat", "pat": "<token>" }
```

- `organization`: letters, digits and hyphens, 1 to 50 characters, starting and ending with a letter or digit, after a pasted URL is cut to the name. Left out keeps the kept one.
- `auth`: `interactive` or `pat`; left out keeps the kept choice.
- `pat`: 20 to 200 characters; only with `auth: 'pat'`. Left out on the token route while a token is held, the held one is used.

Answers 202.

| Status | Error code          | When                                                               |
| ------ | ------------------- | ------------------------------------------------------------------ |
| 400    | `validation_failed` | An organization of another shape, an `auth` not a value, a token of the wrong length |
| 400    | `validation_failed` | The token route with no token sent and none held                   |
| 400    | `validation_failed` | A `pat` sent with `auth: 'interactive'`                            |

### `DELETE /connectors/azure_devops/sign-in`, `DELETE /connectors/azure_devops/credentials`

Cancel and Disconnect, as for every Connector. Disconnect removes the held token.

## UI

- **Connector pane**: the Azure DevOps brand icon; an "Organization" field (mono, placeholder `example-org`); a Sign-in card with a segmented choice, Microsoft sign-in and Personal access token.
  - Microsoft sign-in: "The first time a Session calls Azure DevOps, Microsoft's sign-in opens in your browser. Sign in with an account that can open this organization."
  - Personal access token: a masked "Personal access token" field with a link to where it is created, and "For organizations backed by Microsoft accounts, or to skip the browser. Give it the scopes Sessions need: Code, Work Items, Build, Wiki, Test Management; read or read and write."
  - A note under both: "Sessions can read and change your repositories, pull requests, work items, pipelines, wiki and test plans, as far as the sign-in allows."
- After Connect: Reconnect and Disconnect, the organization filled, the token field empty.
- On the token route, picking Microsoft sign-in before Reconnect: "Reconnect deletes the token the console holds and opens Microsoft's sign-in on the first call."
- **States**: off, connected (with the Microsoft sign-in line), `auth` with the reason, `fail` when the server is off.

## Rejected

- **The remote server at `https://mcp.dev.azure.com/{org}`**: preview, and it needs an Entra app registration per tenant.
- **`-a azcli`**, the `az login` session: the operator chose the browser sign-in and the token. It stays the route to add if the interactive sign-in is not kept between starts (Open); `az` is already a Local tool.
- **`-a envvar`** with a bearer token: it expires within the hour and the console would have to mint it.
- **The token in Claude Code's config as the server's env.** It would sit in the config file in the clear (ADR 0004).
- **Tool classes**, where a write asks: runs are never blocked or asked on the console's account ([runs-never-blocked](runs-never-blocked.md)).

## Glossary

- **Connector**: Azure DevOps joins the list.

## ADR

- **Secrets in Keychain** (0004): no change of decision; its list of held items gains the token, held as Render's key is. The Microsoft sign-in is the server's own, as `gh` and `bkt` keep theirs.
- **Claude Code is the integration layer** (0005): no contradiction. A server that runs its own browser sign-in on first use is a provider's own sign-in; the ADR's list of them gains it.

## Seams

- **Action Log summary** (unit): 13.
- **Organization parsing and the token's variable value** (unit): 2, 4.
- **Run reach and calls** (backend + SQLite, fake agent runtime): 10, 12, 13.
- **Connect, both routes, Reconnect and Disconnect** (backend + SQLite, over HTTP, fake launcher and Keychain): 1 to 9, 11, 15.
- **Pane** (frontend e2e, API mocked): 2 to 4, 8, UI states.
- **A real organization** (by hand, an Entra-backed one with Microsoft sign-in across two Sessions, and a Microsoft-account one with a token): 3, 4, 6, 14, and whether the sign-in is kept between starts.

## Out of scope

- The remote server, `azcli`, several organizations, Azure Repos on the Pull requests page.
