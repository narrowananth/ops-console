# Connectors

A Connector is an outside service you sign in to once, a folder of logs on your Mac, an AWS profile, a Loki or a New Relic account the console reads logs with. It holds the sign-in, the folder, the profile, the address or the account and registers the service's MCP Server when it has one. You connect, check and disconnect Connectors in Integrations. In a Session you can also ask the agent to start a Connector's sign-in, which you finish in your browser.

## The thirty Connectors

Integrations lists them in groups. Pick a group in the list on its left, or Needs attention to see only the ones that need you.

| Group | Connector | How the console reaches it |
| ----- | --------- | -------------------------- |
| Code & tickets | GitHub | `gh` CLI and the GitHub MCP server |
| Code & tickets | GitLab | `glab` CLI |
| Code & tickets | Bitbucket | `bkt` CLI and Atlassian MCP |
| Code & tickets | Azure DevOps | Microsoft's Azure DevOps MCP server, started with `npx`, signed in with Microsoft's own sign-in or a personal access token kept in the Keychain |
| Code & tickets | Jira | Atlassian MCP |
| Code & tickets | Shortcut | Shortcut MCP |
| Logs & monitoring | Datadog | `pup` CLI and the `datadog-pup` MCP server |
| Logs & monitoring | Sentry | Sentry MCP |
| Logs & monitoring | New Relic logs | New Relic's hosted MCP server, signed in through Claude Code, or New Relic's own API with your User API key |
| Logs & monitoring | Loki logs | Grafana Cloud's hosted MCP server, a self-hosted Grafana, or a Loki's own HTTP API |
| Logs & monitoring | CloudWatch logs | The `aws` CLI |
| Logs & monitoring | OpenTelemetry logs | A Log folder on your Mac, read by the daemon |
| Docs & design | Figma | Figma MCP |
| Docs & design | Notion | Notion MCP |
| Docs & design | slashdocs | `slashdocs` CLI |
| Docs & design | Google Docs | The console's Google tools, over the Google Docs API |
| Docs & design | Google Sheets | The console's Google tools, over the Google Sheets API |
| Docs & design | Google Drive | The console's Google tools, over the Google Drive API |
| Run & ship | Render | Render MCP, through `npx mcp-remote`, with an API key kept in the Keychain |
| Run & ship | Terraform | HCP Terraform's MCP server, through `npx mcp-remote`, with an API token kept in the Keychain |
| Run & ship | Jenkins | The Jenkins MCP Server plugin, through `npx mcp-remote`, with an API token kept in the Keychain |
| Run & ship | AWS | AWS's hosted MCP server, through AWS's proxy started with `uvx`, signed with your AWS profile |
| Run & ship | Vercel | Vercel MCP |
| Run & ship | Cloudflare | Cloudflare's API MCP server, in Code Mode |
| Run & ship | Stripe | Stripe MCP |
| Run & ship | Shopify | Shopify Dev MCP |
| Chat | Slack | Slack MCP |
| Chat | Teams | Softeria's Microsoft 365 MCP server with its Teams tools, started with `npx`, signed in with its own device code sign-in |
| Chat | Outlook | Softeria's Microsoft 365 MCP server with its Outlook tools, started with `npx`, signed in with its own device code sign-in |
| Chat | Gmail | The console's Google tools, over the Gmail API, read only |

The agent reaches each service with the service's own MCP server or CLI, through Claude Code or, on Codex and Cursor, through that agent's own CLI. One sign-in serves every agent. OpenTelemetry logs has no service to reach. The console holds no extra copy of your access beyond the sign-in it keeps in the Keychain, and it stores no AWS key: CloudWatch logs and AWS use the credentials where the AWS CLI keeps them. Loki logs (Grafana Cloud), New Relic logs and CloudWatch logs have no field to fill in before Connect. A choice the sign-in cannot find, such as a New Relic Region, sits above the Connect button, and a choice the sign-in can list, such as an account, appears after you sign in.

A Verification starts only the server of its Alert's log source: Datadog, Grafana for Loki logs, New Relic, or AWS for a CloudWatch Alert. A Fix adds GitHub and Atlassian, and a Reply in thread gets GitHub and Atlassian only. Every other Connector reaches only the runs your messages start and the Rounds of a PR Session.

## Programs on your Mac

Integrations also lists programs that are already on your Mac, in two groups under Programs. Neither needs a sign-in.

- On this Mac lists Docker, kubectl, Helm, Terraform, OpenTofu, AWS, gcloud, az and nginx, each with its version and, for Docker and kubectl, its state, for the AWS CLI its profiles, and for nginx its log folder, or Not installed with an Install button that runs Homebrew. Sync looks again. The agent runs these programs as you would in a terminal, and each command runs as any other command does, so the Access mode decides whether the agent asks first.
- Used by Connectors lists the programs a Connector runs or installs with: `pup`, `gh`, `github-mcp-server`, `glab`, `bkt`, `slashdocs`, `uvx`, `npx` and `brew`, each with the Connectors that use it. Missing ones show Not installed, with an Install button for those Homebrew has and a hint for the rest: `pup`, `bkt`, `slashdocs`, `npx` and `brew`. Install N missing installs every missing one in a group, and the row shows Homebrew's output while it works. This is how you see what a Connect will need before you press it.

The console reads each program's own version command and never a config file or a credential. Databases already running on your Mac, in Docker or installed, are listed on no page; On this Mac only says how many Docker holds. Ask the agent in a Session, and it finds them and sets one up as a Connection. Nothing is read from them until it does. See [Connections](/docs/sessions/#connections).

## Connect

Press Connect on a Connector. Its sign-in opens in your browser, and when you finish, the Connector reads connected. Cancel stops the wait. Where a CLI needs installing, the console can install it with Homebrew.

Slack, Atlassian, Sentry, Figma, Notion, Shortcut, Vercel, Cloudflare, Stripe and other MCP servers sign in with their own OAuth: the console's own sign-in where the service allows it, otherwise Claude Code's. GitHub uses the `gh` device sign-in: the console shows a one-time code to enter on GitHub. Outlook and Teams do the same, each with its server's own sign-in. Bitbucket's CLI keeps its own token. Shopify has no sign-in: Connect only adds its server. Render, Terraform and Jenkins take a key or token you paste, and keep it in the Keychain, as Azure DevOps does on its token route. Google Docs, Sheets, Drive and Gmail open Google's sign-in in your browser, with the console's own Google client.

### Slack: your own Slack app

Slack signs in through Claude's Slack app, the one Claude Code's Slack plugin uses, unless you pick Your own app in Slack's pane. Your own app takes its client ID from the app's Basic Information page at api.slack.com/apps; the console needs no client secret. In the app's settings, turn on the Slack MCP Server under Agents, turn on PKCE under OAuth & Permissions, and add the redirect URL `http://localhost:3118/callback`. Add the user token scopes for the tools your Sessions use, install the app, and have a workspace admin approve it. Slack's MCP server takes only internal and Marketplace apps.

Connect or Reconnect moves Slack to the app you picked in every Claude account's folder and opens Slack's sign-in. The agent's Slack tools keep their names. Slack ends a PKCE app's sign-in after 30 days: the Connector then reads needs auth, and Reconnect signs in again. Disconnect keeps the app you picked for the next Connect.

## OpenTelemetry logs

This Connector gives Monitor a log source beside Datadog. It reads a Log folder: OTLP JSON lines that an OpenTelemetry Collector's `file` exporter writes on your Mac. There is no sign-in. Press Choose folder… in Integrations to open the macOS folder dialog, the one the Repos page uses. The pane shows the path you chose, and Connect in the Check the Log folder step checks it. The Connector reads connected when the folder exists and the console can read it. A folder with no `.json` or `.jsonl` files connects, and its Scan says "The Log folder has no .json or .jsonl files".

The pane has a Local and a Prod setup, each with its own folder and its own status, and one of them is active. See [Local and Prod setups](#local-and-prod-setups). A Prod folder is whatever folder your production Collector's files reach, such as a mounted share or a copy. The console reads only folders on this Mac.

What a Scan reads:

- `.json` and `.jsonl` files directly in the folder, not in its subfolders, changed within the Scan's window. Gzip and protobuf files are ignored.
- The newest files first, and at most 100 MB per Scan. When the cap stops the read, the Scan says so.
- Lines that are not valid log records are skipped, and the Scan says how many.

A Collector config that writes into the folder:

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

The `file` exporter ships in the Collector's contrib distribution. Leave compression off so the file is plain JSON lines. Add `rotation` settings if you want the exporter to roll the file, and keep the rolled files in the same folder.

A record counts as failing when its status code is 400 or more, or its severity number is 17 or more. A record whose resource has no `service.name` is the Service `(no service)`. The Connector reads these attributes:

| Field | Attribute |
| ----- | --------- |
| Service | `service.name` |
| Env | `deployment.environment.name`, else `deployment.environment`, else `no env` |
| Status code | `http.response.status_code`, else `http.status_code` |
| Method | `http.request.method`, else `http.method` |
| Route | `http.route`, else `url.path` |
| Severity | The record's severity number |

Alerts and Services from this source carry an OpenTelemetry label in Monitor, and a Verification or a Fix starts with a Recheck of the folder for the last hour. The agent never reads the folder. It works from the Samples in its brief and says in the Report when it needed more. The console only reads the folder and never writes in it. Disconnect leaves the folder and its files as they are.

## CloudWatch logs

This Connector gives Monitor a log source. It reads the CloudWatch Log groups you pick, in one AWS region, with an AWS CLI profile on your Mac.

You need the `aws` CLI on your PATH. When it is missing, Connect stops and Integrations names the command that installs it.

Set it up in Integrations:

1. Choose the Profile. The picker lists the AWS profiles on this Mac, with `default` first. When none exists, the pane says so, and Connect creates `default` through the sign-in.
2. Choose the Region, such as `us-east-1`. It starts as the profile's region when the profile has one.
3. Press Connect. The console runs the AWS CLI's browser sign-in for the profile: `aws sso login` when the profile has an Identity Center session, `aws login` when it has none. Cancel stops the wait. The Connector reads connected when the AWS CLI answers for the profile, and needs auth when it does not. A profile that is already signed in connects at once.
4. Press Find log groups, pick Log groups from the list the profile can see, and press Read these log groups. Each picked group is one Service. Its Service name starts as the last path segment of the group, so `/ecs/shop-api` becomes `shop-api`, and its env starts as `prod`. You can edit both. Two groups with the same Service name and env are refused.

`aws login` needs AWS CLI 2.32.0 or later. With an older CLI, Connect stops, names the installed version and the command that updates it, `brew upgrade awscli`. The console updates nothing.

If you sign in to AWS through your organization's access portal (IAM Identity Center), `aws login` cannot use that sign-in: AWS answers it with Bad Request. Press Add an IAM Identity Center profile… under the Profile picker and enter what the portal shows: its address, such as `https://d-0123456789.awsapps.com/start`, its region, the account ID and the role you open the console with, a name for the profile (it starts as `sso`) and the profile's default region. The console appends an `sso-session` and a profile of that name to your AWS config (`AWS_CONFIG_FILE`, or `~/.aws/config`), changes nothing else there, and refuses a name that a profile or an `sso-session` already has. The new profile is picked, and Connect signs it in with `aws sso login`. The AWS Connector's pane has the same button.

One Connector reads one region. Each connected log source runs its own Scan schedule, with its own Check interval and daily scan time.

### What a Scan reads

A Scan runs two Logs Insights queries for each picked Log group. The first counts failing events per 10-minute bucket for each status code, method, path and message. The second reads the newest failing events as Samples, at most 10,000 per Log group. When the cap stops the read, the Scan says so.

A query that has not finished after 5 minutes is stopped, and the Scan reports that Log group as not read. Stopping a Scan stops its running queries.

AWS bills Logs Insights per GB scanned. The Scan's notes show the bytes the Scan scanned. The console sets no limit on them.

### Log fields

The reader expects one JSON object per log line. For each field it takes the first name in the list that the line has:

| Field | Names |
| ----- | ----- |
| Status code | `status`, `statusCode`, `status_code`, `http.status_code` |
| Method | `method`, `httpMethod`, `http.method` |
| Route | `route`, `path`, `resourcePath`, `url.path` |
| Level | `level`, `severity`, `log_level` |
| Message | `message`, `msg` |
| Time | The time CloudWatch recorded for the event |

An event counts as failing when its status code is 400 or more, or its level is `error`, `critical`, `alert`, `emergency` or `fatal`, in any case. This line in `/ecs/shop-api` is a failing event:

```json
{"level":"error","message":"payment provider timed out","method":"POST","route":"/checkout","status":502}
```

A line that is not JSON has none of these fields and is not read as a failure. Plain-text logs, ALB access logs and API Gateway access logs are not read.

### Access for the console and the agent

Use a profile with the `CloudWatchLogsReadOnlyAccess` policy. The console cannot read a profile's rights, so it trusts you to grant only that. The console writes nothing to AWS.

CloudWatch logs registers no MCP server. Sessions reach CloudWatch Logs and Metrics through the [AWS](#aws) Connector's server, within its profile's IAM rights. A Verification or a Fix of a CloudWatch Alert starts that server when AWS is connected; otherwise the agent queries the Log group with `aws logs start-query` in its own shell, with this Connector's profile and region. An earlier release registered a `cloudwatch` server for this Connector; the console removes it at start, and leaves a server of that name you added yourself.

Alerts and Services from this source carry a CloudWatch label in Monitor. A Verification or a Fix of a CloudWatch Alert starts with a Recheck of its Log group for the last hour, and the Report's evidence section is headed "Log evidence". Disconnect stops the Scans and leaves the AWS profile and the account as they are.

## Local and Prod setups

Loki logs and OpenTelemetry logs each keep two setups, Local and Prod. You can set up either one at any time. Each shows its own status, and one is active. The switch "The Monitor reads this setup" makes the setup you are looking at the active one. Scans, the schedule, Verify and Fix read the active setup only. Switching deletes no Service, Alert or secret, and the other setup comes back as you left it. A switch is refused while a Scan of that source runs.

A new Connector starts with Prod active. A Local setup of Loki starts as a Direct Loki at `http://localhost:3100`. Services keep their env, so Local and Prod logs show as different Services when their env values differ.

## Loki logs

This Connector gives Monitor a Loki log source. A setup reaches Loki by one of three routes:

- Grafana Cloud reads a Loki data source in a Grafana Cloud stack through Grafana's hosted MCP server.
- Self-hosted Grafana reads a Grafana you host, through its data source proxy, with a service account token that has the Viewer role.
- Direct Loki reads a Loki's own HTTP API at a URL, with no Grafana.

Either setup can use any route. Connect it in Integrations. For Grafana Cloud:

1. Press Connect. The console opens Grafana's sign-in in your browser. The console signs in itself and keeps its token in the macOS Keychain. The browser comes back to a page on your Mac that closes after one use.
2. Finish the sign-in in the browser. When the stack has one Loki data source, the Connector uses it. When it has several, the pane shows a picker with their names, and Connect finishes when you pick one. A stack with no Loki data source says so, and the Connector stays at needs auth with Reconnect.
3. Connect also registers Grafana's MCP server with Claude Code for the agent. Claude Code can open one more browser sign-in for it, usually one click.

For Self-hosted Grafana, enter the Grafana URL and the service account token, then pick the Loki data source it lists. For Direct Loki, enter the Loki URL, an optional Tenant that is sent as `X-Scope-OrgID`, and an optional Token that is sent as a Bearer token. A URL is `http` or `https` and holds no user or password. The console keeps each setup's token in the Keychain, separate for each setup, and never shows it again. Connect checks the address before it answers, and a failure gives its reason, such as "Could not reach Loki at ...", "Loki refused the token", "Could not reach Grafana at ..." or "that Grafana has no Loki data source".

### Names

A Scan reads two labels, and you cannot change them:

| Field | Label |
| ----- | ----- |
| Service | `service_name`. A stream without it reads as the Service `(no service)`. |
| Env | `deployment_environment_name`. A stream without it reads as `no env`. |

A stream with neither label cannot be picked. Each connected log source runs its own Scan schedule, with its own Check interval and daily scan time.

### What a Scan reads

The daemon queries Loki itself, on the Connector's schedule, with no model turn. For Grafana Cloud it calls Grafana's query tools with the Connector's own token. A Scan finds the Services from the values of the service label over the Scan's window. It then runs two queries for each Service. The first counts failing lines per 10-minute bucket. The second reads the newest failing lines as Samples, at most 5,000 per Service. A call returns 100 lines, so the Scan pages through the window until it has 5,000 lines or reaches the end. When a Service has more, a Route with one message group takes its count and 10-minute peak from the first query, and a Route with several message groups counts the newest 5,000 lines read. The Scan's notes say so. A server that refuses to page, an answer the console cannot read, or an error the server returns fails the source with the server's words shown. A rate limit the server names fails it as rate limited.

### Log fields

The reader expects every log line to be JSON. For each field it takes the first name in the list that the parsed line has:

| Field | Names |
| ----- | ----- |
| Status code | `status`, `statusCode`, `status_code`, `http_status_code` |
| Method | `method`, `httpMethod`, `http_method` |
| Route | `route`, `path`, `resourcePath`, `url_path` |
| Level | `level`, `severity`, `log_level` |
| Message | `message`, `msg` |
| Time | The time Loki stores for the line |

A line counts as failing when its status code is 400 or more, or its level is `error`, `critical`, `alert`, `emergency` or `fatal`, in any case. This line in a `shop-api` stream is a failing line:

```json
{"level":"error","message":"payment provider timed out","method":"POST","route":"/checkout","status":502}
```

A line that does not parse has none of these fields and is not read as a failure. Plain-text logs and access logs are not read.

### Access for the console and the agent

The console's own Scans read logs and write nothing to Loki, whatever a Service's env. The console sends no write tool call to Grafana.

A Verification or a Fix of a Loki Alert starts with a Recheck that counts the Alert's failing lines for the last hour, and the Report's evidence section is headed "Log evidence". The agent's brief gives it the Samples. On the Grafana Cloud route, when it needs more logs, the agent reads them through the Grafana MCP server that Connect registered with Claude Code, as it reads Jira. The agent may call any of the server's tools, and your Grafana sign-in decides what they can reach. On the Self-hosted Grafana and Direct Loki routes there is no MCP server for the agent, and its brief says so. It works from the Samples and the filter in its brief.

Alerts and Services from this source carry a Loki label in Monitor. Disconnect removes Grafana's MCP server from Claude Code's config when the active setup uses Grafana Cloud, and the active setup's token from the Keychain, and leaves Grafana or Loki untouched. The other setup and the picked data source stay for the next Connect.

## New Relic logs

This Connector gives Monitor a log source. It reads the logs in a New Relic account through New Relic's hosted MCP server, or through New Relic's own API with a User API key when your administrator has turned the MCP server off.

Connect it in Integrations:

1. Choose the Region above Connect: US, EU or JP. It starts as US and picks the address of New Relic's server.
2. Press Connect. The sign-in belongs to Claude Code: Connect registers New Relic's MCP server with Claude Code and opens its browser sign-in. The console does not sign in to New Relic itself. Before the browser opens, the pane says macOS may ask for your Mac's login password once, so the console can read the sign-in Claude Code stored. If you refuse the prompt, the Connector reads needs auth. If New Relic's page says your administrator has disabled access, a New Relic administrator must turn on New Relic MCP Server in Feature Control Manager; the console cannot change that setting.
3. When the sign-in finishes, the console lists the accounts it can read. With one account the Connector uses it. With several, the pane shows a picker, and Connect finishes when you pick one.

A Scan reads the token Claude Code stored, and never refreshes it. When a read fails because the token expired, the console asks Claude Code to reconnect that one server, with no model turn, and reads again. When that fails too, the row reads needs auth and the pane offers Reconnect.

### With a User API key instead

When New Relic's page says your administrator has disabled access to the MCP server, the sign-in above cannot work, and the console cannot change that setting. Use a key instead:

1. In New Relic, create a User API key (it starts with `NRAK-`) for a user that can read the account's logs. A dedicated user with a read-only role is the safest choice, because a User key reaches every account its user can open.
2. In the pane, choose the Region, then open "Use a User API key instead" under Connect. Paste the key in the one field and press Connect with key.
3. The console checks the key by listing the accounts it can read. A key New Relic refuses is not stored, and the pane says why. A good key goes to your Keychain, never to the database, a log or the browser, and the pane never shows it again. The account is picked as in step 3 above.

The daemon then calls New Relic's own API (NerdGraph) from your Mac, over HTTPS, with the key in a request header. The key route does not use New Relic's MCP server. New Relic's documentation ties the Feature Control Manager switches to that server and does not say they reach this API. If your organization blocks it anyway, New Relic refuses the key and the pane says so. Only one route is active at a time. Connecting with a key replaces the MCP sign-in and removes New Relic's MCP server from Claude Code's config. Pressing Connect for the sign-in replaces the key and deletes it from the Keychain. A key that New Relic later refuses reads needs auth, and you paste a new one.

Scans read the same way on either route: the same queries, the same fields, the same 5,000-event cap and 61-hour limit on counts.

### Names

A Scan reads two attributes, and you cannot change them:

| Field | Attribute |
| ----- | --------- |
| Service | `service.name` |
| Env | `environment`. An event without it reads as `no env`. |

An event with no `service.name` attribute reads as the Service `(no service)`. One Connector reads one account. Each connected log source runs its own Scan schedule, with its own Check interval and daily scan time.

### What a Scan reads

The daemon calls New Relic's NRQL query tool itself, on the Connector's schedule, with the stored sign-in and no model turn. A Scan finds the Services from the distinct values of the service attribute on failing events over the Scan's window, and an event with none is the Service `(no service)`. It then runs two queries for each Service. The first counts failing events per 10-minute bucket. The second reads the newest failing events as Samples, at most 5,000 per Service. When a Service has more, a Route with one message group takes its count and 10-minute peak from the first query, and a Route with several message groups counts the newest 5,000 events read. A window longer than 61 hours counts only the newest 61 hours. The Scan's notes say so. A result the server cuts at its own row limit, an answer the console cannot read, or an error the server returns fails the source with the server's words shown. A rate limit the server names fails it as rate limited.

### Log fields

The reader asks New Relic which attributes the logs have. For each field it takes the first name in the list that the logs have. For Method and Route it reads every name in the list that the logs have, and an event's own value is the first it holds, so a log that sets `path` and no `route` still has a Route:

| Field | Names |
| ----- | ----- |
| Status code | `http.response.status_code`, `http.status_code`, `status`, `statusCode`, `status_code` |
| Method | `http.request.method`, `http.method`, `method`, `httpMethod` |
| Route | `http.route`, `url.path`, `route`, `path`, `resourcePath` |
| Level | `level`, `severity.text`, `severity`, `log_level` |
| Message | `message`, `msg` |
| Time | The event's own timestamp |

An event counts as failing when its status code is 400 or more, or its level is `error`, `critical`, `alert`, `emergency` or `fatal`, in any case. A Service whose logs have no status attribute is read by level only. This event for `shop-api` is a failing event:

```json
{"service.name":"shop-api","level":"error","message":"payment provider timed out","http.request.method":"POST","http.route":"/checkout","http.response.status_code":502}
```

Plain-text and access-log formats are not read. The reader uses the attributes New Relic has already parsed.

### Access for the console and the agent

The console's own Scans read logs and write nothing to New Relic, whatever a Service's env. The console sends no write tool call to New Relic.

A Verification or a Fix of a New Relic Alert starts with a Recheck that counts the Alert's failing events for the last hour, and the Report's evidence section is headed "Log evidence". The agent's brief gives it the Samples. When it needs more logs, the agent reads them through the New Relic MCP server that Connect registered with Claude Code. The agent may call any of the server's tools, and your New Relic sign-in decides what they can reach. On the key route there is no MCP server for the agent, and it never holds the key. It calls a tool of the console's own, `query_new_relic`, that takes NRQL text only and runs one read-only query for the picked account, with the key the daemon holds. The tool refuses anything that is not a `SELECT`, `FROM` or `SHOW` query, returns at most 200 rows, and runs at once. Each call is a row in the Action Log.

Alerts and Services from this source carry a New Relic label in Monitor. Disconnect removes New Relic's MCP server from Claude Code's config, and your User API key from the Keychain if you used one, and leaves New Relic untouched. The Region and the picked account stay for the next Connect.

## Figma, Notion, Shortcut, Render, Terraform, Vercel, Cloudflare, Stripe, Jenkins, AWS, Azure DevOps, Outlook, Teams and Gmail

These fourteen Connectors register the service's MCP server in every Claude account's folder when you press Connect, Gmail the console's own read-only one. Your Sessions' runs on any agent, PR Sessions included, can then call any of its tools, to read the service or, except Gmail, change it. The console asks nothing about them. The Access mode decides whether the agent asks first, and Full asks nothing. What a Session can change is what your sign-in or key allows at the service.

Each call writes an Action Log row before it runs. For all but Gmail the row holds the service, the tool and its main inputs, such as the page, the story or the service it acts on. No variable value or page content beyond a capped summary goes in it. A Stripe call shows only its method and path, never a body, name or email, a Cloudflare `execute` shows the first 120 characters of its code, a Jenkins call shows the job, the build, the names of build parameters but not their values, and never a pipeline or replay script, an AWS `aws___run_script` shows the first 120 characters of its script, and an Azure DevOps call shows the project, the repository, the work item, pull request, pipeline, build, wiki page or test plan, a title, the branches and a query's text, never a description, a comment, a page's content or a variable's value. An Outlook or Teams call shows the team, channel or chat, the mailbox and folder, the message, event, drive item or site id, a mail's or event's subject, its recipients or attendees, and a search's text, never a message's body, a chat or channel message's text, an attachment or a file's content. A Gmail row holds the call's input, such as the search text or the message id. If the service refuses a call, the agent receives the service's own message and the Connector's status does not change. Disconnect removes the MCP server and revokes nothing at the service, except Gmail, whose access Disconnect takes back at Google.

### Figma

Connect opens Figma's sign-in through Claude Code. A Session can read frames, layout, text, variables, styles, comments, Code Connect mappings and the design system, and call Figma's other tools as your seat allows. Figma's own limits apply: Dev and Full seats on a paid plan get 200 calls a day on Professional, View and Collab seats 20 a month, and Starter plans none. When Figma refuses a call, the agent calls `whoami` once, tells you the account, plan and seat it reports, and does not retry. A sign-in Figma refuses for the console's client reads needs auth with Figma's reason.

### Notion

Connect opens Notion's sign-in through Claude Code. A Session can search, fetch and query your workspace, read comments and versions, and create, update or delete pages, databases, views and comments. Notion's limits apply: 180 requests a minute, 600 on Business and Enterprise.

### Shortcut

Connect opens Shortcut's sign-in through Claude Code. A Session can read and change your stories, epics and iterations. Shortcut's own limit is 200 requests a minute.

### Render

Render signs in with an API key. Create one in the Render dashboard, paste it in the pane and press Connect. The console keeps it in the macOS Keychain and never shows it again. It reaches only the MCP server's process, from the Keychain, when that server starts. A key with Read only lets Sessions read services, deploys, events, logs, metrics and databases. A key with Read and write lets them make changes too: create a service or a database, trigger a deploy, change environment variables or approve a Blueprint. A key Render refuses reads needs auth, and Reconnect takes a new one. Reconnect with the field empty keeps the key the console holds and registers the server again wherever it is missing. Disconnect also removes the key from the Keychain. Delete the key in the Render dashboard too, because Disconnect does not revoke it.

### Terraform

Terraform reads HCP Terraform, US only. It does not reach Terraform Enterprise or HCP Terraform in Europe, and HashiCorp's server is in beta. Create a user or team API token in HCP Terraform, paste it in the pane and press Connect. An organization token cannot start runs. The token is kept in the Keychain as Render's key is, and Reconnect with the field empty keeps it. Sessions can read organizations, projects, workspaces, runs, plans, state versions, variables and the provider and module registry, and change them: create a workspace, set a variable or start a run, whose apply changes real infrastructure. Disconnect removes the token from the Keychain and revokes nothing at HCP Terraform, so delete it there too.

### Vercel

Connect opens Vercel's sign-in through Claude Code. Vercel accepts only clients it has reviewed, so the sign-in is Claude Code's, kept in each Claude account's folder, and Vercel's tools reach Claude Code and the harness agents only. A Session can read your teams, projects, deployments and their logs, and search Vercel's docs.

### Cloudflare

Connect opens Cloudflare's sign-in, where you choose the permissions to grant. The console registers Cloudflare's API server in Code Mode: two tools, one to search the API and one to run code against it, covering the whole API. Cloudflare's per-product servers are not registered; Cloudflare has deprecated them in favour of this one. Some features need a paid Workers plan.

### Stripe

Connect opens Stripe's sign-in, where you choose the accounts and sandboxes to grant. There is no key field: from 11 January 2027 Stripe's server refuses secret keys. A Session can read your Stripe account and change it through Stripe's API. Stripe asks you to confirm refunds and money moves in its Dashboard. The sign-in lasts 14 days, after which the Connector reads needs auth and Reconnect signs in again. To revoke it at Stripe, use OAuth sessions in your Stripe user settings.

### Jenkins

Jenkins reads your own Jenkins, on this Mac or on a server, through the jenkinsci MCP Server plugin, which needs Jenkins 2.541.3 or later. Enter the Jenkins URL, with its path if Jenkins is served under one, your username and an API token, created under your user › Security › API Token in Jenkins, and press Connect. The console first reads the plugin's `/mcp-health`, with no sign-in: a Jenkins without the plugin, one that does not answer or one shutting down reads failed with the reason, and nothing is registered. The token is kept in the Keychain as Render's key is, and Reconnect with the field empty keeps it; a new username needs a new token. Over plain `http://` to another host the token crosses the network unencrypted, and the pane says so.

A Session can do whatever your Jenkins user may: read jobs, builds, logs, test results and the queue, and start, stop, rebuild and replay builds and create pipelines. A call the user may not make ends with Jenkins's own message. The scheduled check reads `/mcp-health` again. Disconnect removes the token from the Keychain and the URL and username, and revokes nothing at Jenkins, so revoke the token on your user's Security page too.

### AWS

AWS reaches any AWS service through AWS's hosted MCP server. Its pane has the AWS profile picker CloudWatch logs uses, the region of AWS's MCP server (one of eight: `us-east-1`, `us-west-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`), the default region for AWS calls, from the list of AWS regions the pane offers, and a switch, Let Sessions change AWS, on at first. Connect needs `aws` and `uvx`, signs the profile in as CloudWatch logs does if it is signed out, and registers AWS's proxy, `mcp-proxy-for-aws-cli`, which signs each call with the profile. A profile must exist first: with none on your Mac, the pane says so.

Turned off, the proxy starts with `--read-only`, which hides the server's tools that do not say they only read. The bound that holds either way is the profile's IAM rights, so use a role with read-only policies for Sessions that should only read. The scheduled check asks `aws sts get-caller-identity` who the profile is and shows the role or user, then the account on a line of its own. An IAM Identity Center role, `AWSReservedSSO_<permission set>_<id>`, shows as its permission set; a signed-out profile reads needs auth, and Reconnect signs it in. CloudWatch logs is a separate Connector with its own profile and region: connecting or disconnecting one leaves the other alone. CloudWatch logs has no MCP server, so AWS's server is how Sessions reach CloudWatch, and it also starts for a Verification or a Fix of a CloudWatch Alert. Disconnect removes AWS's server and the choices, and leaves the profile signed in.

### Azure DevOps

Azure DevOps reaches one organization through Microsoft's Azure DevOps MCP server, which runs on your Mac with `npx` and loads every domain: repositories and pull requests, work items, pipelines and builds, wiki, test plans, search and advanced security. Enter the organization's name as it appears in `https://dev.azure.com/<name>`; a pasted `dev.azure.com` or `visualstudio.com` address is cut to the name. Then pick a sign-in.

- **Microsoft sign-in**, the default. The console holds nothing. The first time a Session calls Azure DevOps, Microsoft's sign-in opens in your browser; sign in with an account that can open the organization. Whatever the server keeps of that sign-in is its own, and if it keeps nothing, a new start of the server asks again.
- **Personal access token**, for an organization backed by Microsoft accounts, or to skip the browser. Create one in User settings › Personal access tokens with the scopes Sessions need: Code, Work Items, Build, Wiki and Test Management, read or read and write. It goes to the Keychain and reaches only the server process when it starts. Reconnect with the field empty keeps the token held; a switch to Microsoft sign-in deletes it.

Connected means the server starts. With Microsoft sign-in you have not signed in yet at that point; that happens on the first call. A token Azure DevOps refuses at the start reads needs auth, and Reconnect takes a new one. Disconnect removes the server, the organization and any token, and revokes nothing at Azure DevOps, so revoke the token in User settings › Personal access tokens too. Azure Repos does not join the Pull requests page.

### Outlook and Teams

Outlook and Teams are two Connectors on Softeria's open-source server, `@softeria/ms-365-mcp-server`, which runs on your Mac with `npx`. Each loads one app's tools: Outlook its mail, calendars and contacts (`--preset outlook`), Teams its chats, channels, meetings and presence (`--preset teams`).

Outlook's pane asks which kind of Microsoft account you sign in with. Work or school runs the server in organization mode (`--org-mode`). Personal, for an outlook.com, hotmail.com or live.com account or a Microsoft account made on another address, runs it without: organization mode asks for permissions Microsoft refuses for a personal account, and Microsoft's page then says the code expired as soon as you enter it. The choice is kept once its sign-in finishes, and a change moves the server to the new mode. Teams always runs in organization mode and needs a work or school account: Microsoft's API has no Teams for personal accounts. You register no app: the server signs in through its own app, with the permissions that app declares for those tools and your tenant allows.

Press Connect on either. The console runs the server's device code sign-in and shows the code, with Copy, and Open Microsoft. Enter the code on Microsoft's page and sign in; the pane updates on its own. The code works for about 15 minutes. If the sign-in has not finished by then, it stops and the pane asks you to press Connect for a new code. If your organization blocks apps users add themselves, Microsoft refuses the sign-in, the Connector reads needs auth with Microsoft's reason, and your tenant's admin must grant consent to the app before Connect works. Once signed in, the console registers the `outlook` or `teams` server in every Claude account, and the Connector shows the account's email. One sign-in serves every Claude account and CLIProxy.

Each Connector signs in on its own, and the server keeps each sign-in in its own encrypted file, in `~/Library/Application Support/ms-365-mcp-server/ops-console-outlook/` or `ops-console-teams/`, with the file's key in your login Keychain, or in a file beside the tokens when the server cannot load its Keychain module. Signing one out leaves the other signed in. The console stores nothing. The scheduled check runs the server's `--verify-login`: a sign-in Microsoft no longer accepts, or one the agent signed out with the server's own `logout` tool, reads needs auth, and Reconnect shows a new code. Without `npx`, when `npx` cannot fetch the server, when Graph does not answer, or when the server could not save the sign-in, the Connector reads failed with the reason. Disconnect has the server sign that Connector out on this Mac and removes its server from every account; it revokes nothing at Microsoft, so remove the app's access in My Apps, or ask your admin to remove it under Enterprise applications.

### Gmail

Gmail reads your mailbox through the console's Google tools, over the Gmail API, as Google Docs, Sheets and Drive do. Press Connect: Google's sign-in opens in your browser with the console's own Google client, and asks only to read your mail (`gmail.readonly`). Sessions can search your mail with Gmail's search syntax, read a message or a whole thread, and list your labels. They cannot send, reply, draft, label, archive or delete, and an attachment's content is never read; a message shows its attachments' names and sizes.

`gmail.readonly` is a restricted scope, and Google has not verified the console's client for it yet. Until it does, Google's sign-in shows its unverified-app warning, and only the test users of the client's Cloud project can sign in.

The refresh token stays in your Keychain, and one sign-in serves every agent, with CLIProxy on or off. Disconnect takes the access back at Google, unless another connected Google Connector uses the same Google account.

## Checks, Disconnect and Delete

The console checks every Connector, MCP Server and Connection on a schedule, with no browser open. Integrations checks every hour unless you change it to 30 minutes, 2, 6, 12 or 24 hours, or off, and Connections every two hours unless you change theirs, with the same choices. A list read also checks a connected Connector whose last check is older than 10 minutes, and Check now starts a run at once. A failing item shows why and since when, a red count appears on the sidebar entry, and an item that answers again reads Recovered for an hour. A Connector and the MCP Server it rides count as one item, so the count, the problem list and Needs attention agree; when only the server fails, the Connector shows the server's reason. A failing Connection also shows in a Session whose runs used it. With the alert switch on in Notifications, a desktop alert tells you when one breaks.

Disconnect stops the console using the service, deletes its token from your Keychain and, where the service allows it, takes the access back at the service. The Connector then reads off. Most settings stay for the next Connect, such as the CloudWatch profile, the Loki address or the Slack app you chose. AWS, Jenkins and Azure DevOps go back to their defaults.

Delete removes everything the console keeps for a Connector, so you can connect it again with another account. Its MCP Server leaves the Claude Code home and every Claude account's folder, and Claude Code's sign-in to it goes with it. The console deletes every Keychain item it holds for the Connector: keys, tokens, its own sign-in and Google refresh tokens. The settings go back to their defaults, and the status and check history are cleared. Delete revokes nothing at the service, and the confirm says where to do that. Your own `pup`, `gh`, `glab`, `bkt`, `slashdocs` and `aws` stay signed in. For Outlook and Teams, Delete has the server sign that Connector out first, and the server's own folder in `~/Library/Application Support/ms-365-mcp-server/` stays. Jira and Bitbucket share one MCP Server, which stays while the other one is connected. Delete appears on the row of a Connector that is off with something kept, failed or needs auth, and in the pane beside Disconnect.

## MCP Servers and Connections

Integrations also lists MCP Servers, which give the agent tools such as Slack or a database. The console registers each one in the Claude Code home and in every Claude account's folder, with CLIProxy on or off, and hands each one to Codex and Cursor runs. They are separate from Connections, which are the databases the agent may query, each with an Access Level. You add and change Connections by asking the agent in a Session. See [Connections](/docs/sessions/#connections).

## Integration commands

For the CLIs (`pup`, `gh`, `glab`, `bkt`, `slashdocs`), the agent can ask the console to run a command through its `run_integration` tool. The console runs any command of those five at once, as you and with your sign-in, and writes an Action Log row for it. A command stops after 60 seconds, and its output is cut at 100,000 characters. The agent can also run the same CLIs in its own shell.
