# Settings: Connectors

**Status:** shipped
**Design:** the design's Connectors tab, merged with MCP servers into Integrations, and the Connector pane beside the list (a numbered sign-in step like claude.ai's, and Disconnect)

## Problem

Monitor needs Datadog to scan, the fix flow needs a Git host, and review requests go to Slack. The operator has to sign in to each service, set what the console uses it for, and see at a glance which ones work. Without a Connector the feature that depends on it fails halfway instead of saying what to connect. Signing in has to work the way claude.ai and ChatGPT do it: Connect opens the provider's sign-in page and the operator types nothing in the console.

## Behavior

1. Listing Connectors returns all thirty in a fixed order: the nine service Connectors, then the three of `google-workspace-connector`, then the four log sources (`otel-log-source`, `cloudwatch-log-source`, `loki-log-source` and `new-relic-log-source`, connected as `one-click-log-sources` says), then Figma (`figma-connector`), Notion (`notion-connector`), Shortcut (`shortcut-connector`), Render (`render-connector`), Terraform (`terraform-connector`), Vercel, Cloudflare and Stripe (`vercel-stripe-cloudflare-connectors`), Jenkins (`jenkins-connector`), AWS (`aws-connector`), Azure DevOps (`azure-devops-connector`), Outlook and Teams (`outlook-teams-connectors`) and Gmail (`gmail-connector`). Each comes with how it is reached (`via`), status, account label and config. The migrations seed every Connector with status `off`.
2. Connect of a service Connector takes no body. It starts the provider's own browser sign-in and answers 202 at once. Nothing is typed in the console before Connect. A log source's Connect may carry the choices its pane made (API) and is refused before it answers when a choice is bad. The Log folder has no sign-in: its Connect checks the folder and connects before it answers, or is refused with `folder_not_found`. A CloudWatch Connect for an AWS profile that is already signed in connects before it answers too. Render and Terraform have no sign-in either: Connect carries `{ api_key }` and answers 202. With no key it reuses the one the Keychain holds while the Connector is not off; with none held, or a key shorter than 8 characters, it is refused with `validation_failed` before anything starts. Jenkins, AWS, Azure DevOps, Outlook and Teams take what their own specs name.
3. Connecting a Connector that rides an MCP Server (Jira, Bitbucket, Slack, Sentry, Shopify, Figma, Notion, Shortcut, Vercel, Cloudflare, Stripe) registers that server in every account if it is missing (`03-settings-mcp-servers`), turns it on if it was turned off, then runs its Authenticate; Shopify's Dev MCP needs no sign-in, and its Connect reads the server alone in the active account. Render's and Terraform's servers (`mcp-remote` to the service's hosted address) register with the key as `RENDER_AUTH` or `TERRAFORM_AUTH`, `Bearer <key>`, in the Keychain, through the launcher, and register again when a Connect brings a different key; Connect reads the server alone, and a failure that says the service refused the key reads `auth` with the service's words. A server registered by this Connect holds no sign-in yet, so its browser sign-in opens in the active account without a Probe first, within a second of the click. Connect signs in the active account only, or the Claude Code home through the Console relay ([console-relay](console-relay.md)), so it opens one browser sign-in; Bitbucket after Jira opens none for `atlassian`. Jira and Bitbucket share the `atlassian` server. The Connector's status follows the server's, except Bitbucket's: after the server, Bitbucket signs `bkt` in with `bkt auth login --kind cloud --web` unless it already is, and its status follows `bkt api /user`. Its `login` is the Bitbucket nickname. With `bkt` not installed, Connect ends `auth` with where to install it from.
4. Connecting Datadog, GitHub or GitLab runs the CLI's own browser sign-in (`pup auth login`, `gh auth login --web`, `glab auth login --web`). Connecting GitHub first installs `gh` and `github-mcp-server` from Homebrew, in one `brew install`, when they are not on the PATH, and is refused with "install Homebrew from brew.sh" when Homebrew is missing too. After the sign-in it registers the `github` MCP Server (`github-mcp-server stdio`) with the `gh` token (`gh auth token`) as `GITHUB_PERSONAL_ACCESS_TOKEN`, kept in the Keychain and passed through the launcher, so it never reaches Claude Code's config. Connecting Datadog also registers the `datadog-pup` MCP Server (`pup mcp serve`) so the agent can query it, when the installed `pup` has an `mcp` command; `pup` 2.3.5 has none, and then nothing is registered. Connecting GitLab installs `glab` the same way, and skips the sign-in when `glab` is already signed in to the host, because `glab` asks to confirm a second sign-in. Connecting slashdocs signs its CLI in with `slashdocs auth login`, to the server set in the pane or, when that is blank, the CLI's active one. It skips the sign-in when `slashdocs auth whoami` already reads a user, so it connects at once. Its `login` is the user's email, and its account label is the server. With `slashdocs` not installed, Connect ends `auth` with "install the slashdocs CLI". slashdocs has no MCP Server.
5. While a sign-in waits on the operator, the Connector's `sign_in` holds the page to open and, for GitHub, the one-time code (`gh` prints the page instead of opening it when no terminal is attached). For a Google Connector and Loki logs the page is the one the console opened itself. Each change sends `connection.checked`; `sign_in` is `null` once the sign-in ends.
6. When the provider's sign-in ends, the console runs a check and records it before any later step, such as registering GitHub's or Datadog's MCP Server, so the drawer stops waiting within a second of the operator approving. A later step that fails records `auth` with its reason. GitHub's server registers again only when the `gh` token changed. A check records status, account label and, for a Git host, the signed-in `login`. `07-workspace` uses `login` to tell the operator's own pull requests apart.
7. A sign-in that fails leaves the status `auth` with the reason in `status_detail`; a picked CloudWatch log group that is gone, or an MCP Server name the operator already uses, leaves `fail`. Cancel stops a sign-in still waiting on the browser, `claude mcp login` included, and leaves the status as it was before Connect, so the step offers Connect again.
8. Saving config validates it per Connector. A bad value (a Datadog threshold that is not a number, a scan time that is not `HH:MM`) returns `validation_failed` naming the fields and saves nothing. Blank fields keep their value. Two picked CloudWatch log groups that are the same Service in the same env are refused with `duplicate_service`.
9. Disconnect clears what the console stored and sets the Connector `off`:
   - For an MCP-backed Connector it removes the server (`03-settings-mcp-servers` Behavior 12), unless another connected Connector rides it.
   - A Google Connector first takes its access back at Google, unless another Google Connector uses the same Google account; a Google that does not answer does not stop Disconnect.
   - Loki logs deletes the console's Grafana sign-in from the Keychain, and New Relic logs deletes its User API key and goes back to the MCP route. Render's key and Terraform's token leave with their server; each stays valid at the service until the operator deletes it there.
   - It clears `login`, `account_label` and `status_detail`.
   - It stops a sign-in still waiting on the browser, `claude mcp login` included, so a second Connect starts clean.
10. Disconnect does not sign `pup`, `gh`, `glab`, `bkt`, `slashdocs` or `aws` out. The operator's own terminal shares that login. The console stops calling the CLI for this Connector.
11. An action that needs a Connector whose status is not `ok` is refused with `connector_not_connected`, naming the Connector. Nothing is started.
12. Reading the list checks again, in the background, every connected Connector that is not reached only through an MCP Server, when its last check is older than 10 minutes. A Connector reached only through its MCP Server (Jira, Slack, Sentry, Shopify, Figma, Notion, Shortcut, Render, Terraform, Vercel, Cloudflare, Stripe, Jenkins, Azure DevOps, Gmail) takes its server's status from the kept readings on each read, so it moves when the server does; the stored reason stays while the status is unchanged. The list starts no Probe. The automatic health checks (`automatic-health-checks`) check every connected Connector on the operator's schedule: a Connector reached only through its MCP Server reads that one server alone in the active account.
13. Every check and sign-in sends `connection.checked` with target `connector`.
14. No response, event or log carries a token.
15. Connect while a sign-in for the same Connector still waits stops that sign-in and starts a new one. For Loki, New Relic, CloudWatch logs and AWS a second Connect during the wait changes nothing.
16. A Connector whose MCP Server the operator turned off in Integrations reads `fail`, "<server> is turned off in MCP servers". Connect turns the server back on. A check of a Connector reached only through its MCP Server, whose server is not registered, reads `auth`, "<server> is not registered".
17. A browser sign-in that the operator does not finish within 5 minutes is stopped and reads `auth`.
18. The picked Connector's pane lives in the address as `?open=connector:<id>` (`03-settings-mcp-servers` Behavior 18).

## Settled

- **Connectors and how each is reached** (ADR 0005: through a tool Claude also uses):

  | Connector | Via | Sign-in |
  | --------- | --- | ------- |
  | `datadog` | `pup` CLI, and the `datadog-pup` MCP Server | OAuth through `pup` |
  | `jira` | Atlassian MCP Server | OAuth through Claude Code |
  | `slack` | Slack MCP Server | OAuth through Claude Code, with the Slack app chosen ([slack-own-app](slack-own-app.md)) |
  | `sentry` | Sentry MCP Server | OAuth through Claude Code |
  | `github` | `gh` CLI, and the `github` MCP Server | OAuth through `gh` |
  | `gitlab` | `glab` CLI | OAuth through `glab` |
  | `bitbucket` | `bkt` CLI, and the Atlassian MCP Server; git over SSH | OAuth through Claude Code, then through `bkt` |
  | `shopify` | Shopify Dev MCP Server (`npx -y @shopify/dev-mcp@latest`) | none |
  | `slashdocs` | `slashdocs` CLI | sign-in through `slashdocs` |
  | `google_docs`, `google_sheets`, `google_drive` | the console's Google bridge, an MCP Server per product | Google's sign-in, run by the console (`google-workspace-connector`) |
  | `otel_logs` | a folder on this Mac | none: choose the Log folder |
  | `cloudwatch_logs` | `aws` CLI | `aws login` or `aws sso login` |
  | `loki_logs` | Grafana Cloud's hosted MCP Server | Grafana's sign-in, run by the console |
  | `new_relic_logs` | New Relic's hosted MCP Server, or its API with a User API key | OAuth through Claude Code, or the key |
  | `figma` | Figma's hosted MCP Server | OAuth through Claude Code |
  | `notion` | Notion's hosted MCP Server | OAuth through Claude Code |
  | `shortcut` | Shortcut's hosted MCP Server | OAuth through Claude Code |
  | `render` | Render's hosted MCP Server through `mcp-remote` | an API key pasted in the pane, kept in the Keychain |
  | `terraform` | HashiCorp's hosted MCP Server for HCP Terraform through `mcp-remote` | an API token pasted in the pane, kept in the Keychain |
  | `vercel`, `cloudflare`, `stripe` | each service's hosted MCP Server | OAuth through Claude Code, or the console's own sign-in (`vercel-stripe-cloudflare-connectors`) |
  | `jenkins` | the Jenkins MCP Server plugin through `mcp-remote` | a username and API token pasted in the pane, kept in the Keychain |
  | `aws` | AWS's hosted MCP Server through `mcp-proxy-for-aws-cli`, and the `aws` CLI | `aws login` or `aws sso login` |
  | `azure_devops` | Microsoft's local Azure DevOps MCP Server | Microsoft's sign-in on the first call, or a personal access token kept in the Keychain |
  | `outlook`, `teams` | Softeria's local Microsoft 365 MCP Server, one preset each | Microsoft's device code sign-in, run by the console |
  | `gmail` | the console's Google bridge, read only | Google's sign-in, run by the console |

- **Fixed reads**: the console calls `pup`, `gh`, `glab` and `bkt` directly for checks, Scans and pull request lists, and `slashdocs` and `aws` for checks, with no model turn. Atlassian's OAuth token stays with Claude Code; `bkt` keeps its own in the Keychain (ADR 0005). Ticket and message work runs in agent sessions through the MCP Servers.
- **Order**: Datadog, Jira, GitHub, GitLab, Bitbucket, Slack, Sentry, Shopify, slashdocs, Google Docs, Google Sheets, Google Drive, OpenTelemetry logs, CloudWatch logs, Loki logs, New Relic logs, Figma, Notion, Shortcut, Render, Terraform, Vercel, Cloudflare, Stripe, Jenkins, AWS, Azure DevOps, Outlook, Teams, Gmail.
- **Slack sign-in**: Slack's MCP Server offers no dynamic client registration, so `slack` registers with a pinned OAuth app and `--callback-port 3118`: the app Claude Code's Slack plugin uses, or the operator's own ([slack-own-app](slack-own-app.md)). Connect registers it again when it was registered with another app.
- **Sentry**: kept as a Connector, as the architecture doc says, though the design shows "No Sentry connector yet".
- **Reports folder**: defaults to `reports` inside the data directory (`01-base-daemon-setup`), not the design's `~/.ops-console/reports`.
- **Check**: a check reads the CLI for a signed-in user (`pup auth status`, `gh api user`, `glab api user`, `bkt api /user`, `slashdocs auth whoami`) or, for a Connector reached only through its MCP Server, a read of that one server alone in the active account. The Google, log source and hosted-server Connectors check as their own specs say. A tool that fails to answer reads `fail`; a tool that is signed out reads `auth`.
- **GitHub sign-in**: `gh auth login --web --hostname github.com --git-protocol ssh --skip-ssh-key --clipboard`. With no terminal attached `gh` copies the one-time code and prints `https://github.com/login/device` without opening it; the Connector pane shows both. GitHub's own OAuth would need a registered app secret, which this public repo cannot ship.
- **GitLab sign-in**: `glab auth login --hostname <host> --web --git-protocol ssh --container-registry-domains <host>,<host>:443,registry.<host>`; the flags answer every prompt but the browser step.
- **MCP servers**: Jira and Bitbucket share `atlassian` (http), Slack is `slack` (http), Sentry is `sentry` (http), Datadog is `datadog-pup`, GitHub is `github` (stdio), Shopify is `shopify` (stdio), the Google Connectors are `google-docs`, `google-sheets` and `google-drive` (stdio), Loki logs is `grafana` (http), New Relic logs is `newrelic` (http), Figma is `figma` (http), Notion is `notion` (http), Shortcut is `shortcut` (http), Render is `render` (stdio), Terraform is `terraform` (stdio), Vercel is `vercel`, Cloudflare `cloudflare` and Stripe `stripe` (http), Jenkins is `jenkins`, AWS `aws`, Azure DevOps `azure-devops`, Outlook `outlook`, Teams `teams` and Gmail `gmail` (stdio). CloudWatch logs registers none; a start removes the `cloudwatch` server earlier releases registered, and leaves one of that name the operator added. `03-settings-mcp-servers` shows the Connector in `used_by`.
- **Design departure**: secrets go to the Keychain, not `~/.ops-console/secrets` (ADR 0004). The service Connectors' panes have no token field, config fields or Test. The log sources' panes hold only the choices their Connect needs, New Relic's pane takes a User API key (`one-click-log-sources`), Render's pane takes its API key (`render-connector`) and Terraform's its API token (`terraform-connector`).

## Not required

- **Live status**: a status can be 10 minutes old until the list is read again.
- **Editing config in the UI**: settings such as the Jira project or Slack channel keep their defaults; only the API changes them. The slashdocs server and the log sources' choices are set in their panes.
- **CLI sign-out**: after Disconnect, `pup`, `gh` and `glab` stay signed in for the operator's own terminal.

## Safety

The agent cannot change a Connector's config or disconnect one. Through the Setup tools' `connect_connector` ([sessions-set-up-connections](sessions-set-up-connections.md)) it starts a Connector's sign-in, through the same code as the endpoint, and the operator completes it in the browser. The console holds no Connector token in its database, its events or its log. The `gh` token for the `github` MCP Server, a Google refresh token, the Grafana sign-in, a New Relic User API key and a Render or Terraform key go only to the Keychain adapter.

## Database

```sql
CREATE TABLE connectors (
  id               TEXT PRIMARY KEY NOT NULL,      -- ConnectorId
  status           TEXT NOT NULL DEFAULT 'off',    -- HealthStatus
  status_detail    TEXT,
  account_label    TEXT,                           -- site, workspace or org shown in the list
  login            TEXT,                           -- signed-in user on a Git host
  config           TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(config)),  -- never a secret
  last_checked_at  TEXT
) STRICT;
```

Enums live in code only (`01-base-daemon-setup`):

| Enum | Values | Used by |
| ---- | ------ | ------- |
| `ConnectorId` | `datadog`, `jira`, `github`, `gitlab`, `bitbucket`, `slack`, `sentry`, `shopify`, `slashdocs`, `google_docs`, `google_sheets`, `google_drive`, `otel_logs`, `cloudwatch_logs`, `loki_logs`, `new_relic_logs`, `figma`, `notion`, `shortcut`, `render`, `terraform`, `vercel`, `cloudflare`, `stripe`, `jenkins`, `aws`, `azure_devops`, `outlook`, `teams`, `gmail` | `connectors.id` |
| `HealthStatus` | from `03-settings-mcp-servers` | `connectors.status` |

Migration of existing rows: none. The migration creates the table and inserts one row per `ConnectorId` with status `off` and that Connector's default config. The rows of Shopify, slashdocs, the Google Connectors, the log sources, Figma, Notion, Shortcut, Render, Terraform and the nine Connectors after them come from later migrations that insert them the same way and leave a row already there.

## API

### Common

Envelopes, auth and shared error codes come from `01-base-daemon-setup`. This spec adds these codes:

| Status | Error code | When |
| ------ | ---------- | ---- |
| 409 | `connector_not_connected` | The action needs a Connector whose status is not `ok`; `message` names it |
| 422 | `tool_missing` | A Connect needs `aws`, `uvx` or `npx` (CloudWatch logs `aws`, AWS `aws` and `uvx`, Outlook and Teams `npx`), or the AWS profile or log group list needs `aws`, and it is not on the PATH; `message` names the install command |
| 422 | `folder_not_found` | The Log folder is not a folder the daemon can read |
| 422 | `log_group_not_found` | A picked CloudWatch log group is not in the profile's region |
| 422 | `duplicate_service` | Two picked CloudWatch log groups are the same Service in the same env |
| 409 | `pick_required` | A Loki or New Relic sign-in waits on a data source or account and Connect named none |

`Connector`: all `connectors` columns, plus `name`, `via`, `sign_in` (`{ code, url }` while a sign-in waits on the operator, else `null`) and `pick` (`data_source` or `account` while a signed-in Loki or New Relic Connector waits on that choice, else `null`).

| Method and path | Body | Returns |
| --------------- | ---- | ------- |
| `GET /connectors` | | `Connector[]` in the fixed order; `meta.next_cursor` is `null` |
| `PATCH /connectors/:id` | `{ config }` | `Connector`; `validation_failed` with field names |
| `POST /connectors/:id/connect` | none for a service Connector; `api_key` for Render and Terraform; `slack_app` and `client_id` for Slack; `url`, `username` and `api_key` for Jenkins; `profile`, `server_region`, `region` and `allow_writes` for AWS; `organization`, `auth` and `pat` for Azure DevOps; `microsoft_account` for Outlook; for a log source, any of `region`, `account_id`, `api_key`, `datasource_uid`, `profile`, `log_groups`, `folder`, `setup`, `route`, `url`, `org_id`, `token` | 202. `connection.checked` reports `sign_in` changes and the result. A log source's bad choice returns `validation_failed` before it answers |
| `POST /connectors/:id/setup` | `{ setup: local \| prod }` | `Connector` with that setup of Loki logs or OpenTelemetry logs active |
| `POST /connectors/:id/checks` | | `{ status, status_detail, account_label, login, last_checked_at }` |
| `DELETE /connectors/:id/sign-in` | | `Connector` with `sign_in: null` and the status it had before Connect (Cancel) |
| `DELETE /connectors/:id/credentials` | | `Connector` with `status: off`, `login: null` (Disconnect) |
| `DELETE /connectors/:id` | | `Connector` with `status: off` and its default config (Delete, [integration-delete](integration-delete.md)) |
| `GET /connectors/cloudwatch_logs/profiles` | | The AWS profiles on this Mac, `default` first, each with its region; the AWS pane uses it too |
| `POST /connectors/cloudwatch_logs/profiles` | an IAM Identity Center profile (`aws-connector`) | The profile added to the AWS config |
| `GET /connectors/cloudwatch_logs/log-groups` | query `profile`, `region` | The log groups of that profile and region, or the Connector's own when none are given |
| `GET /connectors/loki_logs/datasources` | | The Loki data sources of the signed-in stack; `invalid_state` while not signed in |
| `GET /connectors/new_relic_logs/accounts` | | The accounts the New Relic sign-in or key can read; `invalid_state` while not signed in |
| `POST /connectors/otel_logs/pick-folder` | | 200 `{ path }`: the folder the macOS dialog returned, or `null`. Nothing is stored |

The log source routes and their lists are specified in `one-click-log-sources` and the source specs.

Config shapes:

```json
{
  "datadog": {
    "site": "string",
    "environments": ["string"],
    "daily_scan_time": "HH:MM",
    "default_interval": "24h | 12h | 6h",
    "rapid_errors_per_10m": 100,
    "failing_errors_per_hour": 5,
    "ignore": [{ "kind": "status_class | route", "value": "string" }],
    "reports_folder": "string"
  },
  "jira": { "site": "string" },
  "github": { "org": "string | null" },
  "gitlab": { "host": "string" },
  "bitbucket": { "workspace": "string", "ssh_key_path": "string", "pr_target_branch": "string" },
  "slack": { "workspace": "string", "alert_channel": "string", "review_dm_to": "string", "slack_app": "claude | own", "client_id": "string" },
  "sentry": { "org": "string | null" },
  "shopify": {},
  "slashdocs": { "server": "string" },
  "google_docs": {},
  "google_sheets": {},
  "google_drive": {},
  "otel_logs": {
    "folder": "string",
    "active_setup": "local | prod",
    "parked": { "folder": "string", "status": "HealthStatus", "status_detail": "string | null", "checked_at": "string | null" },
    "...scan fields": "as datadog, without site"
  },
  "cloudwatch_logs": {
    "profile": "string",
    "region": "string",
    "log_groups": [{ "name": "string", "service": "string", "env": "string" }],
    "...scan fields": "as datadog, without site"
  },
  "loki_logs": {
    "route": "grafana_cloud | grafana_url | direct",
    "datasource_uid": "string",
    "url": "string",
    "org_id": "string",
    "active_setup": "local | prod",
    "parked": { "route": "...", "datasource_uid": "...", "url": "...", "org_id": "...", "status": "HealthStatus", "status_detail": "string | null", "checked_at": "string | null" },
    "...scan fields": "as datadog, without site"
  },
  "new_relic_logs": {
    "account_id": "digits, or empty",
    "region": "US | EU | JP",
    "route": "mcp | key",
    "...scan fields": "as datadog, without site"
  },
  "figma": {},
  "notion": {},
  "shortcut": {},
  "render": {},
  "terraform": {},
  "vercel": {},
  "cloudflare": {},
  "stripe": {},
  "jenkins": { "url": "string", "username": "string" },
  "aws": { "profile": "string", "server_region": "string", "region": "string", "allow_writes": true },
  "azure_devops": { "organization": "string", "auth": "interactive | pat" },
  "outlook": { "account": "work | personal" },
  "teams": {},
  "gmail": {}
}
```

`connection.checked` (target `connector`) is defined in `03-settings-mcp-servers`.

## UI

Integrations, in its Services groups and A→Z by name within each (`03-settings-mcp-servers` Behavior 17), under the page's health strip and banner (`automatic-health-checks`): one card per Connector with its brand icon, name, `via` under it followed by the account label (a log source adds its folder, or its profile and region), a status pill (○ not connected, ◌ signing in while `sign_in` is set, ◌ checking, ● connected, ◐ needs auth, ✕ failed) and one action: Connect when off, Sign in for `auth` (Reconnect on a log source), Reconnect for `fail`, Manage when connected. Picking a card opens the Connector pane beside the list (Behavior 18), with the name, its status and Close on top, reading "Connect <name> to Ops Console" and "Reached through <via>." over one numbered step, "1 Sign in to <name>", with Connect on the right ("Opens <name>'s sign-in page in your browser. Nothing to fill in here."). Shopify's step reads "Add Shopify" and "Adds its MCP server. No sign-in needed." While the sign-in waits, the step says "Finish in the browser tab that opened. This updates on its own.", its button reads "Waiting…" and is disabled, a Cancel button beside it stops the sign-in, and it shows GitHub's code ("Enter this code (already copied)") and an Open <name> ↗ link to the page (Open Google ↗ for a Google Connector). Google's step reads "Opens Google in your browser. Pick the Google account to use; every Claude account uses it." Once connected, the step reads "Signed in as <login>", with the account label after it when that differs, or "Signed in to <account label>" when there is no login, and its button is Reconnect. Any Connector that is not off shows Disconnect… ("Stops the console using <name>."), whose confirm reads "Signs out and stops Claude from using it. Monitor and tasks that rely on it pause. Your own terminal stays signed in to the CLI." A Google Connector's confirm reads "Stops the console using it and takes its access back at Google. Every Claude account loses it." and each log source's confirm says what it removes. slashdocs' pane also has a "slashdocs server" field over the step ("Blank uses the server the slashdocs CLI already signed in to."). Connect saves a changed server first. The other service panes have only Connect, Reconnect and Disconnect: no config fields and no Test. The log sources' panes add the choices above their step (`one-click-log-sources`), and Render's and Terraform's panes a field for the key (`render-connector`, `terraform-connector`). Config keeps its defaults unless set through `PATCH /connectors/:id` or a pane's choice.

- Loading: "Loading integrations…" until the Connectors and MCP Servers answer; then statuses refresh as checks return. A server list that does not load reads "Could not read MCP servers: <reason>".
- Not connected: the step's action is Connect.
- Error: `status_detail` in the step, with Connect (Reconnect on a log source). A failed Connect or Disconnect call shows its message under the step. A list that does not load reads "Could not read Connectors: <reason>".

## Rejected

- **API clients written into the console for each service**: ADR 0005. Claude already reaches them through MCP Servers and CLIs, and the console reuses those.
- **Signing the CLIs out on Disconnect**: it would also sign the operator's own terminal out.
- **Token fields for GitLab and Bitbucket**: the operator had to make and paste a token. `glab --web` and Atlassian's OAuth sign in without one (ADR 0005).

## Seams

- **Backend + SQLite, over HTTP** (fakes for `pup`, `gh`, `glab`, `bkt`, `slashdocs`, `aws`, `brew`, Google, the Probe, the `claude` CLI and the Keychain adapter): 1 to 12, 14 to 17.
- **Backend + SQLite, over WebSocket**: 5, 13.
- **Browser** (Playwright, the lists answered by the test): 2, 5, 18, and the pane's text.

## Out of scope

- What Monitor does with Datadog and Jira: `08-monitor-dashboard`.
- Pull request lists and `is_mine`: `07-workspace`.
- Slack alert ingestion.
