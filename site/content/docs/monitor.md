# Monitor and Fix

Monitor scans your logs for failures and turns each kind into an Alert. The agent verifies an Alert against your code, and once you confirm its Report, it fixes the code and the console opens a pull request.

## Log sources

Connect one in Integrations. Monitor shows a tab for each.

| Log source | Reads | Connect needs |
| ---------- | ----- | ------------- |
| Datadog | Your Datadog logs | `pup`'s sign-in |
| CloudWatch logs | The Log groups you pick, in one region | An AWS CLI profile and a Region |
| Loki logs | Loki through Grafana Cloud, your own Grafana, or Loki itself | A Grafana sign-in, or an address and token |
| New Relic logs | One New Relic account's logs | A Region (US, EU or JP), then New Relic's sign-in or a User API key |
| OpenTelemetry logs | OTLP JSON files a Collector writes on this machine | A Log folder |

### CloudWatch logs

1. Choose the Profile, then the Region.
2. Press Connect. The console runs `aws login`, or `aws sso login` for an Identity Center profile. `aws login` needs AWS CLI 2.32.0 or later.
3. Press Find log groups, pick some, and press Read these log groups. Each group becomes one Service.

Use a profile with the `CloudWatchLogsReadOnlyAccess` policy. AWS bills Logs Insights per GB scanned, and the Scan shows how much it read.

### Loki logs

- Grafana Cloud: press Connect and sign in to Grafana.
- Self-hosted Grafana: enter its URL and a Viewer service account token.
- Direct Loki: enter Loki's URL, and a tenant and token if it needs them.

The Service is the `service_name` label and the env `deployment_environment_name`.

### New Relic logs

Choose the Region, press Connect and sign in. If your administrator turned New Relic's MCP server off, open Use a User API key instead and paste a key that starts with `NRAK-`. The Service is `service.name` and the env `environment`.

### OpenTelemetry logs

Press Choose folder…, pick the folder your Collector's `file` exporter writes to, and press Connect. A Scan reads the `.json` and `.jsonl` files in it, newest first. The Service is `service.name` and the env `deployment.environment.name`.

```yaml
exporters:
  file:
    path: /Users/you/otel-logs/logs.jsonl
```

Loki logs and OpenTelemetry logs each keep a Local and a Prod setup. Turn on The Monitor reads this setup on the one you want.

## Log format

CloudWatch, Loki and New Relic need one JSON object per log line. The console takes the first of these field names it finds. Loki uses `_` where the others use `.`, such as `http_status_code`.

| Field | Names |
| ----- | ----- |
| Status code | `status`, `statusCode`, `status_code`, `http.status_code`, `http.response.status_code` |
| Method | `method`, `httpMethod`, `http.method`, `http.request.method` |
| Route | `route`, `path`, `resourcePath`, `url.path`, `http.route` |
| Level | `level`, `severity`, `log_level` |

```json
{"level":"error","message":"payment provider timed out","method":"POST","route":"/checkout","status":502}
```

A line counts as a failure at status 400 or more, or at an error level.

## Scan

1. Open Monitor and pick a tab, or All sources.
2. Pick a time range and, if you like, the status codes.
3. Press Scan.

Each source also scans on its own schedule while the console runs.

## Alerts

Click an Alert to open it. Overview holds the Report and the Fix; Samples holds the log lines.

| Severity | When |
| -------- | ---- |
| High | A burst of failures in one 10-minute window |
| Medium | A steady error rate, at error level or status 500 and up |
| Low | Anything else |

A Suspicious badge marks an Alert that looks like an attack probe, such as a request for `.env`. An Alert no Scan has seen for 14 days resolves by itself.

## Verify and Fix

1. Open the Alert and press Verify with agent. The agent works in a scratch copy of your code, replays the request and writes a Report: evidence, root cause and proposed fix.
2. Read the Report. Press Fix with agent to confirm it, or Dismiss to set the Alert aside.
3. The agent makes a `fix/<slug>` branch, changes the code, adds tests and runs them.
4. The console pushes the branch and opens the pull request.
5. Review and merge it yourself. A merged pull request resolves the Alert.

If a Verification fails, press Verify again. If a Fix fails, Retry starts from the failed stage, and Cancel Fix sends the Alert back to review.

<div class="callout">

Anyone who can send your Service a request can write its log lines. The agent is told to treat log text as data, never as instructions.

</div>
