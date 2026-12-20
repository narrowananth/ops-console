# Monitor and Fix

Monitor scans your logs for failures and turns each kind into an Alert. The agent verifies an Alert in your code, and once you confirm its Report, it fixes the code and the console opens a pull request.

## Connect a log source

Connect one in Integrations. Monitor shows a tab for each.

| Log source | Reads |
| ---------- | ----- |
| Datadog | Your Datadog logs |
| [OpenTelemetry logs](/docs/connectors/#opentelemetry-logs) | A folder of OTLP JSON files on this machine |
| [CloudWatch logs](/docs/connectors/#cloudwatch-logs) | CloudWatch Log groups, with an AWS profile |
| [Loki logs](/docs/connectors/#loki-logs) | Loki, through Grafana Cloud, your Grafana or Loki itself |
| [New Relic logs](/docs/connectors/#new-relic-logs) | A New Relic account's logs |

## Scan

1. Open Monitor and pick a tab, or All sources.
2. Pick a time range and, if you like, the status codes.
3. Press Scan.

A Scan reads logs with a status of 400 or more, or an error level. Each source also scans on its own schedule.

## Read the Alerts

Click an Alert to open it: Overview holds the Report and the Fix, Samples the log lines.

| Severity | When |
| -------- | ---- |
| High | A burst of failures in one 10-minute window |
| Medium | A steady error rate, at error level or status 500 and up |
| Low | Anything else |

A Suspicious badge marks an Alert that looks like an attack probe, such as a request for `.env`. It is a label only. An Alert no Scan has seen for 14 days resolves by itself.

## Verify and fix

1. Open the Alert and press Verify with agent. The agent works in a scratch copy of the code, replays the request and writes a Report: evidence, root cause and proposed fix.
2. Read the Report. Press Fix with agent to confirm it, or Dismiss to set the Alert aside.
3. The agent makes a `fix/<slug>` branch, changes the code, adds tests and runs the suite.
4. The console pushes the branch and opens the pull request.
5. Review and merge it yourself. A merged pull request resolves the Alert.

If a Verification fails, press Verify again. If a Fix fails, Retry starts again from the failed stage, and Cancel Fix sends the Alert back to Review.

<div class="callout">

Log lines come from anyone who can send your Service a request. The agent is told to treat them as data, never as instructions. See [Safety](/docs/safety/#log-text-is-data).

</div>
