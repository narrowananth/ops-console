# Terraform Connector

**Status:** shipped
**Open:** no real HCP Terraform token ran. Read from HashiCorp's documentation on 2026-11-28 and not checked against the running service: that the server is at `https://mcp.terraform.io/mcp`, that it takes `Authorization: Bearer <token>` on every request, the tool names and which of them the remote server leaves out, that `create_run` cannot auto-approve or destroy, and the wording of its refusals. The `mcp-remote` header path is the one proved for [render-connector](render-connector.md) against a stand-in server; it was not run against HashiCorp's server. A refused token reads `fail` after the Probe's wait, not `auth`, unless the failure's text says 401, 403 or unauthorized, as for Render.
**Design:** the Connector pane of Integrations (`design/ops-console.html`): Render's pane with its key field is the model. The Approval card is the existing one.

## Problem

The operator keeps infrastructure in HCP Terraform and wants a Session to read it: organizations, projects, workspaces, runs, plans, state versions, variables, and the provider and module registry. When the operator agrees, a Session may also change it: create a workspace, set a variable. HashiCorp has a hosted MCP server, but it signs in with an API token, and the console must not write that token into a config file (ADR 0004), so it has no Connector today.

## Behavior

### Connector

1. Integrations lists Terraform as a twenty-first Connector, after Render, with status `off`, in Run & ship.
2. Terraform's pane has one step: an API token field and Connect. The operator creates a user or team token in HCP Terraform and pastes it. Connect takes `{ api_key }`, refuses one under 8 characters, and stores it in the Keychain under the server's name. The token never appears in a response, event, log, config file or the agent's prompt.
3. Connect registers the `terraform` MCP Server in every account, started through the launcher as a stdio command that reaches `https://mcp.terraform.io/mcp` with the header `Authorization: Bearer <token>`. The token reaches only that server's process, from the Keychain, at start. The status follows the server's.
4. A token HCP Terraform refuses leaves the status `auth` with its reason. The pane offers Reconnect with a new token. A server turned off in Integrations reads `fail`, "terraform is turned off in MCP servers", and Connect turns it back on.
5. Disconnect removes the server and the stored token, and revokes nothing at HCP Terraform. The pane says to delete the token there.
6. A Session's own runs can call Terraform's tools. A job the console starts, and a pull request's Session, do not reach Terraform: a call to its tools under any name its server can carry is refused in them before it runs.
7. The agent is told, when Terraform is connected and the run can use it, which tools read, which change things and ask, and which always ask.

### Tool classes

8. Terraform's classes are lists of tool names:
   - Read: the registry (`search_providers`, `get_provider_details`, `get_provider_capabilities`, `get_latest_provider_version`, `search_modules`, `get_module_details`, `get_latest_module_version`, `search_policies`, `get_policy_details`), private registry (`search_private_modules`, `get_private_module_details`, `search_private_providers`, `get_private_provider_details`), the account (`whoami`, `get_token_permissions`, `list_terraform_orgs`, `list_terraform_projects`, `get_project`, `list_teams`, `get_team`), workspaces and runs (`list_workspaces`, `get_workspace_details`, `list_runs`, `get_run_details`, `get_run_comments`, `get_plan_details`, `get_plan_logs`, `get_plan_json_output`, `get_apply_details`, `get_apply_logs`, `get_sentinel_mock`), state and settings (`list_state_versions`, `get_state_version`, `list_workspace_policy_sets`, `list_variable_sets`, `list_workspace_variables`, `read_workspace_tags`), stacks (`list_stacks`, `get_stack_details`), and `execute_search_query`, `prepare_import`, `verify_import_plan`, which HashiCorp's README describes as read only.
   - Write: `create_project`, `create_team`, `add_team_member`, `grant_team_access`, `create_workspace`, `create_no_code_workspace`, `update_workspace`, `attach_policy_set_to_workspaces`, `create_variable_set`, `create_variable_in_variable_set`, `attach_variable_set_to_workspaces`, `detach_variable_set_from_workspaces`, `create_workspace_variable`, `update_workspace_variable`, `create_workspace_tags`.
   - Destructive: `create_run` (it plans, and with `plan_and_apply` applies: an apply changes real infrastructure), `delete_variable_in_variable_set`, and `delete_project`, `delete_team`, `delete_workspace_safely`, `force_unlock_workspace`, `action_run`, which the remote server leaves out, and any tool not listed.
9. Reads run. Writes raise an Approval in every Access mode but `full`. Destructive tools and unlisted tools raise one in every mode, `full` included, as for [render-connector](render-connector.md) 9. The Approval names the service, the tool and its main inputs (the organization, the workspace, the run type; never a variable value), and each call that is not a read writes an Action Log row before it runs.
10. The pane tells the operator which token to give: a user or team token. An organization token cannot start runs. The server reaches HCP Terraform (US) only, not Terraform Enterprise or HCP Terraform in Europe, and is in beta. What the token cannot do fails with HashiCorp's own message.
11. HCP Terraform may refuse a call or throttle it (5 requests a second per session, burst 10), and the agent receives its message as a tool error. The Connector's status does not change.
12. Render, Figma, Notion and Shortcut keep their own rules. What must not regress: the other twenty Connectors, the MCP servers page, Sessions while Terraform is not connected (no server starts, nothing about Terraform in the prompt), the launcher's secret handling for GitHub, Render and the Connections, and Approvals of PROD writes and commands.

## Settled

- **Stdio through `mcp-remote`, as Render.** The launcher starts `npx -y mcp-remote https://mcp.terraform.io/mcp --header Authorization:${TERRAFORM_AUTH}` with `TERRAFORM_AUTH=Bearer <token>` in its environment. HashiCorp's own command for Claude Code puts the token in the registered header; the console does not.
- **API token, not OAuth.** HashiCorp documents no OAuth for the server.
- **`create_run` is destructive.** It is a write that can apply. HashiCorp says the remote server's `create_run` cannot auto-approve or destroy, so an apply it starts waits for approval in HCP Terraform; the console still asks, since a plan and an apply both change state the operator cares about.
- **The omitted tools stay listed.** A server that carries `delete_workspace_safely` or `action_run` is covered, and an unlisted tool asks anyway.
- **Server names**: the lists apply to the console's `terraform` server and to HashiCorp's under the names a plugin or a claude.ai connector gives it, in any case.
- **One shared Connect path with Render.** Both read `api_key`, and a failure that says 401, 403 or unauthorized reads `auth`.

## Not required

- **OAuth sign-in**, **Terraform Enterprise** and **HCP Terraform in Europe**: the server does not offer them.
- **A token picker, an organization picker or showing the token's permissions.** `get_token_permissions` is a read the agent can call.
- **The `terraform` CLI**, a local MCP server and an HCP Terraform REST bridge.

## Safety

The agent gains Terraform's tools in the operator's own chat runs. The credential is the operator's token and has the permissions of the user or team: what the token cannot do fails. A write needs the operator's yes except in `full`; a run, a delete and any unlisted tool needs a yes in every mode. Text from a log, a workspace name or a pull request cannot start a run in any mode, nor another write outside `full`. Jobs and pull request Sessions reach no Terraform server. The token is in the Keychain and in the one server process's environment while it runs. `mcp-remote` is a community package; it runs as the operator inside the Run sandbox like any other server.

## Database

```sql
INSERT INTO connectors (id, status, config) VALUES ('terraform', 'off', '{}') ON CONFLICT DO NOTHING;
```

One migration, as `0057_connector_render`. Migration of existing rows: none.

## API

### `GET /connectors`

Returns twenty-one Connectors in the fixed order, Terraform after Render. Its `via` reads "Terraform MCP". Its config is an empty object, and a `PATCH` with any field answers `validation_failed`. The token is never in a response.

### `POST /connectors/terraform/connect`

Body `{ "api_key": "<token>" }`, 8 to 200 characters. Answers 202. With no `api_key` the server is registered again with the token the Keychain holds, where an account or the Claude Code home lacks it, and checked. A blank, shorter or longer token answers `validation_failed`, as does a missing one while no token is held.

### `DELETE /connectors/terraform/sign-in`, `DELETE /connectors/terraform/credentials`

Cancel and Disconnect, as for every Connector. Disconnect removes the stored token.

## UI

- **Connector pane**: Terraform's brand icon, a masked "Terraform API token" field with a link to HCP Terraform's token page, and Connect. A note: "HCP Terraform, US only; use a user or team token; an organization token cannot start runs." and what asks. After Connect the field is empty and the pane shows Reconnect and Disconnect. Reconnect with the field empty keeps the token held; a token typed replaces it.
- **States**: off, connected, `auth` with the reason (a token HCP Terraform refused), `fail` when the server is off.

## Rejected

- **The token in the server's registered headers.** It would sit in Claude Code's config file in the clear.
- **The token in the agent's environment for a header expansion.** Every command the agent runs would see it.
- **Treat `create_run` as a write.** A run applies to real infrastructure.
- **The `terraform` CLI as the route.** The Mac's own tools are a separate item and classify commands, not tools.

## Glossary

Terraform joins the list of Connectors.

## ADR

- **Secrets in Keychain** (0004): no change. The token is held as Render's key is.
- **Operator approves agent never merges** (0002): Terraform joins the list of services the agent changes only by asking.

## Seams

- **Classes** (unit): 8, 9.
- **Run guard and Approval** (backend + SQLite, fake agent runtime): 6, 7, 9.
- **Connect, token handling and Disconnect** (backend + SQLite, over HTTP, fake launcher and Keychain): 1 to 5, 12.
- **Pane** (frontend e2e, API mocked): 2, 4, UI states. Not run in the build session: Chromium could not start.
- **A real HCP Terraform token** (by hand): 3, 8, 10, 11, and the header reaching `mcp.terraform.io`.

## Out of scope

- OAuth, Terraform Enterprise, HCP Terraform in Europe, a REST bridge, showing the token's permissions.
