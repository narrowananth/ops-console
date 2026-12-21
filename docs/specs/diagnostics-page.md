# Diagnostics page

**Status:** shipped
**Design:** none. A new Diagnostics tab in the Console group of Settings, laid out like the other tabs. The design has no such screen.

## Problem

When the console feels slow, a run hangs or a page shows an error, the operator has two places to look: `ops-console logs` in a terminal, and the Insights and Failures tabs, which cover agent runs only. Nothing shows what the daemon itself is doing. They can't see which requests fail or run slow, or how much CPU and memory the daemon and the agents, MCP servers and terminals it started are using. Nor can they stop one stuck child process without hunting for its pid in Activity Monitor. A team that already runs an OpenTelemetry collector can't send the console's traces and logs to it.

t3code has this under Settings → Maintenance → Diagnostics (`docs/user/diagnostics.md`, `apps/server/src/diagnostics`, `apps/server/src/resourceTelemetry`, `apps/server/src/observability`). This change brings it to the console, adapted to the console's daemon and its terms.

## Behavior

The tab

1. Settings has a Diagnostics tab in the Console group. It shows, top to bottom: links to Insights and Failures, the Daemon log, Recent failures, Trace spans, Resources, Child processes and OTLP export. Agent run failures stay on Failures and what the agents did stays on Insights; the tab links to both.
2. Every section has its loading, empty and error states. A section whose read fails shows the error and keeps the others working.

Daemon log

3. The daemon keeps its latest 2,000 log lines in memory, from this start, as it writes them to its log. Each line has a sequence number, time, level (`info`, `warn`, `error`), context and message. The secret values the console knows are masked before a line is kept, as they are in the log file.
4. The tab tails the log: every 2 seconds it asks for up to 2,000 lines after the last one it holds and appends them, newest at the bottom, holding 2,000. When the daemon restarted (its start time changed), the tab drops what it holds and reads the new daemon's lines. A level filter (All, Warnings and errors, Errors) shows that level and above. Pause stops the tail, and Resume carries on from where it stopped.
5. Lines older than the 2,000 kept, or from before the daemon started, are not on the tab. The tab says that `ops-console logs` shows the whole log.

Trace spans

6. The daemon records a Trace span for each HTTP request to `/api`, named by method and route pattern (`GET /api/sessions/:id`), never by the address with its ids or query. A request that matches no route is named by Nest's catch-all pattern (`GET /api*path`). A 5xx answer, or a request whose connection closed before the answer, is a failure, and the cause is its error code or `aborted`. Requests to `/api/diagnostics` are not recorded, so the tab's own polling stays out of what it shows.
7. The daemon records a Trace span for each agent run, from the Session going `working` to `session.finished`, named `run`, with the Session id. A `failed` finish is a failure, and the cause is the run's error code. It also records one for each Monitor Scan, from `scan.started` to `scan.finished`.
8. The latest 5,000 spans stay in memory. The Trace spans section shows how many spans, how many failed, how many took 1 second or more, and when the first and last ended. Below that are the 10 span names seen most (count, failures, average and longest time) and the 10 slowest spans.
8a. The daemon also appends each span as one JSON line to `traces/daemon.trace.ndjson` in the data folder: its name, kind, trace and span ids, start and end in nanoseconds, duration, and an exit of Success, Failure or Interrupted (a request whose connection closed is Interrupted), with the cause as the status message. At 10 MiB the file moves to `.1` and the older ones shift up, keeping 10. `OPS_CONSOLE_TRACE_FILE`, `OPS_CONSOLE_TRACE_MAX_BYTES` and `OPS_CONSOLE_TRACE_MAX_FILES` change the path and limits. Writes are buffered and go out once a second, and at stop.
8b. `ops-console trace summary` reads the rotated files oldest first, then the active one, and prints `N spans ended from <time> to <time> (X min).` and a table of the busiest span names, most spans first: `span count /min p50 p90 max interrupted failed`. Percentiles are nearest-rank, times read `12ms` under a second and `1.4s` above. `--since 30m` (also `2h`, `7d`, `15 minutes`) keeps spans that ended in that window; another value exits 2 with `Invalid duration. Use values like 5m, 1h, 30d, or 15 minutes.` `--limit` (default 25) caps the rows and a footer says `K more span names. Use --limit to show more.` `--base-dir` names another data folder. Unreadable lines are counted, and no files at all prints `No trace files in <dir>.`
9. Recent failures shows the latest 20 failed spans (name, cause, time taken, when) and the 10 most common failures, grouped by name and cause, with a count and when each was last seen.

Resources

10. Every 5 seconds (15 on Windows, where each read starts PowerShell), on its own timer and one read at a time, the daemon reads the process table and keeps, for itself and each process it started, directly or below: pid, parent, start time, name, kind, CPU and resident memory. It keeps the last 60 minutes of readings in memory.
11. A process's kind is, in this order, `daemon` for the daemon, `terminal` for a Session process or terminal shell and everything under it, `mcp_server` for a command line that names MCP, `agent` for an agent's CLI (Claude Code, Codex, Cursor, Gemini and the other agents' programs), and otherwise its parent's kind, or `other` straight under the daemon. The agent test comes before the MCP one, because an agent's own command line names its MCP config. CPU is the CPU time used between two timer readings over the time between them; Linux CPU time comes from `/proc/<pid>/stat`, finer than the whole seconds `ps` prints there. The first reading of a process uses what `ps` reports. The `ps` or PowerShell the read itself starts is left out by its pid.
12. The Resources section draws CPU and memory over the last 5, 15 or 60 minutes, picked on the tab, in buckets: average and peak CPU, peak memory, and the most processes at once. Under it are the 20 busiest processes seen in the window with average and peak CPU and current and peak memory, the busiest first.
13. Only the process name goes out, never the command line: arguments can hold tokens. The command line is read only to sort a new process into its kind and is then dropped.
14. A failed read of the process table shows its error on the section and in the next good reading's place. The history keeps what it had.

Child processes

15. Child processes lists the daemon and every process under it as the latest reading saw them, with no cap: name, kind, label (a Session process's name), pid, CPU, memory, how long it has run, as a tree. It shows the total CPU and memory.
16. Each child has Interrupt (`SIGINT`) and Stop (`SIGKILL`). On Windows only Stop shows, and the daemon refuses `SIGINT` with 400 `validation_failed`: Node's `SIGINT` there ends the process at once, as `SIGKILL` does. Stop asks first: "Send SIGKILL to process 4242? It can't clean up." A terminal stopped this way shows as exited in its Session, as any process that ends.
17. The daemon reads the table again before it signals and refuses with 404 `not_found` when the pid now belongs to a process with another start time. It refuses with 403 `not_console_process` for the daemon's own pid and for a pid that is not under the daemon. When walking the tree, a child whose parent started after it is left out: Windows reuses pids and keeps a dead parent's id, so that child is not the daemon's (t3code's check). The fresh read stays out of the history. It never signals a process it did not start.

OTLP export

18. The OTLP export section has a URL for traces and one for logs (OTLP over HTTP, JSON), each saved in the settings with Save. A saved URL with a user name, password or query string is refused with 400 `validation_failed` saying to put credentials in `OPS_CONSOLE_OTLP_HEADERS`. No secret is stored in the settings.
19. The environment overrides a saved URL, in t3code's order: `OPS_CONSOLE_OTLP_TRACES_URL` or `OPS_CONSOLE_OTLP_LOGS_URL`, then `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` or `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`, then `OTEL_EXPORTER_OTLP_ENDPOINT` with `/v1/traces` or `/v1/logs` added. `OTEL_SDK_DISABLED=true` turns export off whatever is saved. The section shows where each URL comes from: the variable, saved, or off. The field is read-only while a variable sets it.
20. Headers come only from the environment: `OPS_CONSOLE_OTLP_HEADERS` goes with an `OPS_CONSOLE_OTLP_*_URL`, and `OTEL_EXPORTER_OTLP_HEADERS` or `OTEL_EXPORTER_OTLP_<SIGNAL>_HEADERS` with an `OTEL_*` endpoint. A saved URL is sent with no headers. The tab shows header names only, never values. A URL from the environment shows with its user name, password and query values replaced by `REDACTED`.
21. While a signal has a URL, the daemon sends its spans or log lines there every 10 seconds, at most 512 at a time. It keeps up to 2,048 waiting and drops the oldest beyond that, counting them. A send that fails or answers non-2xx is counted with its reason, and that batch is dropped. The section shows sent, failed and dropped counts, the last error and when the last send went through.
22. A saved URL takes effect on the next send, without a restart.
23. Test sends an empty export (`{"resourceSpans":[]}` or `{"resourceLogs":[]}`) with a 5 second timeout and no redirects, and shows Accepted with the time it took, Rejected with the HTTP status, or Unreachable (timed out or not). Test of the URL in use sends that URL's environment headers. Test of a URL typed in the field sends none.

Remote access

24. Every Diagnostics route names the `settings` Scope: a Paired device with `read` reads the tab, and only one with `settings` signals a process, saves the URLs or runs Test. Without it the buttons are off and the tab says why.

Must not regress

25. Insights, Failures and `ops-console logs` work as before. A daemon with no OTLP URL sends nothing anywhere.

## Settled

- **Polling**: the tab polls (log 2 s, spans and processes 5 s, resources 10 s). No WebSocket event: a log line event would go to every open browser whether or not it shows the tab.
- **The tab reads memory, the command reads files**: logs, spans and resource history for the tab live in the daemon's memory and start empty at each start. The trace files keep spans across restarts for `ops-console trace summary`, which reads them in its own process, so the daemon's thread never parses them.
- **Limits**: 2,000 log lines; 5,000 spans; 1 second slow threshold, top 10, recent 20 (t3code's); resource window at most 60 minutes, buckets at least 1 second (t3code's); OTLP every 10 seconds (t3code's), 512 a batch, 2,048 waiting.
- **Signals**: `SIGINT` and `SIGKILL`, as t3code; `SIGKILL` only on Windows. `SIGKILL` asks first in the browser.
- **One at a time**: one process-table read at a time on the timer, and one OTLP flush at a time, as t3code's exporter.
- **Process identity**: pid plus start time. `ps` gives elapsed time to the second, so two reads of one process agree on start time within 2 seconds. A start time further off is another process on the same pid.
- **Setting key**: `otlp_export` `{ traces_url, logs_url }`, both `null` by default.
- **Error code**: `not_console_process` (403) for a signal to the daemon or to a process not under it.

## Not required

- **Spans and log lines from before a restart on the tab**: the tab starts empty after a restart. The log file, the trace files and an OTLP collector keep them.
- **A retry of a failed OTLP send**: the batch is dropped and counted. The next batch goes out in 10 seconds.
- **Spans for WebSocket messages, MCP calls inside an agent and database queries**: only HTTP requests, runs and Scans are spans.
- **Exact CPU for a process's first reading**: it is what `ps` reports until a second reading gives a difference.

## Safety

No change to what the agent can reach. Interrupt and Stop are the operator's: no agent tool signals a process. The daemon signals only processes under its own pid, checked against a fresh process table. Command lines never leave the daemon. OTLP headers live only in the environment, and the tab never shows their values. Log lines, span causes and failures pass through the console's masking before they are kept or sent.

## API

### Common

Every route is under `@RequiresScope(settings)`: GETs need `read`, the rest `settings`.

| Status | Error code            | When                                                                                  |
| ------ | --------------------- | ------------------------------------------------------------------------------------- |
| 400    | `validation_failed`   | A bad query or body; a saved OTLP URL that is not http(s) or carries credentials or a query; `SIGINT` on Windows |
| 403    | `not_console_process` | A signal to the daemon's own pid, or to a pid not under the daemon                     |
| 404    | `not_found`           | A signal to a pid that has gone or now has another start time                          |

### `GET /diagnostics/logs?level=info|warn|error&after=<seq>&limit=<1..2000>`

Lines after `after` (all kept lines without it), at `level` and above (`info` by default), oldest first, the last `limit` of them (500 by default).

```json
{
  "data": [{ "seq": 41, "at": "2026-12-21T10:00:00.000Z", "level": "warn", "context": "scheduler", "message": "…" }],
  "meta": { "next_cursor": "41", "kept": 2000, "started_at": "2026-12-21T09:00:00.000Z" }
}
```

`next_cursor` is the last sequence number the daemon has written, so a filtered tail does not ask again for lines it skipped. `started_at` is when this daemon started.

### `GET /diagnostics/traces`

```json
{
  "data": {
    "read_at": "…",
    "span_count": 1200,
    "failure_count": 3,
    "slow_count": 7,
    "slow_threshold_ms": 1000,
    "first_span_at": "…",
    "last_span_at": "…",
    "top_spans": [{ "name": "GET /api/sessions", "count": 300, "failure_count": 0, "average_ms": 12.5, "max_ms": 80 }],
    "slowest_spans": [{ "name": "run", "duration_ms": 92000, "ended_at": "…", "trace_id": "…", "span_id": "…" }],
    "latest_failures": [{ "name": "run", "cause": "usage_limit", "duration_ms": 4000, "ended_at": "…", "trace_id": "…", "span_id": "…" }],
    "common_failures": [{ "name": "run", "cause": "usage_limit", "count": 2, "last_seen_at": "…" }]
  }
}
```

### `GET /diagnostics/resources?window_ms=<1000..3600000>&bucket_ms=<1000..window>`

```json
{
  "data": {
    "read_at": "…",
    "window_ms": 900000,
    "bucket_ms": 30000,
    "sample_interval_ms": 5000,
    "buckets": [{ "started_at": "…", "ended_at": "…", "avg_cpu_percent": 4.2, "max_cpu_percent": 30, "max_rss_bytes": 512000000, "max_process_count": 9 }],
    "top_processes": [{ "process_key": "4242:1766300000000", "pid": 4242, "name": "claude", "kind": "agent", "avg_cpu_percent": 3, "max_cpu_percent": 25, "current_rss_bytes": 200000000, "max_rss_bytes": 250000000, "sample_count": 120 }],
    "error": null
  }
}
```

### `GET /diagnostics/processes`

```json
{
  "data": {
    "daemon_pid": 100,
    "read_at": "…",
    "signals": ["SIGINT", "SIGKILL"],
    "total_cpu_percent": 12,
    "total_rss_bytes": 900000000,
    "processes": [{ "pid": 4242, "ppid": 100, "start_time_ms": 1766300000000, "name": "claude", "kind": "agent", "label": null, "status": "S", "cpu_percent": 3, "rss_bytes": 200000000, "elapsed": "12:04", "depth": 1 }],
    "error": null
  }
}
```

### `POST /diagnostics/processes/:pid/signals`

Body `{ "signal": "SIGINT" | "SIGKILL", "start_time_ms": 1766300000000 }`. Answers `{ "data": { "pid": 4242, "signal": "SIGINT" } }` once sent.

### `GET /diagnostics/otlp`, `PUT /diagnostics/otlp`

`PUT` body `{ "traces_url": string | null, "logs_url": string | null }`. Both answer:

```json
{
  "data": {
    "traces": {
      "url": "https://collector.example.com/v1/traces?key=REDACTED",
      "source": "environment",
      "variable": "OPS_CONSOLE_OTLP_TRACES_URL",
      "saved_url": null,
      "header_names": ["x-api-key"],
      "sent": 120,
      "failed": 1,
      "dropped": 0,
      "last_error": "HTTP 503",
      "last_sent_at": "…"
    },
    "logs": { "url": null, "source": "off", "variable": null, "saved_url": null, "header_names": [], "sent": 0, "failed": 0, "dropped": 0, "last_error": null, "last_sent_at": null }
  }
}
```

`source` is `environment`, `settings` or `off`.

### `POST /diagnostics/otlp/checks`

Body `{ "signal": "traces" | "logs", "url"?: string }`. Without `url` it tests the URL in use, with its headers.

```json
{ "data": { "result": "accepted", "latency_ms": 42 } }
{ "data": { "result": "rejected", "status": 401 } }
{ "data": { "result": "unreachable", "timed_out": true } }
```

## UI

Settings › Diagnostics, Console group, after Remote access.

- **Links**: one line linking to Insights and Failures.
- **Daemon log**: the level filter, Pause or Resume, and the lines in a monospace list that keeps to the bottom while new lines come in. Empty: "No log lines at this level yet."
- **Recent failures**: latest failures and most common failures. Empty: "No failed requests, runs or Scans since the daemon started."
- **Trace spans**: the counts, the top spans table and the slowest spans.
- **Resources**: the 5 min, 15 min or 1 h choice, CPU bars and a memory line per bucket, and the processes table. Empty: "The first reading comes within a few seconds."
- **Child processes**: the tree with Interrupt and Stop on each child; Stop confirms. A refused signal shows its message on the row.
- **OTLP export**: per signal, the URL field (read-only with the variable named when the environment sets it), Test with its result, the counts and the last error. Save under both. Header names show as chips.
- A Paired device without `settings`: Interrupt, Stop, Save and Test are off, with one line saying the device needs the settings scope.

## Rejected

- **The tab reading the trace files on each request**: up to 100 MB of NDJSON on each poll would hold the daemon's one thread. The tab keeps its in-memory ring of 5,000 spans; the files serve `ops-console trace summary`, as in t3code.
- **Spans in memory only, with no files**: the earlier design of this spec. It lost every span at a restart and left nothing for a terminal to read, so t3code's `t3 trace summary` had no counterpart.
- **t3code's native resource monitor binary**: the console already reads the process table with `ps` and CIM. Another program to build and ship for three platforms adds a lot and gives little over 5-second readings.
- **OTLP protobuf**: JSON over HTTP needs no new library, and collectors take both.
- **Restart to apply a saved URL (t3code)**: the exporter reads the URL at each send, so no restart is needed and the tab has no "restart required" state.
- **A WebSocket event per log line**: every open browser would get every line. Polling with a cursor costs the same when the tab is open and nothing when it is closed.

## Glossary

- **Diagnostics**: the Settings tab that shows the daemon's own health: its log, Trace spans, Recent failures, Resources, Child processes and OTLP export.
- **Trace span**: one timed piece of the daemon's work (an HTTP request, an agent run or a Scan) with a name, start, duration and, when it failed, a cause. The tab keeps the latest 5,000 in memory; the trace files keep them across restarts.
- **Trace file**: `traces/daemon.trace.ndjson` in the data folder and its rotated copies, one span per line, read by `ops-console trace summary`.
- **Child process**: a process the daemon started, directly or below: an agent's CLI, an MCP server, a terminal or Session process, or another helper. The Child processes list can interrupt or stop one.
- **OTLP export**: sending Trace spans and daemon log lines to an OpenTelemetry collector over HTTP. URLs come from the environment or the settings; headers only from the environment.

## Seams

- **Unit, trace summary** (`summarize` over spans): 8, 9.
- **Backend + SQLite, trace files** (spans from requests land in the file, rotation shifts it): 8a.
- **CLI, trace summary** (files written by the test, the command's output and exit codes): 8b.
- **Unit, process sampling** (`ps` and CIM text into readings, kinds, CPU from CPU time, history buckets): 10, 11, 12, 13.
- **Unit, OTLP environment** (env and saved URLs into endpoints, headers, redaction): 18, 19, 20.
- **Backend + SQLite** (`startTestDaemon`, Supertest): logs tail and filter (3, 4), request spans and run spans (6, 7), processes list and signal refusals on a real child (15, 16, 17), OTLP save, export to a local HTTP receiver and Test (18, 21, 22, 23), route scopes (24).
- **Browser** (Playwright against the built daemon, `frontend/e2e/diagnostics.spec.ts`): 1, 4, 8, 18, 23 on the tab.
- **Frontend type check**: 2, 5, 14, 24 (UI).
- **Existing suites**: 25.

## Out of scope

- Database Reclaim and resource notices: `service-health-and-doctor`.
- Event loop, heap and metrics export (t3code's `EventLoopMonitor`, `HeapAttribution`, OTLP metrics).
