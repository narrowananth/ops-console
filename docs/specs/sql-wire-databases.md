# SQL wire databases

**Status:** ready
**Design:** none in `design/`. The engines appear on the New Connection picker from
[connection-type-catalog](connection-type-catalog.md), which follows TablePro's picker.

## Problem

The operator keeps MySQL, MariaDB, SQL Server and SQLite databases beside Postgres, and some services run on engines
that speak the MySQL or Postgres wire protocol: CockroachDB, TiDB, OceanBase, StarRocks, Redshift, PGlite and Databend.
TablePro, which the operator uses beside the console, opens all of them. The console knows only Postgres of these, so
the agent cannot read the others, and pasting a `mysql://` URL into Import from URL says no type reads it.

## Behavior

### The engines

1. The catalog has eleven more Connection types, each with an MCP Server that is on npm or PyPI today:

   | Type | Category | Server | Access Levels | Usual port |
   | ---- | -------- | ------ | ------------- | ---------- |
   | MySQL | Relational | `@bytebase/dbhub` | none, read, write | 3306 |
   | MariaDB | Relational | `@bytebase/dbhub` | none, read, write | 3306 |
   | SQL Server | Relational | `@bytebase/dbhub` | none, read, write | 1433 |
   | SQLite | Files | `@bytebase/dbhub` | none, read, write | a file |
   | CockroachDB | Relational | `@bytebase/dbhub` | none, read, write | 26257 |
   | TiDB | Relational | `@bytebase/dbhub` | none, read, write | 4000 |
   | OceanBase | Relational | `@bytebase/dbhub` | none, read, write | 2881 |
   | PGlite | Relational | `@bytebase/dbhub` | none, read, write | 5432 |
   | StarRocks | Analytics | `mcp-server-starrocks` | none, write | 9030 |
   | Redshift | Analytics | `awslabs.redshift-mcp-server` | none, read, write | AWS |
   | Databend | Analytics | `mcp-databend` | none, write | 8000 |

2. A network engine's fields are host, port, database, user and an optional TLS mode (`disable`, `require` or
   `verify-full`); its secret is the password, optional except on SQL Server. StarRocks has no TLS field, and its
   database is optional. SQLite's one field is the file's absolute path (or one from `~/`) and it takes no secret.
   Redshift's fields are region, cluster or workgroup, database and an optional AWS profile, and it takes no secret.
3. With no TLS set, MySQL connects with `require`: MySQL 8's usual sign-in (`caching_sha2_password`) fails over plain
   TCP without the server's key, which dbhub does not fetch. Postgres-wire engines (CockroachDB, PGlite) connect with
   `disable`, as Postgres does. The others take their driver's default.

### Read-only

4. At Access Level read, a dbhub engine starts with the read-only TOML that Postgres already uses. dbhub then refuses any
   statement that is not a read (`READONLY_VIOLATION`) and runs the rest in the database's own read-only mode:
   `BEGIN READ ONLY` on CockroachDB and PGlite, a read-only session transaction on MySQL, MariaDB and OceanBase, a file
   opened read-only with `PRAGMA query_only` on SQLite, and a transaction that is always rolled back on SQL Server and
   TiDB. TiDB commits DDL at once, so the refusal is what keeps DDL out there; the agent is told so.
5. Redshift at read starts with `ACCESS_MODE=read-only`, the server's default: it screens each statement and runs it in
   `BEGIN READ ONLY` followed by `ROLLBACK`. At write it starts with `read-write`, and the server asks the operator to
   confirm each statement that could change data (MCP elicitation) before it runs.
6. StarRocks and Databend allow `none` and `write` only. A save or edit at `read` is refused with the type's reason:
   `mcp-server-starrocks` has no read-only mode and StarRocks has no read-only transaction to fall back on;
   `mcp-databend`'s safe mode still lets the agent create its own sandbox tables, users and warehouses. A new one saves
   at `none` by default. At write, Databend starts with safe mode off.

### Checks

7. The Connection check reads `select 1` through `execute_sql` on dbhub engines, `select 1` through `read_query` on
   StarRocks, `show_databases` on Databend and `list_clusters` on Redshift. A Redshift Connection without AWS
   credentials fails its check with the server's reason, such as the profile not being found.

### Import from URL

8. These URLs fill the form, a missing port taking the engine's usual one and `sslmode` filling TLS: `mysql://`,
   `mariadb://`, `sqlserver://` and `mssql://`, `cockroachdb://` and `cockroach://`, `tidb://`, `oceanbase://`,
   `starrocks://`, `pglite://`, `databend://`. A MySQL URL with no path leaves the database blank. `sqlite:`,
   `sqlite://` and `sqlite3://` URLs give the file path, decoded, from `/`, `~/` or a Windows drive.
9. A `redshift://` URL with a cluster's or workgroup's endpoint gives its region, its identifier (the host's first
   label) and the database, `dev` when the URL has none. A `postgresql://` URL still imports as Postgres, whichever
   engine it reaches.

### Finding local databases

10. `find_local_databases` finds MySQL (`mysql` or `percona` images, `mysqld`), MariaDB (`mariadb`, `mariadbd`), SQL
    Server (`mssql`, `sql-server` or `azure-sql-edge` images, `sqlservr`), CockroachDB (`cockroach`), TiDB (`tidb` or
    `pingcap`, `tidb-server`), OceanBase (`oceanbase`, `observer`), StarRocks (`starrocks`, a `java` process on 9030),
    Databend (`databend`, `databend-query`) and PGlite (a process named `pglite-server`; run through `npx` it is `node`
    and is not found), each at its usual port. SQLite and Redshift have no local signs: a file has no port, and Redshift
    runs in AWS.

### Install on demand

11. Types that start the same server package share its Server install state. Picking MySQL installs dbhub once, and
    Postgres, SQLite and the other dbhub types show the same `installing` and then `installed`; an install asked for
    another dbhub type while it runs joins it.
12. StarRocks starts with `fastmcp` held to 2.x: `mcp-server-starrocks` 0.4.0 asks for `fastmcp>=2.14` but imports a
    module fastmcp 3 removed, so it fails to start on the latest.

### What does not change

13. Postgres, MongoDB, Redis, ClickHouse, Firebase and Kafka keep their fields, command lines, env vars, checks and
    Access Levels.
14. The picker hides the secret field for a type that takes no secret (SQLite, Redshift); the Setup tools tell the agent
    `secret: none` for them.

## Settled

- **dbhub for every engine it reads**: one npm package covers MySQL, MariaDB, SQL Server, SQLite and the wire-compatible
  CockroachDB, TiDB, OceanBase and PGlite, with the read-only TOML already in the repo. dbhub finds TiDB by its version
  and switches to a rolled-back transaction, and finds MariaDB by its version for the session variable.
- **TiDB and SQL Server allow read**: dbhub refuses writes before they run and rolls back what runs; the operator's rule
  asks for an MCP Server that enforces read-only, and dbhub does. The agent note on TiDB says DDL relies on the refusal.
- **StarRocks on its own server, write only**: `mcp-server-starrocks` is the official one and has no read-only mode;
  dbhub's MySQL connector would try a read-only transaction StarRocks does not support.
- **Databend on its own server, write only**: `mcp-databend` speaks Databend's HTTP handler. Its safe mode keeps existing
  objects read-only but lets the agent create sandbox objects, warehouses among them, so it is not Access Level read.
- **Redshift through the AWS server**: `awslabs.redshift-mcp-server` uses the Redshift Data API with the operator's AWS
  profile, so no database password is stored, and it enforces read-only itself.
- **PGlite over pglite-socket**: PGlite runs inside an app; `pglite-server` from `@electric-sql/pglite-socket` serves it
  on the Postgres wire protocol, one connection at a time by default, and dbhub reads it as Postgres.
- **TLS as a field**: the catalog's "later entries add fields as their engines need them". The values follow libpq's
  `sslmode`, which dbhub reads for every scheme it opens.
- **Secret kind `none`**: SQLite and Redshift sign in without a secret; the form and the Setup tools leave it out.
- **Install state by package**: eight new types share dbhub with Postgres. Keyed by type, picking SQLite after MySQL
  would show `missing` and run npm again.
- **Icons**: MariaDB, CockroachDB, TiDB and OceanBase marks come from Simple Icons; SQL Server takes Microsoft's,
  Redshift AWS's and PGlite Postgres's. StarRocks and Databend have none there and show the MCP mark.

## Not required

- **OceanBase checked against a live server**: its image needs several gigabytes of memory. dbhub runs it through the
  MySQL connector with the session read-only transaction OceanBase's MySQL mode documents; if a server rejects that,
  reads fail at the start of the transaction and nothing runs.
- **StarRocks and Redshift checked against a live database**: the StarRocks server was started and listed its tools
  against no database; Redshift needs an AWS account. Both are covered by tests at the launch seam.
- **SSH tunnels and client certificates**: TLS is a mode only. dbhub's certificate options wait for a later entry.
- **SQL Server instance names and Entra sign-in**: the DSN has no `instanceName` or `authentication`; a named instance
  is reached by its port.
- **MySQL over a socket file**: host and port only.

## Safety

The agent reaches eleven more kinds of database, each at the Access Level the operator sets. Read is offered only where
the server refuses writes at launch (rows 4 and 5); StarRocks and Databend are read and write or nothing, and say why. A
password goes to the Keychain and reaches the server as an env var inside the DSN, as Postgres's does
([ADR 0004](../adr/0004-secrets-in-keychain.md)); Redshift stores no secret and signs in with the operator's AWS
profile. Writes to PROD stay the operator's call: the Access Level decides.

## API

No new routes. `type` on the Connections routes and `id` on the connection-types routes take the new ids: `mysql`,
`mariadb`, `sqlserver`, `sqlite`, `cockroachdb`, `tidb`, `oceanbase`, `starrocks`, `redshift`, `pglite`, `databend`.

### `GET /connection-types`

Each type's `install` is its package's state; the types on dbhub read the same.

### WebSocket `connection_type.install`

Fires once for each type that starts the package being installed.

## UI

- **New Connection picker**: seventeen types; Files holds SQLite.
- **Connection form**: a TLS field on network engines; no secret field on SQLite and Redshift; StarRocks and Databend
  show read disabled with the reason.
- **Connections page**: a SQLite Connection's address is its path, a Redshift one's its cluster.

## Rejected

- **`mcp-server-starrocks` read-only by tool choice**: its `read_query` runs any SQL it is given.
- **dbhub for StarRocks or Databend**: dbhub's MySQL connector opens a read-only transaction for each read, which
  StarRocks does not support, and dbhub has no Databend connector. Both would still be write only, on a server that
  knows less of the engine.
- **dbhub over Redshift's Postgres port**: it needs a stored database password, and dbhub's Postgres parser and session
  options target Postgres, not Redshift's dialect.
- **`oceanbase-mcp`**: it has no read-only mode, and its memory tools write.
- **TLS `require` by default everywhere**: a local CockroachDB started `--insecure` and a local PGlite have no TLS, and
  would fail.

## Glossary

- **Secret kind**: adds `none`, for a type that signs in without a secret.
- **Server install state**: types that start the same package share it.
- **Access Level**: read is offered where the server enforces read-only by refusing writes, by the database's own
  read-only mode, or both.

## ADR

- None. No ADR names Connection types; [connection-type-catalog](connection-type-catalog.md) is updated in place for
  the shared install state and the Files Category.

## Seams

- **Catalog and Recipes** (unit, backend): 1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 14.
- **Connections routes** (backend + SQLite over HTTP): 6, 13.
- **Scan** (backend, fake host): 10.
- **Connection types routes and install** (backend over HTTP, fake installer): 11.
- **Connections page and picker** (browser, routes mocked): 1, 8, 14.
