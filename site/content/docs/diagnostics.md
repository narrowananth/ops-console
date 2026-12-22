# Diagnostics

Look inside the console when something is slow or failing: the daemon's log, its traces, CPU and memory, the processes it started, and a check of the whole install.

## Settings › Diagnostics

The tab links Insights and Failures for agent runs, then shows:

| Section | Shows |
| ------- | ----- |
| Daemon log | The latest 2,000 log lines since the daemon started, live, filtered by level. Pause stops the tail |
| Daemon errors | The latest 20 failed requests, runs and Scans, and the most common failures |
| Trace spans | Each API request, agent run and Scan since the daemon started, the latest 5,000: counts, the busiest and the slowest |
| Resources | CPU and memory of the daemon and every process it started, over 5, 15 or 60 minutes, with the 20 busiest processes |
| Child processes | The daemon and every process under it as a tree: agents, MCP Servers, terminals and helpers |
| OTLP export | Send spans and log lines to an OpenTelemetry collector of your own |

Stored secrets in log lines read `[redacted]`. Process command lines stay on your machine; the tab shows names only.

## Stop a process

Each child process has Interrupt (`SIGINT`, so it can clean up) and Stop (`SIGKILL`). Windows has Stop only. The console signals only processes it started.

## OTLP export

Paste a URL for traces and one for logs (OTLP over HTTP, JSON) and Save. The daemon sends every 10 seconds, and the section shows what was sent, failed and dropped. Test sends an empty export and says whether the collector accepted it.

Nothing is sent anywhere until you set a URL. Put an API key in `OPS_CONSOLE_OTLP_HEADERS`, never in the URL. These variables override what you saved:

| Variable | Does |
| -------- | ---- |
| `OPS_CONSOLE_OTLP_TRACES_URL`, `OPS_CONSOLE_OTLP_LOGS_URL` | Where traces and logs go |
| `OPS_CONSOLE_OTLP_HEADERS` | Headers for those URLs |
| `OTEL_EXPORTER_OTLP_ENDPOINT` and its `_TRACES_` and `_LOGS_` forms | The OpenTelemetry standard endpoints |
| `OTEL_SDK_DISABLED=true` | Turns export off |

Set them in `service.env` (see [Background work](/docs/maintenance/#service-env)).

## From the command line

- `ops-console logs` follows the whole log.
- `ops-console trace summary` lists the busiest spans in the trace files, with p50, p90 and the longest. `--since 30m` keeps the last half hour. The files are in the data folder's `traces` folder.
- `ops-console doctor` checks the Service manager, the data folder, the database, the free disk and the port, and offers repairs.
- `ops-console status --json` prints the console's state for a script.

See [CLI and files](/docs/cli/) and [Troubleshooting](/docs/troubleshooting/).
