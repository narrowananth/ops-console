# One-click sign-in for the log sources

**Status:** shipped
**Design:** Integrations in `design/ops-console.html`, the "Connector signing in" panel (Jira). Departure: New Relic and CloudWatch have one region choice before Connect, and every other choice is a picker the pane shows after sign-in. Loki's Grafana Cloud route has no typed field. The OpenTelemetry pane has a Choose folder button in place of a path field.

## Problem

Most operators do not know a log source's URL, account ID, API key, label names or AWS profile name, while Jira, GitHub and Datadog connect with one button and a browser sign-in. [ADR 0005](../adr/0005-claude-code-is-the-integration-layer.md) says an operator fills no form before Connect when the provider has a sign-in the console can use. Grafana Cloud and New Relic host MCP servers with a browser sign-in, the AWS CLI has one, and the three log Connectors use them.

## Behavior

1. The New Relic logs and CloudWatch logs panes, and the Loki logs pane on its Grafana Cloud route, have no typed field. Connect is always visible. A pane asks only for a choice the sign-in cannot find, and the choice sits above Connect (3, 8, 11). New Relic's key route (21) and Loki's address routes ([log-setups-local-and-prod](log-setups-local-and-prod.md)) take typed values.
2. On the Grafana Cloud route, Loki logs' Connect opens the browser at Grafana's sign-in. When it finishes, the console reads the stack's data sources through Grafana's hosted MCP server. One Loki data source is used with no question. Several show a picker with their names, and Connect finishes when the operator picks one. A stack with none says so and stays needs auth with a Reconnect. A Loki setup can also read a self-hosted Grafana or a Loki's own address ([log-setups-local-and-prod](log-setups-local-and-prod.md) 7).
3. New Relic logs has one choice above Connect: the Region, US, EU or JP, defaulting to US. Connect opens the browser at New Relic's sign-in through Claude Code. When it finishes, the console lists the accounts the sign-in can read. One account is used with no question, and several show a picker.
4. The label names are fixed: Loki reads `service_name` and `deployment_environment_name`, New Relic reads `service.name` and `environment`. A log with an env but no service name is the Service `(no service)` of that env ([monitor-read-everything](monitor-read-everything.md)). A Loki source with nothing under those labels reads connected, and its Scan's notes say no Services were found under `service_name`. A New Relic source with no logs in the window says so in its notes.
5. Disconnect on any of the three removes the Connector's sign-in the way Jira's does: the MCP server leaves Claude Code's config, and for Loki on the Grafana Cloud route the console's own token leaves the Keychain. The Region choice and the picked account or data source stay for the next Connect.
6. New Relic's sign-in belongs to Claude Code. The daemon does not sign in to New Relic itself. Before Connect opens the browser the pane says macOS may ask for the Mac's login password once, so the console can read the sign-in Claude Code stored (Settled). The pane also says what to do when New Relic's page reports that the administrator disabled access: a New Relic administrator turns on New Relic MCP Server in Feature Control Manager, which the console cannot change.
7. A New Relic read that fails because the token expired asks Claude Code to reconnect that one server with no model turn, then reads again. When that fails too, the row reads needs auth, and the pane offers Reconnect.
8. CloudWatch logs has two choices above Connect. The Profile is a picker of the AWS profiles on this Mac, with `default` first. When no profile exists, the picker is empty and Connect creates `default` through the sign-in. The Region is a picker of AWS regions, defaulting to the profile's region when it has one. Below them, "Add an IAM Identity Center profile…" opens a form for the access portal's values (start URL, SSO region, account ID, role name, profile name and region), which appends an `sso-session` and a profile to the AWS config and picks the new profile, as the AWS Connector's pane does ([aws-connector](aws-connector.md)).
9. CloudWatch's Connect runs the AWS CLI's browser sign-in for the picked profile, `aws login` when the profile has no SSO session, and `aws sso login` when it is an IAM Identity Center profile. Scans keep reading with the `aws` CLI. CloudWatch logs registers no MCP server: a CloudWatch Alert's Verification and Fix get the AWS Connector's server when it is connected, and the `aws` CLI with the Connector's profile and region either way. Connect removes the `cloudwatch` server earlier releases registered. After sign-in the pane shows the log group picker ([cloudwatch-log-source](cloudwatch-log-source.md) 1).
10. An AWS CLI too old to have `aws login` stops Connect and the pane names the version and the command that updates it. The console updates nothing.
11. OpenTelemetry logs has a Choose folder button that opens the macOS folder dialog. The chosen path is shown, and Start reading connects it. A folder with no JSON log files connects and its Scan says no files were found.
12. Connect while a sign-in waits shows the code and link as Jira's does, with Cancel. A second Connect for the same Connector during that wait changes nothing.
13. The health check of each Connector reads through its own path. A rejected or expired sign-in reads needs auth, and an unreachable server reads down with the reason. A hosted server that answers with an unknown-tool error reads failed with that message, not needs auth.
14. A Scan of Loki or New Relic runs on the Connector's own schedule with no model turn. The daemon calls the hosted server's query tools itself: Grafana's with the console's own token, New Relic's with the sign-in read from Claude Code (6). On New Relic's key route it calls New Relic's API (24), and a Loki setup at an address is read over HTTP ([log-setups-local-and-prod](log-setups-local-and-prod.md) 10).
15. A Scan keeps its steps: list the Services, count failing events per 10-minute bucket by status, method and route, read the newest failing events as Samples, at most 5,000 per Service, and say so when the cap is hit. Severity, Fingerprint, thresholds and redaction are those of every log source.
16. A tool answer the console cannot read, a result cut by the server's own row limit, and an error the server returns fail that source with `upstream_failed` and the server's words. A rate limit fails it with `rate_limited` when the answer names one. Another source's Scan still runs.
17. The agent reaches Loki on the Grafana Cloud route and New Relic logs through the MCP server Connect registered with Claude Code, as it reaches Jira. `run_integration` runs only `pup`, `gh`, `glab`, `bkt` and `slashdocs`, so the console runs no `logcli` or `newrelic` for the agent. The agent's brief for a Loki or New Relic Alert names the MCP server and tells it to read only. Nothing refuses the servers' other tools: the agent may call any of them, and the Grafana or New Relic sign-in decides what they reach.
18. Five sources at once, a reload mid-sign-in, two Sessions at once and an agent that fails mid-run behave as they do for any Connector.
19. The console writes nothing to Loki, New Relic or CloudWatch.
20. Docs: the Connectors page has the sign-in steps, the one Region choice for New Relic, the profile and region pickers for CloudWatch and the Choose folder button. The data-flow page says the daemon holds a Grafana token in the Keychain, reads New Relic's sign-in from Claude Code's, and calls the hosted servers' tools. Both pages also say the key route calls New Relic's API with a key in the Keychain, and that the agent reaches New Relic through the console's own tool then (21 to 25).
21. New Relic logs has a second way to connect, for an organization whose administrator turned off New Relic's MCP server in Feature Control Manager. Under Connect, a quiet link "Use a User API key instead" opens one password field for the key, next to the same Region choice, and a Connect with key button. The pane says once what the key needs: a User API key with read access to the account's logs. The key is never shown again.
22. Connecting with a key checks it by listing the accounts it can read. A key New Relic refuses (401 or 403) is not stored and the pane shows why, with the Connector as it was. A good key goes to the Keychain as `connection:new_relic_logs`, and then 3 applies: one account is used, several show the picker.
23. One route is active at a time. A connected key replaces the MCP sign-in and removes New Relic's server from Claude Code's config. A connected MCP sign-in replaces the key and deletes it from the Keychain. A route that fails to connect leaves the other as it was. Disconnect clears both, and the Region and picked account stay.
24. With a key, the Scan, the Recheck and the health check call New Relic's regular API (NerdGraph) from the daemon, with the same queries as the MCP route, the same 5,000 Sample cap and the same 61-hour limit on counts (15). A 401 or 403 reads needs auth, a 429 fails with `rate_limited`, any other failure with `upstream_failed` and New Relic's words. No error, log, response or page holds the key.
25. With a key, the agent has no New Relic MCP server. A Verification, a Fix or a chat on a New Relic Alert gets the console's own tool `query_new_relic` in the `ops-console` server. It takes NRQL text only, runs one read-only query for the picked account with the key the daemon holds, refuses anything but a `SELECT`, `FROM` or `SHOW` query, returns at most 200 rows, and runs at once, with a row in the Action Log. The agent's brief names the tool in place of New Relic's MCP server.

## Settled

- **Connector ids**: `loki_logs`, `new_relic_logs`, `cloudwatch_logs`, `otel_logs`. Names and `via` strings: "Loki logs" via Grafana Cloud MCP, "New Relic logs" via New Relic MCP (New Relic API with a key), "CloudWatch logs" via aws CLI, "OpenTelemetry logs" via a local folder.
- **Grafana sign-in**: the daemon signs in itself with the MCP SDK's OAuth client, which registers on the fly. The browser comes back to a loopback callback on the daemon, so [ADR 0003](../adr/0003-local-only-server.md) holds. The tokens live in the Keychain under `connection:loki_logs_oauth`, per [ADR 0004](../adr/0004-secrets-in-keychain.md). Connect also registers Grafana's server with Claude Code for the agent, which can open one more browser sign-in, usually one click.
- **New Relic sign-in**: Claude Code's MCP sign-in only. New Relic's server uses a client registered for known MCP hosts, so the console cannot sign in itself. The daemon reads the access token Claude Code stored for that server, and never refreshes it (7), so two refreshers cannot invalidate each other.
- **Why not a model turn for Scans**: each Scan would spend tokens and read the logs differently each time.
- **New Relic key route**: the operator's User API key and New Relic's regular API (NerdGraph), a direct HTTP client in the daemon that [ADR 0005](../adr/0005-claude-code-is-the-integration-layer.md) allows for this case. The Region picks the host: `https://api.newrelic.com/graphql` for US, `api.eu.newrelic.com` for EU and `api.jp.newrelic.com` for JP, called over HTTPS with the key in the `API-Key` header and with redirects refused. The Region comes from the enum, never from free input. The key is `connection:new_relic_logs` in the Keychain ([ADR 0004](../adr/0004-secrets-in-keychain.md)), read at each call. The route is `route: mcp | key` in the Connector's config, which holds no secret. Queries go as GraphQL variables, `actor.accounts` lists accounts and `actor.account(id) { nrql(query:, timeout:) { results } }` runs NRQL, so the Scan's NRQL is built once and runs on either route.
- **Region of New Relic**: the one value the sign-in cannot find. It picks the server address: `https://mcp.newrelic.com/mcp/` for US, `mcp.eu.newrelic.com` for EU and `mcp.jp.newrelic.com` for JP.
- **Account and data source pickers**: shown after sign-in, from the server's own lists. They are stored in the Connector's config.
- **Config**: Loki keeps `datasource_uid`, with the route, address and setup fields of [log-setups-local-and-prod](log-setups-local-and-prod.md). New Relic keeps `region`, `account_id` and `route`, CloudWatch keeps `profile`, `region` and `log_groups`, OpenTelemetry keeps `folder`. Loki has no `auth`, `username`, `selector` or `format`, and New Relic no attribute names or `filter`. The fields every log source has stay.
- **Logs per call**: the 5,000 cap per Service holds. The hosted servers' own row limits per tool call are not relied on, so a Scan of Loki pages by time until the cap or the end, and reads a page as full when it holds as many lines as asked for. A Scan of New Relic makes one query with `LIMIT 5000`, NRQL's own maximum. A server that refuses to page, or a result cut at its own limit, fails with `upstream_failed`.
- **Key route details**: the variables are `$id: Int!` and `$nrql: Nrql!`, and `nrql(query:, timeout: 60)` asks for 60 seconds. The client treats 401 and 403 as a refused key, 429 as a rate limit, any GraphQL `errors` entry as a failure with its message (with the key scrubbed), and the Scan reader reads FACET rows either way. Whether Feature Control Manager reaches NerdGraph is not documented.
- **Hosted tools**: the daemon calls Grafana's `list_datasources` and `query_loki_logs`, and New Relic's `execute_nrql_query` and `list_available_new_relic_accounts`. It reads New Relic's argument names from the session's tool list. Claude Code keeps its sign-ins in the Keychain item `Claude Code-credentials` (one per Claude Code folder, named with a hash of the folder), and the daemon finds New Relic's by the server name `newrelic`. A token that has ended, or that New Relic refuses, makes the daemon ask Claude Code to reconnect that server (7). The tests use scripted fakes.
- **Error codes**: no new code. A missing AWS CLI uses `tool_missing`.

## Not required

- **Editing label names, the selector, the format or the New Relic filter.** The names are fixed (4). A different label reads as a source with no Services.
- **More than one stack, account or data source per Connector.**
- **Fixing a New Relic sign-in Claude Code has lost.** The row reads needs auth and the operator reconnects.

## Safety

Loki on the Grafana Cloud route and New Relic logs reach the agent through MCP servers registered with Claude Code, which the agent calls through Claude Code. Its brief tells it to read only; nothing refuses a server's other tools, so the Grafana or New Relic sign-in bounds what it can reach. The console sends no write tool call to any of the three servers. The daemon holds a Grafana token in the Keychain, and reads one Claude Code item for New Relic, held only in memory for the call and never written to the database, a log, a response or the browser. The first read of that item shows a macOS prompt the operator can refuse, and a refusal reads needs auth.

The key route adds a secret and a client. The daemon holds the operator's User API key in the Keychain and calls New Relic's API with it, to the documented host for the Region and no other. The key never reaches the database, a log, an error, a response, a WebSocket payload, the page or the agent. The agent's reach is the one read-only tool in 25: NRQL text for the one picked account, SELECT, FROM and SHOW only, 200 rows, with an Action Log row before it runs. NRQL has no write verb, and the tool offers no other GraphQL. A User key reaches every account its user can open, and the console queries only the picked one, so the docs advise a read-only user.

## Database

No table changes. The New Relic Connector's config gains `route` (`mcp` or `key`, default `mcp`), read with that default from a row stored without it. One migration, `0047_one_click_log_sources.sql`, rewrites the `connectors.config` JSON of the Loki and New Relic rows and sets a connected row to `auth`.

```sql
UPDATE connectors
SET status_detail = CASE
      WHEN coalesce(json_extract(config, '$.url'), '') = '' OR json_extract(config, '$.url') GLOB 'https://*.grafana.net*'
        THEN 'Sign in again to use Grafana Cloud.'
      ELSE 'Loki on Grafana Cloud only: the self-hosted URL is no longer read.'
    END,
    status = 'auth',
    account_label = NULL
WHERE id = 'loki_logs' AND status <> 'off';

UPDATE connectors
SET config = json_set(json_remove(config, '$.url', '$.org_id', '$.auth', '$.username', '$.service_label', '$.env_label', '$.selector', '$.format'), '$.datasource_uid', '')
WHERE id = 'loki_logs';

UPDATE connectors
SET status = 'auth', status_detail = 'Sign in again to use the New Relic MCP server.', account_label = NULL
WHERE id = 'new_relic_logs' AND status <> 'off';

UPDATE connectors
SET config = json_remove(config, '$.service_attribute', '$.env_attribute', '$.filter')
WHERE id = 'new_relic_logs';
```

A connected row reads needs auth with its detail and no account label, so Reconnect shows. A row that is off keeps its status and gets the same config cleanup, because the strict config schema rejects the removed keys. The Loki row's `datasource_uid` starts empty. The daemon deletes the retired Keychain key `connection:loki_logs` at start when it is there, not by SQL.

## API

### Common

`POST /connectors/:id/connect` keeps its 202 and the Connector's `sign_in` field. The shared connect body shrinks to what each Connector needs above Connect.

```json
{ "region": "US|EU|JP",
  "account_id": "optional",
  "datasource_uid": "optional",
  "profile": "optional",
  "log_groups": [],
  "folder": "optional",
  "api_key": "optional" }
```

`api_key` is New Relic's User API key (21, 22). It is read once, checked against New Relic, stored in the Keychain and never returned: no response, event or list carries it. The Connector's `config.route` says which sign-in is read, and `via` reads "New Relic API" with a key.

| Status | Error code | When |
| ------ | ---------- | ---- |
| 409 | `invalid_state` | the AWS CLI is too old for `aws login` |
| 409 | `pick_required` | several accounts or data sources and none picked |
| 422 | `tool_missing` | `aws` is not installed for CloudWatch |
| 422 | `validation_failed` | a field is not in the allowed set for that Connector, or New Relic refused the key |
| 429 | `rate_limited` | New Relic throttled the key check |
| 502 | `upstream_failed` | New Relic did not answer, or answered with an error |

### `GET /connectors/loki_logs/datasources` and `GET /connectors/new_relic_logs/accounts`

Lists for the pickers, `{ "data": [{ "id": "...", "name": "..." }], "meta": { "next_cursor": null } }`. Both need a signed-in Connector and return 409 `invalid_state` otherwise.

### `POST /connectors/otel_logs/pick-folder`

Opens the macOS folder dialog and returns `{ "data": { "path": "/Users/you/otel-logs" | null } }`. `null` means the operator cancelled.

### `GET /connectors/cloudwatch_logs/profiles`

The AWS profiles on this Mac, `{ "data": [{ "name": "...", "region": "us-east-1" | null }], "meta": { "next_cursor": null } }`.

### `POST /connectors/cloudwatch_logs/profiles`

Adds an IAM Identity Center profile to the AWS config, for the CloudWatch and AWS pickers. Body `{ "profile", "start_url", "sso_region", "account_id", "role_name", "region" }`; answers the new profile as `{ "data": { "name": "...", "region": "..." } }`. 409 `duplicate` for a profile the AWS CLI already has, 422 `tool_missing` with no `aws`, 422 `validation_failed` for a field of the wrong shape.

## UI

- **Integrations**: the Loki, New Relic, CloudWatch and OpenTelemetry panes follow the Jira pane: one step, Connect, Reconnect, Disconnect, Cancel while waiting, and the sign-in code and link. Choices above Connect sit in a card above the button. Pickers after sign-in sit under the step. States: not connected, signing in, needs auth with the reason, connected with the account, data source or log groups shown, down with the reason, checking. The panes hold no field beyond those in the Behavior and, for Loki and OpenTelemetry, the Local and Prod setups of [log-setups-local-and-prod](log-setups-local-and-prod.md). It departs from the design's Jira pane by the region, profile and folder choices.
- **Monitor** and **Report**: as for any log source.
- The pane tells the operator about the macOS prompt for New Relic (6).
- The New Relic pane has "Use a User API key instead" under the one-click step, closed at first. Open, it shows one password field (API key), says once what the key needs, and has Connect with key. It closes when the key is sent and opens empty. The pane reads "with your User API key" when that route is connected, and Disconnect names the Keychain key it removes.

## Rejected

- **The daemon signs in to New Relic or AWS itself**: New Relic's server uses a fixed client, and AWS lets only approved agents register, so the console would be refused.
- **A model turn for each Scan**: costs tokens and the reading varies run to run.
- **Keep the typed form behind an Advanced link**: you chose one way to connect.
- **No New Relic API key**: an organization whose administrator turned off the MCP server cannot connect at all, and only that administrator can change it. The key route is a second way to connect, quiet under the one-click Connect, so every other operator still connects with no typed field.
- **Keep `logcli` and the `newrelic` CLI for Scans**: needs an install and a key, which is the setup this change removes.
- **The AWS MCP Server for CloudWatch Scans**: the daemon cannot read its sign-in without the model, and the `aws` CLI sign-in already works. The agent reaches it through the AWS Connector instead.

## Glossary

- **Daemon sign-in**: a sign-in the console performs itself, with its own client, and keeps in the Keychain. Grafana Cloud uses one.
- **Loki data source**: one Loki in a Grafana stack that the Loki logs Connector reads. The operator picks it when the stack has several.
- **Log source**: Loki means a Loki read through Grafana Cloud's hosted server or at its own address.

## ADR

- **Amend [ADR 0005](../adr/0005-claude-code-is-the-integration-layer.md)**: the console may hold an MCP sign-in of its own (Grafana Cloud's) when the server lets any client register, and may read the sign-in Claude Code stored for a server (New Relic's) when the server will not. Trade-off: the second depends on Claude Code's private storage and a macOS prompt, and the alternative, a model turn for each Scan, costs tokens and varies.
- **Amend [ADR 0004](../adr/0004-secrets-in-keychain.md)**: add the key `connection:loki_logs_oauth`, remove `connection:loki_logs`, and say the daemon reads Claude Code's item for New Relic. `connection:new_relic_logs` is the New Relic User API key of the key route.
- **Amend ADR 0005 again**: the console may call New Relic's API directly with a User API key for an organization that turned off New Relic's MCP server. Trade-off: a second client and a pasted secret against a Connector that cannot connect at all.
- **Amend [ADR 0009](../adr/0009-opentelemetry-logs-are-read-from-a-folder.md)**: the folder is chosen with the folder dialog.

## Seams

- **Backend + SQLite, `connectors.test.ts`** (fakes for `aws`, the Grafana sign-in, Claude Code's stored sign-in, the folder dialog and New Relic's API): 1 to 3, 5 to 12, 19, 21 to 24.
- **Backend + SQLite, `monitor.test.ts`** (scripted MCP servers for Grafana and New Relic, and a scripted New Relic API): 4, 7, 13 to 16, 18, 24, 25.
- **Unit, `agent-guards.test.ts`**: 17, the servers each run purpose starts.
- **Backend + SQLite, `store.test.ts`**: the migration.
- **Frontend, one e2e spec per Connector pane**: 1 to 3, 8, 11, 12, 21, and the pane states in UI.
- **Docs, `site/build.test.mjs`**: 20.

## Out of scope

- A second stack, account or data source per Connector.
