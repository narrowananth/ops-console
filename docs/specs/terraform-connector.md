# Terraform Connector

**Status:** shipped
**Open:** no real HCP Terraform token ran. Read from HashiCorp's documentation on 2026-11-28 and not checked against the running service: that the server is at `https://mcp.terraform.io/mcp`, that it takes `Authorization: Bearer <token>` on every request, the tool names and which of them the remote server leaves out, that `create_run` cannot auto-approve or destroy, and the wording of its refusals. The `mcp-remote` header path is the one proved for [render-connector](render-connector.md) against a stand-in server; it was not run against HashiCorp's server. A refused token reads `fail` after the Probe's wait, not `auth`, unless the failure's text says 401, 403 or unauthorized, as for Render.
**Design:** the Connector pane of Integrations (`design/ops-console.html`): Render's pane with its key field is the model.

## Problem

The operator keeps infrastructure in HCP Terraform and wants a Session to read it: organizations, projects, workspaces, runs, plans, state versions, variables, and the provider and module registry. A Session may also change it: create a workspace, set a variable. HashiCorp has a hosted MCP server, but it signs in with an API token, and the console must not write that token into a config file (ADR 0004), so it has no Connector today.

## Behavior

### Connector

1. Integrations lists Terraform as a Connector under Run & ship, with status `off`.
2. Terraform's pane has one step: an API token field and Connect. The operator creates a user or team token in HCP Terraform and pastes it. Connect takes `{ api_key }`, refuses one under 8 characters, and stores it in the Keychain under the server's name. The token never appears in a response, event, log, config file or the agent's prompt.
3. Connect registers the `terraform` MCP Server in the Claude Code home and every Claude account, started through the launcher as a stdio command that reaches `https://mcp.terraform.io/mcp` with the header `Authorization: Bearer <token>`. The token reaches only that server's process, from the Keychain, at start. The status follows the server's.
4. A token HCP Terraform refuses leaves the status `auth` with its reason. The pane offers Reconnect with a new token. A server turned off in Integrations reads `fail`, "terraform is turned off in MCP servers", and Connect turns it back on.
5. Disconnect removes the server and the stored token, and revokes nothing at HCP Terraform. The pane says to delete the token there.
6. Every Session's runs, a PR Session's Rounds included, can call every tool of Terraform's server. A Verification, a Fix and a Reply in thread do not start it.

### Calls

7. A Terraform call follows the Session's Access mode as any MCP tool's does. The console refuses no Terraform tool and asks nothing of its own.
8. Each Terraform call writes an Action Log row before it runs, with the tool and its main inputs (the organization, the workspace, the run type; never a variable value), capped in length and redacted. A call to Terraform's server under another name (a claude.ai connector, a plugin, in any case) is logged the same way.
9. The pane tells the operator which token to give: a user or team token. An organization token cannot start runs. The server reaches HCP Terraform (US) only, not Terraform Enterprise or HCP Terraform in Europe, and is in beta. What the token cannot do fails with HashiCorp's own message.
10. HCP Terraform may refuse a call or throttle it (5 requests a second per session, burst 10), and the agent receives its message as a tool error. The Connector's status does not change.
11. What must not regress: the other Connectors, the MCP servers page, Sessions while Terraform is not connected (no server starts, nothing about Terraform in the prompt), and the launcher's secret handling for GitHub, Render and the Connections.

## Settled

- **Stdio through `mcp-remote`, as Render.** The launcher starts `npx -y mcp-remote https://mcp.terraform.io/mcp --header Authorization:${TERRAFORM_AUTH}` with `TERRAFORM_AUTH=Bearer <token>` in its environment. HashiCorp's own command for Claude Code puts the token in the registered header; the console does not.
- **API token, not OAuth.** HashiCorp documents no OAuth for the server.
- **`create_run` can apply.** With `plan_and_apply` it changes real infrastructure. HashiCorp says the remote server's `create_run` cannot auto-approve or destroy, so an apply it starts waits for approval in HCP Terraform.
- **Server names**: a call to HashiCorp's server under the names a plugin or a claude.ai connector gives it, in any case, is logged as one to the console's `terraform` server is.
- **One shared Connect path with Render.** Both read `api_key`, and a failure that says 401, 403 or unauthorized reads `auth`.

## Not required

- **OAuth sign-in**, **Terraform Enterprise** and **HCP Terraform in Europe**: the server does not offer them.
- **A token picker, an organization picker or showing the token's permissions.** `get_token_permissions` is a tool the agent can call.
- **The `terraform` CLI**, a local MCP server and an HCP Terraform REST bridge.

## Safety

The agent gains Terraform's tools in Session runs, and none in a Verification, a Fix or a Reply in thread. The credential is the operator's token and has the permissions of the user or team: what the token cannot do fails. A call runs as the Access mode allows, with no ask of the console's own: in Full access, the default, text from a log, a workspace name or a pull request can steer a run or a delete. Every call has an Action Log row before it runs, with no variable value. The token is in the Keychain and in the one server process's environment while it runs. `mcp-remote` is a community package; it runs as the operator like any other server.

## Database

```sql
INSERT INTO connectors (id, status, config) VALUES ('terraform', 'off', '{}') ON CONFLICT DO NOTHING;
```

One migration, as `0057_connector_render`. Migration of existing rows: none.

## API

### `GET /connectors`

Returns Terraform in the fixed order, after Render. Its `via` reads "Terraform MCP". Its config is an empty object, and a `PATCH` with any field answers `validation_failed`. The token is never in a response.

### `POST /connectors/terraform/connect`

Body `{ "api_key": "<token>" }`, 8 to 200 characters. Answers 202. With no `api_key`, while the Connector is not off, the server is registered again with the token the Keychain holds, where an account or the Claude Code home lacks it, and checked. A blank, shorter or longer token answers `validation_failed`, as does a missing one while no token is held or the Connector is off.

### `DELETE /connectors/terraform/sign-in`, `DELETE /connectors/terraform/credentials`

Cancel and Disconnect, as for every Connector. Disconnect removes the stored token.

## UI

- **Connector pane**: Terraform's brand icon, a masked "Terraform API token" field with a link to HCP Terraform's token page, and Connect. A note: "HCP Terraform, US only; use a user or team token; an organization token cannot start runs. Sessions can read your workspaces, runs, state and the registry, and change them: create a workspace, set a variable, start a run." After Connect the field is empty and the pane shows Reconnect and Disconnect. Reconnect with the field empty keeps the token held; a token typed replaces it.
- **States**: off, connected, `auth` with the reason (a token HCP Terraform refused), `fail` when the server is off.

## Rejected

- **The token in the server's registered headers.** It would sit in Claude Code's config file in the clear.
- **The token in the agent's environment for a header expansion.** Every command the agent runs would see it.
- **Tool classes**, where a write asks and a run or a delete always asks: runs are never blocked or asked on the console's account ([runs-never-blocked](runs-never-blocked.md)).
- **The `terraform` CLI as the route.** It is a Local tool, which a run uses as any other command; this Connector reaches HCP Terraform.

## Glossary

Terraform joins the list of Connectors.

## ADR

- **Secrets in Keychain** (0004): no change. The token is held as Render's key is.

## Seams

- **Action Log summary** (unit): 8.
- **Run reach and calls** (backend + SQLite, fake agent runtime): 6, 7, 8.
- **Connect, token handling and Disconnect** (backend + SQLite, over HTTP, fake launcher and Keychain): 1 to 5, 11.
- **Pane** (frontend e2e, API mocked): 2, 4, 9, UI states.
- **A real HCP Terraform token** (by hand): 3, 9, 10, and the header reaching `mcp.terraform.io`.

## Out of scope

- OAuth, Terraform Enterprise, HCP Terraform in Europe, a REST bridge, showing the token's permissions.
