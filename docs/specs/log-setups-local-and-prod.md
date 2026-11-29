# Loki and OpenTelemetry logs: a Local setup and a Prod setup

**Status:** draft
**Design:** the Loki logs and OpenTelemetry logs Connector panes in Integrations (`frontend/src/integrations/loki-logs.tsx`, `log-folder.tsx`): a Local / Prod switch at the top of each pane.
**Open:** nothing was run against a real Loki, Grafana Cloud or Collector. Unverified: how Loki's HTTP API answers for the operator's version; the first start of a Local Loki with a tenant.

## Problem

The operator tests against a local setup (a Loki in Docker on this Mac, a Collector writing a dev folder) and later points the
Monitor at production, then back again. Each of these two Connectors holds one configuration, and Loki reaches only Grafana
Cloud's hosted MCP server: a localhost Loki cannot be read, and changing the Connector to test replaces the production
setup, which then has to be typed again.

## Behavior

### Setups

1. Loki logs and OpenTelemetry logs each keep two setups, **Local** and **Prod**. The operator configures either one at any
   time, whichever is active, and each shows its own status. One is **active**, which the operator chooses with the switch
   "The Monitor reads this setup": the Monitor, its schedule, its Scans and the agent's Verify and Fix read the active one only. Datadog,
   CloudWatch and New Relic are unchanged.
2. A new Connector starts with Prod active. A Connector configured before this change keeps what it had as the Prod setup,
   active, and its Local setup starts empty. Nothing moves and no migration runs: the new fields have defaults.
3. The active setup is kept in the Connector's own fields (`folder`; `route`, `datasource_uid`, `url`, `org_id`), which the
   readers and the health check already use. `active_setup` names it, and `parked` holds the other setup's values.
3a. Configuring a setup that is not active (Connect with `setup`, or editing its fields) saves it as the parked setup and
    checks it with its own reads, which sets its own status. It never touches the active setup, its status, its secrets or the
    Monitor. Configuring the active setup works as before. Each setup keeps its own status and last check in its fields, so
    both show their state in the pane while only one is read.
4. `POST /connectors/:id/setup` with `{ setup: 'local' | 'prod' }` (`switchSetupSchema`) makes that setup active: the active
   values go into `parked`, the parked ones become the Connector's own, and `active_setup` changes. This is what the switch
   sends. It is for `loki_logs` and
   `otel_logs` only (`validation_failed` for another id), is a no-op for the setup already active, and answers the Connector.
   It deletes no Service, Alert, Scan or secret. It is refused with `invalid_state` while a Scan of that source runs.
5. After a switch the Connector's status is checked again for the new setup (a Local Loki that is not running reads `fail`
   with the reason; an empty setup reads `off` and asks to be set up). The schedule and every Scan read the new setup from
   then on. A Scan's notes say which setup it read ("Reading the Local setup").
6. Switching back brings the other setup's fields back as they were, a token or sign-in included.

### Loki

7. A Loki setup has a **route**, and either setup may use any of the three:
   - `grafana_cloud`: Grafana Cloud's hosted MCP server, the sign-in in the Keychain, a chosen data source (`datasource_uid`).
   - `grafana_url`: a **self-hosted Grafana** at `url` (`https://grafana.example.com`), read by the daemon through Grafana's data
     source proxy with a service account token, and the Loki data source `datasource_uid`.
   - `direct`: a Loki's own HTTP API at `url`, from the daemon, with no Grafana.
8. A Local setup defaults to `direct` with `http://localhost:3100`; a Prod setup defaults to `grafana_cloud`.
9. Direct route: `url` is `http` or `https`, with no user or password in it, up to 500 characters. `org_id` (optional) is sent
   as `X-Scope-OrgID`. A `token` (optional) is sent as `Authorization: Bearer`, and is kept in the Keychain under a key
   of its own for each setup, never in the database, a response, an event or a log. The Connect check reads `GET <url>/ready`
   and `GET <url>/loki/api/v1/labels`; an answer that is not a Loki, a refusal (401, 403) and an unreachable host each read
   with their reason ("Could not reach Loki at ...", "Loki refused the token").
10. The direct reader asks Loki's own API: `GET /loki/api/v1/query` for counts and `GET /loki/api/v1/query_range` for lines,
    with the same LogQL the MCP route sends, and gives the Scan the same Services, status codes, Alerts and filters. Labels are
    the same: `service_name` and `deployment_environment_name`.
11. The agent: a Loki Alert read through the `direct` route has no Grafana MCP server for the agent, as an Alert from the Log
    folder has none. Its brief says so and holds the Samples and the filter. A Grafana Cloud Alert keeps the Grafana tools.
12. The `grafana_url` route lists the Grafana's data sources with `GET <url>/api/datasources` (type `loki`) for the picker, and
    reads Loki through `/api/datasources/proxy/uid/<uid>/loki/api/v1/...` (the same Loki calls as `direct`), with
    `Authorization: Bearer <service account token>`. The token is required, kept in the Keychain per setup, and needs the
    `Viewer` role. Reasons read plainly: "Could not reach Grafana at ...", "Grafana refused the token", "that address is not a
    Grafana", "that Grafana has no Loki data source".
12a. The agent: a Loki Alert read through `grafana_url` or `direct` has no Grafana MCP server for the agent (its brief says
     so and holds the Samples and the filter); only `grafana_cloud` keeps the Grafana tools.

### OpenTelemetry

13. Each setup holds one `folder`, an absolute path on this Mac. The operator chooses it with the folder dialog as before.
    A Prod folder is whatever folder the production Collector's files reach: a mounted share or a copy. The console only reads
    this Mac's folders.

### Pane

14. Each of the two panes has a **Local / Prod** pill group at the top (the console's segmented control). Each pill shows its
    setup's status (connected, failing, needs sign-in, not set up), and the active one carries an **Active** tag. Picking a
    pill shows that setup's fields to configure, whether or not it is active. Under the pills a switch, "The Monitor reads
    this setup", is on and disabled for the active setup; for the other it is off, and turning it on makes that setup the
    active one (it is disabled while a sign-in waits). Under the switch: for Loki the route (Grafana Cloud,
    Self-hosted Grafana, Direct Loki), then the fields of that route (data source picker; Grafana URL, Token and data
    source; Loki URL, Tenant and Token); for OpenTelemetry the folder. The Integrations card says which setup is active and
    that one's status (`Local · http://localhost:3100`, `Prod · Grafana Cloud`, `Local · ~/otel`).
15. A note under the switch says what the setup does: Local reads this Mac's Loki or folder; Prod reads production. Services
    carry their env as before, so Local and Prod logs read as different Services when their env values differ.

### What must not regress

16. Datadog, CloudWatch and New Relic; a Loki or OpenTelemetry Connector configured before this change reads as before; the
    Monitor's Alerts, Verify and Fix; Disconnect, which removes the active setup's secrets and leaves `parked` and the Alerts.

## Settled

- **Configure both, read one.** The operator can set up Local and Prod and each keeps its own status, but one is active and
  read at a time, which is what testing then returning to production needs. Two read at once would need a Source per setup in
  the Monitor and is not required.
- **Active in the Connector's own fields, the other parked.** Every reader, health check and pane already reads those fields,
  so nothing is rewired and no migration is needed.
- **Alerts are not tagged with the setup.** The env value separates Local from Prod logs. Local test Alerts stay until they
  auto-resolve (14 days) or the operator dismisses them.
- **Any route for either setup.** A self-hosted production Loki or Grafana must not need Grafana Cloud, and a Local setup may
  be a Docker Grafana.

## Not required

- Both setups read in one Scan; a third setup.
- A Grafana behind a login page or single sign-on only (a service account token is required), mutual TLS, a Grafana with no
  service account support.
- A live query tool for the agent on the direct route.
- A Collector, Loki or Grafana started by the console.
- Guarding a Grafana Cloud sign-in that is in progress while the operator switches setups.
- Two different Grafana Cloud sign-ins. The sign-in is one Keychain item, so when both setups use `grafana_cloud` they share it
  and Disconnect of the active one removes it for both. The tokens of `direct` and `grafana_url` are one per setup.

## Safety

The direct reader sends read-only queries to the URL the operator typed, from the daemon, with the token the operator gave.
The token is in the Keychain (ADR 0004). A URL with a user or password is refused. The agent gains no new tool.

## Database

None. `active_setup`, `parked`, `route`, `url` and `org_id` are fields of the Connector's `config` JSON with defaults, so an
existing row validates unchanged.

## API

`POST /connectors/:id/setup` as in 4. `POST /connectors/loki_logs/connect` accepts `route`, `url`, `org_id` and `token`
besides `datasource_uid`; `PATCH /connectors/:id` accepts the new config fields. `shared/src/connectors.ts` holds the shapes.

## UI

As 14 and 15, in the panes' own look.

## Rejected

- **A second Connector id for the Local setup.** It would split the Monitor's sources, the sign-in, the health check and the
  Alerts of one log source across two rows.
- **A list of named setups.** Two cover "test locally, then production".

## Glossary

- **Setup** (new): one of the two saved configurations, Local or Prod, of Loki logs and of OpenTelemetry logs. One is active.

## ADR

[ADR 0004](../adr/0004-secrets-in-keychain.md): its list of Keychain keys gains the per-setup Loki token keys (direct and
self-hosted Grafana).

## Seams

- **Config, parked setups and the switch** (backend + SQLite, over HTTP): 1 to 6, 3a, 13, 16.
- **Direct and self-hosted Grafana Loki readers** (backend, a fake Loki and a fake Grafana HTTP server): 7 to 12a.
- **Panes** (frontend e2e, API mocked): 14, 15.
- **A real Loki, Grafana Cloud and Collector** (by hand): 7 to 10, 13.

## Out of scope

- Both setups at once, other log sources' setups, the proxy and TLS items above.
