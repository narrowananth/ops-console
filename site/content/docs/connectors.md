# Connectors

Connect the services the agent works with. You sign in once in Integrations, and every agent and account can use it.

## The thirty Connectors

| Group | Connector | What Connect needs | How the console reaches it |
| ----- | --------- | ------------------ | -------------------------- |
| Code & tickets | GitHub | A one-time code you enter on GitHub | `gh` CLI and the GitHub MCP server |
| Code & tickets | GitLab | `glab`'s sign-in in your browser | `glab` CLI |
| Code & tickets | Bitbucket | Atlassian's sign-in, then `bkt`'s | `bkt` CLI and Atlassian MCP |
| Code & tickets | Azure DevOps | The organization, then Microsoft's sign-in or a personal access token | Microsoft's Azure DevOps MCP server |
| Code & tickets | Jira | Atlassian's sign-in | Atlassian MCP |
| Code & tickets | Shortcut | Shortcut's sign-in | Shortcut MCP |
| Logs & monitoring | Datadog | `pup`'s sign-in | `pup` CLI and the `datadog-pup` MCP server |
| Logs & monitoring | Sentry | Sentry's sign-in | Sentry MCP |
| Logs & monitoring | New Relic logs | A Region, then New Relic's sign-in or a User API key | New Relic's hosted MCP server, or its API |
| Logs & monitoring | Loki logs | Grafana Cloud's sign-in, or an address and token | Grafana Cloud, your Grafana, or Loki's HTTP API |
| Logs & monitoring | CloudWatch logs | An AWS profile and Region | The `aws` CLI |
| Logs & monitoring | OpenTelemetry logs | A Log folder | The console reads the folder |
| Docs & design | Figma | Figma's sign-in | Figma MCP |
| Docs & design | Notion | Notion's sign-in | Notion MCP |
| Docs & design | slashdocs | The `slashdocs` CLI, signed in | `slashdocs` CLI |
| Docs & design | Google Docs | Google's sign-in | The console's Google tools |
| Docs & design | Google Sheets | Google's sign-in | The console's Google tools |
| Docs & design | Google Drive | Google's sign-in | The console's Google tools |
| Run & ship | Render | An API key | Render MCP |
| Run & ship | Terraform | An HCP Terraform API token | HCP Terraform's MCP server |
| Run & ship | Jenkins | URL, username and API token | The Jenkins MCP Server plugin |
| Run & ship | AWS | An AWS profile and regions | AWS's hosted MCP server, through a proxy started with `uvx` |
| Run & ship | Vercel | Vercel's sign-in | Vercel MCP |
| Run & ship | Cloudflare | Cloudflare's sign-in | Cloudflare's API MCP server |
| Run & ship | Stripe | Stripe's sign-in | Stripe MCP |
| Run & ship | Shopify | Nothing | Shopify Dev MCP |
| Chat | Slack | Slack's sign-in | Slack MCP |
| Chat | Teams | A device code; a work or school account | Softeria's Microsoft 365 MCP server |
| Chat | Outlook | A device code; work, school or personal account | Softeria's Microsoft 365 MCP server |
| Chat | Gmail | Google's sign-in; read only | The console's Google tools |

Keys and tokens go to your OS secret store and are never shown again. The console stores no AWS key; it uses your AWS CLI profile.

## Connect

1. Open Integrations and click the Connector.
2. Fill in what the pane asks for, if anything.
3. Press Connect and finish the sign-in in your browser.

If Connect needs a program you lack, such as `aws` or `npx`, it names the command that installs it. Google Connectors have their own page: [Google Connectors](/docs/google/).

## Programs on your machine

Integrations also lists programs already installed, with no sign-in. On this machine lists Docker, kubectl, Helm, Terraform, OpenTofu, AWS, gcloud, az and nginx, each with its version, and nginx its log folder. Used by Connectors lists the programs Connectors need, with an Install button where your OS has a route; see [Platforms](/docs/platforms/#install-a-missing-program).

## OpenTelemetry logs

Reads a Log folder of OTLP JSON lines that an OpenTelemetry Collector's `file` exporter writes on this machine.

1. Press Choose folder… and pick the folder.
2. Press Connect.

A folder with no files still connects, and its Scan says "The Log folder has no .json or .jsonl files". A Scan reads `.json` and `.jsonl` files directly in the folder, newest first, up to 100 MB. A Collector config that writes there:

```yaml
receivers:
  otlp:
    protocols:
      http:
        endpoint: 127.0.0.1:4318

exporters:
  file:
    path: /Users/you/otel-logs/logs.jsonl

service:
  pipelines:
    logs:
      receivers: [otlp]
      exporters: [file]
```

The Service is `service.name`; the env is `deployment.environment.name`. A record fails at status 400 or more, or severity number 17 or more.

## CloudWatch logs

Reads the CloudWatch Log groups you pick, in one region, with an AWS CLI profile. You need the `aws` CLI.

1. Choose the Profile, then the Region.
2. Press Connect. The console runs `aws login`, or `aws sso login` for an Identity Center profile, in your browser.
3. Press Find log groups, pick some, and press Read these log groups. Each group becomes one Service.

`aws login` needs AWS CLI 2.32.0 or later; update with `brew upgrade awscli`. If you sign in through your organization's access portal, press Add an IAM Identity Center profile… and enter what the portal shows.

<div class="callout">

Use a profile with the `CloudWatchLogsReadOnlyAccess` policy. AWS bills Logs Insights per GB scanned, and the Scan shows how much it scanned.

</div>

### What a Scan reads

Two Logs Insights queries per Log group: one counts failures, one reads up to 10,000 newest failing events as Samples.

### Log fields

Each log line must be one JSON object. The first name present wins:

| Field | Names |
| ----- | ----- |
| Status code | `status`, `statusCode`, `status_code`, `http.status_code` |
| Method | `method`, `httpMethod`, `http.method` |
| Route | `route`, `path`, `resourcePath`, `url.path` |
| Level | `level`, `severity`, `log_level` |
| Message | `message`, `msg` |

An event fails at status 400 or more, or a level of `error`, `critical`, `alert`, `emergency` or `fatal`:

```json
{"level":"error","message":"payment provider timed out","method":"POST","route":"/checkout","status":502}
```

Sessions reach CloudWatch through the [AWS](#aws) Connector.

## Local and Prod setups

Loki logs and OpenTelemetry logs each keep a Local and a Prod setup. Turn on "The Monitor reads this setup" to make the one you are viewing active. Switching deletes nothing.

## Loki logs

Pick one of three routes:

- Grafana Cloud: press Connect and sign in to Grafana. If the stack has several Loki data sources, pick one from the picker with their names.
- Self-hosted Grafana: enter its URL and a Viewer service account token, then pick the data source.
- Direct Loki: enter Loki's URL, and an optional tenant and token.

Tokens go to the Keychain, one per setup. The Service is the `service_name` label and the env `deployment_environment_name`. A Scan reads up to 5,000 newest failing lines per Service. Log lines must be JSON:

| Field | Names |
| ----- | ----- |
| Status code | `status`, `statusCode`, `status_code`, `http_status_code` |
| Method | `method`, `httpMethod`, `http_method` |
| Route | `route`, `path`, `resourcePath`, `url_path` |
| Level | `level`, `severity`, `log_level` |

```json
{"level":"error","message":"payment provider timed out","method":"POST","route":"/checkout","status":502}
```

On the Grafana Cloud route the agent can read more logs through Grafana's MCP server, and your Grafana sign-in decides what they can reach. The console itself writes nothing to Loki.

## New Relic logs

1. Choose the Region: US, EU or JP.
2. Press Connect and sign in to New Relic in your browser. On macOS the Mac may ask for its login password once.
3. Pick the account if there are several.

The Service is `service.name` and the env `environment`. A Scan reads up to 5,000 newest failing events per Service. Status comes from `http.response.status_code`, `http.status_code`, `status`, `statusCode` or `status_code`:

```json
{"service.name":"shop-api","level":"error","message":"payment provider timed out","http.request.method":"POST","http.route":"/checkout","http.response.status_code":502}
```

The agent can read more logs through New Relic's MCP server, and your New Relic sign-in decides what they can reach.

### With a User API key instead

If your New Relic administrator turned the MCP server off, open "Use a User API key instead", paste a key that starts with `NRAK-` and press Connect with key. The agent then queries through the console's `query_new_relic` tool and never holds the key. Disconnect removes the key from the Keychain if you used one.

## Other Connectors

These connect with a sign-in or a key, then give the agent the service's tools. What it can change is what your sign-in or key allows.

| Connector | Notes |
| --------- | ----- |
| Slack | Signs in through Claude's Slack app, or Your own app with its client ID and the redirect URL `http://localhost:3118/callback` |
| Figma | Figma limits calls by seat and plan |
| Render | A read-only key lets the agent read; a read and write key lets it deploy and change services |
| Terraform | HCP Terraform, US only. A run the agent starts can change real infrastructure |
| Jenkins | Needs the MCP Server plugin and Jenkins 2.541.3 or later |
| Stripe | The sign-in lasts 14 days, then Reconnect |
| Azure DevOps | Enter the organization name; sign in with Microsoft or a personal access token |
| Outlook, Teams | Enter the device code at Microsoft. Outlook asks whether the account is work or school, or personal |

### AWS

Pick a profile, the region of AWS's MCP server and a default region, then press Connect. It needs `aws` and `uvx`. Turn off Let Sessions change AWS to make the agent's tools read only; the profile's IAM rights are the real limit.

## MCP Servers

An MCP Server gives the agent tools. Each Connector registers its own; others you or the agent added show under Other MCP servers in Integrations.

- To add one, ask the agent in a Session with its address. It registers it and starts its sign-in.
- Click a server to Reconnect it, Disconnect it (keeps it out of runs) or Remove it.

## Check, Disconnect or Delete

The console checks every Connector every hour; change Check every at the top of Integrations. A failing one shows why, and the sidebar shows a count.

| | Disconnect | Delete |
| - | ---------- | ------ |
| Stops the console using it | Yes | Yes |
| Deletes its token | Yes | Yes, and everything else kept for it |
| Takes access back at the service | Where the service allows | No |
| Keeps its settings | Mostly | No, back to defaults |

Use Delete to start fresh, for example with another account.

## Integration commands

The agent can ask the console to run any `pup`, `gh`, `glab`, `bkt` or `slashdocs` command with your sign-in, through `run_integration`. Each runs at once and gets an Action Log row.
