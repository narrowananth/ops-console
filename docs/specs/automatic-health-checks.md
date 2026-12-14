# Automatic health checks

**Status:** shipped
**Design:** Integrations in `design/ops-console.html`. The check strip, the problem chip and the history stripe depart from it: the design has none of them.

## Problem

A Connection that loses its password, a Connector that signs out or an MCP server that stops starting shows as failing only when the operator opens its page and a check happens to run. The agent then fails halfway through a run on it. The operator wants the console to check on a schedule and say when something breaks or comes back.

The operator also asked for the console to reconnect on its own. A week of one console's checks showed why it did not:

- Every Connection that failed with a timeout, a closed connection or a server that did not finish starting (111 of 111)
  was checked within 90 seconds of the Mac going to sleep. Of the checks that passed, 35% were. At night the Mac sleeps
  in dark wakes, running for a few seconds every few minutes, and a check started then times out.
- Nothing checked a failed item again before its area's next run: with 6 hours, a failed Connection waited 5 hours on
  average, and most were back by then.
- The "daemon stalled" warnings in the log were the Mac asleep, not the daemon busy: 1,049 of 1,069 fell in a sleep, and
  so did all 454 of 5 seconds or more. Awake, none passed 0.9 seconds. Node's clock runs on while the Mac sleeps.
- A server that failed to connect, even on a DNS error while the Mac had no network, was kept as `auth`, needing a
  sign-in.
- A Redis Connection's `REDIS_DB=0` was masked inside numbers, so "MCP error -32001" read "MCP error -32******1".

## Behavior

1. Connections and Integrations are two areas, each checked on a schedule: every 30 minutes, 1 hour, 2 hours, 6 hours, 12 hours, 24 hours, or off. Defaults are 2 hours for Connections and 1 hour for Integrations. The daemon runs the checks, so they happen with no browser open. The interval is the setting `health_checks`, one per area. Integrations sets its own on its page; the Connections interval is set through the API.
2. A run of Connections checks every Connection whose Access Level is not `none`, two at a time, each through the kept server of that Connection when one runs. A run of Integrations checks every Connector that is not `off`, and every registered, enabled MCP server no server-only Connector stands for, two at a time; each server is read alone in the active account. A check waits while one the operator started runs. Checks are the ones the console already makes, and send no write.
3. The first run starts about 20 seconds after the daemon starts, then each area runs when its interval has passed since its last run. Turning an interval off stops that area. Only one run of an area goes at a time.
4. Check now on Integrations, or `POST /health-watch/:area/checks` for either area, starts a run at once and answers at once. The page shows "Checking… N of M done" while it goes.
5. Every check is kept: its status, detail, latency and time. Two checks of the same item with the same status and detail within 30 seconds are kept once. The history stripe shows the last 24 checks, oldest first. The console keeps 90 days of checks, pruned like the rest of the run history.
6. Failing means status `fail` or `auth`. An item that is failing shows "Failing 14 min" from the first check of its current run of failures, and its detail. An item that answers again after failing reads Recovered for an hour, with when it was down.
7. One row at the top of Integrations holds the check strip ("Auto-check every" the interval, when it last checked and checks next, and Check now) and, at its right, what is failing: a chip, "<name> needs attention" or "N integrations need attention", that opens a list of every failing item with its detail, since when and its own action. When every item answered at its last check, it reads "Everything answers." and how many integrations were checked.
8. The sidebar shows a red count on Integrations while that area has failing items. A failing Connection has no page: a Session whose runs used it shows a notice ([sessions-set-up-connections](sessions-set-up-connections.md) 17), and the desktop alert of Behavior 10 names it.
9. When a check turns a working item into a failing one, and when it turns a failing one back, the daemon sends `health.changed` once. An item that stays down sends nothing more until it recovers. A Connection that fails at its first check counts as a break. A Connector or MCP server that has never answered is not set up: it reads as off, counts as failing nowhere and sends nothing. A burst of events for one answer is one check.
10. With "Alert when a connection or integration breaks" on in Notifications, the page shows a desktop alert for each `health.changed`, under the same rules as run alerts: only when the console is open in a tab that is not in front and the browser allowed alerts. Clicking it brings the console's tab to the front and opens the integration it names, or the Sessions page for a Connection ([alert-click-through-and-themed-favicon](alert-click-through-and-themed-favicon.md)).
11. An MCP server that a Connection registers for itself is not an Integration: its checks count under the Connection.
12. An MCP server a Connector stands for is not an item of its own, as Integrations gives it no row. A server-only
    Connector already reads as its server. A server that fails while its Connector's own check passes (a CLI, a Google
    sign-in) fails that Connector's item with "MCP Server <name>: <reason>", and the Connector's pane names it too. The
    chip, the sidebar count and Needs attention then count the same items.
13. The operator asked for the console to reconnect on its own, so a check that reads `fail` is retried: 1 minute after
    it, then 5 minutes after the retry fails, then 15. A third failed retry leaves the item to its area's next run. A
    check that answers ends the retries; `auth` is not retried, as it needs the operator. Only an item its area's run
    checks is retried, so one turned off ends its retries, and a retry waits while the operator's own check runs.
14. A Mac that sleeps in dark wakes runs the daemon for a few seconds at a time, and every check started then times
    out. The daemon reads a jump of the clock as a sleep. Until the Mac has stayed awake for 60 seconds, no scheduled
    run or retry starts. Then every area that is not off runs once, as a Check now does; an area whose run is under
    way runs again once it ends.
15. Checks of both areas and retries share two places: never more than two checks run at once.

## Settled

- **Failing**: `fail` and `auth` both. A signed-out Connector needs the operator, so it counts.
- **Where it runs**: the daemon, not the page.
- **One check path**: a check is anything that sends `connection.checked`, so a manual Retry or a sign-in lands in the history as well.

## Not required

- **Exact schedule**: a run starts within 30 seconds of its interval.
- **History past 24 checks on the page**: older checks stay in the database for 90 days and are not shown.

## Safety

No change. The checks are the reads the console already makes: a Connection's check starts its read-only server and runs one read, a Connector's reads its CLI, an MCP server's reads its tools. Nothing writes.

## Database

```sql
CREATE TABLE health_checks (
  id text PRIMARY KEY NOT NULL,
  target text NOT NULL,      -- connection, connector or mcp_server
  target_id text NOT NULL,
  status text NOT NULL,      -- ok, fail or auth
  detail text,
  latency_ms integer,
  checked_at text NOT NULL
);
CREATE INDEX health_checks_target_idx ON health_checks (target, target_id, checked_at);
CREATE INDEX health_checks_checked_idx ON health_checks (checked_at);
```

## API

### `GET /health-watch`

Returns `{ data: HealthOverview }`: `areas.connections` and `areas.integrations` each with `interval`, `last_checked_at`, `next_check_at` (null when off) and `checking` (`{ done, total }` while a run goes, else null), and `items`, each with `area`, `target`, `id`, `name`, `kind`, `status`, `detail`, `latency_ms`, `last_checked_at`, `failing_since`, `recovered_at` and `history` (up to 24 `{ status, at }`).

### `POST /health-watch/:area/checks`

`area` is `connections` or `integrations`. Starts a run and answers 202 with the overview. Unknown area: 404 `not_found`.

### `PATCH /settings`

Key `health_checks`: `{ "connections": "<interval>", "integrations": "<interval>" }`, interval one of `30m`, `1h`, `2h`, `6h`, `12h`, `24h`, `off`; `5m` and `15m` read as `30m`. Anything else: 400 `validation_failed`.

### WebSocket `health.changed`

Server to client when an item breaks or recovers: `area`, `target`, `id`, `name`, `status`, `detail`, `since` (when it began failing, null on recovery) and `recovered`.

## UI

The check strip and problem chip at the top of Integrations, the history stripe, the failing and Recovered pills on each row, the red sidebar count on Integrations, and the third alert switch in Notifications on Accounts & Privacy.

## Rejected

- **Checking from the page**: nothing would run with the tab closed.
- **One interval for both areas**: Connections start a database server per check, Integrations read CLIs; they cost differently.

## Glossary

- **Health check**: the console's own scheduled check of a Connection, Connector or MCP server, with its history.

## Seams

- **Daemon** (`backend/test/health-watch.test.ts`): 1 to 6, 9, 11, 13 to 15.
- **Browser** (`frontend/e2e/health-watch.spec.ts`): 4 to 8, 10.

## Out of scope

- Alerts outside the browser, such as email or a chat message.
