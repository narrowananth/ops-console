# Sessions set up Connections

**Status:** shipped
**Design:** `design/ops-console-sidebar.html`. Departure: the console has no Connections page; the agent saves every
Connection in a Session.

## Problem

The operator does not want to keep Connections by hand. A Connections page with a form meant leaving the conversation
to type a host, a port and a password the agent could often read for itself, and the agent still listed what it found
and waited for a yes before it saved anything. When the operator gives a database in a Session, or the agent finds one,
it should end up a Connection with no form and no question, once a check shows it answers.

## Behavior

### The agent keeps the Connections

1. The console has no Connections page. The agent in any Session but a PR Session saves, edits and deletes
   Connections. `/connections` opens Sessions. No page lists the Found databases. Integrations' On this Mac says how
   many databases Docker holds and to ask the agent in any Session to set them up.

### The Setup tools in every Session

2. A Session message in any Session but a PR Session gets the Setup tools. A job (Verification, Fix), a PR Session (its
   Rounds and the operator's messages between them, which read pull request text) and Reply in thread do not.
3. Each Setup tool runs at once in every Access mode, with no Approval, and writes an Action Log row before it runs. The
   row holds no secret.
4. `save_connection` with `check` on, the default, runs one real read with the credentials and saves only once it
   succeeds: the secret to the Keychain under `connection:<id>`, the rest to `state.db`, and the Connection's MCP
   Server registered at its Access Level. A failed check saves nothing and returns the reason. With `check` off it saves
   straight away, and the usual background check follows. A type with no server to check with (Presto, Cloudflare R2 SQL) saves unchecked.
5. `save_connection` of a database that is a Connection already changes that Connection, as `update_connection` would,
   and adds none: its name stays, its config takes the new fields, and the Access Level and secret change only when
   given. With `check` on, a failed check keeps the old settings and returns the reason. The same database is the same
   type and the same place: host, port and database, and the fields that stand in for them in some types (a file
   path, a URL, a project, account or instance id, a cluster, a bucket, an index). A database name, a port or an index
   alone places nothing, so a MongoDB Connection, whose host is in its secret, is matched by name only.
6. Otherwise `save_connection` refuses a name another Connection has, saying it is a Connection to another database.
7. `update_connection` names a Connection and changes any of its name, its config fields (host, port, database, user
   and the rest), its Access Level and its secret. The stored secret stays when no new one is given. With `check` on,
   the default, a change to the config or the secret is checked first, and a failed check keeps the old settings and
   returns the reason; with it off the change saves straight away. A rename or an Access Level change alone saves at
   once.
8. `delete_connection` names a Connection and removes its Keychain item, its row and its MCP Server.
9. For an edit or a delete the agent picks the Connection by the name, host or database the operator gave, and asks
   only when two match.
10. `check_connection` checks a Connection again and records the status, as a scheduled check does: `connection.checked`
    goes out and the check history keeps it.
11. `list_connections` returns each Connection's name, type, Access Level, non-secret config, status and status detail,
    and never a secret.
12. `find_local_databases` returns the Found databases. The agent looks for them, and in `.env` files,
    `docker-compose.yml` files and apps' saved connections, when the operator asks or a question needs a database.

### Secrets stay out of the model

13. The agent never gets a secret's value. It asks with `request_secret`, which shows a Masked field in the Session, or
    reads the secret from a file, a page or a Keychain item; either way it gets a Secret placeholder. The daemon swaps
    the value in only inside a call it runs itself.
14. A Secret placeholder works only in the Session it came from.

### Reach

15. Every Session and every run reaches every Connection whose Access Level is not none
    ([connections-everywhere](connections-everywhere.md)). A Connection saved or edited during a run is reachable from
    the Session's next message.

### A failing Connection

16. When the agent's call to a Connection's MCP tool fails, the console checks that Connection again.
17. A Session whose runs used a Connection that now fails its check (status `fail` or `auth`) shows a notice with the
    Connection's name and the reason, until the Connection checks ok. The operator asks the agent to fix it. Nothing
    blocks: the next message runs as usual.
18. A Desktop alert about a Connection opens Sessions.

### Masking

19. A field that holds one of the console's own fixed words keeps it: a Connection's type, Access Level and status, and
    a Connector's id. A Connection whose stored password is `postgres` still lists as type `postgres`, and the password
    reads `[redacted]` everywhere else.

### Found databases

20. `find_local_databases` scans the Mac each time it is called and returns the Found databases, leaving out the
    ignored ones. `GET /machine/local-databases` scans on its first call after the daemon starts and then answers from
    memory, the ignored ones marked; `POST /machine/local-databases/scan` scans again. One scan runs at a time.
21. Docker: the running containers' names, images and published ports, read with `docker ps`. A container whose image
    names Postgres (or PostGIS, TimescaleDB), MongoDB, Redis (or Valkey), ClickHouse or Kafka (or Redpanda) and that
    publishes that kind's usual port (5432, 27017, 6379, 8123 or 9000, 9092), on any host port, is found at
    `localhost:<host port>`. The runtime comes from `docker context show`, with `desktop-linux` read as
    `docker-desktop`.
22. Installed: the programs listening on this Mac's loopback or all addresses, read with `lsof`. A listener on one of
    those ports whose program is Postgres, `mongod`, `redis-server` or `valkey-server`, ClickHouse or a Kafka broker
    (a `kafka`, `redpanda` or `java` process) is found. A listener that belongs to Docker, OrbStack, Colima or Lima is
    skipped, since 21 covers it.
23. A found database is left out when a Connection on this Mac (`localhost`, `127.0.0.1`, `::1` or `0.0.0.0`) already
    uses its port. Its key is stable: source, kind, port and the container's name or the program's.
24. Nothing is read from a database, no file of a database is read, and no login is guessed. The Keychain is not
    touched. A tool that is missing, stopped or slow ends that part of the scan quietly after 8 seconds.
25. `POST /machine/local-databases/ignore` with `{ key }` marks one ignored, and
    `DELETE /machine/local-databases/ignore/:key` clears the mark. The ignored keys are kept in the
    `local_databases_ignored` setting, so they survive a restart. No screen ignores one.

### What stays

26. The REST routes for Connections and Connection types stay, for tests, fixtures and the sidebar's count. No screen
    adds or edits a Connection through them.

### Saved without asking

27. When the operator gives a database URL, credentials or a file in a Session, the agent works out the type, host,
    port, database, user and a name itself and calls `save_connection` with `check` on, without asking first.
28. A database the agent finds itself (`find_local_databases`, a `.env` or `docker-compose.yml` file, an app's saved
    connections) is saved the same way, one at a time. Then the agent says what it saved, and which failed their check
    and why.
29. The agent asks only for what it cannot work out. A missing password goes through `request_secret`; it never asks
    for one in the chat.
30. A failed check stores nothing. The agent says why it failed and what to change, such as the password, the host or
    the port.
31. With no Access Level named by the operator, a new Connection gets the most restrictive level its type offers that
    still lets the agent read: `read` where the type offers it, else `none`. The agent passes an Access Level only when
    the operator names one.
32. MCP Servers the agent finds in other apps' settings are still listed first, and added only when the operator picks
    them.

## Settled

- **Setup tools**: one name for the console tools that set things up. Every Session message but a PR Session's has
  them.
- **Save without asking**: a database the operator gives or the agent finds is saved at once, with the check on. The
  agent shows no list to pick from and waits for no yes.
- **Check before save**: `check` is on by default for a save and an edit, and a failed check changes nothing.
- **Default Access Level**: the most restrictive level the type offers that still lets the agent read: `read` where
  offered, else `none`.
- **Same Connection**: the same type and place (host, port and database, or what stands for them). `save_connection`
  changes it and adds no second one, in the daemon, so the agent cannot add a duplicate by missing it.
- **Picking a Connection**: by the name, host or database the operator gave; the agent asks only when two match.
- **No Approval**: the Setup tools run at once, as every console tool does ([runs-never-blocked](runs-never-blocked.md)).
- **Failing Connection**: a failed MCP call to it starts a check, and the Session notice follows the Connection's
  status, `fail` or `auth`.
- **Routes**: the Connections page, tests and fixtures use the same REST routes; the Setup tools call the same
  service behind them.

## Not required

- **Ignoring a Found database on a screen**: no screen lists them; the agent saves the ones that pass their check.
- **A screen to add or edit a Connection**: the agent does it in a Session; the REST routes stay for tests and fixtures.
- **Asking before a save**: the check decides. A database that answers is saved, and one that does not is not.
- **Finding a database on a port other than its usual one**, or one inside a VM the Docker CLI does not show.
- **MySQL, SQLite and the other kinds the console cannot connect to.**

## Safety

A Session message in any Session but a PR Session, a Repo Session's included, can add, edit and delete Connections, change a Connection's Access Level, save a database it found in a file or on this machine without asking, register MCP Servers and Connectors, and read any file, folder, page or
Keychain item the operator can, each at once with no Approval, in every Access mode. A run steered by text it read in
that Session could raise a Connection to read and write or delete one. A Connection the agent saves on its own gets
`read`, or `none` where the type has no read-only server, unless the operator named a level. The safety lines are the only guard, as for every
other tool ([ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md)). Jobs, Rounds and Reply in thread, which read log
lines and pull request text, do not get the tools.

The database scan runs the operator's own `docker` and `lsof` read commands in the daemon, as `docker ps` in a terminal
does. It reads no secret and writes nothing but the list of ignored keys.

Secrets stay out of the model. The agent gets Secret placeholders, the daemon swaps a value in only inside its own
calls, and a stored secret reads `[redacted]` wherever it would reach the operator
([ADR 0004](../adr/0004-secrets-in-keychain.md)).

## API

### REST

`GET` and `POST /connections`, `POST /connections/tests`, `PATCH` and `DELETE /connections/:id` and
`POST /connections/:id/checks` ([05-settings-dev-tools](05-settings-dev-tools.md)). The Masked field's
`GET /sessions/:id/secret-requests` and `POST /sessions/:id/secret-requests/:request_id` serve any Session.

```
GET    /machine/local-databases                 { data: FoundDatabase[], meta: { scanned_at } }
POST   /machine/local-databases/scan            same answer, scanned again
POST   /machine/local-databases/ignore          { key }   204
DELETE /machine/local-databases/ignore/:key               204
```

`FoundDatabase` is in `shared/src/local-databases.ts`.

### Setup tools

Tools of the console's in-process MCP server `ops-console`. A secret goes in and comes back only as `{{secret:<n>}}`.

| Tool | Takes | Returns |
| ---- | ----- | ------- |
| `request_secret` | `label`: what the secret is | a Secret placeholder, once the operator types the value |
| `test_connection` | `type`, `config`, `secret` | status, latency and detail; saves nothing |
| `save_connection` | `name`, `type`, `config`, `secret`, `access`, `check` (on by default) | the saved Connection; for a database that is one already, the Connection it changed, named in `updated`; or the failed check's reason |
| `update_connection` | `name` (the Connection's); any of `rename`, `config` fields, `access`, `secret`; `check` (on by default) | the Connection as saved, or the reason with the old settings kept |
| `delete_connection` | the Connection's name | what it removed |
| `check_connection` | the Connection's name | status and detail, recorded |
| `list_connections` | nothing | each Connection's name, type, Access Level, non-secret config, status and detail |
| `find_local_databases` | nothing | the Found databases: type, a name to offer, host, port, Docker or installed, and the image or program |
| `connect_connector` | `id` | starts the Connector's sign-in; the operator finishes it in the browser |
| `add_mcp_server` | `name`, `url`, `transport`, `headers` | registers a remote MCP Server for every account |
| `authenticate_mcp_server` | `name` | starts its browser sign-in |
| `list_mcp_servers` | nothing | name, scope, transport and URL; no headers |
| `read_local_file` | `path`, `pick` | the text, up to 512 KB, with secrets as placeholders |
| `list_local_folder` | `path` | each entry's name, kind and size |
| `fetch_url` | `url` | the page as text, up to 1 MB, with secrets as placeholders |
| `list_keychain_items` | `filter` | the matching Keychain items, with no secret |
| `read_keychain_secret` | `service`, `account`, `kind` | a Secret placeholder, after macOS asks the operator |

### WebSocket `connection.checked`

Server to client, `{ "target", "id", "status", "detail", "latency_ms" }`, after every check of a
Connection, the Setup tools' checks included, and the check that follows an edit.

### WebSocket `connection.removed`

Server to client, `{ "id" }`, when a Connection is deleted; the browser reads the Connections again.

## UI

- **Sidebar**: no Connections entry. The Set up group holds Repos, Integrations and Skills.
- **`/connections`**: opens Sessions. There is no Connections page.
- **Session**: the Masked field shows in any Session whose agent asks for a secret. A notice names each failing
  Connection the Session's runs used, with the reason, until it checks ok.
- **Composer**: no `#` menu and no Connection chips. Every Session reaches every Connection, so there is nothing to name;
  a typed `#name` stays plain text, and the agent picks the Connection a question needs.
- **Integrations**: On this Mac says how many databases Docker holds and to ask the agent in any Session to set them
  up. It lists none.
- **Desktop alert**: one about a Connection opens Sessions.

## Rejected

- **Remove the REST routes too**: tests and fixtures add and read Connections through them.
- **A Connections page with a form and a type picker**: the operator does not want to keep Connections by hand; the
  agent works the fields out from what it is given or finds.
- **List what was found and ask which to save**: a question per database the operator would always answer yes to. The
  check stops a database that does not answer.
- **Default Access Level `write` for a type with no read-only server**: it would let a database the agent found on its
  own be written to with no one choosing that. `none` keeps it saved and out of every run until the operator raises it.
- **An Approval before a save, edit or delete**: runs are never blocked or asked on the console's account
  ([ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md)).

## Glossary

- **Setup tools**: the console tools a Session message has in any Session but a PR Session to set up and look after
  Connections, MCP Servers and Connectors.
- **Masked field**, **Secret placeholder**: any Session's agent.
- **Found database**: a database on this Mac, in Docker or installed, that is not a Connection yet; shown on no page,
  the agent finds and saves them.
- **Connection**: saved, edited and deleted by the agent in any Session, on its own when it is given or finds a database.
- **Access Level**: the operator names it to the agent; left out, `read` where the type offers it, else `none`.
- **Masking**: a field that holds one of the console's fixed words keeps it.
- **Desktop alert**: one about a Connection opens Sessions.

## ADR

- None new. [ADR 0004](../adr/0004-secrets-in-keychain.md) says a field that holds a fixed word keeps it;
  [ADR 0002](../adr/0002-console-pushes-and-opens-pull-requests.md) and
  [ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md) give the Setup tools to every Session message.

## Seams

- **Setup tools through the console's MCP server** (backend + SQLite, fake Keychain and database server): 3, 4, 5, 6, 7,
  8, 10, 11, 12, 13, 14, 19, 30, 31.
- **Run options and instructions the fake Agent SDK receives** (backend): 2, 9, 15, 27, 28, 29, 32.
- **Failed call and Session notice** (backend + SQLite over WebSocket; browser): 16, 17.
- **Routes, sidebar, Integrations and Desktop alert** (browser): 1, 18.
- **Scan** (backend, fake host): 20 to 25.
- **Connections routes** (backend + SQLite over HTTP): 26.
