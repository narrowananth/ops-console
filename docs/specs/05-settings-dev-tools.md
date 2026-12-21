# Connections

**Status:** shipped
**Design:** the Connections page and its New Connection picker follow
[connection-type-catalog](connection-type-catalog.md); the agent in a Session also adds, changes and deletes Connections
([sessions-set-up-connections](sessions-set-up-connections.md)). Accounts & Privacy holds the On this machine section.

## Problem

The agent checks a failing Route against real data: a Postgres table, a Mongo collection, a Redis key. The operator has
to give it those databases without pasting passwords into chat or Claude's config, and has to know what the agent may
do on each. Without the console that means writing MCP Server commands by hand, once per Claude account.

## Behavior

1. Creating a Connection stores its non-secret fields, puts its secret in the Keychain adapter under the Connection id,
   and registers an MCP Server of the same name through the launcher in the Claude Code home and every Claude account
   (`03-settings-mcp-servers`). The launch arguments come from the type and the Access Level. Create, edit and delete
   answer within 200 ms: the row and the Keychain change first, and the `claude mcp` calls run after the response in
   one queue, in order. A registration that fails marks the Connection's check failed, "not added to Claude Code: …".
   The first check runs once the server is registered. A deleted Connection's name is free at once, before its server
   is gone.
2. Access Level `read` launches the server in read-only mode. `write` launches it with writes allowed. `none` registers
   no MCP Server, so no run reaches it.
3. Changing the Access Level registers the server again with the new launch arguments, or removes it for `none`.
4. A new Connection gets Access Level `read` unless the request sets another; a type with no read-only server gets
   `none`. `read` on a type with no read-only server, or `read` or `write` on a type with no server, is
   `validation_failed`.
4a. A Firebase Connection's secret is a service-account key, as its JSON or that JSON in base64, for the Connection's
    own `project_id`; any other secret, or a key for another project, is `validation_failed`. `services` names products
    from `realtime_database`, `firestore`, `auth` and `storage`, read loosely (`realtime-database`, `Firestore`).
    `database_url`, optional, is the Realtime Database's own address (`https://…firebaseio.com` or
    `…firebasedatabase.app`); the check reads it, and the agent is told to pass it as `databaseUrl`, which
    `realtimedatabase_get_data` needs. A check whose read answers only `{"error": …}` (a database that does not exist)
    is `fail` with that error, not `ok`.
5. Testing an unsaved Connection launches its server with the given secret held in memory, runs one read (a ping or a
   list of databases), and returns status, latency and the error. Nothing is stored.
6. A Connection's server stays running for 5 minutes after a check that read `ok`, so a repeat check, and the health
   watch, reuse it; an edit or delete of the Connection stops it, and so does a changed launch. Checking a saved
   Connection does the same with the stored secret and records `status`, `status_detail`, `latency_ms` and
   `last_checked_at`. A server that does not start or times out reads `fail` with the error, such as
   `connect ETIMEDOUT`. A server that exits at start reads `fail` with the error line it printed, secrets hidden. A test
   or check gives up after 30 seconds. A saved Connection whose type needs a secret and whose Keychain entry is gone
   reads `auth`, "The saved password or key for this Connection is missing from the Keychain. Edit it and enter it
   again.", and no server starts.
7. Editing keeps the fields it does not send as they were, and a config sent in part changes only those fields. A new
   secret replaces the Keychain entry. The type cannot change. Any change to name, Access Level, config or secret
   registers the server again and checks the Connection again; a new name removes the server under the old one.
8. Deleting a Connection removes its MCP Server from every Claude Code folder, its Keychain entry and its row.
9. A name already used by a Connection or an MCP Server is refused with `duplicate`.
10. No response, log row or event carries a secret. Reads show `secret_stored`, which the console knows from what it
    saved and what the Keychain held at the first read.
11. Every check sends `connection.checked` with target `connection`.
12. Accounts & Privacy has an On this machine section with one row each for Full Disk Access, Start at login and the
    Keychain, each with its status.
    - Full Disk Access lets the agent read folders macOS protects: on, off, or off · dev build. The daemon tells by
      opening the TCC database, which only Full Disk Access allows. The installed daemon runs as `Ops Console.app`, a
      bundle around its Node with the Ops Console name, logo and an ad-hoc signature, started by launchd, so System
      Settings lists it as Ops Console. While it is off, the row says to drag Ops Console into the list, then run
      `ops-console stop` and `ops-console start`. Open System Settings opens the Full Disk Access pane and shows the app
      in Finder; the daemon takes the permission on its next start. A new bundled Node means a new signature, and macOS
      asks again. `pnpm dev` does the same with `Ops Console (dev).app`, with its own id, so macOS asks for the dev
      daemon's permissions under that name, and the row says to run `pnpm dev` again. With `OPS_CONSOLE_DEV_INLINE=1`
      the daemon is no app of its own: the row reads off · dev build and offers no System Settings.
    - Start at login says whether launchd starts the daemon when the operator logs in, which macOS lists as Ops Console
      under App Background Activity: on while the installed agent's plist is in `~/Library/LaunchAgents` and
      `ops-console stop` has not disabled it, off otherwise, and off · dev build under `pnpm dev`. Off, the row says to
      switch Ops Console on under App Background Activity, then run `ops-console start`. Open Login Items opens that
      pane; the console never changes the setting itself.
    - Keychain reads "asks each time": macOS asks before each saved password, and no setting grants them ahead. It
      reads `waiting since <time>` while a Keychain call has waited past 10 seconds (Keychain wait), and shows the
      reason when this start refused the Keychain handover ([verify-keychain-handover-source](verify-keychain-handover-source.md)).
    - Full Disk Access and Start at login read again when the window regains focus, and on Check again while off. Off
      macOS those two rows are absent. When a Setup tool's read fails with `no permission`, the agent asks the operator
      to turn Full Disk Access on.

## Settled

- **Connection types and their fields** (non-secret fields go in `config`; the secret goes to the Keychain):

  | Type | `config` | Secret |
  | ---- | -------- | ------ |
  | `postgres` | `host`, `port`, `database`, `user` | password |
  | `mongodb` | `database`, may be blank | connection string |
  | `redis` | `host`, `port`, `db_index` | password, optional |
  | `clickhouse` | `host`, `http_port`, `database`, `user` | password, optional |
  | `firebase` | `project_id`, `services`, `database_url` (optional) | service-account key, JSON or base64 |
  | `kafka` | `bootstrap_servers`, `sasl_mechanism`, `schema_registry_url`, `kafbat_url` | SASL password, optional |

- **Read-only enforcement**: each type's MCP Server enforces read-only at launch (a flag, a config file, or only the
  read tools loaded). A type with no such server cannot be set to `read` until it has one. The Access Level is never
  only a label (GLOSSARY). The picks:

  | Type | MCP Server | Read-only |
  | ---- | ---------- | --------- |
  | `postgres` | `@bytebase/dbhub`, `DSN` in env | `--config` with the app's `launch/dbhub-readonly.toml`, which reads `${DSN}` and marks `execute_sql` read-only |
  | `mongodb` | `mongodb-mcp-server`, `MDB_MCP_CONNECTION_STRING` in env | `--readOnly` flag |
  | `clickhouse` | `mcp-clickhouse` | read-only unless `CLICKHOUSE_ALLOW_WRITE_ACCESS=true` |
  | `redis` | `redis-mcp-server` | none: `read` is refused, the default is `none` |
  | `firebase` | `firebase-tools mcp`, the key in a file `GOOGLE_APPLICATION_CREDENTIALS` names and the project in `.firebaserc`, both in the launcher's private folder (ADR 0004) | `--tools` loads only the read tools of the project and its `services`; `write` loads them whole with `--only core,<services>` |
  | `kafka` | none picked yet | saved with Access Level `none` only |

- **Keychain keys**: the Connection's own secret is `connection:<id>`. The env vars its server reads at launch (the
  Postgres DSN, for one) are derived from it and sit under `mcp:<name>` for the launcher.
- **Launch**: every Connection server starts through `ops-console mcp-exec <name> -- <command>`, which reads the secret
  at launch. While a start moves the Keychain items to its app, `mcp-exec` waits for that before it reads one. A stored
  env key `@file:<name>` is a file, not an env var: `mcp-exec` writes it to a private folder under `mcp-files` in the
  data folder (700, the file 600), and the Connection test to one in the system temp folder; either puts that folder in
  place of `{{files}}` in the args and env values and removes it when the server exits. A server started with
  `npx -y <package>@latest` runs from an immutable versioned install under `mcp-packages` in the data folder, in
  `mcp-exec` and in the Connection test alike (`mcp-package-installs`).
- **Design departure**: secrets go to the Keychain, not `~/.ops-console/secrets` (ADR 0004).

## Not required

- **Secret detection**: a password the operator types into the chat reaches Claude's transcript. The agent asks for a
  secret in a Masked field, so the operator gives it there.

## Safety

- A Connection with Access Level `none` is not registered, so no agent session can reach it.
- `read` is enforced by how the server launches, not by the prompt.
- Secrets live in the Keychain and, while a Session holds one as a Secret placeholder, in daemon memory; never in
  `state.db`, Claude's config, its transcript, logs or events.

## Database

```sql
CREATE TABLE connections (
  id               TEXT PRIMARY KEY NOT NULL,
  name             TEXT NOT NULL UNIQUE,           -- also the MCP Server name
  type             TEXT NOT NULL,                  -- ConnectionType
  access           TEXT NOT NULL DEFAULT 'read',   -- AccessLevel
  config           TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(config)),  -- never a secret
  status           TEXT NOT NULL DEFAULT 'off',    -- HealthStatus
  status_detail    TEXT,
  latency_ms       INTEGER,
  last_checked_at  TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

ALTER TABLE action_log ADD COLUMN connection_id TEXT REFERENCES connections (id) ON DELETE SET NULL;
```

Enums live in code only (`01-base-daemon-setup`):

| Enum | Values | Used by |
| ---- | ------ | ------- |
| `ConnectionType` | `postgres`, `mongodb`, `redis`, `clickhouse`, `firebase`, `kafka` | `connections.type` |
| `AccessLevel` | `none`, `read`, `write` | `connections.access` |
| `HealthStatus` | from `03-settings-mcp-servers` | `connections.status` |

## API

### Common

Envelopes, auth and shared error codes come from `01-base-daemon-setup`.

`Connection`: all `connections` columns, plus `secret_stored`.

| Method and path | Body | Returns |
| --------------- | ---- | ------- |
| `GET /connections` | | `Connection[]` |
| `POST /connections` | `{ name, type, access?, config, secret? }` | 201 `Connection`; `duplicate`; `validation_failed` for a name with a character beyond letters, digits, dot, dash and underscore, a bad config field, a missing secret the type needs, or an Access Level the type has no server for |
| `PATCH /connections/:id` | `{ name?, access?, config?, secret? }` | `Connection` |
| `DELETE /connections/:id` | | 204 |
| `POST /connections/tests` | `{ type, config, secret? }` | `{ status, latency_ms, detail }`; nothing stored |
| `POST /connections/:id/checks` | | `{ status, status_detail, latency_ms, last_checked_at }` |
| `GET /terminals/disk-access` | | `{ granted, app_path }`; `app_path` is the app bundle the daemon runs as (`Ops Console.app`, or `Ops Console (dev).app` under `pnpm dev`) and null when it runs as no app; both null off macOS (Behavior 12) |
| `POST /terminals/disk-access/settings` | | 204; opens the Full Disk Access pane, and the app in Finder |
| `GET /terminals/start-at-login` | | `{ on, dev_build }`; `on` null off macOS, false with `dev_build` under `pnpm dev` (Behavior 12) |
| `POST /terminals/start-at-login/settings` | | 204; opens Login Items & Extensions |

`connection.checked` (target `connection`) is defined in `03-settings-mcp-servers`.

## UI

- **Connections**: no page. The operator asks the agent in any Session but a PR Session
  ([sessions-set-up-connections](sessions-set-up-connections.md)). A Session whose runs used a failing Connection shows
  its reason.
- **On this machine** (Behavior 12), on Accounts & Privacy: the Full Disk Access row (status, Open System Settings when
  the daemon runs as an app and it is off, Check again when off), the Start at login row (status, Open Login Items when installed, Check again
  when off) and the Keychain row.

## Rejected

- **The password in chat, masked only on screen**: Claude's transcript would still hold it.
- **Registering `none` Connections with Claude and filtering them per session**: one missed filter exposes the database.

## Seams

- **Backend + SQLite, over HTTP** (fakes for the `claude` CLI wrapper, the Probe, the Keychain adapter and the MCP
  Server processes): 1 to 11.
- **Backend over HTTP** (a fake Full Disk Access gate and a fake Start at login gate): 12's reports and the System
  Settings calls.
- **Browser** (Playwright, the Full Disk Access, Start at login and Keychain endpoints answered by the test): 12's rows,
  off then on, and the dev build rows.

## Out of scope

- How the agent sets Connections up: [sessions-set-up-connections](sessions-set-up-connections.md).
- What a run reaches and how a query shows: [connections-everywhere](connections-everywhere.md).
