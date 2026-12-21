# Connection type catalog

**Status:** shipped
**Design:** none in `design/`. The Connections page and the New Connection picker follow TablePro's connection picker
(a category list, a search box and a grid of database types, with drivers installed on demand).
[sessions-set-up-connections](sessions-set-up-connections.md) covers the agent's side and points here for the page.

## Problem

The console knows six Connection types (postgres, mongodb, redis, clickhouse, firebase, kafka), and each one is spread
over a dozen places: a type enum, three lists of which types have a server, a read-only server or a required secret, a
config schema, a launch recipe, the agent's instructions, the local database scan, the brand icons and the labels. The
roadmap adds about fifty engines in later pull requests (MySQL, SQL Server, Snowflake, DynamoDB and the rest of
TablePro's list). Each would touch every one of those places, and missing one breaks the type in a way no test sees.

The operator also has no screen for Connections. The agent sets them up in a Session, which costs a turn for every
small change and shows no list of what is there. TablePro, which the operator uses beside the console, opens a picker
of every engine by category, installs a driver the first time it is picked, and fills the form from a pasted connection
URL.

## Behavior

### The catalog

1. Every Connection type is one entry in the Connection type catalog: its id, Category, name, one-line description,
   icon, config fields with their schema, Secret kind, the server package it launches with (or none), the Access
   Levels it allows, the URL schemes it reads, and the signs that find it on this Mac. The backend's Recipe for the
   type (its MCP Server's command line, env vars and ping read) sits beside it. Adding an engine is one catalog entry and
   one Recipe; no route, tool, page, scan or label changes.
2. The six types behave as before: the same config fields and validation, the same MCP Server command lines and env
   vars at each Access Level, the same ping reads, the same secret rules (postgres, mongodb and firebase need one), the
   same Firebase key check, the same default Access Level (read where the type has a read-only server, else none).
3. A type allows Access Level `read` only when its server enforces read-only at launch (postgres, mongodb, clickhouse,
   firebase). A type with a server but no read-only mode (redis) allows `none` and `write`. A type with no server
   (presto, r2sql) allows `none` only. A save or edit with an Access Level the type does not allow is refused with the type's
   own reason, such as "redis-mcp-server has no read-only mode".
4. The Categories are Relational, Files, Cloud, Analytics, Key-Value and Document, and Other. Postgres is Relational,
   ClickHouse Analytics, Firebase Cloud, MongoDB and Redis Key-Value and Document, Kafka Other.
   [sql-wire-databases](sql-wire-databases.md) adds the SQL engines, with SQLite in Files;
   [cloud-warehouse-databases](cloud-warehouse-databases.md) and
   [enterprise-sql-databases](enterprise-sql-databases.md) add the rest, Kafka's server among them.

### Setup tools read the catalog

5. `test_connection`, `save_connection` and `update_connection` accept any type in the catalog, and the agent's
   instructions list each type with its fields, its secret, the Access Levels it allows and any note the entry carries.
   A type with no server is saved unchecked.
6. `find_local_databases` finds every type whose entry has local signs (a container image, usual ports and a program
   name), and a Connection already on a found port hides it, as before.
7. Masking keeps any catalog type id in a `type` field.

### Install on demand

8. `GET /connection-types` lists each type with its Server install state: `installed`, `missing`, `installing` or
   `failed`, or `none` for a type with no server. The first read looks at what is installed; later reads answer from
   memory.
9. `POST /connection-types/:id/install` installs the type's server package and answers at once with `installing`. An
   npm package installs into the console's own package folder, where the Connection check and every run start it from.
   A uv package is fetched into uv's cache. A second install of the same package while one runs joins it, from this type or another that
   starts the package.
10. While it installs, `connection_type.install` events carry the state and the last lines the installer printed. It
    ends `installed`, or `failed` with the reason; a failed one can be installed again.
11. A missing `npm` or `uv` fails the install with what to install, such as "uv is not installed: brew install uv".
12. A type with no server answers the install with 400.

### Import from URL

13. A connection URL fills the form: `postgres://` and `postgresql://` give host, port, database, user and the
    password; `mongodb://` and `mongodb+srv://` keep the whole URL as the secret and the path as the database; `redis://`
    and `rediss://` give host, port, the database index and the password; `clickhouse://` gives host, HTTP port,
    database, user and password; `kafka://` gives the bootstrap servers. A missing port takes the type's usual one.
14. A scheme no catalog entry reads, such as `oracle://`, says so and fills nothing. Text that is not a URL says that.

### The Connections page

15. The sidebar's Set up group has Connections. `/connections` lists every Connection with its icon, name, type,
    address, Access Level and status, failing ones with the reason, and offers Check, Edit and Delete for each.
16. New Connection opens the picker: a Category list with counts (All first), a search over name, description and
    Category, and a grid of the types with each one's install state. An Import from URL field sits above the grid.
17. Picking a type with a missing server starts its install, and the form shows the progress lines. Test and Save wait
    for it. A failed install shows the reason and Install again.
18. The form shows the type's fields, its secret field, and the Access Levels it allows; a level it does not allow is
    disabled with the reason. Test runs one read and saves nothing; Save creates the Connection, as the REST routes do.
19. The list follows `connection.checked` and `connection.removed`, so a Connection the agent saves, edits or deletes in
    a Session shows here without a reload.
20. With no Connections the page says so and offers New Connection, and that the agent in any Session can set them up.

## Settled

- **One entry, one Recipe**: the shared catalog holds what the browser and the daemon both need; the Recipe, which
  builds command lines with daemon paths, stays in the backend, typed so a catalog id without a Recipe does not compile.
- **Type ids are catalog ids**: the `ConnectionType` enum goes; the type is the union of the catalog's ids, and zod
  validates against the same list. Stored rows keep their ids, so no migration.
- **Access Levels in the entry**: each entry lists the Access Levels it allows; `read` only where its server enforces
  read-only at launch, and `access_note` says why a level is missing.
- **Install state in memory**: the daemon looks once and keeps the state; an install updates it. A package removed by
  hand reads `installed` until the next start.
- **No progress percentage**: npm and uv print no reliable progress, so the progress is the installer's last lines and
  the elapsed time.
- **One install per package at a time**: a second request, for the same type or another that starts the same package,
  joins the running one, and every type on the package shows its state.
- **The page and the agent both manage Connections**: the Setup tools stay in every Session but a PR Session.

## Not required

- **Uninstalling a server package** from the console: `npm` and `uv` caches are cleared by hand.
- **Found databases on the page**: the agent still finds them with `find_local_databases`.
- **SSH tunnels, SSL options and other connection settings** beyond today's fields: later entries add fields as their
  engines need them.
- **A UI screenshot in this pull request's evidence**: the Vite UI is fixed to port 4555, which another session uses.

## Safety

No change to what the agent may do. The page's Save, Edit and Delete go through the same REST routes and checks as
before. Install runs the fixed package of a catalog entry with `npm` or `uvx` as the operator; no text from a request
reaches the command. A secret the operator types or pastes in a URL goes to the daemon only on Test or Save, is stored
in the Keychain, and reads `[redacted]` wherever it would reach the operator
([ADR 0004](../adr/0004-secrets-in-keychain.md)).

## API

### `GET /connection-types`

```json
{ "data": [ConnectionTypeState] }
```

```json
// ConnectionTypeState
{
  "id": "postgres",
  "server": { "runner": "npx", "package": "@bytebase/dbhub" }, // null for a type with no server
  "install": "installed", // installed | missing | installing | failed | none
  "detail": null,         // the reason of a failed install
  "output": []            // the installer's last lines while it installs and after it failed
}
```

The rest of each entry (name, Category, fields, Access Levels) the browser reads from the shared catalog.

### `POST /connection-types/:id/install`

`202` with `{ "data": ConnectionTypeState }`.

| Status | Error code | When |
| ------ | ---------- | ---- |
| 404 | `not_found` | no catalog entry has the id |
| 400 | `validation_failed` | the type has no server to install |

### WebSocket `connection_type.install`

Server to client, `ConnectionTypeState`, on each line the installer prints and when it ends.

### Connections routes

Unchanged in shape. `type` is any catalog id. A refused Access Level names the type's reason.

## UI

- **Sidebar**: Set up holds Repos, Connections and Integrations. Connections shows a count, or the failing count in red.
- **Connections page**: a list of Connections; loading, empty (New Connection and a line on asking the agent), a
  failing Connection with its reason. Each row: Check, Edit, Delete (asks first).
- **New Connection picker**: Categories on the left with counts, search on top, Import from URL above the grid, the
  type grid with icon, name, description and an install badge (Installed, Install, Installing, Failed, No server).
- **Connection form**: Back to the picker, name, the type's fields, its secret, Access Level with disabled levels and
  their reason, the install bar while the server installs, Test and Save. Edit opens the same form with blanks that keep
  the stored value.

## Rejected

- **Keep the `ConnectionType` enum beside the catalog**: every engine would be two edits, and the enum and the catalog
  could drift.
- **Recipes in the shared catalog**: they build command lines with the daemon's folders and parse service-account keys
  with Node APIs; the browser bundle has no use for them.
- **Install before Save**: an npm server installs on its first start anyway; install on demand is for the operator to
  see it and its failure early, not a gate on the REST routes or the Setup tools.
- **No page, the agent only** ([sessions-set-up-connections](sessions-set-up-connections.md)): a list and a form are
  quicker for a small change and show what is there; TablePro keeps both.

## Glossary

- **Connection type catalog**: the list of every Connection type the console knows, one entry each, which the page,
  the Setup tools, the scan and the daemon's launch read.
- **Category**: the group a Connection type sits in on the picker: Relational, Files, Cloud, Analytics, Key-Value and
  Document, or Other.
- **Recipe**: how a Connection type's MCP Server starts: its command line, env vars and the one read that checks it.
- **Server install state**: whether a Connection type's server package is on this Mac: installed, missing, installing,
  failed, or none for a type with no server.
- **Secret kind**: what a type's secret holds and whether it is required: a password, a whole connection string or a
  key file.
- **Connection**: the operator adds, edits and deletes one on the Connections page or by asking the agent.

## ADR

- None new. No ADR names the Connections page. [sessions-set-up-connections](sessions-set-up-connections.md) and
  [05-settings-dev-tools](05-settings-dev-tools.md) are updated in place.

## Seams

- **Catalog and Recipes** (unit, backend): 1, 2, 3, 4, 13, 14.
- **Connections routes** (backend + SQLite over HTTP): 2, 3, 7.
- **Setup tools** (backend, fake Keychain and tester): 5.
- **Scan** (backend, fake host): 6.
- **Connection types routes and install** (backend over HTTP and WebSocket, fake installer): 8, 9, 10, 11, 12.
- **Connections page and picker** (browser, routes mocked): 15, 16, 17, 18, 19, 20.

## Out of scope

- The new engines themselves: `sql-wire-databases`, `cloud-warehouse-databases`, `enterprise-sql-databases`,
  `nosql-and-search-databases` and `vector-search-databases` each add their entries and Recipes.
