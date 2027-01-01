# Connections

**Status:** current
**Screens:** none of its own. A Server's Databases tab ([servers](servers.md)). The Session (Masked field, the failing Connection notice), Integrations' On this machine (the Docker count). `/connections` opens Sessions.

A Connection is a database or stream the agent may use, at an Access Level. The operator gives the agent a URL, credentials or a file in a Session, or the agent finds a database itself, and the agent saves it once one real read shows it answers. A database on a Server can also be connected from that Server's Databases tab. Every Session and every run then reaches every Connection whose Access Level is not none. The Connection type catalog says which engines the console knows, how each one's MCP Server starts and which Access Levels its server can enforce.

## Behavior

How a Connection is saved and checked, how Results and Comparisons show in a Session, and the import tools are in
[browser and dev tools](browser-and-dev-tools.md) under Connections.

### The catalog

1. Every Connection type is one entry in `CONNECTION_CATALOG` (`shared/src/connection-catalog.ts`): id, Category, name, description, icon, config fields and their zod schema, Secret kind, server package (or null), the Access Levels it allows, `accessNote` (why a level is missing), the URL schemes it reads, its local signs and an optional `agentNote`. Its Recipe (command line, env vars at each Access Level, the one read that checks it) is in `backend/src/connections/launch.ts`. `RECIPES` is typed by catalog id, so an entry with no Recipe does not compile. A new engine is one entry and one Recipe; no route, tool, scan or label changes.
2. `ConnectionType` is the union of the catalog's ids, and every route and tool validates `type` against that list.
3. A type allows `read` only when its server enforces read-only at launch. A type with a server and no read-only mode allows `none` and `write`. A type with no server allows `none` only. A save or edit at a level the type does not allow is refused with 400 `validation_failed` naming the type's `accessNote`.
4. With no Access Level given, a new Connection gets `read` where the type allows it, else `none` (`defaultAccess`).
5. A config that does not match the type's schema is refused with 400 `validation_failed`, `invalid config: <fields>`. A type whose secret is required refuses a create without one. A Firebase, BigQuery or Spanner secret that is not a service-account key is refused, and a Firebase key for another project is refused with the key's project named.

### The engines

6. The catalog holds these types. "Levels" is what the type allows; "Check" is the read its Recipe runs.

   | id | Category | Server | Levels | Secret | Check |
   | --- | --- | --- | --- | --- | --- |
   | `postgres` | Relational | `@bytebase/dbhub` | none, read, write | password, required | `execute_sql` `select 1` |
   | `mysql`, `mariadb` | Relational | dbhub | none, read, write | password | `select 1` |
   | `sqlserver` | Relational | dbhub | none, read, write | password, required | `select 1` |
   | `cockroachdb`, `tidb`, `oceanbase`, `pglite` | Relational | dbhub | none, read, write | password | `select 1` |
   | `oracle` | Relational | dbhub | none, read, write | password, required | `select 1 from dual` |
   | `kingbase` | Relational | dbhub (Postgres) | none, read, write | password, required | `select 1` |
   | `dameng` | Relational | `mcp-server-dmdb` | none, read, write | password, required | `dm_ping` |
   | `hana` | Relational | `hana-mcp-server` | none, write | password, required | `hana_test_connection` |
   | `libsql` | Relational | `@database-mcp/libsql` | none, write | token | `execute_sql` `SELECT 1` |
   | `sqlite` | Files | dbhub | none, read, write | none | `select 1` |
   | `duckdb` | Files | `mcp-server-motherduck` | none, read, write | none | `execute_query` |
   | `firebase` | Cloud | `firebase-tools` | none, read, write | key file, required | `firebase_get_project`, or a read of a product the config names |
   | `spanner` | Cloud | `@toolbox-sdk/server` | none, read, write | key file, optional | `execute_sql_readonly` |
   | `motherduck` | Cloud | `mcp-server-motherduck` | none, read, write | token, required | `execute_query` |
   | `turso` | Cloud | `@database-mcp/libsql` | none, write | token, required | `execute_sql` `SELECT 1` |
   | `d1` | Cloud | `@cloudflare/mcp-server-cloudflare` | none, write | API token, required | `d1_list_databases` |
   | `clickhouse` | Analytics | `mcp-clickhouse` | none, read, write | password | `list_databases` |
   | `bigquery` | Analytics | `@toolbox-sdk/server` | none, read, write | key file, optional | `execute_sql` `select 1` |
   | `snowflake` | Analytics | `snowflake-labs-mcp` | none, read, write | password or PAT, required | `run_snowflake_query` |
   | `redshift` | Analytics | `awslabs.redshift-mcp-server` | none, read, write | none (AWS profile) | `list_clusters` |
   | `influxdb` | Analytics | `@influxdata/influxdb3-mcp-server` | none, read, write | token, required | `health_check` |
   | `starrocks` | Analytics | `mcp-server-starrocks` | none, write | password | `read_query` `select 1` |
   | `databend` | Analytics | `mcp-databend` | none, write | password | `show_databases` |
   | `trino` | Analytics | `trino-mcp` | none, write | password | `list_catalogs` |
   | `teradata` | Analytics | `teradata-mcp-server` | none, write | password, required | `base_readQuery` `SELECT 1` |
   | `presto`, `r2sql` | Analytics | none | none | password / token, optional | none |
   | `mongodb` | Key-Value and Document | `mongodb-mcp-server` | none, read, write | connection string, required | `list-databases` |
   | `redis` | Key-Value and Document | `redis-mcp-server` | none, write | password | `dbsize` |
   | `dynamodb` | Key-Value and Document | `aws-dynamodb-mcp-server` | none, read, write | none (AWS profile) | `list_tables` |
   | `kafka` | Other | `@confluentinc/mcp-confluent` | none, read, write | SASL password or API secret | `list-topics` |

7. How read is enforced, per server:
   - dbhub starts with `backend/launch/dbhub-readonly.toml` below write. It refuses any statement that is not a read (`READONLY_VIOLATION`) and runs the rest in the database's read-only mode: `BEGIN READ ONLY` (Postgres wire engines, KingbaseES), a read-only session transaction (MySQL, MariaDB, OceanBase), `PRAGMA query_only` on a file opened read-only (SQLite), `SET TRANSACTION READ ONLY` rolled back (Oracle), or a transaction always rolled back (SQL Server, TiDB). TiDB commits DDL at once, so there the refusal is the guard.
   - MongoDB starts with `--readOnly`. ClickHouse sets `CLICKHOUSE_ALLOW_WRITE_ACCESS=false`. Firebase loads only its read tools (`--tools`), Kafka a `read_only` connection, InfluxDB the `readonly` tool profile, DynamoDB the `readonly` tool group, and DM8 runs with `DM_ALLOW_WRITE` and `DM_ALLOW_DDL` off.
   - BigQuery sets `BIGQUERY_WRITE_MODE=blocked` and loads an allowlist of the SQL, listing and catalog search tools. Spanner loads only `execute_sql_readonly`, `list_tables` and, on GoogleSQL, `list_graphs`.
   - Snowflake gets a service config that turns the object tools off and allows only Select, Describe, Show and Use statements.
   - DuckDB opens the file read-only with the init SQL `SET enable_external_access=false; SET lock_configuration=true;`. MotherDuck starts without `--read-write`, and the server then needs a read scaling token.
   - Redshift sets `ACCESS_MODE=read-only`. At write (`read-write`) the server asks for confirmation of each statement that could change data.
8. The types without read say why in their `accessNote`: Redis and StarRocks servers have no read-only mode; Databend's safe mode still creates sandbox objects; libSQL's check lets `WITH … INSERT` through; the Cloudflare server runs any SQL and loads Workers, KV and R2 tools; Trino's read tool lets `EXECUTE IMMEDIATE` and `COMMENT ON` through; HANA's server refuses only INSERT, UPDATE, DELETE and TRUNCATE; Teradata's read-only label is a hint. At write, StarRocks, Databend, libSQL, Trino, HANA, DM8 and BigQuery start with their write switches on.
9. Presto and R2 SQL have no Recipe: they save at `none`, unchecked, and never launch.
10. TLS: network engines take an optional `tls` of `disable`, `require` or `verify-full`, passed as `sslmode`. With no `tls` set, Postgres, CockroachDB, PGlite, KingbaseES, Databend, Redis, ClickHouse and Trino connect without encryption, also to a host on another network. MySQL alone connects with `require` (MySQL 8's `caching_sha2_password` fails over plain TCP with dbhub), and MariaDB, SQL Server, TiDB, OceanBase, Oracle and HANA take their driver's default. Redis gets `REDIS_SSL` and `REDIS_SSL_CERT_REQS` when `tls` is `require` or `verify-full`, ClickHouse `CLICKHOUSE_SECURE` and `CLICKHOUSE_VERIFY`; only `verify-full` checks the server's certificate.
11. A server that reads its key or config from a file (Firebase's key and `.firebaserc`, the Toolbox allowlist, Snowflake's service config, Kafka's config) gets it written into the launcher's private folder for that server from env entries the launcher holds. A secret saved as a Secret reference stays one in `connection:<id>` and `mcp:<name>` through every rename, edit and restart; where a server reads its secret inside an address or a config file, the launcher fills it in at start ([mcp-servers](mcp-servers.md)). A check reads the secret behind a reference as a run does, also for one typed and not saved yet, and no store gets it.
12. StarRocks starts with `fastmcp~=2.14`, since `mcp-server-starrocks` imports a module fastmcp 3 removed.
13. A Connection may go through a Server: `server_id` names it, and `container` the database's container there, whose address is looked up at each connect. Its host and port are then the ones the Server reaches, and its MCP Server gets a Server door's address in their place. Which types can, and what is refused, is in [servers](servers.md) 29 to 32. A Connection with no host (a URL, endpoint, account or region) keeps that in its config, and `list_connections` gives it to the agent there.

### Install on demand

14. `GET /connection-types` lists every type's Server install state. The first read looks once, every package in parallel; later reads answer from memory. A package removed by hand reads `installed` until the daemon restarts.
15. Types that start the same package share one state, keyed `<runner>:<package>`: every dbhub type, BigQuery and Spanner on the Toolbox, DuckDB and MotherDuck. `connection_type.install` fires for each type on the package.
16. `POST /connection-types/:id/install` answers 202 with `installing` at once. An npm package installs into the console's own package folder, which the check and every run start it from. A uv package is fetched into uv's cache by `uvx --from <package> python -c pass`, with a 10 minute limit. A second install of a package while one runs joins it.
17. While it installs, each printed line goes out on `connection_type.install`, the last 8 kept. It ends `installed`, or `failed` with the reason and those lines; a failed one installs again when asked.
18. A missing runner fails the install with what to install: `npm is not installed: brew install node` or `uv is not installed: brew install uv`.
19. `@confluentinc/mcp-confluent` needs its native dependency's install script, so the npm install writes a `package.json` whose `allowScripts` names `@confluentinc/kafka-javascript`.
20. A server package also installs on its first start. Install is for seeing a failure early and never gates a save.

### Connection URLs

21. `importConnectionUrl` in the catalog reads a pasted URL with the entry whose schemes include its scheme, filling config and, where the URL carries one, the secret. A missing port takes the engine's usual one. A MongoDB URL is kept whole as the secret, with its path as the database. `sqlite:`, `duckdb:` and `md:` URLs without `//` are read too. `sslmode` in a SQL database's URL fills `tls`; `rediss:`, and `secure=true` in a ClickHouse URL, set it to `verify-full`. A scheme no entry reads gives `No Connection type reads <scheme>:// yet.`; text that is not a URL gives an example of one.
22. No route or tool calls `importConnectionUrl`. The agent's instructions list every scheme the catalog reads, and the agent works out the fields itself.

### Setup tools for Connections

23. The operator's chat in any Session gets the Setup tools: a run with no `onFinish`, purpose Chat, not read-only and no PR action (`isOperatorChat`). Jobs (Verification, Fix), PR Session Rounds and Reply in thread do not. Claude, Codex and Cursor runs get the same instructions (`setupInstructions`), written for the daemon's OS.
24. Each Setup tool runs at once in every Access mode with no Approval (`agent-runs.md` 22 says which ones ask in plan mode), and writes an Action Log row before it runs. The row holds no secret: a save logs `save_connection <name> <type> <host:port/db>`.
25. `save_connection` with `check` on, the default, runs one real read with the settings and stores them only when it reads ok: the secret in the Keychain under `connection:<id>`, the rest in `state.db`, and the MCP Server registered at its Access Level. A failed check stores nothing and returns the check with `Nothing was stored.` With `check: false` it stores at once. A type with no server stores unchecked.
26. A save of a database that is a Connection already changes that Connection and adds none. The same database is the same type and the same place: every one of `host`, `port`, `http_port`, `database`, `db_index`, `path`, `url`, `database_url`, `database_id`, `project_id`, `account_id`, `account`, `instance`, `cluster`, `catalog`, `bucket`, `endpoint` and `bootstrap_servers` equal. The Server and container must be equal too, and with a container the type alone decides the rest. At least one key other than port, database and index must be given, so a MongoDB Connection, whose host is in its secret, never matches. The existing Connection keeps its name, takes the new config, and changes Access Level and secret only when given; the answer names it in `updated`. A failed check keeps its old settings.
27. Otherwise a save under a name another Connection has is refused with 409 `duplicate`, saying it is a Connection to another database. A name an MCP Server already uses is refused with 409 too. Names are letters, digits, dot, dash and underscore. A new name or a rename has no two underscores in a row, which is what parts a server from its tool in a tool's name.
28. `update_connection` names a Connection and changes any of its name (`rename`), config fields (merged into the stored ones), Access Level and secret; the stored secret stays when no new one is given. With `check` on, a new config or secret is tested first against the merged settings, and a failed test keeps the old ones. A rename or an Access Level change alone stores at once.
29. `delete_connection` removes the MCP Server and its env vars from every account, then the Keychain item and the row, and `connection.removed` goes out. It answers once that is done. When an account cannot remove the server it answers why and the Connection stays, without the env vars its server needs; a second delete finishes it. An edit still waiting registers nothing for a deleted Connection. A wrong name answers 404 with the names there are.
30. `check_connection` starts a saved Connection's server afresh, checks it and records it as any check does: the row's status, detail, latency and time, and `connection.checked`.
31. `list_connections` returns each Connection's name, type, Access Level, non-secret config, Server and container, status, status detail and last check time, never the stored secret field.
32. `test_connection` starts the server with the given settings at read and runs the check read. It stores nothing. It, `save_connection` and `update_connection` take `server` (a Server's name) and `container`.
33. A Connection saved or changed during a run reaches the Session's next message, not the current one.

### The agent saves without asking

34. The agent is told to save a database as soon as it has one, without asking: one the operator gives (URL, credentials, a file) and one it finds itself (`find_local_databases`, a `.env` or `docker-compose.yml`, another app's saved connections). It works out the type, fields and a name, and calls `save_connection` with `check` on.
35. It is told to pass `access` only when the operator names an Access Level, to call `list_connections` first, and to pick a Connection to change or delete by the name, host or database the operator gave, asking only when two match.
36. It asks only for what it cannot work out. A missing password goes through `request_secret`, which shows a Masked field; it never asks for a secret in the chat. A secret it reads from a file, page or Keychain item comes back as a Secret placeholder, which works only in the Session it came from.
37. Databases it found are saved one at a time; then it says what it saved and which failed their check and why. MCP Servers it finds in other apps' settings are listed and added only when the operator picks them.
38. The instructions name the places database apps keep saved connections on the daemon's OS (TablePro, DBeaver, DataGrip, pgAdmin, Compass, `~/.pgpass` and the like), and how the OS password store asks before `read_keychain_secret` answers.

### Reach

39. Every run reaches every Connection whose Access Level is not none: a chat, a Verification, a Fix, a PR Session Round, on every agent. A Connection with Access Level none is not registered and is left out of every run. A run that opens a pull request starts no MCP Server at all.
40. A Session has no Connection scope. A create or PATCH that sends `connection_ids` is refused with `validation_failed`. A Connection has no Environment or PROD label; an `env` sent with a create or PATCH is dropped.
41. A change to a Connection's Access Level applies from the next run.
42. A chat in a `repo` or `anonymous` Session is told every Connection it reaches with its Access Level (`orders (read-only)`, `cache (read-write)`), to only read unless the operator asks for a change, each Firebase Connection's Realtime Database address or that none is set, to hand rows back as `ops-result` and `ops-compare` blocks, and that it may save fetched data in the output folder. The note asks the agent to end with one line counting the rows and the Connections that answered, then one sentence on what differs or that nothing was shared.

### Queries in a Session

43. In a Claude Code or Codex run, an Action Log row holds each call to a Connection's MCP tool and the Connection's id. Claude Code's row is written before the call runs, Codex's as the call opens. A Cursor run writes no row for these calls.
44. The call shows as a `step` part naming the Connection and its level: `mongo-orders (read-only): find`, `(read-write)` at write.
45. A Connection whose server is down or needs a login when the run starts gets a step `<name> (read-only): is down, skipped` or `needs a login, skipped`, and the run goes on. The part rides the streamed message only.
46. A Connection at read either has no write tool to call, where its server loads only read tools (item 7), or its server or database refuses the write. When the refusal comes back as a failed call, its Action Log row reads failed. A write at write runs as any MCP tool call does; the console asks nothing.

### A failing Connection

47. When a call to a Connection's MCP tool fails in a Claude Code or Codex run, the console checks that Connection again, one recheck at a time per Connection.
48. A Session whose messages called a Connection that now reads `fail` or `auth` shows a notice above the composer: `<name>: <reason>. Ask the agent to fix it, or tell it what changed.` It goes once the Connection checks ok. Nothing blocks the next message.
49. A check of a Connection whose required secret is gone from the Keychain reads `auth` without starting the server: the saved password or key is missing, edit it and enter it again.
50. A registration Claude Code refuses shows on the Connection as `fail`, `not added to Claude Code: <reason>`.
51. A check starts the server through the same launcher a run uses and keeps it up for the next check of that Connection for 5 minutes; an edit or delete stops it. A check gives up after 30 seconds. When the server exits at start, the reason is the last error line it printed. Scheduled checks and their history are in [diagnostics and health](diagnostics-and-health.md); a Desktop alert about a Connection opens Sessions.

### Found databases

52. `find_local_databases` scans each time it is called and returns the Found databases that are not ignored. `GET /machine/local-databases` scans on its first call and then answers from memory with the ignored ones marked; `POST /machine/local-databases/scan` scans again. One scan runs at a time and a second waits for it.
53. Docker: `docker ps` gives each running container's name, image and published TCP ports. A container whose image matches a type's `local.image` and publishes one of its usual container ports is found at `localhost:<host port>`, named after the container. The runtime comes from `docker context show`, with `desktop-linux` read as `docker-desktop`.
54. Installed: listeners on a loopback or any address (`lsof` on macOS; `ss` or `lsof` on Linux; `Get-NetTCPConnection` on Windows) on a type's usual port whose program matches `local.program` are found, named `<type>-<port>`. A listener of Docker, OrbStack, Colima, Lima or vpnkit is skipped. A listener with no program name, such as another user's socket on Linux, matches by port alone.
55. The types with local signs are those in the catalog with a `local` entry: Postgres, MongoDB, Redis, ClickHouse, Kafka, MySQL, MariaDB, SQL Server, CockroachDB, TiDB, OceanBase, StarRocks, PGlite, Databend, InfluxDB, libSQL, DynamoDB Local, Trino, Presto, Oracle, SAP HANA, DM8 and KingbaseES.
56. A found database is left out when a Connection on `localhost`, `127.0.0.1`, `::1` or `0.0.0.0` already uses its port, by host and port, by its URL or endpoint, or by its bootstrap servers. A Connection through a Server does not count: its address is the Server's. Its key is `<source>:<type>:<port>:<container or program>`.
57. The scan reads no database, no database file, no login and no Keychain item. A command that is missing, stopped or slower than its limit (8 seconds; 5 for the Linux and Windows listener reads) ends its part quietly.
58. `POST /machine/local-databases/ignore` with `{ key }` hides one, and `DELETE /machine/local-databases/ignore/:key` shows it again. The keys live in the `local_databases_ignored` setting and survive a restart. No screen ignores one.

## Settled

- **No Connections page**: the agent saves, edits and deletes Connections in a Session, and a Server's Databases tab saves the ones on that Server; the REST routes stay for tests, fixtures and the health counts.
- **Save without asking**: a database that passes its check is saved; a question per database would always be answered yes.
- **Check before save**: on by default for a save and for a config or secret edit, and a failed check changes nothing.
- **Same database in the daemon**: `save_connection` matches by type and place, so a missed `list_connections` cannot add a duplicate.
- **Default `none` without read-only**: a database the agent found on its own is never writable unless the operator chose that.
- **Read only where the server enforces it**: `read` means the server refuses writes at launch, by its own mode, the database's read-only mode, loading only read tools, or a statement check. A prompt rule does not count.
- **Access Level is the only limit**: no Environment, PROD label or per-Session scope ([ADR 0002](../adr/0002-console-pushes-and-opens-pull-requests.md)).
- **Install state by package, in memory**: types on one package share it; npm and uv print no reliable progress, so the progress is the last lines.
- **Recipes in the backend**: they build command lines with daemon paths and parse keys with Node APIs; the browser needs only the catalog.

## Not required

- Uninstalling a server package from the console.
- Client certificates, Oracle wallets and SIDs, SQL Server instance names and Entra sign-in, Snowflake key pairs, Teradata LDAP, MySQL over a socket: each type takes only the fields in its entry.
- Finding a database on a port other than its usual one, a SQLite or DuckDB file, or one inside a VM the Docker CLI does not show.
- Ignoring a Found database on a screen.
- Keeping the "is down, skipped" step in the finished transcript, which is the agent's own.

## Safety

The operator's chat in any Session but a PR Session, a Repo Session's included, can add, edit and delete Connections, raise one to read and write, and save a database it found in a file or on the machine, all at once with no Approval and in every Access mode. A run steered by text it read in that Session could do so too. Jobs, PR Session Rounds and Reply in thread, which read log lines and pull request text, do not get the Setup tools. Every run reaches every Connection with access, production databases included, and can write where the Access Level allows ([ADR 0002](../adr/0002-console-pushes-and-opens-pull-requests.md), [ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md)).

The agent sets up a database with Secret placeholders, which the daemon swaps back only inside a call it runs. When a check's error repeats a whole secret of 6 characters or more that the Session holds, as typed or URL-encoded, the agent's answer has the placeholder in its place. The daemon holds them until the Session is deleted or the daemon restarts. A saved Connection's secret that this Session never held shows as it is. A Connection's secret lives in the Keychain under `connection:<id>` and its launch env under `mcp:<name>`; no API answer returns either ([ADR 0004](../adr/0004-secrets-in-keychain.md)). The status detail a page shows is the server's own words, a secret in them included. Redshift and DynamoDB store no secret and sign in with the operator's AWS profile; BigQuery and Spanner without a key use Application Default Credentials.

An install runs the catalog entry's fixed package with `npm` or `uvx` as the operator; no request text reaches the command. The database scan runs the operator's own `docker` and listener commands and writes nothing but the ignore list.

## Database

`connections` in `backend/src/db/schema.ts`: `name` (unique; also the MCP Server's name), `type` (a catalog id), `access` (`none`, `read`, `write`), `config` (JSON of the non-secret fields), `server_id` and `container` (null for one this machine reaches by itself), and the last check's `status`, `status_detail`, `latency_ms`, `last_checked_at`. No secret and no environment column. `action_log.connection_id` points at the Connection a query went to. The setting `local_databases_ignored` holds the ignored Found database keys.

## API

```
GET    /connections                      { data: Connection[], meta: { next_cursor: null } }
POST   /connections                      { name, type, access?, config, secret?, server_id?, container? } -> 201 { data: Connection }
POST   /connections/tests                { type, config, secret?, server_id?, container? } -> 200 { data: { status, latency_ms, detail } }
PATCH  /connections/:id                  { name?, access?, config?, secret?, server_id?, container?, check? } -> { data: Connection }
DELETE /connections/:id                  204
POST   /connections/:id/checks           200 { data: { status, status_detail, latency_ms, last_checked_at } }
GET    /connection-types                 { data: ConnectionTypeState[] }
POST   /connection-types/:id/install     202 { data: ConnectionTypeState }
GET    /machine/local-databases          { data: FoundDatabase[], meta: { scanned_at } }
POST   /machine/local-databases/scan     200, same shape
POST   /machine/local-databases/ignore   { key } -> 204
DELETE /machine/local-databases/ignore/:key  204
```

`Connection` carries `secret_stored` and never a secret. `ConnectionTypeState` is `{ id, server: { runner, package } | null, install, detail, output }` with `install` one of `installed`, `missing`, `installing`, `failed`, `none`. `FoundDatabase` is in `shared/src/local-databases.ts`.

`POST` and `PATCH /connections` store at once with no check, register the server in the background and then check it. A `PATCH` with `check: true` runs one read first when it changes the config, secret or Server, and stores nothing when that fails. A null config field is forgotten. `POST /connections/:id/checks` starts the server afresh, so it connects again. A create or edit answers before Claude Code registers the server. `DELETE` answers after every account has removed it.

Errors: 400 `validation_failed` (config, missing required secret, wrong key, Access Level the type refuses, type with no server to install); 404 `not_found` (no such Connection or type); 409 `duplicate` (name taken by a Connection or an MCP Server); 502 `upstream_failed` (a delete whose server an account could not remove, or a `PATCH` whose check failed).

WebSocket, server to client: `connection.checked` `{ target, id, status, detail, latency_ms }` after every check, a failed registration included; `connection.removed` `{ id }`; `connection_type.install` `ConnectionTypeState` on each installer line and at the end.

Setup tools (the console's `ops-console` MCP server) for Connections: `test_connection`, `save_connection`, `update_connection`, `delete_connection`, `check_connection`, `list_connections`, `find_local_databases`, `request_secret`. Inputs are in `backend/src/agent/setup-tools.ts`. The rest of the Setup tools are in [mcp-servers](mcp-servers.md) and [connectors](connectors.md).

## UI

- **Session**: the failing Connection notice (48) above the composer; the Masked field when the agent asks for a secret.
- **Composer**: no Connections menu or chips. `#` opens the pull request menu ([composer and conversation](composer-and-conversation.md)), and a typed `#name` stays plain text.
- **Session panel**: lists no Connections.
- **Integrations, On this machine**: when Docker is running and holds Found databases not ignored, a line gives the count and says to ask the agent in any Session to set them up. It lists none.
- **`/connections`**: redirects to `/sessions`.
- **Desktop alert** about a Connection: opens Sessions.

## Tests

- `backend/test/connection-catalog.test.ts`: 1 to 13, 21, and install 14 to 17.
- `backend/test/connections.test.ts`: 3 to 5, 11's Secret reference, 25's storage, 27, 29, 40's `env`, 49 to 50, a `PATCH` with `check`.
- `backend/test/servers-over-ssh.test.ts`: 13, a database through a real `sshd`.
- `backend/test/connection-tester.test.ts`: 51, a check starting the installed npm package or one `npx` fetches.
- `backend/test/setup-tools.test.ts`: 23 to 38, 47.
- `backend/test/session-connections.test.ts`: 39 to 46.
- `backend/test/local-databases.test.ts`: 52 to 58.
- `frontend/e2e/session-connections.spec.ts`: no composer icon or panel list; 48.
- `frontend/e2e/session-connection-mentions.spec.ts`: `#` and a typed `#name`.
- `frontend/e2e/secret-request.spec.ts`: the Masked field.

## Rejected

- **A Connections page with a type picker and a form**: the operator does not want to keep Connections by hand.
- **List what was found and ask which to save**: the check already stops a database that does not answer.
- **A Connection scope per Session, or an Environment label**: the operator wants every saved credential in every Session; a label that drives nothing reads as a rule.
- **Default `write` where a type has no read-only server**: a found database would be writable with no one choosing that.
- **An Approval before a save, edit or delete**: runs are never blocked on the console's account ([ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md)).
- **Install before save**: a package installs on first start anyway.
- **dbhub for StarRocks or Databend**: StarRocks has no read-only transaction for dbhub to open, and dbhub has no Databend connector.
- **dbhub over Redshift's Postgres port**: it needs a stored password; the AWS server uses the profile and enforces read-only itself.
- **Toolbox `--prebuilt snowflake`**: its source never reads as read-only and runs any SQL.
- **`trino-mcp` for Presto**: Presto refuses the Trino headers it sends.
- **`mcp-turso-cloud`, `kingbase-mcp-server`, `oceanbase-mcp`, PyPI Oracle servers, `@zz1996/dbhub-dameng`**: prefix checks only, always-loaded write tools, or no read-only transaction.
- **`awslabs.aws-api-mcp-server` for DynamoDB**: deprecated, and it reaches every AWS service.
