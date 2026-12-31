# Monitor: Scans, Alerts, Verification, Review and Fix

**Status:** current
**Screens:** Monitor (header, source tabs, toolbar, Alerts table, Alert drawer); the sidebar's Monitor count

The Monitor finds failing requests in the operator's log sources before customers report them. A Scan reads each connected log source with no model turn and keeps one Alert per failure across Scans and restarts. The operator starts a Verification, the agent checks the failure against the code and writes a Report, and only after the operator confirms it does a Fix run and the console open a pull request (ADR 0002). How each log source connects and reads is in [log-sources](log-sources.md).

## Behavior

### Scans

1. A Scan reads the failing logs of one log source over a window, with no agent turn (ADR 0005). Each source's reader is in [log-sources](log-sources.md). It reads every env the source has logs for, and logs with no env tag as the env `no env`. A failing log that names no Service is the Service `(no service)` of its env. Services and Routes it finds are created; existing ones are kept. A Service is one source, name and env.
2. `POST /scans` with no `connector` reads every connected log source and stores one Scan per source; the answer is the first. With no source connected it answers `connector_not_connected`. With a `connector` named, that Connector must be connected. When several sources are read, one that cannot start its read is stored as a `failed` Scan and the others go on.
3. The operator's Scan takes a window (any `ScanWindow`; the Monitor offers `15m`, `1h`, `4h`, `24h`, `7d`), the HTTP status codes and, when the body lists some, Service names. It reads, raises and clears for those Services and codes only. The Monitor never sends `services`. A scheduled Scan reads every code over its interval.
4. A Scan of one stored Service (`service_id`) reads only that Service, in its own source and env, over the window asked, else the Service's `check_interval`, else the Connector's `default_interval`. A `connector` that names another source is refused with `validation_failed`.
5. A Scan of some status codes clears only Alerts with those codes and writes no healthy Route results, since a Route quiet for those codes may still fail with others.
6. A Scan that hits a rate limit ends `rate_limited`; one that cannot reach the source ends `failed` with `upstream_failed`. Both leave every Alert as it was and keep the error code and message on the Scan.
7. A Scan that ends `ok` can carry `notes`: what it did not read in full (a cap, skipped lines, a group left unread) and, for a Local Setup, "Reading the Local setup". Notes are stored one to a line in `scans.error_message`.
8. `POST /scans/:id/cancel` on a running Scan answers 204. A Stop that lands while the source is being read ends the Scan `cancelled` and keeps nothing it read. A Stop after the read returned still answers 204, and the Scan ends `ok` with what it read. `invalid_state` when the Scan is not running.
9. A Route marked `ignored` raises no Alert, and its note shows with the Route. The Connector's ignore rules work the same way: a `route` rule's glob on the path raises nothing for a matching Route, and a `status_class` rule (`4xx`) leaves those codes out of every read.
10. A known Route absent from a Scan's logs gets an `ok` result with zero errors, for its trend.

### Schedule

11. Each log source runs on its own schedule from its Connector's `daily_scan_time` on a 6-hour grid: `24h` at that time, `12h` at that time and 12 hours later, `6h` at that time and every 6 hours after. A Service's `check_interval` overrides the Connector's `default_interval`. Each distinct interval runs once per slot as one Scan of every Service of that source on that interval. The job is `monitor-scan` for Datadog and `monitor-scan-<connector>` for the others.
12. A source that is down or not connected is skipped, and a slot that passed while it was not connected is not caught up. One source failing does not stop the others.
13. A slot that passed while the daemon was stopped runs once at start, however many were missed, but only for a job that has run before. The catch-up waits in the start-up queue, which opens 3 seconds after the port opens and runs two tasks at a time with a second of rest after each.

### Alerts

14. A Scan groups each Service's failing logs by HTTP status code, Route and masked message. A log with no request path hangs on the Service's blank Route, which the API shows as `route: null`. Each group is one Alert holding its log source, status code (none for a log read by level alone), severity, event count, `first_seen_at`, `last_seen_at`, the source query and up to 25 Samples, newest first. A new Fingerprint starts `open`.
15. Route identity: ids in a path fold into `:id` (`/orders/1042` and `/orders/1043` are one Route) before a Route is stored or fingerprinted.
16. Fingerprint: a hash of Service, Route, status code and the error signature (the most common masked message among the group's Samples, the newest winning a tie) with ids, numbers, timestamps and IP addresses masked. Every source but Datadog adds its own id, so one Service name and env in two sources are two Services and two Alerts. An Alert with no status code hashes without it.
17. A later Scan that sees the same Fingerprint adds its error count to the Alert's event count, moves `last_seen_at`, merges Samples and recomputes the severity from that Scan's window. It creates no second row.
18. Severity: `high` when one 10-minute bucket reaches the Connector's `rapid_errors_per_10m`; `medium` when errors per hour over the window reach `failing_errors_per_hour` and the code is 500 or more or a Sample is at level `emergency`, `alert`, `critical` or `error` (`fatal` too, outside Datadog); else `low`.
19. Samples keep their message, attributes and `tags` as the log source gave them.
20. Healthy sighting: a Scan that covers a Service writes `cleared_at` on each of its Alerts it did not see.
21. A resolved or dismissed Alert reopens as a regression when its `cleared_at` is newer than its last sighting and `resolved_at`, and a Scan sees it again. Its event count becomes that Scan's error count, its Samples keep only logs after `resolved_at`, `resolved_at` is cleared, `regression_count` goes up by one, Reports stay, and a dismissal Review is undone (no `undone` event). A resolved Alert seen with no healthy Scan between stays `resolved`, only `updated_at` moving.
22. A dismissed Alert that keeps failing stays dismissed and keeps updating its counts until 21 applies.
23. An open Alert no Scan has seen for 14 days is resolved by the console: `resolved_at` is its last sighting, `cleared_at` the time of the pass, and an `auto_resolved` event `{ not_seen_days, last_seen_at }` with actor `scan`. No WebSocket event is sent. The pass runs daily (`monitor-retention`, at UTC midnight, no catch-up) and after a Scan at most once an hour.
24. Each Alert carries `suspicious`: the first matching reason below, or null. It is computed when the Alert is listed or read, from the route path and the whole log line, case-insensitive, on the path as written and URL-decoded once and twice (`+` as a space; a path that does not decode is read as written). It hides, drops, ranks and stores nothing, and changes no severity or Fingerprint.
    - Path traversal (path only): `../`, `..\`, `%2e%2e`.
    - Known probe path (path only), by segment: `wp-admin`, `wp-login.php`, `wp-content`, `xmlrpc.php`, `.env` and `.env.*`, `.git`, `.aws`, `.ssh`, `.DS_Store`, `phpmyadmin`, `cgi-bin`, `eval-stdin.php`, `jmx-console` at any depth; `pma`, `shell`, `server-status`, `solr`, `boot.ini` as the first segment; `vendor/phpunit`, `etc/passwd`, `manager/html` as adjacent segments.
    - Injection attempt (path and log line): SQL `' or 1=1` (or `"`), `union select`, `union all select`, `information_schema`, `sleep(`, `pg_sleep(` or `benchmark(` followed by a digit; script `<script`, `javascript:`, `onerror=`; JNDI `${jndi:`, also with text between `${` and `jndi:`; template `{{7*7}}` (any two numbers); command `;cat /etc`, `| sh`, `| bash`, `$(` or a backtick pair around `cat`, `ls`, `id`, `whoami`, `uname`, `wget`, `curl`, `nc`, `sh`, `bash`, `ping`, `echo` or `sleep`.
    - Not matched: an ordinary error, a 401, 403 or 404 on a normal route, `admin` alone, `/api/admin/users`, `/wp`, `/wp-json/...`, `/api/server-status`, `union` or `shell` in prose.
25. Every status change writes an `alert_events` row with its actor (`scan`, `agent` or `operator`) in the same transaction.

### Lists and reads

26. `GET /alerts` answers a page of Alerts, highest severity first and newest `last_seen_at` first within one, without Samples or source query and with `log_line` cut to 300 characters. It lists those not `resolved` or `dismissed`; `scope=closed` lists only those, `scope=all` both, and `status` replaces the scope. `meta.counts` is the number of Alerts per severity over every filter but `severity`. An Alert seen again between two pages may show twice or be missed until the next refresh. `GET /alerts/overview` answers, per source that holds an open Alert, its open Alerts per severity for the picked codes and the names of its Services whose Scan is overdue, whatever the codes. `GET /alerts/:id` has every field.
27. `GET /alerts/summary` answers `{ open }`, the sidebar count: Alerts not closed, leaving out `open` Alerts with no status code.
28. Each Alert carries `last_scanned_at`, `scan_overdue` (no Scan has covered it, or none for more than two Check intervals) and `awaiting_prod_check` (resolved by a merged Fix and no Scan has read its Service healthy since). `waiting_since` is the time of the newest `verified`, `undone` or `abandoned` event while the Alert is `verified`.
29. `GET /monitor/envs` lists the env tags a source has logs for over the last 7 days, the Connector's `environments` first and marked `configured`, then `no env`. `connector` defaults to Datadog. Kept 10 minutes per source.
30. `GET /monitor/log-services` lists one source's Services with failing requests in a window, busiest first, with envs and count; `envs` and `codes` narrow it. `GET /monitor/status-codes` lists each code from 400 up with its count, busiest first. Both are kept 2 minutes. The Monitor asks only the second.

### Finding the code

31. A Service's code is its local Repo, else its Git URL. A Datadog Scan stores `git.repository_url` on a Service that has none when it looks like a Git host URL; other sources carry none. `PATCH /services/:id` sets or clears `repo_id`, `repo_url` and `check_interval`.
32. The code finder tries, first match wins, names compared without case or punctuation: an imported Repo of the Service's name; a git folder of that name next to an imported Repo, which it imports; the imported Repo whose tracked source holds the Service's Route paths (up to eight, cut before a dynamic segment, ignored Routes, tests and docs left out; the most Routes wins, and a tie stays unlinked unless one tied Repo's name contains, or is contained in, the Service's); a repository of that name on a connected Git host (Bitbucket workspace, GitHub login and its organizations, then owners of imported Repos), through `gh repo view`, `bkt` (list kept 5 minutes) or `git ls-remote` over SSH with no prompt. A Service name that is a path (it holds a slash or backslash, or is `.` or `..`) is looked up neither as a folder nor on a Git host.
33. After a Scan the finder runs in the background, two at a time, for each Service with neither a Repo nor a Git URL that it has not looked for in 7 days (`services.code_looked_at`). `POST /services/:id/code` runs it now and answers `{ service, found, tried }`. A Service with a Git URL goes through the first three steps and keeps its URL when none matches, answering `found: "url"` with an empty `tried`.

### Verification and Review

34. `POST /alerts/:id/verifications` on an `open` or `verified` Alert creates Report version + 1 in `running`, holding a copy of the Verify Trigger skill (`monitor-log-verify`), moves the Alert to `verifying` and answers 202. On `verifying` it is refused with `invalid_state`; on a Service with neither Repo nor Git URL with `service_unlinked`, before any Report exists.
35. The run happens in the Alert Session, in a scratch git worktree under `scratch/` in the data folder at the newest commit of the Repo's default branch on origin: first the Recheck, then one run of the Trigger skill, then the console's closing turn that writes the Report, asked again up to twice when the answer cannot be read. Each step is stored and sent as `verification.stepped`.
36. The first Verification makes the Alert Session (`sessions.alert_id`), named by the Alert's title on one line, cut at a word within 52 characters: a `repo` Session on the local Repo, or, with only a Git URL, an Anonymous Session that clones the URL with the operator's git credentials and no prompt, run with no project settings. A failed clone fails the Report with git's reason and deletes that Session.
37. A ready Report holds kind (`bug` or `improvement`), slug, root cause with file and line, proposed fix, optional replay and diff, and Markdown in the closing turn's sections, each finding marked verified, mocked or unverified. The file is written to the source Connector's `reports_folder` as `<first 8 of the Alert id>-v<version>.md`; a failed write leaves `markdown_path` null and the Report ready. The Alert moves to `verified`.
38. A failed run sets the Report `failed`, its steps kept, and returns the Alert to `open`, a `verified` one included. The scratch worktree goes when the Report is ready or failed.
39. The agent's brief names the Alert's log source and the tool it may read more logs with ([log-sources](log-sources.md)). An Alert of any source but Datadog is told to use no `pup` and no Datadog MCP Server.
40. `POST /alerts/:id/review` on a `verified` Alert with a ready Report: `confirmed` with a `kind` creates a Review and a Fix and moves the Alert to `fixing`; `dismissed` with `kind: null` creates a dismissal and moves it to `dismissed`. Anything else is `invalid_state`. A Fix makes no Jira issue.
41. `DELETE /alerts/:id/review` undoes a dismissal and returns the Alert to `verified`; any other Review is `invalid_state`.
42. In an Alert Session, a message from the operator whose whole text is `go`, `yes`, `start`, `do it` or `ok` (any case), sent while the Alert is `verified`, confirms it with the latest ready Report's kind. It starts no run and answers 202 as a send does. In any other state, or queued before that Report was ready, it is an ordinary message.

### Fix

43. A Fix runs in the Alert Session with a copy of the Fix Trigger skill (`monitor-log-fix`) taken at confirmation, through `branch`, `steps` (shown as Skill) and `pr`. Every run, a retry included, starts with a Recheck.
44. `branch` checks out `fix/<report slug>` (`fix/fix` with no slug), cut from the newest commit of the default branch on origin, or the local branch when origin cannot be reached. `steps` is one run of the Trigger skill on it. In `pr` the agent commits and ends with a JSON block holding the description, or says in plain words why the Fix cannot go on; any other answer fails the stage. The console pushes the branch to `origin` and opens the pull request through `gh`, `glab` or `bkt`, titled with the Alert's title. A branch with no commit beyond its base opens nothing, and the Fix fails with the agent's reason.
45. A failure leaves the Fix `failed` at that stage and the Alert in `fixing`. `POST /fixes/:id/retry` continues from the failed stage; at `steps` the skill run starts over. An open pull request is not opened twice. `fix_advanced` is written only when the stage changes.
46. When the pull request opens, the Fix stores its number and URL and the Alert becomes `pr_open`.
47. Every 5 minutes (`monitor-pr-watch`) and on each pull request refresh, the daemon reads the pull request of every `pr_open` Fix through the Git host adapter, using the Repo's remote or the Service's Git URL. Merged: the Alert becomes `resolved` (`resolved` event, actor `operator`). Closed unmerged: the Fix becomes `abandoned`, the Review is undone and the Alert returns to `verified`.
48. `POST /fixes/:id/cancel` on a `running` or `failed` Fix with no pull request stops its run so no further stage or turn starts. When the Session's checkout is on the Fix branch, uncommitted changes go on the git stash; an Anonymous Session's clone checks out the default branch, and a `repo` Session's worktree checks out the base commit detached. The Fix branch is deleted, the Fix becomes `abandoned`, the Review is undone (`alert.reviewed` with `undone`) and the Alert returns to `verified` with an `abandoned` event. Refused with `invalid_state` while already cancelling or with a pull request; `upstream_failed` when git refuses.

### Restarts and retention

49. On daemon start a `running` Scan becomes `failed` with `interrupted`; a `running` Report becomes `failed` with `interrupted`, its steps kept and its Alert moved as in 38; a `running` Fix becomes `failed` at its stage. No scratch worktree stays.
50. Scans, their Route results and Alert events older than 30 days are deleted in batches (200 rows or 50 Scans, 25 ms apart), daily and after a Scan at most hourly. The newest `ok` Scan that read each Service, and the newest that read it for every code, stay, so Freshness and Route state hold. Events of an Alert in `verifying`, `verified`, `fixing` or `pr_open` stay. The Action Log is never touched.

### The Monitor screen

51. With no log source connected and no Service stored, the Monitor shows the five source logos and "Connect Datadog, OpenTelemetry logs, CloudWatch logs, Loki logs or New Relic logs in Integrations." A Connector in `checking` or `off` counts as neither connected nor down. While Connectors and Services load it reads "Reading the Monitor…".
52. Otherwise it is a header, a row of source tabs, a toolbar and one Alerts table, with the picked Alert in a drawer. `?alert=<id>` keeps the drawer open across Back and reload; an id that answers 404 picks nothing. `?service=` is ignored.
53. Header: title, one status sentence, range buttons (`24h` first), the `HTTP` status picker and "Scan · 24h". The row wraps only when too narrow. The range scopes the status-code read and the Scan; it does not filter the table.
54. Status sentence, for the sources in view, on one line: "All 5 sources scanned · last Scan 6h ago", or "Last Scan 6h ago" for one source; "Scanning Loki" while running; "No Scan yet" (with "for X and Y" past one source) when none scanned ok and none runs. Red parts: "Scan failed for Datadog", "Scan stopped for Loki", "Loki is down", "Scan overdue for apis and zeta" (three or more read "3 Services"). Amber: "Loki and New Relic left notes". With a red or amber part the sentence is a button; its box gives each source's reason ("The last Scan hit a Datadog rate limit.", "could not read", "was stopped", then "Last good one 2h ago." or "No good Scan yet."), a down source's check reason, the notes and the overdue Services. Esc or a click outside closes it. A refused Scan request shows its error beside the sentence. The overdue list does not follow the picked codes.
55. Status picker: "400+" or the picked codes. It lists the codes of the sources in view (one code from several sources adds up) under "4xx · client errors", "5xx · server errors" and "Other codes", each class with a checkbox and a fold arrow, and "Every code from 400 up" on top. Ticking every code equals every code; the last ticked code cannot be unticked. States: "Reading status codes…", "No log source is connected.", "Could not read status codes:" with the reason, "No failing requests in this range."
56. Scan button: reads the sources in view (the open tab's source, else every connected one), over the range and codes, naming no Service. Disabled with no source connected, while the request is in flight or while a Scan in view runs, with the reason on hover. While running it reads "Scanning…" with a spinner and a Stop button that cancels every running Scan in view.
57. Source tabs: "All sources", then one per source that is connected, down or holds Alerts. A tab shows the logo and name, open counts per tier (red High, amber Medium, grey Low) or "No open Alerts", and one state line: "Last Scan 3m ago", "Scanning…", "Last Scan failed", "Last Scan stopped", "No Scan yet", or the down reason ("Not answering" with none). Down, failed or stopped carries a red dot and red text; notes carry an amber mark showing them on hover. "All sources" shows every source's counts and "N of M ok", where only down sources count as not ok. The pick limits the table, the codes and the Scan button. Tabs scroll sideways when narrow.
58. Toolbar: the severity switch ("Needs attention" for High and Medium, the default; All; High; Medium; Low, each with its count), the search, the Suspicious chip and the Closed switch, and at the right "12 logs · 24h · HTTP 400+". The search keeps Alerts where every word sits in the Route, log line (first 300 characters), title, code, Service, status or Suspicious reason, any case, and the word `suspicious` matches every badged Alert. It takes up to 200 characters and reads 200 ms after the last key. Counts are those of the whole list, read or not, and follow the search, the chip and Closed.
59. An Alert with no status code shows while no codes are picked; with codes picked an Alert shows only when its code is picked.
60. Table: one row per Alert, highest tier first, newest sighting first within a tier: severity, the Route (method and path, else the title), the Suspicious badge (reason on hover), a status chip when not `open`, the log's first line, a freshness warning ("last scanned 9h ago · a Scan was missed" or "never scanned"), "Merged, not yet seen healthy in prod", the Service, the code badge (amber 4xx, red 5xx, name on hover), the source logo, `×count`, the Route's trend (error counts of its last Scans) and last seen. Below 1180 px the Service and trend columns drop. Rows are read and drawn 100 at a time with "Show 100 more · 100 of 1240", which holds a spinner while it reads and shows the reason beside it when a page could not be read; a click reads that page again. A new tier, source, Closed, Suspicious, code or search starts at 100, and the last rows stay until the new ones are read. The open Alert stays drawn past the rows read, unless a search is typed.
61. On "Needs attention", once every page is drawn, "Show 8 Low alerts · failing below the Medium threshold" opens the Low tab. With Closed on, resolved and dismissed Alerts sit among the open ones, in the same order and pages.
62. Table states: "Reading Alerts…", "Could not read Alerts:" with the reason, and empty "No logs yet. Scan the last 24h.", "No logs match “<words>”.", "No suspicious logs." or "None here.".
63. Drawer: opens at 580 px over the right of the table; dragging its left edge (or arrow keys, 32 px) resizes it between 380 px and the container less 200 px, and a double click resets it. The width is not kept and the drawer opens on Overview. Esc (unless a menu inside is open), the close button or a click on the dimmed table closes it.
64. Drawer header: severity, Suspicious badge, source, status, "regression ×N", "waiting since" while `verified`, the freshness and merge notes, the title, Service, env and Route (or "no HTTP route"). Tabs: Overview, Samples (with count), Query, History (with count).
65. Overview: the four steps (Link code, Verify, Review, Fix & PR) with the current one marked, the Code card, stats (events, status, first seen, last seen), the log line, the Report panel, a dismissal note with Undo, and the Fix progress. Samples lists Samples with a search on level and message; a click opens one as JSON in a dialog. Query holds the source query as the source reads it (the Datadog query, or a line such as `service api, env prod, 500 POST /orders`) with a copy icon. History lists events oldest first with the actor.
66. Footer: the next action. "Verify with agent" (greyed with the reason until the Service has code), "Verify again" on a `verified` Alert or after a failed Report, the Review buttons once verified. After a click an agent button greys with a spinner ("Starting the agent…") until the run's status returns, and stays "Agent verifying…" while `verifying`. Buttons name what they do, never a skill.
67. Code card: the local Repo picker. With no Repo it runs the code finder once per Service per page load, then reads "No imported Repo serves <service>'s Routes. Pick the local Repo with its code." With neither Repo nor URL it lists where it looked ("Where it looked (N)") with Look again; a Datadog Service gets a hint about the `git.repository_url` tag.
68. Report panel: "Followed <skill>" with its source tag; while running, the path of the skill run and "Write the Report", Stop and the elapsed time; when ready, the Recheck and prod version notes, the Markdown drawn, then diff, replay and agent steps folded, and where the file was saved. A failed Report reads "The Verification did not finish" with its reason, its steps and Verify again. A version picker (`v2 · ready`) shows with several versions. "Open the Session →" opens the Alert Session.
69. Review, while `verified`: Fix with agent (the Report's kind), Fix as the other kind, and Dismiss, with a line saying where the Fix runs (a Session on the local Repo, or an Anonymous Session with a clone) and what it does. A dismissed Alert says it is checked again at the next Scan, with Undo.
70. Fix progress: status, elapsed time and "Followed <skill>", then a path of Branch, Skill and Pull request nodes under a bar counting stages passed. Done is ticked, running turns and reads "In progress", failed is crossed and reads "Failed" with the error and "Retry from <stage>". Each node shows what it made (branch, PR link), with "Committing, pushing and opening the PR…" while it runs. "Open the Session →" with Stop beside it while running, and Cancel Fix while running or failed before a pull request; its dialog says what is undone, with "Keep it" and "Cancel the Fix".
71. Remembered view: the browser keeps the source tab (`monitor.source`), severity switch (`monitor.tier`), Closed, Suspicious, the search, rows drawn per view, each Alert's picked Report version, the range and the codes.

## Settled

- **One Alert per Fingerprint**: `UNIQUE` on `alerts.fingerprint`. Repeats update one row, so "waiting since" and the history hold.
- **Fixed reads, agent judgement** (ADR 0005): Scans, the Recheck and the pull request watch call no model; Verification and Fix are agent runs.
- **Datadog Fingerprints carry no source**: adding it would reopen or duplicate every Datadog Alert.
- **Status stored on the Alert**: `alert_events` records how it got there; deriving status from events would aggregate on every list.
- **Event count**: the sum of each Scan's error count. Scan windows equal the interval, so they do not overlap.
- **`(no service)`**: one name for every failing log with no service attribute, per env, since nothing tells two apart.
- **No status code shows by default**: "HTTP 400+" covers an error-level log with no code; picking codes narrows to Alerts that have them.
- **Suspicious and the search run in code**: both read decoded text, which SQL cannot.
- **Suspicious errs on not matching**: a false badge is noise, a missed one costs nothing since the Alert is read anyway. Traversal and probe rules read the path only ("Cannot find module ../utils" is an application error). `sleep(` needs a digit and `$(` needs a known command, so `$(document)` and code in messages stay unbadged. Nothing is stored, so a rule change applies at the next list.
- **Scratch worktree**: a Verification never touches the operator's checkout, branch or uncommitted work.
- **Skill copy**: a Report and a Fix keep their Trigger skill (name, description, instructions) as copied at start, so a later console version changes no running or finished job.
- **Code source**: the local Repo wins over the Git URL. The finder asks Git hosts only for the exact name; the operator's pick overrides it.
- **Alert sources**: `scan` is the only one written; `datadog`, `sentry` and `slack` are kept for a later ingestion source.
- **Trend**: the error counts of a Route's last Scans, not an hourly series.
- **One drawer, no Services column**: four columns do not fit a window about 1000 px wide, and the Scan controls belong beside the logs they read.

## Not required

- **Exact counts under overlap**: two Scans of one Service at once can both add their counts.
- **Datadog past 1000 logs**: a Datadog Service is grouped from its newest 1000 failing logs, so its counts and peaks are a floor, with no note.
- **Refreshing Samples**: Samples are kept as read; the source may drop the logs later.
- **Clones**: an Anonymous Session's folder stays after the Session is deleted.
- **Cross-source merging**: one failure seen by two sources stays two Alerts, each naming its one source.
- **Ignoring a Route from the drawer**: Routes already ignored stay ignored; the Alert offers no way to add one.
- **A burst rule, a user-agent rule or an editable Suspicious rule.**
- **Live tailing**: logs are as fresh as the last Scan, and Freshness says so.

## Safety

- The console clones a Git URL only for a Verification the operator starts. The console, not the agent, pushes the Fix branch and opens its pull request; nothing merges it (ADR 0002).
- A Verification works in the scratch worktree. Its brief tells it to write files and run commands there only, where the Trigger skill allows, reproducing with mocks and reading databases only. Connections give it what their Access Level allows, and its commands run as the operator with no sandbox (ADR 0006).
- The agent cannot set an Alert's status; only the Verification, Review and Fix flows do.
- The Suspicious rule reads text the Alert already holds and sends nothing.

## Database

Tables in `backend/src/db/schema.ts`: `services`, `routes`, `scans`, `scan_route_results`, `alerts`, `alert_samples`, `alert_events`, `reports`, `reviews`, `fixes`, plus `sessions.alert_id`. Columns a reader would not guess:

- `services.connector`, `scans.connector`, `alerts.connector`: a `LogSource`, validated in code with no `CHECK`, so a new source needs no table rebuild. `UNIQUE (connector, name, env)` on `services`.
- `services.repo_url`: Git URL from `git.repository_url` or the operator. `services.code_looked_at`: when the finder last found nothing.
- `scans.envs`, `scans.status_codes` (empty: every code from 400 up), `scans.services` (null: every Service): JSON arrays. `scans.error_message`: why it failed, or on an `ok` Scan its notes one to a line.
- `alerts.http_status`: null for a log read by level alone. `alerts.cleared_at`: the latest covering Scan that did not see it.
- `alert_samples`: one row per Alert, apart from `alerts` because Samples are most of an Alert's bytes and no list reads them. `source_query`: Datadog's query string, or a JSON filter for the others. `samples`: JSON array, at most 25.
- `scan_route_results`: `WITHOUT ROWID`, stored by Route with the newest result first, so a Route's state and trend are one short read. Drizzle cannot say so; the migration does.
- `reports.skill`, `fixes.skill`: the Trigger skill copied at start. `reports.scratch_path`: null once removed. `reports_one_running_idx`: one running Report per Alert. `reviews_one_active_idx`: one live Review per Report.

| Enum | Values |
| ---- | ------ |
| `ScanWindow` | `15m`, `1h`, `4h`, `6h`, `12h`, `24h`, `7d` |
| `CheckInterval` | `24h`, `12h`, `6h` |
| `ScanTrigger` | `schedule`, `operator` |
| `LogSource` | `datadog`, `otel_logs`, `cloudwatch_logs`, `loki_logs`, `new_relic_logs` |
| `ScanStatus` | `running`, `ok`, `failed`, `rate_limited`, `cancelled` |
| `RouteState` | `ok`, `failing`, `rapid` |
| `AlertSource` | `scan`, `datadog`, `sentry`, `slack` |
| `Severity` | `high`, `medium`, `low` |
| `AlertStatus` | `open`, `verifying`, `verified`, `fixing`, `pr_open`, `resolved`, `dismissed` |
| `AlertEventKind` | `detected`, `regressed`, `verification_started`, `verified`, `verification_failed`, `confirmed`, `dismissed`, `undone`, `ticket_created` (old Fixes only), `fix_advanced`, `pr_opened`, `resolved`, `auto_resolved`, `abandoned` |
| `AlertActor` | `scan`, `agent`, `operator` |
| `RunStatus` | `running`, `ready`, `failed` |
| `ReportKind` | `bug`, `improvement` |
| `ReviewDecision` | `confirmed`, `dismissed` |
| `FixStage` | `branch`, `steps`, `pr` |
| `FixStatus` | `running`, `done`, `failed`, `abandoned` |

## API

Errors: `not_found` (404), `invalid_state` (409), `service_unlinked` (409), `connector_not_connected` (409), `validation_failed`, `rate_limited` (429), `upstream_failed` (502), `folder_not_found` (422). `interrupted` is a Scan `error_code` and a Report or Fix `error_message`, not an error code.

`Alert` (list items omit `samples`, `source_query`, `latest_report`, `review`, `fix`; `log_line` cut to 300):

```json
{ "id": "uuid", "route": { "id": "uuid", "method": "GET", "path": "/orders/:id" } | null,
  "service": { "id": "uuid", "name": "api", "env": "prod", "repo_id": "uuid|null", "repo_url": "string|null" },
  "connector": "LogSource", "fingerprint": "string", "http_status": 500 | null, "source": "scan",
  "severity": "high", "status": "open", "title": "string", "log_line": "string", "event_count": 0,
  "first_seen_at": "iso", "last_seen_at": "iso", "resolved_at": "iso|null", "regression_count": 0,
  "waiting_since": "iso|null", "session_id": "uuid|null", "suspicious": "string|null",
  "last_scanned_at": "iso|null", "scan_overdue": false, "awaiting_prod_check": false,
  "source_query": "string", "samples": [{ "id": "", "timestamp": "", "status": "error", "message": "", "attributes": {}, "tags": [] }],
  "latest_report": "Report|null", "review": "Review|null", "fix": "Fix|null" }
```

`Report`: `id`, `alert_id`, `version`, `status`, `kind`, `slug`, `steps` (`[{ kind: step|command|output|error|warning|result, text }]`), `replay`, `root_cause`, `proposed_fix`, `diff`, `markdown`, `markdown_path`, `error_message`, `created_at`, `started_at`, `finished_at`, `skill`. `Review`: `id`, `report_id`, `decision`, `kind`, `decided_at`, `undone_at`. `Fix`: `id`, `review_id`, `session_id`, `stage`, `status`, `branch`, `pr_number`, `pr_url`, `error_message`, `started_at`, `finished_at`, `skill`.

| Route | Body or query | Answer |
| ----- | ------------- | ------ |
| `GET /services` | `env?` | Services with `connector`, `routes` (each with `state` and `trend` of the last 7 Scans, oldest first), `open_alert_count`, `last_scan_at` |
| `PATCH /services/:id` | `{ repo_id?, repo_url?, check_interval? }` | Service; `repo_url` must look like a Git URL |
| `POST /services/:id/code` | | 200 `{ service, found: "repo"\|"url"\|null, tried: string[] }` |
| `PATCH /routes/:id` | `{ ignored?, note? }` | Route |
| `GET /scans` | `service_id?` | the 100 newest |
| `GET /scans/:id` | | Scan with `results: [{ route_id, error_count, state }]` and `notes` |
| `POST /scans` | `{ service_id: uuid\|null, connector?, window?, envs?, services?, status_codes? }` | 202 the first Scan in `running` |
| `POST /scans/:id/cancel` | | 204 |
| `GET /monitor/envs` | `connector?` | `[{ name, configured }]` |
| `GET /monitor/log-services` | `connector?, window?, envs?=a,b, codes?=401,500` | `[{ name, envs, errors }]` |
| `GET /monitor/status-codes` | `connector?, window?` | `[{ code, count }]` |
| `GET /alerts` | `status?, service_id?, severity?=high,medium, connector?, codes?=500,502, suspicious?=true, q?, scope?=active\|closed\|all, limit?` (default 50, at most 200)`, cursor?` | `Alert[]`; `meta` is `{ next_cursor, counts: { high, medium, low } }` |
| `GET /alerts/overview` | `codes?` | `[{ connector, counts, overdue }]` |
| `GET /alerts/summary` | | `{ open }` |
| `GET /alerts/:id` | | `Alert` |
| `GET /alerts/:id/events` | | events, oldest first |
| `GET /alerts/:id/reports` | | every Report version |
| `GET /reports/:id` | | `Report` |
| `POST /alerts/:id/verifications` | | 202 `Report` |
| `POST /alerts/:id/review` | `{ decision: confirmed\|dismissed, kind: ReportKind\|null }` | 200 `Review` with `fix` on confirm |
| `DELETE /alerts/:id/review` | | 204 |
| `GET /fixes/:id` | | `Fix` |
| `POST /fixes/:id/retry` | | 202 `Fix`; `invalid_state` unless `failed` |
| `POST /fixes/:id/cancel` | | 200 `Fix` |

WebSocket, server to client (schemas in `shared/src/ws.ts`):

| Event | Payload | When |
| ----- | ------- | ---- |
| `scan.started` | `{ scan_id, service_id\|null }` | A Scan row is created |
| `scan.finished` | `{ scan_id, status, error_code\|null }` | A Scan ends, restart recovery included |
| `alert.detected` | `{ alert_id, severity, route\|null }` | A Scan creates an Alert |
| `alert.updated` | `{ alert_id, event_count, last_seen_at }` | A Scan changes an Alert's counts |
| `alert.regressed` | `{ alert_id, regression_count }` | A resolved or dismissed Alert reopens |
| `verification.stepped` | `{ report_id, index, step: { kind, text } }` | A Report step is stored |
| `alert.verified` | `{ alert_id, report_id, status: ready\|failed }` | A Verification ends |
| `alert.reviewed` | `{ alert_id, decision: confirmed\|dismissed\|undone }` | Confirm, dismiss, undo, a pull request closed unmerged, a cancelled Fix |
| `fix.advanced` | `{ fix_id, alert_id, stage, status, pr_number\|null }` | A Fix changes stage or status |
| `alert.resolved` | `{ alert_id }` | A merged pull request resolves an Alert |

## Tests

- `backend/test/monitor.test.ts`: 1 to 23, 25 to 50, the Datadog Scan and the per-source suites.
- `backend/test/monitor-no-service-{datadog,otel,loki}.test.ts`: `(no service)` in 1 and the Datadog, Log folder and Loki readers.
- `backend/test/suspicious.test.ts`: the rule in 24. `backend/test/monitor-suspicious.test.ts`: 24 on list and detail, severity and Fingerprint unchanged.
- `backend/test/datadog-groups.test.ts`: 14 to 16 and 18 grouping, the 10-minute peak, 25 Samples, the Git URL tag.
- `backend/test/monitor-sessions.test.ts`: 36, one Alert Session per Alert, and the Trigger skill each turn gets.
- `backend/test/scheduler.test.ts`: 11 to 13. `backend/test/log-setups.test.ts`: the Local setup note in 7. `backend/test/perf-budget.test.ts`: the `/alerts` payload size.
- `frontend/e2e/monitor-lists.spec.ts`: 52 to 62 (no Services menu, `?service=` ignored, no-code Alerts, Needs attention and the Low row, Scanning and Stop, source pick and reload, the code picker, status sentence and tabs, Query text, Suspicious badge, chip and search, pages of 100, a page that could not be read, Closed in order, the open Alert past the rows read, tab counts).
- `frontend/e2e/triggers.spec.ts`: 66, 68 and 70 (Followed, Verify again, Fix stages, Retry, Cancel Fix, Stop). `frontend/e2e/prod-parity.spec.ts`: the freshness and merge notes in 60 and 64. `frontend/e2e/session-links.spec.ts`: an Alert Session links its Alert.
- Not pinned by a test: the drawer's width, resize and close (63), the footer (66), row paging and "Load older" (60, 61), the count line (58), "N of M ok" (57) and the load, empty and error states (51, 62).

## Rejected

- **One Alert per Scan**: the same failure would come back as a new card every day and restart "waiting since". Sentry and PagerDuty group repeats under one key.
- **Only the source query and trace ids**: nothing to read once the source drops the logs, and the replay has no source.
- **Route aggregates only**: logs from workers and jobs carry no method or path.
- **Scans as agent runs**: a model turn per Scan costs tokens and reads the same data differently (ADR 0005).
- **The agent searches Git hosts for the code**: a model guess can pick the wrong repository.
- **A Services menu that limits the Scan**: not every system logs a Service name, and a pick followed the operator across tabs.
- **A split Scan button**: the source tab already says what a Scan reads.
