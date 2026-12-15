# Delete an integration

**Status:** shipped
**Design:** the Connector pane and row in Integrations, with one more section under Disconnect: Delete, and its confirm.

## Problem

Disconnect stops the console using a Connector but keeps its settings: the profile, URL, username, organization, Slack
app, both Loki setups, and the Removed row of its MCP Server. The operator who wants to sign in with another
account has nothing that clears them, so the next Connect starts from the old account's settings.

## Behavior

1. Delete of a Connector stops a sign-in still waiting, as Disconnect does, and for Outlook or Teams runs Softeria's
   `--logout` for that Connector first. A `--logout` that fails does not stop Delete, and the Connector's detail says the saved sign-in may
   remain, as after Disconnect.
2. Its MCP Server is signed out with `claude mcp logout` and removed with `claude mcp remove` in the Claude Code home and
   every Claude account, while it is still registered there. Claude Code's `mcp logout` needs the server registered, so
   once a Disconnect has removed it, that Disconnect's Remove already signed it out.
3. Every Keychain item the console holds for that server goes: `mcp:<name>` with its env vars (a pasted key or token,
   the Jenkins header, the `gh` token copy, a Google refresh token, the Hosted bridge's key), `mcp-argv:<name>`,
   and `mcp-sign-in:<name>` (the Daemon sign-in). So do its refusal in `hosted_sign_ins`, its
   `removed_mcp_servers` and `disabled_mcp_servers` rows and its check history, so MCP servers no longer lists it.
4. The Connector's own Keychain items go too: Loki logs' Grafana sign-in and the tokens of both setups, and New Relic
   logs' User API key.
5. Its config goes back to `DEFAULT_CONNECTOR_CONFIG`, both setups of a log source included. Status reads `off`, and
   `status_detail`, `account_label`, `login`, `last_checked_at`, the pick and the Signed-in check clear. Its rows in
   `health_checks` are deleted.
6. Jira and Bitbucket share the `atlassian` server. Delete of one while the other is connected keeps the server and
   its sign-in; Delete of the last one removes them.
7. Delete revokes nothing at the service. It signs none of the operator's own CLIs out (`pup`, `gh`, `glab`, `bkt`,
   `slashdocs`, `aws`) and leaves AWS profiles as they are. The console created none of those sign-ins.
8. Delete answers once all of it is done, with the Connector, a Disconnect's removal still running included. A removal
   that fails answers `upstream_failed`: the server lists as registered again, as after a failed Remove, and the
   Connector reads off with its settings kept.
9. The pane shows Delete… under Disconnect… whenever there is something to delete: the Connector is not off, a sign-in
   waits, a secret is held, its MCP Server is listed as removed, or its config differs from the defaults. The daemon
   answers that last one as the Connector's `customized`, read before masking, since a stored secret that is an
   ordinary word such as `localhost` would mask a default value in `config`. So a connected
   Connector offers both, and the operator moves to another account in one step. The row shows Delete… beside its
   action in the same case when the Connector is off, failed or needs auth, never when connected; it opens the pane
   with the confirm showing.
10. The confirm reads "Delete <name>?" and names what goes: the MCP Server from the Claude Code home and every Claude
    account with Claude Code's sign-in, the console's own sign-in when it holds one, the Connector's Keychain items, its
    settings, and its status and check history. It says what stays: the shared server while the other Connector uses
    it, the operator's CLI, Outlook's and Teams's folder `~/Library/Application Support/ms-365-mcp-server/`. It says where to
    revoke, as Disconnect's confirm does.
11. `DELETE /mcp-servers/:name` deletes a server listed on MCP servers the same way (2, 3), registered or removed, and
    it leaves the list. A Connector's server is refused with `invalid_state`: its Connector's Delete also clears what
    the Connector keeps beside it. The MCP Server pane's Delete button is not built yet; only the API is.

## Settled

- **Outlook's and Teams's token folders**: the server keeps its own sign-in, and the console stores nothing for it (ADR 0004).
  `--logout` clears the sign-in in it; Delete leaves the folder.
- **Google**: Delete takes no access back at Google, unlike Disconnect; the confirm points to
  myaccount.google.com/permissions.
- **Connected Connectors**: Delete is offered beside Disconnect, so switching accounts is Delete then Connect.

## Not required

- **Clearing Claude Code's sign-in for a server no folder registers**: `claude mcp logout` refuses a server it does not
  know.
- **The MCP Server pane's Delete button**: the API is there; the button follows.

## Safety

No response, event or log carries a secret: Delete reads none, and its answer is the Connector as the list shows it.

## Database

```sql
-- No table changes. Delete updates `connectors` and deletes rows from `health_checks`, `removed_mcp_servers` and
-- `disabled_mcp_servers`.
```

## API

`Connector` gains `customized`: whether its config differs from `DEFAULT_CONNECTOR_CONFIG`, read before masking.


| Method and path | Body | Returns |
| --------------- | ---- | ------- |
| `DELETE /connectors/:id` | | `Connector`, `status: off`, default config (Delete). `upstream_failed` when the server could not be removed |
| `DELETE /mcp-servers/:name` | | 204. `not_found` for a name the list does not hold; `invalid_state` for a Connector's server; `upstream_failed` when it could not be removed |

## UI

Integrations, the Connector pane: under Disconnect…, a section "Removes everything the console keeps for <name>, so the
next Connect starts fresh." with Delete…, and its confirm with Delete and Cancel. The row: Delete… before its action.
A failed Delete shows its message under the step, as Connect and Disconnect do.

## Glossary

- **Delete (Connector)**: added.

## Seams

- **Backend + SQLite, over HTTP, with the fakes** (`connectors`, `hosted-sign-in`): 1 to 8, 11.
- **Browser** (Playwright, the lists answered by the test, `integration-delete`): 9, 10.
