# Monitor and Triggers

Monitor is where the agent starts from a failure and ends at a pull request, with you deciding in between.

Monitor shows one tab per connected log source after All sources, each with its open Alerts by tier. The alerts table lists Alerts with a search, a Closed switch and a Suspicious filter, and an Alert opens in a drawer with Overview, Samples, Query and History tabs. Overview holds the Report and the Fix. Pick a range, and the HTTP status codes if you want fewer than 400 and up, then press Scan. A Scan reads every failing log of the sources in view, whether or not the log names a Service. A log with no Service name is the Service `(no service)`. Loki logs and OpenTelemetry logs read the [setup](/docs/connectors/#local-and-prod-setups) that is active, Local or Prod.

## From log line to pull request

1. **Scan.** The console scans the failing logs, a status of 400 or more or an error level, on a check interval, through Datadog, from an OpenTelemetry [Log folder](/docs/connectors/#opentelemetry-logs), from [CloudWatch Log groups](/docs/connectors/#cloudwatch-logs), from [Loki](/docs/connectors/#loki-logs) or from [New Relic](/docs/connectors/#new-relic-logs), and raises an Alert for each kind of failure. An Alert has a fingerprint, a severity and a route.
2. **Verification.** You start one with Verify with agent. The agent tries to explain the Alert from the code, in a scratch copy: it follows the log through the code, replays the request, tests with mock data when it can, and cross-checks your Connections.
3. **Report.** The Verification ends in a Report: the evidence, the replayed request and its result, the root cause and the proposed fix. If it fails, Verify again runs it from the start.
4. **Review.** Fix as bug or Fix as improvement confirms the Report as that kind and starts the Fix in one press. Dismiss sets the Alert aside with no Fix; you can undo it, and a new failure after a healthy Scan reopens it.
5. **Fix.** After you confirm, the agent works on a branch, `fix/<slug>`, made from the newest commit of the Repo's default branch. It changes the code, writes mocked tests, runs the full test suite and reviews the diff. If the agent cannot fix it, it commits nothing and the Fix fails with its reason. Retry starts again from the failed stage, and Cancel Fix sends the Alert back to Review.
6. **Pull request.** The console pushes the branch and opens the pull request. A merged pull request resolves the Alert. You merge it yourself.

An open Alert that no Scan has seen for 14 days is resolved by the console. A Verification works in a scratch copy at the newest commit of the Repo's default branch on origin, and the scratch copy is removed when the Report is ready.

## Suspicious Alerts

An Alert whose route or log line looks like an attack probe carries a Suspicious badge, and its tooltip gives the reason. Examples are a request for `wp-login.php` or `.env`, a `../` path traversal and an SQL injection string. The badge is a label only. It hides nothing, changes no severity and changes no Fingerprint, so you read the Alert like any other. The Suspicious filter in the table toolbar keeps only the Alerts that carry it, and the search matches the word `suspicious`.

## Triggers

Triggers are the places that start the agent: Verify with agent and Fix in Monitor, and Review PR, Check reply, Address comments, Reply in thread and Session message on the Sessions and Pull requests pages. Each of the first five runs one Trigger skill in one run. The skill holds the steps of the work in order; the console keeps the brief, the closing turn, and every push and post.

- **Trigger skills** ship with the console: `monitor-log-verify`, `monitor-log-fix`, `pr-review`, `pr-reply-check` and `pr-comments-address`. They are read-only, and each Trigger always runs its own. A Trigger's run loads no pack skill and none of yours. On the Skills page, Discover lists them with the Ops Console pack's skills, each tagged with the button that runs it.
- **Nothing to set.** Verify and Fix read the code from the Repo's default branch, and a Fix makes no Jira issue. Your own skills run from a Session message.
- **Re-runs** start over: Verify again for a Verification, and Retry on a Fix's failed stage.

Whatever the Trigger, the console fetches origin before every run and tells the agent to work from the newest production branch.

## Agent runs

The Agent runs page lists the runs going now and the ones that ended unfinished, with tabs All, On track, Slow, Needs you and Ended. Each run shows its health (on track, slow, needs you, failed or stopped), why it is slow or ended, where its time went and every call it made. It has the Running tray's controls, the message queued behind a run and desktop alerts. With nothing running, the summary at the top is one line. Under the runs:

- **Insights** adds up the runs that ended in a range: how many, how they ended, how long they took, tokens and cost. Each figure shows how it moved from the range before and a line per day. Runs per day, cost by model, the busiest Repos, tools by calls and the latest failures come next, then every split by account, model, Repo, tool and subagent type.
- **Failures** opens from a failure count, See all or a part of the Failed tile, in place of Insights. It lists the failed runs and failed subagents of a range, Today, 7 days (the default), 30 days or 90 days, newest first, with filters for account, class, subagent type and source, each with its failure class (usage limit, signed out, provider error and so on) and exact error, and a link to its Session.
