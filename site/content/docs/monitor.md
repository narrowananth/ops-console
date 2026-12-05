# Monitor and Playbooks

Monitor is where the agent starts from a failure and ends at a pull request, with you deciding in between.

Monitor shows one tab per connected log source after All sources, each with its open Alerts by tier. The alerts table lists Alerts with a search, a Closed switch and a Suspicious filter, and an Alert opens in a drawer with its Samples, Reports and Fix. Pick a range, and the HTTP status codes if you want fewer than 400 and up, then press Scan. A Scan reads every failing log of the sources in view, whether or not the log names a Service. A log with no Service name is the Service `(no service)`. Loki logs and OpenTelemetry logs read the [setup](/docs/connectors/#local-and-prod-setups) that is active, Local or Prod.

## From log line to pull request

1. **Scan.** The console scans the failing logs, a status of 400 or more or an error level, on a check interval, through Datadog, from an OpenTelemetry [Log folder](/docs/connectors/#opentelemetry-logs), from [CloudWatch Log groups](/docs/connectors/#cloudwatch-logs), from [Loki](/docs/connectors/#loki-logs) or from [New Relic](/docs/connectors/#new-relic-logs), and raises an Alert for each kind of failure. An Alert has a fingerprint, a severity and a route.
2. **Verification.** You start one. The agent tries to explain the Alert from the code, in a scratch copy: it follows the log through the code, replays the request, tests with mock data when it can, and cross-checks your Connections.
3. **Report.** The Verification ends in a Report: the steps, the replayed request and its result, the root cause and the proposed fix.
4. **Review.** You confirm the Report as a bug or an improvement, or dismiss it. A dismissal can be undone.
5. **Fix.** After you confirm, the agent works on a branch. By default that means a code change, mocked tests, the full test suite and a diff review. If Jira is connected and the Playbook asks for one, it makes a Ticket first.
6. **Pull request.** The console pushes the branch and opens the pull request. A merged pull request resolves the Alert. You merge it yourself.

An open Alert that no Scan has seen for 14 days is resolved by the console. A Verification works in a scratch copy at the newest commit of the branch your Playbook names, and the scratch copy is removed when the Report is ready.

## Suspicious Alerts

An Alert whose route or log line looks like an attack probe carries a Suspicious badge, and its tooltip gives the reason. Examples are a request for `wp-login.php` or `.env`, a `../` path traversal and an SQL injection string. The badge is a label only. It hides nothing, changes no severity and changes no Fingerprint, so you read the Alert like any other. The Suspicious filter in the table toolbar keeps only the Alerts that carry it, and the search matches the word `suspicious`.

## Playbooks

A Playbook holds the rules and ordered steps the agent follows when a Trigger starts it, the Skills it holds, the branches Verify and Fix read from, and whether a Fix makes a Ticket.

- **Triggers** are the places that start the agent: Verify and Fix in Monitor, and Review PR, Check reply, Address comments, Reply in thread and Session message on the Sessions and Pull requests pages.
- **Built-in Playbooks** run until you attach your own. They are read-only. New Playbook gives you an editable copy.
- **Steps** can be marked scratch copy, so a step like running the tests happens away from your checkout.
- **Skills** are instructions the agent can load. The console ships built-in skills, and you can add your own or use a project's.

Whatever the Playbook, the console fetches origin before every run and tells the agent to work from the newest production branch.

## Agent runs

The Agent runs page lists every run with its health (on track, slow, needs you, failed or stopped), why it is slow or ended, where its time went and every call it made. It has the Running tray's controls, the message queued behind a run and desktop alerts. Two more views sit beside Runs:

- **Insights** adds up the runs that ended in a range: how many, how they ended, how long they took, tokens and cost, split by account, model, Repo, tool and subagent type.
- **Failures** lists every failed run and failed subagent from the last 90 days, newest first, each with its failure class (usage limit, signed out, provider error and so on) and exact error, and a link to its Session.
