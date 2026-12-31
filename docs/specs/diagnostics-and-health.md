# Diagnostics and health

**Status:** current
**Screens:** Settings › Diagnostics; Settings › General › Background work; Settings › Storage & privacy › Database; the
sidebar's Resource notice, Integrations badge and Servers badge; the check strip on Integrations and Servers; Settings ›
Notifications; Monitor's Alert row, header and Report panel; `ops-console doctor`, `trace summary`, `feedback` and
`triage`

How the operator sees that the console, the machine under it and the things it reaches are healthy. The daemon shows its
own log, Trace spans, resources and Child processes, and can export them over OTLP. `ops-console doctor` checks an
install from outside and repairs it. The daemon warns when the machine runs short, keeps it awake while agents work and
rebuilds its database. Health checks watch Connections, Connectors, MCP servers and Servers on a schedule, and Monitor
says how fresh an Alert is and how close a Verification came to prod.

## Behavior

### Diagnostics tab

1. Settings › Diagnostics shows one view at a time: Problems (the default, with a count of them), Log, Traces, Machine
   and Setup. The view (`view`), the moment the Log is open at (`at`) and the Traces search (`q`) are in the address. A
   Refresh bar (when the tab last read the machine, and Refresh) stays above every view, and the links to Activity's
   Failed runs and Insights below. Each section has its own loading, empty and error state; one failing leaves the
   others working. The `#setting-otlp-export` address opens Setup.
   - Problems lists what went wrong since the daemon started, latest first: failed spans by name and cause (the 50 most
     common), and the log's warnings and errors by source and message, with ids and numbers left out of the match. A
     failing process read and an OTLP signal whose last send failed come first, with a button to the view that settles
     them. Each says how many times and how long ago.
   - A Problem opens to its latest 20 times. The one picked shows its attributes, trace id and the log lines from 2
     seconds before it started to 2 seconds after it ended, matched by time, as a log line carries no trace id. From
     there: Ask an agent (a Triage Session with these details, at most 4,000 characters), Show in the log, Copy details,
     Copy trace id, Open the Session when the span names one, and Hide.
   - Hide and Hide all keep a Problem off the list in this browser until it happens again; a line counts the hidden and
     shows them again.
   - Machine holds This machine, Child processes and Resources; Setup holds Logging, OTLP export and Feedback.
2. This machine shows the platform, CPUs and any CPU limit, load, free and total memory and any cgroup cap, the data
   folder and its disk, the daemon's pid, uptime, resident memory and heap, how the readings stand (with Retry, which
   reads the process table and the machine's power now) and the logs folder with an Open button.
3. The daemon keeps its latest 2,000 log lines from this start in memory, each with a sequence number, time, level
   (`info`, `warn`, `error`), context and message. The Daemon log tails them every 2 seconds
   from the last sequence it holds, searched by text and filtered by source and by level (All, Warnings and errors, or
   Errors), with Pause, Resume and Copy shown. It opens at the latest line and follows new ones unless the operator
   scrolled up; paused, it keeps the lines it had. A line's time opens the log 10 seconds either side of it, unfiltered. A changed
   daemon start time drops what it holds. It says `ops-console logs` shows the whole log.
4. Logging sets the lowest level the daemon writes and whether it logs a line per pushed WebSocket event; both last
   across restarts (`daemon_log`, default `info`, events off).
5. The daemon records a Trace span for each `/api` request, named by method and route pattern (`GET /api/sessions/:id`,
   unmatched as `GET /api*path`), except `/api/diagnostics`; a 5xx is a failure with its error code, a closed
   connection a failure with `aborted`. It records a `run` span per agent run (working to `session.finished`, failed
   with the run's error code), one per Monitor Scan, and `browser` spans the web client posts for its requests and page
   views (a span from a clock more than 5 minutes off ends now). Each span carries the daemon's heap growth while it ran.
6. The latest 5,000 spans stay in memory. Trace spans lists the latest 100 that match a search (name, cause,
   ids and attributes), a kind and All, Failed or Slow (1 second or more), each opening as a Problem's time does, with how
   many were kept, failed and slow. Where the time goes shows the first and last end, the 10 names seen most (count,
   failures, average, longest, average heap growth) and the 10 slowest; picking one searches for it.
7. Each span is also appended as one JSON line to `traces/daemon.trace.ndjson` in the data folder (name, kind, trace and
   span ids, start and end in nanoseconds, duration, exit Success, Failure or Interrupted, cause), buffered and written
   once a second and at stop. At 10 MiB it rotates to `.1`, keeping 10. `OPS_CONSOLE_TRACE_FILE`,
   `OPS_CONSOLE_TRACE_MAX_BYTES` and `OPS_CONSOLE_TRACE_MAX_FILES` change that.
8. `ops-console trace summary [--since <duration>] [--limit <n>] [--base-dir <dir>]` reads the rotated files oldest first,
   then the active one, and prints `N spans ended from <time> to <time> (X min).` and a table `span count /min p50 p90
   max interrupted failed`, busiest first, nearest-rank percentiles. A bad `--since` exits 2 with `Invalid duration. Use
   values like 5m, 1h, 30d, or 15 minutes.`; `--limit` defaults to 25 with a footer for the rest; unreadable lines are
   counted; no files prints `No trace files in <dir>.`
9. Every 5 seconds (15 on Windows), one read at a time, the daemon reads the process table and keeps, for itself and
   every process under it, pid, parent, start time, name, kind, CPU and resident memory, for 60 minutes. CPU is CPU time
   between two readings over the time between them (Linux from `/proc/<pid>/stat`); a first reading uses what `ps`
   reports. The read's own `ps` or PowerShell is left out.
10. A process's kind is, in order: `daemon`; `terminal` for a Session process or shell and all under it; `agent` for an
    agent's CLI; `mcp_server` for a command line naming MCP; else its parent's kind, or `other` under the daemon. The
    command line is read once per process to sort it and kept only as its shape (program, flag names, a script's file
    name, every value as `…`).
11. Resources draws CPU and memory over 5, 15, 30 or 60 minutes in buckets (average and peak CPU, peak memory, most processes
    at once), and the 20 busiest processes. Heap snapshot writes a `.heapsnapshot` to the logs folder and says where;
    SIGUSR2 does the same. A failed process read shows its error; the history keeps what it had.
12. Child processes lists the daemon and everything under it as a tree (name, kind, label, pid, CPU, memory, run time,
    the command shape in a tip) with totals. Each child has Interrupt (`SIGINT`) and Stop (`SIGKILL`, confirmed: "Send
    SIGKILL to process 4242? It can't clean up."). Windows offers Stop only and refuses `SIGINT` with 400.
13. Before signalling, the daemon reads the table again: a pid now with another start time (more than 2 seconds off) is
    404 `not_found`; the daemon's own pid, or one not under it, is 403 `not_console_process`. A child whose parent
    started after it is not counted as under the daemon.
14. OTLP export has a Traces, a Logs and a Metrics URL (OTLP over HTTP, JSON). A saved URL that is not http(s) or holds
    a user name, password or query is 400 `validation_failed`. The environment overrides it in this order:
    `OPS_CONSOLE_OTLP_<SIGNAL>_URL`, `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT`, `OTEL_EXPORTER_OTLP_ENDPOINT` plus
    `/v1/<signal>`; `OTEL_SDK_DISABLED=true` turns export off. Headers come only from the environment and show by name;
    an environment URL shows as it is set, read-only with its variable named. A Managed
    policy may lock OTLP export, which refuses Save and Test.
15. While a signal has a URL, the daemon sends every 10 seconds at most 512 items, keeps up to 2,048 waiting and drops
    and counts the oldest beyond that. A failed or non-2xx send is counted with its reason and its batch dropped. A saved
    URL applies at the next send. Metrics cover memory, CPU, event loop delay and use, requests by method and status
    class, runs by outcome, process groups and failed exports, with no routes, names or ids in labels.
16. Test sends an empty export with a 5-second timeout and no redirects and shows Accepted with the time, Rejected with
    the status, or Unreachable. Testing the URL in use sends its environment headers; a typed URL sends none.
17. With no OTLP URL the daemon sends nothing anywhere.

### Feedback and triage

18. Feedback (Settings › Diagnostics) sets when a Session's agent has `send_feedback`: `off`, `on_request` (the default:
    only after the operator asked in that Session) or `on` (whenever it hits a problem with the console's own tools or
    pages). It also writes a report, lists the kept reports newest first, each with an Open GitHub issue link filled in,
    deletes one after a confirm, and starts a Triage Session.
19. A Feedback report keeps its kind (`bug`, `confusing`, `missing`, `other`), subject, expected, actual and workaround,
    each on one line of at most 300 characters and otherwise as written, plus the version, OS and which tools the
    Session's last five turns called (never their input or output). At most 3 an hour per Session and 10 an hour in all;
    the newest 200 are kept. Nothing is ever sent.
20. `ops-console feedback [--kind …] [--about <what>] [--expected <text>] [--workaround <text>] <what happened>` saves a
    report through the daemon and prints the issue link; `feedback list [--json]` lists them.
21. Triage an issue, from the palette, Diagnostics or `ops-console triage [<what went wrong>]`, starts a Session with no
    Repo, "Triage an Ops Console problem", whose first message is the triage playbook, what went wrong or a request to
    ask first, and this install's facts. The log lines come last, marked as data, with the Problem
    before them when Ask an agent started it: other people may have worded both. The palette and Diagnostics open it;
    the CLI prints its address.

### Doctor

22. `ops-console doctor` prints one line per check, `ok`, `warn` or `fail` with what it found: Service, Data, Database,
    Disk, Port, and Env when `service.env` names variables the daemon ignores (`warn`).
23. Service reads the Service manager: macOS `not-installed`, `service-stopped`, `restart-pending` (the plist differs
    from what `start` writes); Linux also `user-manager-unavailable`, `service-disabled`, `linger-disabled` (fix `sudo
    loginctl enable-linger "$(id -un)"`) and `linger-unavailable`; Windows `not-installed`, `restart-pending` (the
    wrapper differs) and `service-stopped` (no answer). Any state but ok is `warn`.
24. Data: missing is `warn`; not a folder or not writable is `fail`. Database opens `state.db` read-only and runs
    `PRAGMA quick_check`: anything but ok is `fail` with SQLite's first problem; the line gives the size and the
    reclaimable bytes; a missing file is `warn`.
25. Disk: free space on the data folder's volume, `fail` below the lower of 5 GiB and 5%, `warn` below the lower of 20 GiB
    and 15%. When a reclaim is on offer and its space (31) does not fit, Disk is `fail` with what is needed and free.
26. Port: a daemon answering on the port is `ok` with version and pid; with none, a port another program holds is `fail`
    ("port 4545 is in use by another program, so ops-console start will fail").
27. Repairs on offer, each marked `(recommended)` or not: Reclaim database space (when anything is reclaimable, the
    database is ok and the space fits; recommended at 1 GiB) and Start the service again (for `not-installed`,
    `service-disabled`, `service-stopped`, `restart-pending`; recommended only for `restart-pending`). With none it
    prints `Nothing to repair.`
28. `--dry-run` prints the checks and repairs and changes nothing. `--fix` runs the recommended repairs without asking.
    With neither, a terminal asks yes or no for each, defaulting to the recommendation; no terminal prints `Run in a
    terminal to choose repairs, or pass --fix for the recommended ones.`
29. It exits 1 when any check was `fail` or a chosen repair failed, else 0; a bad flag exits 2 with the usage.
30. The doctor's reclaim stops a daemon the Service manager runs and starts it again after, worked or not. A daemon the
    Service manager did not start that holds `daemon.lock` stops it with `Stop Ops Console process <pid>, which the
    service manager did not start, before repairing the database.`. It opens the file read-write without creating it,
    takes an exclusive lock with no wait ("Another program has the database open" when refused), checks it is the same
    file it inspected (`The database changed. Check storage and try again.`), runs `VACUUM` with temporary files on disk,
    empties the write-ahead log, prints each step with the elapsed time and ends `Done in 0:41: 2.40 GiB -> 812.0 MiB.`
31. Reclaim space, both routes: `VACUUM` needs 1.1 times the live bytes free beside the database, twice that when
    SQLite's temporary folder (the first writable of `SQLITE_TMPDIR`, `TMPDIR`, `/var/tmp`, `/usr/tmp`, `/tmp`; the OS
    temporary folder on Windows) is on the same volume, and 1.1 times there when it is on another. A shortfall stops
    before anything stops: `Reclaiming needs 2.31 GiB of free disk space in /path. 1.02 GiB is free.`

### Resource notices

32. The daemon reads the machine every 5 seconds and grades memory, cpu, io and disk as `none`, `elevated` or `severe`:
    - memory: Linux PSI `some` 10% elevated, `full` 2% elevated and 10% severe over 10 s, only while under 10% of memory
      is available; macOS the kernel's pressure level (warning elevated, critical severe); Windows reads nothing.
    - cpu: Linux PSI `some` over 60 s, 25% elevated and 60% severe; elsewhere the 1-minute load per CPU, 1.5 and 3; only
      while under 10% of CPU time is idle.
    - io: Linux PSI `full` over 60 s, 10% elevated and 30% severe.
    - disk: the data folder's volume, as in 25.
    A level is left only well below its entry (40% of the threshold for PSI and load, 25% more free disk, idle back over
    25%); a kind that cannot be read keeps its level.
33. A `severe` kind is a warning with `severe_since`; a gap of more than 30 seconds between readings starts a new
    episode. Each warning shows as a Resource notice in the sidebar, memory, disk, cpu, io in that order: Low on memory,
    Almost out of disk space (with the free space), Machine overloaded, Disk I/O waits. `elevated` shows nothing. The
    collapsed sidebar shows one icon whose title names them.
34. Hide offers Until it clears, For an hour and Until tomorrow (9:00 the next local day), per browser, for the kinds
    shown then. A different kind always shows. Until it clears shows again on a new episode.

### Keep awake, reclaim from Settings, background activity

35. With Keep awake while agents work on (`keep_awake_while_agents_work`, the default), the daemon holds off sleep from
    the first run's start until 60 seconds after the last run ends. A run waiting on the operator does not count.
    Turning it off releases the hold at once.
36. The hold is a child process that ends with the daemon: `caffeinate -i -w <pid>` on macOS, `systemd-inhibit
    --what=sleep --mode=block` around a liveness loop on Linux, PowerShell calling `SetThreadExecutionState` and waiting
    on the pid on Windows and WSL. An inhibitor that exits while wanted restarts after 5 seconds, doubling to 10 minutes.
37. Settings › Storage & privacy › Database shows the file's size and reclaimable space, and Reclaim from 1 GiB
    reclaimable (Dismiss hides the offer in this browser until another 1 GiB is free). Reclaim checks space as 31, then
    holds new runs (a message, Play or a job gets 409 `invalid_state` "The database is being reclaimed; try again when
    it is done"), pauses every run going and waits up to 30 seconds, rebuilds with `VACUUM` and empties the log.
38. When the rebuild ends, worked or failed, runs are allowed and each paused run plays again. The row shows the last
    reclaim's sizes or error. While it runs the daemon answers nothing; the page shows Reclaiming… from the event sent
    first. A second Reclaim, or one under 1 GiB reclaimable, is 409.
39. Settings › General › Background work holds Background activity, Keep awake while agents work and Carry on runs after
    a restart. Background activity is Performance, Balanced (the default) or Battery saver, each a set of knobs:

    | | Performance | Balanced | Battery saver |
    |---|---|---|---|
    | Git fetch interval | 15 s | 30 s | off |
    | Provider check interval | 1 min | 5 min | 15 min |
    | Pause when locked | on | on | on |
    | Pause in Low Power Mode | off | on | on |
    | Pause on battery | off | off | on |
    | Skip tabs on a low browser battery | off | on | on |
    | Reading the machine (in use, locked) | 30 s, 2 min | 30 s, 5 min | 1 min, 10 min |

    Advanced changes a knob; a value unlike the profile's makes it Custom with Reset, and one equal to it is not kept.
40. The daemon reads the lock, battery and low power itself: `ioreg` and `pmset` on macOS; logind's `LockedHint`,
    `/sys/class/power_supply` and the platform profile or `powerprofilesctl` on Linux; the battery only on Windows. A
    switch the OS cannot read is disabled ("This OS doesn't report it"); a failed read never pauses anything.
41. While a pause applies the daemon fetches no Repo and skips the timed provider check; the status line says why
    (Locked, Low power, On battery) or how many Repos it fetches.
42. A tab renews a lease every 75 seconds naming the Repos its Sessions show (at most 16, 45 s by default, 120 s at most)
    and releases it when hidden, saying whether it is in front and whether its battery is at 20% or less. Each leased
    Repo with an `origin` is fetched (`git fetch --quiet --no-tags --no-write-fetch-head origin`) every Git fetch
    interval; outside Performance only for a tab in front. A failed fetch waits 30 seconds doubling to 15 minutes, a fetch
    that moved nothing waits up to 5 minutes, and one that moved a ref sends `repo.branches_changed`.
43. Provider checks (agents' sign-ins and usage) run every Provider check interval while not paused, with or without a
    browser open.

### Health checks

44. Connections, Integrations and Servers are each checked on a schedule: 30 minutes, 1, 2, 6, 12 or 24 hours, or off
    (setting `health_checks`; Connections 2 h, Integrations 1 h, Servers 30 m by default; a stored `5m` or `15m` reads
    as `30m`). The daemon runs them with no browser open. Integrations and Servers set their interval on their page;
    Connections only through the API.
45. A Connections run checks every Connection whose Access Level is not `none`, through its kept server when one runs.
    An Integrations run checks every Connector not `off` and every enabled MCP server no Connector stands for, each in
    the active account. A Servers run checks every Server ([servers](servers.md) 12). Checks are the reads the console
    already makes, never a write, and wait while the operator's own check runs.
46. The first run starts about 20 seconds after start; then each area runs when its interval has passed. One run per area
    at a time, and never more than two checks at once across areas and retries. Check now, or `POST
    /health-watch/:area/checks`, starts a run at once; the page shows "Checking… N of M done".
47. Every check is kept (status, detail, latency, time); the same status and detail within 30 seconds is kept once. The
    history stripe shows the last 24. Rows older than 90 days are pruned with the run history.
48. Failing is `fail` or `auth`. A failing item shows how long since its current run of failures began, with its detail;
    one that answers again reads Recovered for an hour.
49. `health.changed` goes out once when a check turns a working item failing, and once when it recovers. A Connection
    failing its first check counts as a break; a Connector, MCP server or Server that never answered reads as off and
    counts nowhere. An MCP server a Connection registers counts under the Connection; one a Connector stands for fails
    that Connector's item with "MCP Server <name>: <reason>".
50. A `fail` is retried 1 minute after, then 5, then 15; a third failed retry leaves it to the next run. `auth` is not
    retried. Turning an area off ends its retries.
51. A clock jump of more than 10 seconds reads as a sleep. Until the machine has stayed awake 60 seconds, no scheduled run
    or retry starts; then every area not off runs once.
52. The top row of Integrations, and of Servers, holds the check strip ("Auto-check every" the interval, last and next
    check, Check now) and the problem chip ("<name> needs attention" or "N integrations need attention", opening each
    failing item with its detail, since when and its action), or "Everything answers." with the count checked.
53. The sidebar's Integrations badge counts Integrations failing their automatic check; with none failing it counts
    Connectors and MCP servers that need a sign-in or reconnect. The Servers badge counts Servers failing theirs.
54. With Alert when a connection, integration or server breaks on (Settings › Notifications, per browser), each
    `health.changed` shows a desktop alert while the console is open in a tab not in front and the browser allows it:
    "Connection failing: <name>", "Integration failing: <name>" or "Server failing: <name>" with the detail and since
    when, or "Recovered: <name>". Clicking opens the integration or the Server, or Sessions for a Connection.

### Freshness and prod parity

55. An Alert carries its Freshness: the end of the newest `ok` Scan that read its log source and env, covers its Service
    (by id, by name, an operator Scan, or one on the Service's Check interval) and, when the Scan named status codes,
    its code. Its header shows "last scanned 9h ago"; past two Check intervals (the Service's, else the default) it is a
    warning, "· a Scan was missed"; with no such Scan it is "never scanned". The row shows only the warnings. A running
    Scan changes nothing; `scan.finished` makes the page read Alerts again.
56. Verify and every Fix start (a retry and Verify again included) first make a Recheck: one read of the Alert's
    `source_query` over the last hour through its source's reader, no model turn, never cached. The brief gets
    "<source> recheck, last hour: still failing", "not seen", or "could not be read (<reason>)". It never blocks the run;
    a rate limit is not retried.
57. A Verification writes the Recheck as the first Report step ("Recheck failed: <reason>" as a warning on failure). A
    Fix's result goes to its brief only.
58. A Verification reads prod's version from the `version:` tag of the newest Sample with one and writes the step "prod
    ran `<version>`; verified at `<short sha>` of `<branch>`". It warns "prod version unknown" with no tag, or adds "the
    console cannot confirm they match" when the version (7 characters or more) is not a prefix of the commit. The
    Scratch copy stays at the default branch's newest commit.
59. The Verification's closing turn and the Fix's pull request description are asked for a "Prod parity" section of four
    lines, Code version, Data, Configuration and environment, Dependencies, each saying what matched prod, what was
    mocked or read from a development Connection, and what could not be checked. The Report panel shows it; nothing
    checks it is there.
60. A merged pull request resolves the Alert at once. A `resolved` Alert shows "Merged, not yet seen healthy in prod" on
    its row and header until a later Scan clears it (`cleared_at` after `resolved_at`). A Regression reopens it.

## Settled

- **The tab polls**: log 2 s, spans and processes 5 s, resources and the machine 10 s. A WebSocket event per log line
  would reach every browser whether or not it shows the tab.
- **Memory for the tab, files for the CLI**: the tab's log, spans and resources start empty at each start; the trace
  files serve `trace summary`, which parses them in its own process.
- **Process identity**: pid plus start time, within 2 seconds.
- **Doctor offline, Settings in place**: the doctor stops the Service manager's daemon to rebuild; Settings holds and
  pauses runs, the way Pause and Play do.
- **Thresholds are t3code's**: the 1 GiB offer, 1.1 copy factor, pressure grades, 40% exit, 30 s episode gap, 60 s
  keep-awake grace, 5 s to 10 min inhibitor backoff, background profile values.
- **Auto-vacuum stays off**: the clean-up already rebuilds the file once enough of it is free.
- **Health checks run in the daemon**, with one interval per area, since a Connection's check starts a server and an
  Integration's reads a CLI.
- **Warn, never block**: Freshness, the Recheck and Prod parity never stop Verify, Fix or a merge. Freshness and the
  merge label are computed when the Alert is read; no column or status.

## Not required

- Spans, log lines and readings from before a restart on the tab; the log file, trace files or a collector keep them.
- A retry of a failed OTLP send; spans for WebSocket messages, MCP calls or queries.
- Naming the heaviest agent in a Resource notice; the operator stops a run from Running.
- Lock and Low Power Mode on Windows, a browser's low-power mode, a thermal pause.
- Repairing a damaged `state.db`: the doctor reports it.
- An exact health-check schedule (within 30 seconds), or history past 24 checks on the page.
- Prod's exact commit checked out, or prod's config read automatically.

## Safety

No agent tool signals a process; Interrupt and Stop are the operator's, and only for processes under the daemon checked
against a fresh table. Command lines never leave the daemon beyond their shape. OTLP headers live only in the
environment. Log lines, span causes and feedback text are kept and sent as written, a secret in them included.
`send_feedback` only keeps a rate-limited report on this machine; a Triage Session files nothing. The doctor touches only the
Service manager entry, `state.db` and the data folder; the keep-awake process holds a sleep inhibitor only. Health
checks and the Recheck are reads, the same reach as a Scan.

## Database

- `feedback_reports`: id, created_at, source (`agent`, `cli`, `console`), session_id, kind, subject, expected, actual,
  workaround, version, platform, trace (JSON). The newest 200 are kept.
- `health_checks`: id (a number, in the order checked), target (`connection`, `connector`, `mcp_server`, `server`),
  target_id, status (`ok`, `fail`, `auth`), detail, latency_ms, checked_at; indexed on (target, target_id, checked_at)
  and checked_at; pruned at 90 days.
- Settings keys: `daemon_log`, `otlp_export` (`traces_url`, `logs_url`, `metrics_url`, null by default), `feedback`
  (`mode`), `keep_awake_while_agents_work`, `background_activity` (`profile`, `overrides`), `health_checks`.

See `backend/src/db/schema.ts`.

## API

| Status | Code | When |
| ------ | ---- | ---- |
| 400 | `validation_failed` | a bad body or query; an OTLP URL that is not http(s) or holds credentials or a query; `SIGINT` on Windows |
| 403 | `not_console_process` | a signal to the daemon or a pid not under it |
| 404 | `not_found` | a signalled pid that is gone or has another start time; an unknown health area |
| 409 | `invalid_state` | a reclaim running, under 1 GiB reclaimable, or not enough disk |

- `GET /diagnostics/logs?level&after&limit` (limit 1-2000, 500 by default) → lines oldest first, `meta { next_cursor,
  kept, started_at }`; `next_cursor` is the newest sequence written.
- `GET /diagnostics/traces` → counts, `top_spans`, `slowest_spans`, `latest_failures`, `common_failures`.
  `GET /diagnostics/spans?q&kind&status&name&cause&limit` (`status` `any`, `failed` or `slow`; limit 1-500, 100 by
  default) → matching spans latest first, `meta { matched, kept }`.
  `POST /diagnostics/browser-spans` `{ spans }` (at most 100) → 204. `GET /diagnostics/trace-file` → its path, size
  and parse errors.
- `GET /diagnostics/resources?window_ms&bucket_ms` → buckets and `top_processes`. `POST /diagnostics/resources/samples`
  reads now. `GET /diagnostics/system` → This machine. `POST /diagnostics/logs-folder/open` → 204.
  `POST /diagnostics/heap-snapshots` → 201 `{ path, bytes }`.
- `GET /diagnostics/processes` → `{ daemon_pid, signals, totals, processes[] }`; `POST /diagnostics/processes/:pid/signals`
  `{ signal, start_time_ms }`.
- `GET /diagnostics/daemon-log`, `PUT` `{ level, websocket_events }`. `GET /diagnostics/otlp`, `PUT` `{ traces_url,
  logs_url, metrics_url }` → per signal `url`, `source` (`environment`, `settings`, `off`), `variable`, `saved_url`,
  `header_names`, `sent`, `failed`, `dropped`, `last_error`, `last_sent_at`. `POST /diagnostics/otlp/checks`
  `{ signal, url? }` → `accepted` with `latency_ms`, `rejected` with `status`, or `unreachable` with `timed_out`.
- `GET /feedback`, `POST /feedback` `{ kind, subject, expected, actual, workaround, source?, session_id?, turns? }`,
  `DELETE /feedback/:id`, `GET|PUT /feedback/setting` `{ mode }`. `POST /triage`
  `{ description?, problem? }` → `{ session_id, title }`; `GET /triage/facts` → `{ text }`.
- `GET /maintenance` → `{ resources { memory, cpu, io, disk, disk_free_bytes, severe_since }, keep_awake { on, supported,
  holding }, database { bytes, reclaimable_bytes, offered, reclaiming, last } }`. `POST /maintenance/reclaims` → 202.
- `GET /background-activity` → `{ setting, knobs, custom, power, detects, paused, fetching_repo_ids }`.
  `POST /background-activity/power-readings` reads now. `PUT /background-activity/leases/:client_id` `{ repo_ids,
  foreground, low_power?, ttl_ms? }` → 204; empty `repo_ids` releases.
- `GET /health-watch` → `areas.connections|integrations|servers { interval, last_checked_at, next_check_at, checking }`
  and `items[] { area, target, id, name, kind, status, detail, latency_ms, last_checked_at, failing_since, recovered_at,
  history }`. `POST /health-watch/:area/checks` → 202.
- `Alert` gains computed `last_scanned_at`, `scan_overdue` and `awaiting_prod_check`.
- WebSocket: `maintenance.changed` (Maintenance), `background_activity.changed` (BackgroundActivity), `health.changed`
  `{ area, target, id, name, status, detail, since, recovered }`.

## UI

- **Settings › Diagnostics** (1-18). Empty states: "Nothing has gone wrong since the daemon started.", "No log lines match."
  with Clear filters, "No spans match.", "The first reading comes within a few seconds." A refused signal shows on its row.
- **Sidebar Resource notice** above the Update card: title, text and Hide per warning; nothing on loading, error or
  none.
- **Settings › General › Background work** and **Settings › Storage & privacy › Database** (35-43); loading shows
  dashes, an error its line.
- **Integrations** and **Servers** check strip, problem chip, history stripe, Failing and Recovered pills (52); sidebar
  badge (53).
- **Monitor** Freshness badge with its tip, the merge label, and the Recheck and version steps first in the Report panel
  with a warning pill where 58 warns.

## Tests

- `backend/test/diagnostics.test.ts`, `diagnostics-parts.test.ts`: 3-17. `cli/test/trace-summary.test.ts`: 8.
  `frontend/e2e/diagnostics.spec.ts`: 1, 3, 6, 14, 16.
- `backend/test/feedback.test.ts`, `cli/test/feedback.test.ts`, `frontend/e2e/feedback.spec.ts`: 18-21.
- `cli/test/doctor.test.ts`: 22-31.
- `backend/test/maintenance.test.ts`, `frontend/e2e/maintenance.spec.ts`: 32-38. `backend/test/background-activity.test.ts`,
  `frontend/e2e/storage-and-background.spec.ts`: 39-43.
- `backend/test/health-watch.test.ts`: 44-51. `frontend/e2e/health-watch.spec.ts`: 46-48, 52-54.
- `backend/test/monitor.test.ts`: 55-60. `frontend/e2e/prod-parity.spec.ts`: 55, 57-60.

## Rejected

- **The tab reading the trace files on each poll**: up to 100 MB of NDJSON on the daemon's main thread.
- **t3code's native resource monitor binary**, **OTLP protobuf**, **a restart to apply an OTLP URL**.
- **Restarting the daemon to reclaim from Settings**: holding and pausing runs gives the same result.
- **Checking health from the page**: nothing would run with the tab closed.
- **Blocking a stale Alert**, **a one-Service Scan before Verify**, **a new Alert status for merged and waiting**,
  **checking out the deployed commit**.
