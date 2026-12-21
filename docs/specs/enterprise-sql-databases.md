# Enterprise SQL databases

**Status:** shipped
**Design:** none in `design/`. The engines appear on the New Connection picker from
[connection-type-catalog](connection-type-catalog.md), which follows TablePro's picker.

## Problem

The operator's TablePro list holds five enterprise engines the console cannot reach: Oracle, SAP HANA, Teradata,
Dameng DM8 and KingbaseES. Pasting an `oracle://` URL into Import from URL says no type reads it. t3code has no
database feature, so the target is that list, with each engine's Access Levels set by what its MCP Server enforces.

## Behavior

### The engines

1. The catalog has five more Connection types:

   | Type | Category | Server | Access Levels | Usual port |
   | ---- | -------- | ------ | ------------- | ---------- |
   | Oracle | Relational | `@bytebase/dbhub` | none, read, write | 1521 |
   | KingbaseES | Relational | `@bytebase/dbhub` (Postgres) | none, read, write | 54321 |
   | Dameng DM8 | Relational | `mcp-server-dmdb` | none, read, write | 5236 |
   | SAP HANA | Relational | `hana-mcp-server` | none, write | 443 (Cloud) |
   | Teradata | Analytics | `teradata-mcp-server` | none, write | 1025 |

2. Oracle and KingbaseES take host, port, database, user and TLS, as the SQL wire engines do; Oracle's database is the
   service name (FREEPDB1, ORCLPDB1). DM8 takes host, port, user and an optional schema. SAP HANA takes host, port,
   user, an optional schema and TLS. Teradata takes host, port, an optional database and user. Every one needs a
   password except Teradata, where it is optional.

### Read-only

3. Oracle at read starts dbhub with the read-only TOML. dbhub refuses any statement that is not SELECT, WITH or EXPLAIN
   (`READONLY_VIOLATION`), PL/SQL blocks included, and runs the rest in `SET TRANSACTION READ ONLY`, rolled back after.
   Oracle itself refuses `SELECT ... FOR UPDATE` in that transaction (ORA-01456). Its check reads `select 1 from dual`.
4. KingbaseES at read starts dbhub's Postgres connector with the same TOML: writes are refused before they run and each
   read runs in `BEGIN READ ONLY`.
5. DM8 at read starts `mcp-server-dmdb` with `DM_ALLOW_WRITE` and `DM_ALLOW_DDL` off, so its DML and DDL tools are not
   loaded. Its query tool refuses several statements, write keywords, `SELECT ... FOR UPDATE` and `SELECT ... INTO`, then
   asks the server to type the statement and runs it only when DM8 types it SELECT. Write turns both switches on.
6. SAP HANA and Teradata allow `none` and `write` only, each with its reason:
   - `hana-mcp-server` refuses only statements that start with INSERT, UPDATE, DELETE or TRUNCATE; CREATE, DROP, ALTER,
     MERGE and CALL still run. At write it starts with all three allow switches on.
   - `teradata-mcp-server`'s query tool runs any SQL; its read-only label is a hint, not a check.

### Checks

7. The check reads `select 1 from dual` on Oracle, `select 1` on KingbaseES, `dm_ping` on DM8,
   `hana_test_connection` on SAP HANA and `SELECT 1` through `base_readQuery` on Teradata.

### Import from URL

8. These URLs fill the form, a missing port taking the usual one: `oracle://user:pw@host/SERVICE`,
   `kingbase://` and `kingbasees://`, `dm://` and `dameng://` (the path is the schema), `hana://` and `saphana://` (the
   path is the schema), `teradata://` and `teradatasql://` (the path is the database).

### Finding local databases

9. `find_local_databases` finds Oracle (`oracle` images such as `gvenzl/oracle-free`, `tnslsnr`, 1521), KingbaseES
   (`kingbase` images, `kingbase`, 54321), DM8 (`dameng` or `dm8` images, `dmserver`, 5236) and SAP HANA (`hana`
   images, `hdbindexserver`, 39041, 39017 or 39015). Teradata has no public image or local server.

### Connections page

10. SAP HANA takes SAP's mark and Teradata its own from Simple Icons; Oracle, DM8 and KingbaseES have none there and
    show the MCP mark.

## Settled

- **dbhub for Oracle**: dbhub 2.3.0 still ships its Oracle connector, in thin mode, so no Instant Client is needed, with
  the keyword refusal and the read-only transaction. The Toolbox's `oracledb` source is also read-only by default but
  needs a hand-written config for write; the PyPI servers check a prefix only and have no write mode.
- **dbhub's Postgres connector for KingbaseES**: KingbaseES speaks the Postgres wire protocol, and dbhub's read-only path
  uses only standard Postgres commands. `kingbase-mcp-server` checks the leading keyword only, with no read-only
  transaction.
- **mcp-server-dmdb for DM8**: it types each statement on the server and loads write tools only when switched on, on
  DM's own pure-JavaScript driver. `@zz1996/dbhub-dameng` keeps dbhub's keyword refusal but runs with autocommit and no
  read-only transaction; PyPI's `dm-mcp` has no macOS build of its driver and checks a prefix.
- **hana-mcp-server, write only**: the one published HANA server; the others are archived or private.
- **Oracle checked live**: against `gvenzl/oracle-free`, reads ran, dbhub refused CREATE TABLE and a PL/SQL block, Oracle
  refused `SELECT ... FOR UPDATE`, and the table never appeared.

## Not required

- **KingbaseES, DM8, SAP HANA and Teradata against a live server**: the `wephoon/kingbase` image initialises its data but its server exits at start on this machine; DM8
  has no arm64 image; HANA Express is amd64 only and large; Teradata has no public image. Their launches are covered by
  tests.
- **Oracle wallets and SIDs**: the DSN takes a service name and TLS mode only.
- **Teradata LDAP or browser sign-in**: TD2 with a password only.

## Safety

The agent reaches five more kinds of database at the Access Level the operator sets. Read is offered only where the
server refuses writes before they run and, on Oracle and KingbaseES, runs reads in a read-only transaction; SAP HANA and
Teradata are read and write or nothing, and say why. Passwords go to the Keychain and reach the server as env vars or
inside the DSN ([ADR 0004](../adr/0004-secrets-in-keychain.md)).

## API

No new routes. `type` on the Connections routes and `id` on the connection-types routes take `oracle`, `kingbase`,
`dameng`, `hana` and `teradata`.

## UI

- **New Connection picker**: Oracle, SAP HANA, DM8 and KingbaseES in Relational, Teradata in Analytics.
- **Connection form**: SAP HANA and Teradata show read disabled with the reason.

## Rejected

- **Toolbox `--prebuilt oracledb`**: write would need a custom config; dbhub covers both levels.
- **`kingbase-mcp-server`**: leading-keyword check only.
- **`@zz1996/dbhub-dameng`**: no read-only transaction, and a fork by one person published days ago.
- **PyPI `oracle-mcp-server` and `mcp-oracle`**: prefix checks, no write mode.

## Glossary

- None new.

## ADR

- None.

## Seams

- **Catalog and Recipes** (unit, backend): 1 to 8.
- **Scan** (backend, fake host): 9.
- **Connections page and picker** (browser, routes mocked): 1, 8.
