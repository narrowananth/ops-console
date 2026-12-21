# Cloud warehouse databases

**Status:** shipped
**Design:** none in `design/`. The engines appear on the New Connection picker from
[connection-type-catalog](connection-type-catalog.md), which follows TablePro's picker.

## Problem

The operator's TablePro list holds warehouses and hosted engines the console cannot reach: BigQuery, Snowflake, Spanner,
Cloudflare D1 and R2 SQL, libSQL and Turso, DuckDB and MotherDuck, Presto, Trino and InfluxDB. Kafka saved with no
server, so its Connection read as failing, and DynamoDB had no type at all. t3code has no database feature, so the
target is that list, with each engine's Access Levels set by what its MCP Server enforces.

## Behavior

### The engines

1. The catalog has these Connection types, each on a server published on npm or PyPI today:

   | Type | Category | Server | Access Levels |
   | ---- | -------- | ------ | ------------- |
   | BigQuery | Analytics | `@toolbox-sdk/server` (`--prebuilt bigquery`) | none, read, write |
   | Spanner | Cloud | `@toolbox-sdk/server` (`--prebuilt spanner` or `spanner-postgres`) | none, read, write |
   | Snowflake | Analytics | `snowflake-labs-mcp` | none, read, write |
   | DuckDB | Files | `mcp-server-motherduck` | none, read, write |
   | MotherDuck | Cloud | `mcp-server-motherduck` | none, read, write |
   | InfluxDB 3 | Analytics | `@influxdata/influxdb3-mcp-server` | none, read, write |
   | DynamoDB | Key-Value and Document | `aws-dynamodb-mcp-server` | none, read, write |
   | Kafka | Other | `@confluentinc/mcp-confluent` | none, read, write |
   | Turso | Cloud | `@database-mcp/libsql` | none, write |
   | libSQL (sqld) | Relational | `@database-mcp/libsql` | none, write |
   | Cloudflare D1 | Cloud | `@cloudflare/mcp-server-cloudflare` | none, write |
   | Trino | Analytics | `trino-mcp` | none, write |
   | Presto | Analytics | none | none |
   | Cloudflare R2 SQL | Analytics | none | none |

2. Fields and secrets:
   - BigQuery: project id and an optional location. Spanner: project id, instance, database and an optional dialect
     (`googlesql` or `postgresql`). Both take an optional service-account key as JSON or base64; without one the server
     signs in with Application Default Credentials. A secret that is not a key is refused.
   - Snowflake: account, user, and an optional warehouse and role; the secret is a password or a programmatic access
     token. The server has no default database, so the agent names `database.schema.table` or runs `USE`.
   - DuckDB: the file's absolute path (or one from `~/`), no secret. MotherDuck: the database name and a token.
   - InfluxDB 3: the URL and an optional product (`core`, `enterprise` or `cloud-serverless`, core by default); the
     secret is the token.
   - DynamoDB: region, an optional AWS profile and an optional endpoint for DynamoDB Local; no secret.
   - Kafka: bootstrap servers, SASL mechanism, an optional SASL user (or API key), schema registry URL and Kafbat URL;
     the secret is the SASL password or API secret. Kafka Connections saved before this keep their config.
   - Turso: a `libsql://` URL and an auth token. libSQL: an `http(s)://` URL and an optional auth token.
   - D1: account id and an optional database id; the secret is an API token. R2 SQL: account id and bucket.
   - Trino and Presto: host, port, user, optional catalog and schema, and TLS; the password is optional.

### Read-only

3. BigQuery at read starts with `BIGQUERY_WRITE_MODE=blocked`, so `execute_sql` dry-runs each statement and refuses any
   whose type is not SELECT. An allowlist file loads the SQL tool, the dataset and table listings and the catalog search
   only; the analytics tools, which build temporary models, are left out. Write starts with `allowed` and every tool.
4. Spanner at read loads `execute_sql_readonly`, `list_tables` and (GoogleSQL only) `list_graphs` through the allowlist.
   Each runs in a single-use read-only transaction, in which Spanner refuses DML; `execute_sql` does not exist.
5. Snowflake at read starts with a service config that turns the object tools off and lets only Select, Describe, Show
   and Use statements through, with Unknown refused; the server types each statement with sqlglot and runs one per
   call. Write turns the object tools on and allows every statement.
6. DuckDB at read opens the file read-only and runs `SET enable_external_access=false; SET lock_configuration=true;` on
   every connection. Without it a read query can `ATTACH` another file read-write, `COPY ... TO` a file, or detach the
   file and attach it again read-write; with it those fail and the setting cannot be changed back. Write starts with
   `--read-write`, which holds the file.
7. MotherDuck at read starts without `--read-write`; the server then refuses to start unless the token is a read scaling
   token, which MotherDuck serves from read-only replicas.
8. InfluxDB 3 at read starts with the `readonly` tool profile: only the query, list, describe and health tools load,
   and a query must be one SELECT, SHOW, EXPLAIN or WITH. Write starts with `readwrite`, which adds line protocol
   writes. The launch sets every variable the server reads, so a `.env` in its working folder cannot change the profile.
9. DynamoDB at read loads the `readonly` tool group (list, describe, get, query, scan, batch get). Write adds
   `readwrite` and `admin`: put, update, delete, batch write and table changes. It signs in through the profile or the
   default chain: given explicit keys the server drops the session token.
10. Kafka at read starts with a config whose connection is `read_only`, which drops every tool not marked read-only:
    no topic create or delete, no produce, no config or schema change. Reading messages uses a new consumer group each
    time and commits no offsets. A SASL user and secret sign in with SASL over TLS, PLAIN unless the Connection names
    another mechanism.
11. Turso, libSQL, D1 and Trino allow `none` and `write` only, each with its reason:
    - `@database-mcp/libsql` refuses a plain INSERT at read but lets `WITH x AS (SELECT 1) INSERT ...` through, and
      sqld runs it.
    - `@cloudflare/mcp-server-cloudflare` has no read-only mode: `d1_query` runs any SQL, and the server also loads
      tools that change Workers, KV and R2.
    - `trino-mcp`'s read tool refuses INSERT but lets `EXECUTE IMMEDIATE 'INSERT ...'` and `COMMENT ON` through, and
      Trino runs both. At write the server starts with `ALLOW_WRITE_QUERIES=true`.
12. Presto and R2 SQL save with Access Level none only. No published MCP Server speaks Presto: `trino-mcp` sends
    Trino's headers, which Presto answers with "User must be set". No published MCP Server runs R2 SQL queries.

### Checks

13. The check reads `select 1` through `execute_sql` on BigQuery, through `execute_sql_readonly` on Spanner, through
    `run_snowflake_query` on Snowflake and through `execute_query` on DuckDB and MotherDuck; `SELECT 1` through
    `execute_sql` on Turso and libSQL; `health_check` on InfluxDB, `list_tables` on DynamoDB, `list-topics` on Kafka,
    `d1_list_databases` on D1 and `list_catalogs` on Trino. Presto and R2 SQL save unchecked.

### Install on demand

14. `@confluentinc/mcp-confluent` needs `@confluentinc/kafka-javascript`'s native binding, built by its install script.
    npm 11 runs a dependency's install script only when the project's `allowScripts` names it, so the console's install
    writes a `package.json` that names that one package before it runs npm. Other packages install as before.
15. BigQuery and Spanner share the Toolbox package's install state, and DuckDB and MotherDuck share
    `mcp-server-motherduck`'s, as dbhub's engines share theirs.

### Import from URL

16. These URLs fill the form: `bigquery://project/dataset?location=`, `spanner://projects/p/instances/i/databases/d`
    and `spanner+spanner:///...`, `snowflake://user:pw@account/db/schema?warehouse=&role=`, `duckdb:///path` and
    `duckdb:~/path`, `md:db?motherduck_token=` and `motherduck:db`, `influxdb://host:8181`, `influxdbs://` (https),
    `libsql://db-org.turso.io?authToken=` (Turso), `trino://user@host:8080/catalog/schema`, `presto://...`, and
    `kafka://user:pw@broker:9092`, whose user fills the SASL user.

### Finding local databases

17. `find_local_databases` finds InfluxDB 3 (`influxdb` images, `influxdb3`, 8181), libSQL (`libsql` or `sqld` images,
    `sqld`, 8080), DynamoDB Local (`dynamodb-local` images, 8000), Trino (`trino` images, `trino-server`, 8080) and
    Presto (`presto` images, `presto-server`, 8080). A found database that a Connection already reaches by its URL
    (InfluxDB, libSQL, DynamoDB's endpoint) is left out, as one reached by host and port is. The cloud engines and DuckDB
    files have no local signs.

### Connections page

18. The Connections page shows a Connection's URL, endpoint, account or region where it has no host.
19. Brand marks come from Simple Icons for BigQuery, Spanner, Snowflake, DuckDB, InfluxDB, Turso, Trino and Presto; D1
    and R2 SQL take Cloudflare's, DynamoDB AWS's, libSQL Turso's.

## Settled

- **Google's MCP Toolbox for BigQuery and Spanner**: its `--allowlist-file` loads only the listed tools from a prebuilt
  set, and both sources have their own read-only mode. The allowlist is written to the server's private folder.
- **snowflake-labs-mcp, not the Toolbox, for Snowflake**: the Toolbox's Snowflake source reports itself never read-only
  and runs any SQL; snowflake-labs-mcp types each statement and checks it against the config.
- **DuckDB's lock at read**: `mcp-server-motherduck`'s read-only file still let a query write through ATTACH and COPY;
  the init SQL closes that, and the setting is locked.
- **MotherDuck without the lock**: the read scaling token is what keeps MotherDuck's databases read-only. Whether the
  lock breaks a MotherDuck connection was not tested, so it is not added there.
- **aws-dynamodb-mcp-server for DynamoDB**: `awslabs.dynamodb-mcp-server` now has data-modelling tools only, and
  `awslabs.aws-api-mcp-server` is deprecated and reaches every AWS service.
- **mcp-confluent with `read_only` for Kafka**: Confluent's own server, with a per-connection switch that drops the
  write tools.
- **@database-mcp/libsql for Turso and sqld**: one server takes a Turso URL or a sqld one. It is write only because its
  read check lets `WITH ... INSERT` through; `mcp-turso-cloud` always loads database create and delete tools and reaches
  only `*.turso.io`.
- **Turso and libSQL as two types**: TablePro lists both; one is hosted with a required token, the other self-hosted
  with an optional one and local signs.
- **Kafka's SASL user as an optional field**: older Kafka Connections have none, so their config still parses.
- **Checked live**: Spanner (emulator: DML refused, `execute_sql` absent), Kafka (`apache/kafka`: create and produce
  absent at read), DynamoDB (DynamoDB Local: put and delete absent at read), DuckDB (ATTACH, COPY TO and INSTALL refused
  with the lock), Trino (`EXECUTE IMMEDIATE` and `COMMENT ON` ran through the read tool), Presto ("User must be set") and
  sqld (`WITH ... INSERT` ran at read).

## Not required

- **BigQuery's refusal seen running**: the BigQuery emulator reports every statement as SELECT in its dry run, so a
  CREATE TABLE ran there under `blocked`. Real BigQuery reports the statement type; the refusal rests on the Toolbox's
  `bigqueryexecutesql.go`, which refuses any type but SELECT.
- **Snowflake, MotherDuck, InfluxDB, Turso and D1 against a live service**: they need accounts; the launches are
  covered by tests.
- **InfluxDB Cloud Dedicated and Clustered**: their tools need a management token and cluster ids the form does not
  take.
- **Snowflake key-pair and SSO sign-in**: password or programmatic access token only.
- **Spanner and BigQuery service-account impersonation**: a key or Application Default Credentials.
- **Kafka over SASL without TLS**: `mcp-confluent` sets SASL over TLS when it has a key; plain SASL needs a properties
  file the form does not write.

## Safety

The agent reaches fourteen more kinds of database at the Access Level the operator sets. Read is offered only where the
server refuses writes at launch: by its own read-only mode, by loading only its read tools, by a statement check, or by
more than one of these (rows 3 to 10). Turso, libSQL, D1 and Trino are read and write or nothing, and say why; Presto
and R2 SQL are saved for later and never launched. Secrets go to the Keychain and reach the server as env vars or as a
file in its private folder ([ADR 0004](../adr/0004-secrets-in-keychain.md)); DynamoDB stores no secret and signs in with
the operator's AWS profile.

## API

No new routes. `type` on the Connections routes and `id` on the connection-types routes take the new ids: `bigquery`,
`spanner`, `snowflake`, `duckdb`, `motherduck`, `influxdb`, `turso`, `libsql`, `dynamodb`, `d1`, `r2sql`, `trino`,
`presto`. Kafka's install state is its package's.

## UI

- **New Connection picker**: the new types in their Categories; Files holds DuckDB beside SQLite.
- **Connection form**: Turso, libSQL, D1 and Trino show read disabled with the reason; Presto and R2 SQL show read and
  write disabled.
- **Connections page**: the address column shows the URL, endpoint, account or region.

## Rejected

- **Toolbox `--prebuilt snowflake`**: its source is never read-only.
- **mcp-turso-cloud**: its read tool checks the prefix only, and it always loads database create and delete tools.
- **awslabs.aws-api-mcp-server with `READ_OPERATIONS_ONLY` for DynamoDB**: deprecated, and it reaches every AWS service.
- **trino-mcp for Presto**: Presto refuses the Trino headers it sends.
- **An `--allow-tools` list for Kafka**: `read_only` is the server's own switch and follows its read-only marks.

## Glossary

- **Access Level**: read can also be enforced by loading only a server's read tools.

## ADR

- None. No ADR names Connection types; [connection-type-catalog](connection-type-catalog.md) is updated in place for
  Kafka's server.

## Seams

- **Catalog and Recipes** (unit, backend): 1 to 16.
- **npm installs** (unit, fake npm): 14.
- **Connections routes and Setup tools** (backend + SQLite over HTTP): 11, 12.
- **Scan** (backend, fake host): 17.
- **Connections page and picker** (browser, routes mocked): 1, 16, 18.
