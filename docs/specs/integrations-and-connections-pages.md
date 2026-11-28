# Integrations and Connections: what lives where, and both pages

**Status:** shipped
**Design:** `integrations-and-connections-redesign.html` (this Session's output folder): Part 1 the buckets, Part 2 Integrations, Part 3 Connections. Built in the app's tokens; the design files in `design/` are not changed.
**Open:** a database installed on the Mac is found by its default port and the program listening, so one on another port is not found. Unverified against a real Docker, OrbStack, Colima or Homebrew setup beyond the fake host the tests use.

## Problem

The two pages mix kinds of things. Integrations is one flat list of twenty Connectors and servers, and the Mac's own tools
(Docker, kubectl, Helm, Terraform) were put on the Connections page, which holds databases. A database on the operator's
own Mac, in Docker or installed, has to be typed in by hand like one on another continent, though the console could see it.

## Behavior

### The rule

1. A thing is an **Integration** when Claude operates it: a vendor's service the operator signs in to, a program on this
   Mac (a Local tool), or an MCP Server the operator added. It is a **Connection** when it is data Claude queries: a
   Postgres, MongoDB, Redis, ClickHouse, Firebase or Kafka database, with an Environment and an Access Level. A **Repo**
   is code, as before.

### Integrations

2. The page fills the full width. Under a slim health row sit a category list on the left (All, Needs attention with a
   count of Connectors and servers that need attention, then **Services**: Code & tickets, Logs & monitoring, Docs &
   design, Run & ship, Chat; then **Programs**: On this Mac, Other MCP servers, each with its count) and the groups as card
   grids that take every column the width allows. Picking a category shows only that group; All shows every group.
   The health row has Auto-check on the left (how often, when it last ran, Check now) and on the right one chip that reads
   "N integrations need attention", or the one item's name when only one fails. The chip opens a list over the page with
   every failing item, why, since when, and its own Sign in or Reconnect. Escape or a click outside closes it. When all
   answer, the right side reads "Everything answers. N integrations checked."
3. The groups hold the Connectors: Code & tickets: GitHub, GitLab, Bitbucket, Jira, Shortcut. Logs & monitoring: Datadog,
   Sentry, New Relic logs, Loki logs, CloudWatch logs, OpenTelemetry logs. Docs & design: Figma, Notion, slashdocs, Google
   Docs, Google Sheets, Google Drive. Run & ship: Render, Shopify. Chat: Slack. A Connector the list does not name goes in a
   last Services group, More services, so a new one always shows.
4. A Connector shows as a card: its brand logo, name, one line of how it connects (`via`), its status and one action:
   Connect when off, Manage when connected, Sign in or Reconnect when it needs auth or is down (red). A failing card also
   shows its FAILING time, history and reason. Picking a card opens its detail panel on the right, as today.
5. **On this Mac** holds the eight Local tools as a tile grid, Sync, and Install N missing, as
   [local-tools-on-this-mac](local-tools-on-this-mac.md) 5 to 5c say. When Docker runs and found databases exist, a line
   under the grid reads "Docker is running and N databases were found in its containers" with a link to Connections.
6. **Other MCP servers** holds the servers the operator added, as cards with their status and Manage, and the Add MCP
   server button sits in the page header.

### Connections

7. The page header has **Add connection** at the top right; it goes while the type picker or a form is open. Under the
   header the same slim health row as Integrations (Auto-check left, attention chip with its list right). Then a search
   box, a filter All / On this Mac / External with counts, and the scan time with a small Rescan button. The page holds
   only Connections and found databases.
8. A Connection is **On this Mac** when its host is `localhost`, `127.0.0.1`, `::1`, `0.0.0.0`, `host.docker.internal` or
   `*.local`, and **External** otherwise, or when it has no host. Nothing is stored: the host decides each time, so existing
   Connections sort themselves.
9. **External** comes first, as a card grid of the Connections added by hand: brand logo, name, Environment tag (PROD,
   STAGING and so on), status, Access Level, and on a failing one the FAILING time, history, Retry and Edit credentials.
   With none it says so in one line with an Add one button. **On this Mac** is one card grid of both the local
   Connections and the databases the console found that are not Connections yet. A local Connection is tagged with where
   it runs when the console can tell (`Docker · orbstack`, `Installed`) and carries the same status and Access Level. A
   found database is a dimmed card with its logo, name, kind and `host:port`, a Docker or Installed badge,
   `Found · needs a login`, **Set up** and an ignore ✕. There is no separate Found part and no dashed add row.
10. Set up on a found card opens the existing Connection form for that kind with the host and port filled in and read only,
    marked found, and the name offered. The operator gives the database, user and password, the Environment and the Access
    Level, as today. A Connection added from a found database takes the form's usual rules: a PROD one is never given write.
11. Add connection opens the type picker, then the same form without a found database.
12. The page reads the found list when it opens and when Rescan is pressed, and shows when it last scanned. There is no
    schedule.
13. The ignore ✕ hides a found database for good. A quiet "Show N ignored" link at the end of On this Mac lists them
    dimmed, each with Stop ignoring.

### Finding databases

14. `GET /machine/local-databases` returns the found databases and when the scan ran. It scans on the first call after the
    daemon starts and then answers from memory; `POST /machine/local-databases/scan` scans again.
15. **Docker**: the running containers' image and published ports, read with `docker ps`. A container whose image names
    Postgres, MongoDB, Redis, ClickHouse or Kafka and that publishes that kind's usual port, on any host port, is found at
    `localhost:<host port>`. The runtime (`orbstack`, `colima`, `docker-desktop`) comes from `docker context show`.
16. **Installed**: the programs listening on this Mac's loopback or all addresses, read with `lsof`. A listener on 5432,
    27017, 6379, 8123 or 9000, or 9092, whose program is Postgres, `mongod`, `redis-server`, ClickHouse or a Kafka broker,
    is found. A listener that belongs to Docker or OrbStack is skipped, since 15 already covers it.
17. A found database is left out when a Connection already reaches the same host and port, or the key was ignored. The key
    is stable: source, kind, port and the container's name or the program's.
18. Nothing is read from a database, no file of a database is read, and no login is guessed. The Keychain is not touched.
    A tool that is missing, stopped or slow ends that part of the scan quietly after 8 seconds.
19. `POST /machine/local-databases/ignore` with `{ key }` hides one, `DELETE /machine/local-databases/ignore/:key` shows it
    again. The ignored keys are kept in the console's settings, so they survive a restart.

### What must not regress

20. The Local tools' find, install and classes; Connections' form, Access Levels, PROD rule, checks and Keychain handling;
    the Connectors' sign-in and detail panels; the MCP servers page's actions; the `#name` and `&name` tags.

## Settled

- **Local tools live under Integrations.** Claude operates them with the same read, write and delete rules as a Connector's
  tools, and there is nothing to store. The Connections page is only data.
- **The host decides local or external**, so no field is added to a Connection and no migration moves one.
- **No login is found.** A local database is as open or as locked as its owner made it; the form asks.
- **Ignore is for good**, with a way back, so a throwaway container does not nag.
- **Scan on open and on Rescan** only.

## Not required

- **Finding a database on a port other than its usual one**, or one that runs inside a VM the Docker CLI does not show.
- **MySQL, SQLite and the other kinds the console cannot connect to.**
- **A category the operator edits.** The groups are the console's.
- **Moving a Connection between On this Mac and External by hand.**

## Safety

The scan runs the operator's own `docker` and `lsof` read commands in the daemon, as `docker ps` in a terminal does. It
reads no secret and writes nothing but the list of ignored keys. A found database is not reachable by Claude until the
operator adds it as a Connection, with an Access Level.

## Database

None. The ignored keys go in the existing settings store.

## API

```
GET    /machine/local-databases                 { data: FoundDatabase[], meta: { scanned_at } }
POST   /machine/local-databases/scan            same answer, scanned again
POST   /machine/local-databases/ignore          { key }   204
DELETE /machine/local-databases/ignore/:key               204
```

`FoundDatabase` is in `shared/src/local-databases.ts`.

## UI

As the design: Part 2 and Part 3, with the changes the build settled on: one slim health row in place of the red banner
and the Auto-check card, a card grid that fills the width on both pages, Add connection in the Connections header, and the
real brand logos on cards. Empty states: Integrations with nothing in a group hides the group; Connections with nothing
found shows "Nothing new found on this Mac" beside the scan time; External with none shows one line and Add one.

## Rejected

- **A third page for the tools.** It adds a sidebar item for eight tiles.
- **Tools on the Connections page.** They are not data.
- **A Connection field "local or external".** It would go stale when a host changes.

## Glossary

- **Connection** (changed): adds that it is On this Mac or External by its host.
- **Found database** (new): a database the console found on this Mac that is not a Connection yet.
- **Local tool** (changed): listed under On this Mac in Integrations.

## ADR

None changed.

## Seams

- **Host rule** (frontend, unit via e2e): 8.
- **Scan** (backend, fake host): 14 to 19.
- **Integrations page** (frontend e2e, API mocked): 2 to 6.
- **Connections page** (frontend e2e, API mocked): 7 to 13.

## Out of scope

- Databases on other ports or in a VM, MySQL and SQLite, editable categories.
