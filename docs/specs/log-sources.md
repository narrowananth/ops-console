# Log sources

**Status:** current
**Screens:** Integrations, Logs & monitoring group (Datadog, OpenTelemetry logs, CloudWatch logs, Loki logs, New Relic logs panes); source labels and tabs in the Monitor

A log source is a Connector the Monitor's Scans read failing requests from. The operator connects each one in Integrations with the provider's own sign-in, a folder pick or an AWS profile, and types a value only where no sign-in can find it. The daemon reads every source itself with no model turn, and the agent reads more of the same logs during a Verification or Fix through the tool the source gives it. Scans, Alerts and the Monitor screen are in [monitor-and-fixes](monitor-and-fixes.md).

## Behavior

### Every log source

1. The five Connectors are `datadog` (Datadog), `otel_logs` (OpenTelemetry logs), `cloudwatch_logs` (CloudWatch logs), `loki_logs` (Loki logs) and `new_relic_logs` (New Relic logs). Each has the common config fields `environments` (`["prod"]`), `daily_scan_time` (`"09:00"`), `default_interval` (`"24h"`, one of `24h`, `12h`, `6h`), `rapid_errors_per_10m` (100), `failing_errors_per_hour` (5), `ignore` (`[]`) and `reports_folder` (`"reports"`). None of these has a control in a pane.
2. A Scan reads only connected sources, each on its own schedule. A source that fails does not stop another source's Scan, and Alerts of every source stay in one Monitor list.
3. Outside Datadog, a log fails when its status code is 400 or more, or its level is `error`, `critical`, `alert`, `emergency` or `fatal`, in any case (OpenTelemetry: severity number 17 or more). Datadog reads by status code only.
4. A Scan of every source but Datadog counts failing logs per 10-minute bucket by status code, method and route, then reads the newest failing logs as Samples up to the source's cap, and says so in its notes when the cap stops it.
5. A rate limit fails the source's Scan with `rate_limited`; an unreadable answer, a server error, a result cut at the server's own row limit or an unreachable source fails it with `upstream_failed` and the source's words.
6. A Verification or Fix starts with a Recheck of the Alert's filter over the last hour. The Report's evidence section is headed "Log evidence". The agent's brief names the source, holds the Samples and the Alert's filter, names the tool it may read more logs with (below), and for every source but Datadog says to use no `pup` and no Datadog MCP Server.
7. Which MCP servers a run starts (`backend/src/agent/mcp-scope.ts`): a Verification gets the Alert's source server only (`datadog-pup`, `grafana`, `newrelic`, or `aws` for CloudWatch); a Fix gets `github`, `atlassian` and the source server; with no Alert both start `datadog-pup`, `grafana` and `newrelic`. A chat gets every server. No run of any kind gets `grafana` while the active Loki Setup reads an address. A pull request job and a review get no source server.
8. The console writes nothing to any log source. `run_integration` runs only `pup`, `gh`, `glab`, `bkt` and `slashdocs`: no `logcli`, `newrelic` or `aws`.

### Datadog

9. Connect runs `pup auth login --site <site>` (`site` defaults to `datadoghq.com`) and registers the `datadog-pup` MCP Server (`pup mcp serve`) when `pup mcp --help` succeeds. The health check runs `pup auth status`. A missing `pup` fails Connect with "`pup auth login` failed" and the row reads needs auth.
10. A Scan runs, per env, `pup logs aggregate --storage indexes` by `service` over `@http.status_code:>=400` (or the picked codes) twice: `service:*` for named Services and `-service:*` for `(no service)`. Then one `pup logs search` per Service for its newest 1000 logs. Logs with no `env` tag are read with `-env:*`. A Scan that names its Services skips the aggregate. Caps: 500 Services, 50 envs, 100 codes, 4 `pup` at once, 120 seconds each. A Datadog 429 is `rate_limited`.
11. A log's message is `message`, else `error.message`, `error.kind` or `logger.name`. The Alert's source query is the Datadog query string, with the Route's path escaped, and a `(no service)` Alert keeps `-service:*`, so a Recheck counts the same logs. Only indexed storage is read.
12. The agent reads more through `pup` with `run_integration` and the `datadog-pup` MCP Server.

### OpenTelemetry logs (Log folder)

13. The pane has Choose folder, which opens the operating system's folder dialog (`osascript` on macOS, `zenity` or `kdialog` on Linux, PowerShell's folder browser on Windows), shows the chosen path, and Start reading connects it. No typed path. Linux with no display, or neither dialog tool, answers `invalid_state`; a dialog that fails answers `upstream_failed`; Cancel answers `null`.
14. The health check reads connected when the folder exists and is readable; missing or unreadable reads down with the reason, and Scans skip it until a check passes. An empty folder connects, and its Scan notes "The Log folder has no .json or .jsonl files".
15. A Scan reads the `.json` and `.jsonl` files directly in the folder, not subfolders, newest first, as OTLP JSON records from a Collector's `file` exporter, skipping files modified before the window. Gzip and protobuf are ignored. It reads at most 100 MB per Scan and says so when the cap stops it. A line that is not a valid record is skipped and counted in the notes; an unreadable file gets its own note. A folder gone mid-Scan fails with `folder_not_found`.
16. Fields: Service from the resource's `service.name` (none: `(no service)`; a record naming itself, `unknown_service:node` included, keeps its name). Env from `deployment.environment.name`, else `deployment.environment`, else `no env`. Status `http.response.status_code`, else `http.status_code`. Method `http.request.method`, else `http.method`. Route `http.route`, else `url.path`. Message: the body. Time `timeUnixNano`, else `observedTimeUnixNano`. Attributes are read from the record first, then the resource. OTLP severity 21 and above is `fatal`.
17. The agent has no tool for the folder; its brief says so and it works from the Samples (ADR 0009).

### CloudWatch logs

18. The pane has a Profile picker (the AWS profiles on this machine, `default` first, the rest A to Z), a Region picker (the profile's region when it has one), "Add an IAM Identity Center profile…" (start URL, SSO region, account ID, role name, profile name, region; appends an `sso-session` and a profile to the AWS config and picks it), and after sign-in a log group picker filled by Find log groups, with a filter box. Each picked group takes a Service name (default: the group's last path segment) and an env (default `prod`), both editable.
19. Connect needs `aws` on the PATH; missing, it fails with `tool_missing`: "aws is not installed: install the AWS CLI with `brew install awscli`, then Connect again". A profile already signed in connects at once. Otherwise Connect runs `aws sso login` for an Identity Center profile and `aws login` for any other, which needs AWS CLI 2.32.0 or later; older stops with `invalid_state`, naming the version and `brew upgrade awscli`. With no profile on the machine, Connect creates `default` through the sign-in. While it waits the pane offers Cancel.
20. The health check runs the CLI's caller identity for the profile. An answer reads connected; any non-zero exit reads needs auth (an expired SSO session says so); no `aws` or no profile reads down. It does not look at the picked log groups. Connect does: with the profile already signed in, a missing group answers `log_group_not_found` and nothing is stored; found after a browser sign-in, it leaves the row down with the reason. Changing the profile or region checks again. The console stores no AWS key.
21. A Scan reads each picked group with Logs Insights, four groups at once: a counts query and a Samples query of at most 10,000 events per group, the counts also cut at 10,000 rows, each with a note. A query not finished in 5 minutes is stopped and its group reported unread. A query ending `Failed`, `Cancelled`, `Timeout` or `Unknown` is `upstream_failed`, and one query failing stops its sibling. Stopping the Scan stops its queries. The notes carry the bytes scanned. Asked codes and ignored classes are applied after the read.
22. Lines must be JSON. Status `status`, `statusCode`, `status_code`, `http.status_code`; method `method`, `httpMethod`, `http.method`; route `route`, `path`, `resourcePath`, `url.path`; level `level`, `severity`, `log_level`; message `message`, `msg`; time: CloudWatch's event time. A non-JSON line never fails. A Service is the picked group, so no log is left out for want of a service name.
23. CloudWatch logs registers no MCP server. At start, on Disconnect and on Delete, the daemon removes a `cloudwatch` server whose command is exactly `env AWS_PROFILE=… AWS_REGION=… FASTMCP_LOG_LEVEL=ERROR uvx awslabs.cloudwatch-mcp-server@latest` from the Claude Code home and every Claude account, with no Removed row; a `cloudwatch` server with any other command stays.
24. The agent reads more with the AWS Connector's `aws` server (`mcp__aws__*`) when that Connector is connected, else in its own shell with `aws logs start-query --profile <profile> --region <region>` and `aws logs get-query-results`. Its reach is what the profile allows; the pane advises `CloudWatchLogsReadOnlyAccess`.

### Loki logs

25. Loki logs and OpenTelemetry logs each keep two Setups, Local and Prod. A new Connector, or a config saved without Setup fields, has Prod active. The active Setup lives in the Connector's own fields, `active_setup` names it, and `parked` holds the other's values with its own `status`, `status_detail` and `checked_at`. The Monitor, its schedule, Scans and the agent read only the active one. Datadog, CloudWatch and New Relic have no Setups.
26. Configuring the parked Setup (Connect with `setup`, or editing its fields) saves and checks it alone; it never touches the active Setup, its status, its secrets or the Monitor. When its check fails, the parked Setup keeps the values and shows why; a Connect to the active Setup at an address stores nothing.
27. `POST /connectors/:id/setup` `{ setup: "local"|"prod" }` swaps the two, for `loki_logs` and `otel_logs` only (`validation_failed` otherwise). It is a no-op for the active one and refused with `invalid_state` while a Scan of that source runs. It deletes no Service, Alert, Scan or secret, and checks the new active Setup at once (a Local Loki not running reads failing; an empty Setup reads off). Switching back restores the other's fields, its token or sign-in included.
28. A Loki Setup has a route: `grafana_cloud` (Grafana Cloud's hosted MCP server at `https://mcp.grafana.com/mcp` and a data source), `grafana_url` (a self-hosted Grafana at `url`, read through its data source proxy with a service account token), or `direct` (a Loki's own HTTP API at `url`). Local defaults to `direct` at `http://localhost:3100`, Prod to `grafana_cloud`.
29. Grafana Cloud: Connect signs in with the MCP SDK's OAuth client (scope `grafana:read grafana:query`), coming back to a loopback callback on the daemon, and keeps the tokens in the Keychain as `connection:loki_logs_oauth`. An answer that holds a Secret reference is refused, as in a Daemon sign-in ([connectors](connectors.md)). It then lists Loki data sources with `list_datasources`: one is used, several show a picker (A to Z) and Connect answers `pick_required` until one is sent, none says so and stays needs auth with Reconnect. Connect also registers the `grafana` server for the agent, as the Hosted bridge when the console holds the Daemon sign-in, else with Claude Code's own sign-in.
30. Grafana Cloud health: the picked data source present reads connected with its name; a missing or refused sign-in reads needs auth ("Sign in again to use Grafana Cloud."); no pick reads needs auth ("Choose a Loki data source to finish connecting."); a missing data source, an unreachable server or a server error reads down. An unknown-tool error reads failed with its message.
31. Direct: `url` is `http` or `https` with no user or password, up to 500 characters. `org_id` goes as `X-Scope-OrgID`, an optional token as `Authorization: Bearer`. The check reads `GET <url>/ready` and `GET <url>/loki/api/v1/labels`; unreachable answers `upstream_failed` ("Could not reach Loki at …"), a refused token or a non-Loki address `validation_failed` ("Loki refused the token").
32. Self-hosted Grafana: a token with the Viewer role is required (none: `validation_failed`). Data sources come from `GET <url>/api/datasources` (type `loki`), and reads go to `/api/datasources/proxy/uid/<uid>/loki/api/v1/...`. Reasons: "Could not reach Grafana at …", "Grafana refused the token", "that address is not a Grafana", "that Grafana has no Loki data source".
33. Address-route tokens are kept per Setup as `connection:loki_logs_token_local` and `connection:loki_logs_token_prod`. A token refused during a Scan marks the Connector "Loki logs needs signing in again."
34. Labels are fixed: `service_name` for the Service and `deployment_environment_name` for the env. A stream with an env and no `service_name` is `(no service)`, picked with `{deployment_environment_name=~".+"} | service_name=""`; a stream with neither label cannot be read. Loki 3's `unknown_service` is a Service name like any other. When the Scan finds no stream it notes that no Services were found under `service_name`. The env list covers 7 days.
35. Lines are JSON, nested keys joined by `_`. Status `status`, `statusCode`, `status_code`, `http_status_code`; method `method`, `httpMethod`, `http_method`; route `route`, `path`, `resourcePath`, `url_path`; level `level`, `severity`, `log_level`; message `message`, `msg`; time: Loki's. Codes and ignored classes are filtered in LogQL.
36. Every route sends the same LogQL: counts with a metric query, then Samples paged back through the window until 5,000 lines per Service or the start (Grafana Cloud gives 100 lines a call; `query_loki_logs` over MCP, `query` and `query_range` over HTTP), four Services at once, 20 seconds a call to an address and 60 through Grafana Cloud. A page holding as many lines as asked is read as full; a server that returns the same lines again fails with `upstream_failed`. Past 5,000, a Route with one message group takes its count and peak from the metric query, and one with several counts the 5,000 read, with a note.
37. On `grafana_cloud` the agent reads more with the `grafana` server's Loki tools and is told to read only; nothing refuses its other tools. On an address route it has no log tool and its brief says so.
38. Disconnect removes the active Setup's secret (the Grafana Cloud sign-in, or that Setup's token) and, on `grafana_cloud`, the `grafana` server. It keeps `parked`, the other Setup's token, the data source pick and the Alerts. Both Setups on `grafana_cloud` share one sign-in, so Disconnect removes it for both. The daemon deletes the retired `connection:loki_logs` at start.
39. The Local / Prod pills at the top of the Loki and OpenTelemetry panes each show their Setup's status (connected, failing, needs sign-in, not set up), the active one tagged Active. Picking a pill shows its fields. The switch "The Monitor reads this setup" is on and disabled for the active Setup and makes the other active when turned on (disabled while a sign-in waits). A note says Local reads this machine's Loki or folder and Prod reads production. Then Loki's route (Grafana Cloud, Self-hosted Grafana, Direct Loki) and its fields, or the OpenTelemetry folder. The Integrations card reads `Local · http://localhost:3100`, `Prod · Grafana Cloud · <data source>` or `Local · ~/otel`. `via` reads "Grafana Cloud MCP", "Grafana API" or "Loki HTTP API".

### New Relic logs

40. The pane has a Region choice (US, EU, JP; default US) above Connect, an account picker after sign-in, and a quiet "Use a User API key instead". Before Connect it says that on a Mac, macOS may ask once for the login password so the console can read Claude Code's stored sign-in, and what to do when New Relic reports an administrator turned off New Relic MCP Server in Feature Control Manager.
41. MCP route (`route: "mcp"`): Connect registers `newrelic` at `https://mcp.newrelic.com/mcp/` (or `mcp.eu.newrelic.com`, `mcp.jp.newrelic.com`) and Claude Code runs the browser sign-in. The daemon reads that token from Claude Code's `Claude Code-credentials` item by the server name `newrelic` (the Claude Code home's item while the Console relay is on), holds it in memory for the call and never refreshes it. A token that expired makes the daemon ask Claude Code to reconnect that server with no model turn and read again; failing that, the row reads needs auth with Reconnect. The daemon calls `list_available_new_relic_accounts` and `execute_nrql_query`, reading their argument names from the tool list.
42. Key route (`route: "key"`): the link opens a password field for a User API key with read access to the account's logs, and Connect with key. The key is checked by listing its accounts; a refused key (401, 403) is not stored and answers `validation_failed`, a throttle `rate_limited`. A good key goes to the Keychain as `connection:new_relic_logs`, is never shown again, and is sent only as the `API-Key` header to `https://api.newrelic.com/graphql` (or `api.eu`, `api.jp`), redirects refused. NRQL runs as GraphQL variables (`$id: Int!`, `$nrql: Nrql!`, `timeout: 60`), 70 seconds a call, 20 seconds for accounts.
43. One route at a time: a connected key removes `newrelic` from Claude Code's config, and a connected MCP sign-in deletes the key. Disconnect clears both and sets `route` back to `mcp`; the Region and account stay. One account is used with no question, several show the picker (`pick_required` until one is sent). `account_id` is digits only.
44. Health lists the accounts the route can read and finds the picked one: connected (an account with no logs included), needs auth on a refused or expired sign-in or key, down when the server does not answer. No account picked reads needs auth, and a picked account the sign-in can no longer read reads down.
45. A Scan finds Services from `uniques(service.name)` on failing events (at most 10,000); no `service.name` is `(no service)`, no `environment` is `no env`. For each Service it asks `keyset()` which attributes exist, in either shape (rows of `{ type, key }`, or one row of `allKeys`, `numericKeys`, `stringKeys`), and takes the first present: status `http.response.status_code`, `http.status_code`, `status`, `statusCode`, `status_code`; method `http.request.method`, `http.method`, `method`, `httpMethod`; route `http.route`, `url.path`, `route`, `path`, `resourcePath`; level `level`, `severity.text`, `severity`, `log_level`; message `message`, `msg`. Every method and route name present is read, an event's own being the first it holds, and a Recheck filter matches any of them. A Service with no status attribute is read by level.
46. Counts cover the newest 61 hours of the window (with a note past that); Samples are one query with `LIMIT 5000` per Service, four Services at once. Past 5,000, a Route with one message group takes its count and peak from the counts query, with a note. An account with no logs in the window notes "New Relic logs: no logs in this window". Asked codes and ignored classes are applied after the read.
47. On the MCP route the agent has the `newrelic` server and is told to read only; nothing refuses its other tools. On the key route it has the console's `query_new_relic` tool in the `ops-console` server, offered only while the Connector is connected on that route: NRQL text up to 4,000 characters, `SELECT`, `FROM` or `SHOW` only, for the picked account, at most 200 rows, with an Action Log row (`Query`, New Relic, `NRQL <query>`).

## Settled

- **No model turn for a Scan**: each would spend tokens and read the same logs differently.
- **Fixed field and label names, no selector or filter**: the operator does not know them. A different label reads as a source with no Services.
- **Grafana Cloud with the console's own sign-in, New Relic with Claude Code's** (ADR 0005): Grafana lets any client register; New Relic's server uses a client registered for known MCP hosts, so the console reads Claude Code's token and never refreshes it, so two refreshers cannot cancel each other.
- **New Relic key route**: for an organization whose administrator turned off New Relic's MCP server, which the console cannot change. The Region picks the host from the enum, never free input.
- **CloudWatch through the `aws` CLI, Logs Insights**: it aggregates in AWS (about 144 rows per group over 24 hours) where `filter-log-events` pages every event at about 10 calls a second. A log group is one Service; groups are picked, not discovered, since an account can hold hundreds.
- **CloudWatch's health treats any non-zero exit as signed out**: the CLI documents no exit code for an expired session.
- **Log folder, pulled not pushed** (ADR 0009): a Collector cannot hold the per-start session token of ADR 0003.
- **Setups: configure both, read one**: testing locally then returning to production needs two saved configs, not two read at once. Alerts carry no Setup tag; the env value separates Local from Prod logs, and Local test Alerts auto-resolve after 14 days.
- **The `connector` column has no `CHECK`**: a new source needs a seed row and no table rebuild.

## Not required

- Plain-text, logfmt, ALB and API Gateway access logs. Readers take JSON or parsed attributes only.
- More than one stack, data source, tenant, account, key, region or profile per Connector or Setup; a third Setup; both Setups in one Scan.
- A limit on bytes scanned. CloudWatch's notes show the bytes; Loki and New Relic apply their own query limits.
- Checking an AWS profile's IAM rights, a guard against a profile with write rights, or a read-only New Relic key (New Relic documents none).
- A Grafana behind single sign-on only, mutual TLS, or a Collector, Loki or Grafana started by the console.
- Guarding a Grafana Cloud sign-in in progress while the operator switches Setups.
- A push receiver or webhook for logs, and a log tool for the agent over the folder or an address-route Loki.
- Fixing a New Relic sign-in Claude Code has lost: the row reads needs auth and the operator reconnects.
- A check of New Relic's JP region: offered because New Relic documents it.

## Safety

- The daemon reads every source read only, as the operator: the folder, the `aws` CLI, `pup`, Grafana, Loki at the typed address, New Relic. It sends no write call to any of them.
- Secrets follow ADR 0004: `connection:loki_logs_oauth`, `connection:loki_logs_token_local`, `connection:loki_logs_token_prod` and `connection:new_relic_logs` are written by the console to no database row, log, error, API response, WebSocket payload, page or agent prompt. An error in a service's own words shows as it came. The Claude Code item read for New Relic is held in memory for the call only; a refused operating system prompt reads needs auth. A Loki URL with a user or password is refused.
- The agent may call any tool of `grafana`, `newrelic` or `aws`; its brief says to read only, and the sign-in or profile bounds what it reaches. `query_new_relic` reads one account with NRQL only, which has no write verb. A User key reaches every account its user can open, so the docs advise a dedicated read-only user.
- Agent runs are not sandboxed (ADR 0006): a run's own commands can read `~/.aws` and the Log folder. Samples in a brief and the agent's tool output reach the model's API as part of the run.

## Database

No table of its own. Each Connector's fields live in `connectors.config` JSON, validated by the schemas in `shared/src/connectors.ts`; a field missing from a stored row reads with its default.

- `datadog`: `site`.
- `otel_logs`: `folder` (absolute path), `active_setup`, `parked: { folder, status, status_detail, checked_at }`.
- `cloudwatch_logs`: `profile`, `region` (validated as a name, not a region list), `log_groups: [{ name, service, env }]`.
- `loki_logs`: `route` (`grafana_cloud`), `datasource_uid`, `url`, `org_id`, `active_setup`, `parked: { route: "direct", datasource_uid, url: "http://localhost:3100", org_id, status, status_detail, checked_at }`.
- `new_relic_logs`: `account_id`, `region` (`US`), `route` (`mcp`).

## API

Connector routes this area uses (the rest of the Connector API belongs to Integrations): `POST /connectors/:id/connect` (202; the Connector's `sign_in` and `pick` fields show a waiting sign-in or a `data_source` pick), `DELETE /connectors/:id/sign-in` (cancel a waiting sign-in), `DELETE /connectors/:id/credentials` (Disconnect), `POST /connectors/:id/checks`, `PATCH /connectors/:id`, `DELETE /connectors/:id` (Delete; also drops every key above).

Connect bodies:

```json
{ "otel_logs": { "folder": "/abs/path", "setup": "local|prod" },
  "cloudwatch_logs": { "profile": "default", "region": "us-east-1", "log_groups": [{ "name": "/ecs/shop-api", "service": "shop-api", "env": "prod" }] },
  "loki_logs": { "route": "grafana_cloud|grafana_url|direct", "url": "", "org_id": "", "token": "", "datasource_uid": "", "setup": "local|prod" },
  "new_relic_logs": { "region": "US|EU|JP", "account_id": "", "api_key": "" } }
```

| Route | Answer |
| ----- | ------ |
| `POST /connectors/:id/setup` `{ setup }` | the Connector |
| `POST /connectors/otel_logs/pick-folder` | `{ data: { path: string \| null } }` |
| `GET /connectors/cloudwatch_logs/profiles` | `{ data: [{ name, region \| null }], meta }` |
| `POST /connectors/cloudwatch_logs/profiles` `{ profile, start_url, sso_region, account_id, role_name, region }` | 201 `{ data: { name, region } }`; 409 `duplicate` |
| `GET /connectors/cloudwatch_logs/log-groups?profile=&region=` | `{ data: [{ name }], meta }` |
| `GET /connectors/loki_logs/datasources?setup=` | `{ data: [{ id, name }], meta }`; `invalid_state` when not signed in |
| `GET /connectors/new_relic_logs/accounts` | `{ data: [{ id, name }], meta }`; `invalid_state` when not signed in |

| Status | Code | When |
| ------ | ---- | ---- |
| 400 | `validation_failed` | A missing or relative folder, no profile or region, a bad Loki URL, a `grafana_url` with no token, `/setup` on another Connector |
| 409 | `invalid_state` | AWS CLI older than 2.32.0, a picker read with no sign-in, a Setup switch during a Scan, a folder dialog that cannot open |
| 409 | `pick_required` | Several accounts or data sources and none sent |
| 409 | `duplicate` | An Identity Center profile the AWS config already has |
| 409 | `connector_not_connected` | A Scan, service list or Recheck of a source not connected |
| 422 | `validation_failed` | A Region outside the enum, a pick the sign-in cannot read, a refused New Relic key or Loki token, a non-Loki address |
| 422 | `tool_missing` | No `aws` on the PATH |
| 422 | `log_group_not_found` | A picked group the account does not have |
| 422 | `duplicate_service` | Two picked groups with one Service name and env |
| 422 | `folder_not_found` | A Log folder that does not exist or cannot be read |
| 429 | `rate_limited` | A source throttled the read or the key check |
| 502 | `upstream_failed` | A source did not answer or answered with an error; a folder dialog that failed |

## UI

- Each log source pane follows the Integrations Connector pane: Connect, Reconnect, Disconnect, Delete, Cancel while a sign-in waits with its code and link; a second Connect while waiting changes nothing. Choices the sign-in cannot find sit in a card above Connect; pickers after sign-in sit under the step. States: not connected, signing in, waiting on a pick, connected (with the account, data source, profile and region, log groups or folder), needs auth with the reason, down with the reason, checking.
- CloudWatch: the profile picker has a reading state and says Connect creates `default` when there is no profile; the log group picker has loading, empty and error states.
- New Relic: "with your User API key" when the key route is connected; the key field closes and empties once sent; Disconnect names the Keychain key it removes.
- Monitor: each Alert, Service and tab carries its source's logo and name.

## Tests

- `backend/test/connectors.test.ts`: Connect, health and Disconnect per source (9, 13 to 14, 18 to 20, 23, 29 to 30, 40 to 44), the retired Loki key and the earlier `cloudwatch` server at first start.
- `backend/test/log-setups.test.ts`: 25 to 27, 31 to 33, 38, the direct and self-hosted Grafana readers.
- `backend/test/monitor.test.ts`: the readers in 3 to 6, 10 to 11, 15 to 16, 21 to 22, 34 to 36, 45 to 47.
- `backend/test/monitor-no-service-{datadog,otel,loki}.test.ts`: `(no service)` in 10, 16 and 34. New Relic's is in `monitor.test.ts`; CloudWatch has none by design.
- `backend/test/agent-guards.test.ts`: 7 and the server lists in 24, 37 and 47.
- `backend/test/store.test.ts`: the migration that cleared the old Loki and New Relic fields.
- `frontend/e2e/otel-connector.spec.ts`, `cloudwatch-connector.spec.ts`, `loki-connector.spec.ts`, `new-relic-connector.spec.ts`: each pane's states, pickers and errors. `frontend/e2e/log-setups.spec.ts`: 39.

## Rejected

- **Typed URL, token, label and attribute forms** (`logcli`, the `newrelic` CLI): operators did not know the values, and each needs an install and a pasted secret.
- **A model turn per Scan**: costs tokens and varies run to run.
- **AWS Labs' CloudWatch MCP server for this Connector**: the AWS Connector's hosted server already covers CloudWatch Logs and Metrics, and a second server meant a `uvx` install and a second registration in every Claude account.
- **The AWS MCP Server for Scans**: the daemon cannot read its sign-in without a model.
- **`mcp-grafana` for the agent**: it needs a URL and a service account token, and ships write tools whose off switches are not confirmed to cover every one.
- **A second Connector id for the Local Setup, or a list of named Setups**: it would split one source's sign-in, health and Alerts across rows; two Setups cover "test locally, then production".
- **A receiver or webhook for OTLP**: needs a stable token or a tunnel, which ADR 0003 rules out.
- **A tool for the agent over the Log folder**: it would need its own review of what it may read.
