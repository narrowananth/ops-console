# Connectors

**Status:** current
**Screens:** Integrations (Connector rows and the Connector pane, the Sign-in section, Used by Connectors under On this machine), the sidebar's Integrations badge

The operator signs the console in to outside services from Integrations, one Connector per service, and sees at a
glance which ones work. Connect opens the provider's own sign-in; for most Connectors nothing is typed in the console.
Once connected, the service's MCP Server reaches every Session's runs, whichever agent account the run uses, and the
console reads the CLIs it needs for checks, Scans and pull request lists with no model turn. The log sources
(OpenTelemetry, CloudWatch, Loki and New Relic logs) are Connectors too; their panes and Scans are in their own specs
and only their shared lifecycle is here.

## Behavior

### List and status

1. `GET /connectors` returns all 30 Connectors in the fixed order of `ConnectorId` (`shared/src/connectors.ts`), each
   with `name`, `via`, status, account label, `login`, config, `customized`, `sign_in`, `pick` and `check`. A
   migration seeds every row `off` with its default config.
2. A list read checks again, in the background, each connected Connector that is not reached only through its MCP
   Server, once its last check is over 10 minutes old. A Connector reached only through its server (`SERVER_ONLY`: Jira,
   Slack, Sentry, Shopify, Figma, Notion, Shortcut, Render, Terraform, Vercel, Cloudflare, Stripe, Jenkins, Azure
   DevOps, Gmail) takes the server's kept reading on each read. The list starts no Probe.
3. A check reads the CLI for a signed-in user (`pup auth status`, `gh api user` with the token runs get, `glab api
   user`, `bkt api /user` asked anew, `slashdocs auth whoami`), or the Connector's own check below, or one read of its
   server alone in the active account. A tool that does not answer reads `fail`; one signed out reads `auth`.
4. A server-only Connector, AWS, Outlook or Teams whose server the operator turned off reads `fail`, "<server> is turned
   off in MCP servers"; Connect turns it back on. A server-only Connector whose server is not registered reads `auth`,
   "<server> is not registered" (AWS, Outlook and Teams read `fail`).
5. For Render, Terraform, Jenkins and Azure DevOps, a server failure whose text says 401, 403, unauthorized, forbidden
   or an invalid key or token reads `auth` with the service's words; any other failure reads `fail`.
6. An action that needs a Connector whose status is not `ok` is refused with 409 `connector_not_connected`, naming it.
   Nothing starts.
7. Every check and sign-in change sends `connection.checked` with target `connector`. No response, event or log carries
   a token.

### Connect, Cancel and Disconnect

8. Connect answers 202 and runs the sign-in in the background. A body is refused with `validation_failed` before
   anything starts when a field is bad or a required key is missing.
9. A server-backed Connector's Connect registers its server in the Claude Code home and every Claude account if
   missing, turns it on if off, and signs in. An http server that lets the console register gets the Daemon sign-in
   (Behavior 21); otherwise Claude Code's sign-in opens once, in the Claude Code home while the Console relay is on, else
   the active account.
10. While a sign-in waits, `sign_in` holds `{ code, url }`: the page to open and, for GitHub, Outlook and Teams, the
    one-time code. It is `null` once the sign-in ends.
11. When the provider's sign-in ends the console records a check before any later step (such as registering GitHub's
    server), so the pane stops waiting within a second. A later step that fails records `auth` with its reason.
12. A browser sign-in not finished in 5 minutes stops and reads `auth` (Outlook and Teams wait 15 minutes). Cancel
    (`DELETE /connectors/:id/sign-in`) stops a waiting sign-in, `claude mcp login` included, and keeps the status from
    before Connect.
13. Connect while the same Connector's sign-in waits stops that sign-in and starts a new one. For CloudWatch logs, AWS,
    Loki logs and New Relic logs a second Connect during the wait changes nothing.
14. Disconnect stops a waiting sign-in and removes the Connector's server from every folder, unless another connected
    Connector rides it (Jira and Bitbucket share `atlassian`). It deletes the Keychain items that go with the server,
    clears `login`, `account_label` and `status_detail`, and sets `off`. Jenkins, AWS and Azure DevOps also go back to
    their default config. Other config stays.
15. Disconnect signs none of the operator's CLIs out (`pup`, `gh`, `glab`, `bkt`, `slashdocs`, `aws`) and revokes
    nothing at the service, except a Google Connector (Behavior 37).
16. `PATCH /connectors/:id` validates config per Connector: a bad value answers `validation_failed` naming the fields
    and saves nothing; a blank field keeps its value. Connectors whose settings change only through Connect have an
    empty schema or refuse every field that way.

### Delete

17. Delete (`DELETE /connectors/:id`) does what Disconnect does, then also: purges its server from the Claude Code home
    and every Claude account with `claude mcp logout` and `claude mcp remove` while registered there; deletes every
    Keychain item for the server (`mcp:<name>`, `mcp-argv:<name>`, `mcp-sign-in:<name>`), its `hosted_sign_ins` refusal,
    its `mcp_server_states` row, its Start with every Session entry and its check history; deletes the Connector's own
    items (Loki logs' Grafana sign-in and both setups' tokens, New Relic's User API key); puts config back to
    `DEFAULT_CONNECTOR_CONFIG`; deletes its `health_checks` rows.
18. Outlook and Teams first run Softeria's `--logout` for that app. A failed `--logout` does not stop Disconnect or
    Delete; the Connector's detail then says the saved sign-in may remain and names the folder to delete.
19. A server another connected Connector rides stays, with its sign-in. A purge that fails answers `upstream_failed`;
    the Connector reads `off` with its settings kept.
20. The pane offers Delete… whenever there is something to delete: not off, a sign-in waits, a secret is held, the
    server is listed as removed, or `customized` (config differs from defaults). The row offers
    Delete… beside its action when the Connector is off, failed or needs auth, never when connected; it opens the pane
    with the confirm showing.

### Sign-ins for every account

21. An http or sse server signed in with OAuth, with no pinned client and not refused, gets the Daemon sign-in: the
    console registers its own client with the server, the browser sign-in opens, and the tokens go to the Keychain. The
    console then registers the Hosted bridge in its place in every Claude account and the Claude Code home, so every
    account and CLIProxy use the one sign-in. The row still shows the hosted server's transport and URL. Only the
    operator writes a Secret reference: a registration, token or refresh answer that holds one is refused, and what was
    stored before it stays.
22. A server that turns the console's client away is kept refused in the `hosted_sign_ins` setting until the operator
    removes it, and the same Connect goes on with Claude Code's sign-in. New Relic and Vercel are refused by name; Slack
    pins its client and never tries. A server with no sign-in metadata the console can use also goes on with Claude
    Code's sign-in, and that is not kept as a refusal.
23. The Hosted bridge holds no refresh token. It asks `POST /mcp-servers/:name/bridge-token` with its key at start and
    after a 401. The daemon refreshes one at a time per server.
24. The Signed-in check of a Daemon sign-in is an authenticated initialize and tool list, then the first identity tool
    the server offers that is `readOnlyHint` and takes no argument (`atlassianUserInfo`, `notion-get-self`, `get_me`,
    `whoami`, `get_whoami`, `users-get-current`, `get_current_user`, `list_workspaces`, `slack_read_user_profile`) to
    name who. A server that also lists its tools with no token reads `no_sign_in`, and one that answers the check with
    an error reads `not_checked`. A 401 gets one refresh and one retry. A per-account sign-in is checked by reading the
    token Claude Code keeps in that account's Keychain item and making the same call; the daemon never writes the item
    or refreshes it. When that token is past its end the daemon has Claude Code reconnect the server and reads it again;
    with no readable item the Probe answers, and the check reads `not_checked` at best.
25. Checks run on Connect, Reconnect, the health watch, page open (when older than 2 minutes) and before a run. A
    Claude Code run whose account needs a sign-in for a server it starts gets one line per such server in the Session,
    "<server> needs a sign-in for <account>: sign in from Integrations", and its prompt tells the agent to send the
    operator there.
26. A Claude account added, or newly signed in, gets every server another account registers that it lacks. A server
    still on per-account sign-ins names the accounts missing it, offers Sign in for the other accounts, and counts on
    the sidebar's Integrations badge. The console opens no browser on its own.
27. Use for every account moves a per-account server to the Daemon sign-in. A working per-account sign-in is replaced
    only once the Daemon sign-in has finished.

### Reach in runs

28. Every Session's runs, a PR Session's Rounds included, start every connected Connector's server (except `grafana`
    while the active Loki Setup reads an address) and may call all its tools, writes included, as the Session's Access
    mode allows. The console refuses no tool and asks nothing of its own.
29. A Verification keeps only the Alert's log source server (`datadog-pup`, `aws` for a CloudWatch Alert, `grafana` or
    `newrelic`; with no Alert, `datadog-pup`, `grafana` and `newrelic`); a Fix keeps those plus `github` and
    `atlassian`; a Reply in thread keeps `github` and `atlassian` (`backend/src/agent/mcp-scope.ts`). A Trigger skill
    cannot add more.
30. A call to Figma, Notion, Shortcut, Render, Terraform, Vercel, Cloudflare, Stripe, Jenkins, AWS, Azure DevOps,
    Outlook or Teams in a Claude Code or Codex run writes an Action Log row with the tool and up to five of its
    inputs, each capped at 120 characters. The same vendor's server under another name (a claude.ai connector, a
    plugin, a hand-added name, in any case) is logged the same way (`backend/src/agent/tool-classes.ts`). A Cursor run
    writes no row for these calls. Per-server rules are in the Connectors section below.
31. A service that refuses a call sends its own message to the agent as a tool error. The Connector's status does not
    change until its next check.
32. In any Session but a PR Session, the agent's Setup tool `connect_connector` starts a Connect through the same code
    as the endpoint; the operator finishes it in the browser. For a device code sign-in it answers with the code and
    link once printed, waiting up to 10 seconds.

### Connector programs

33. The Local tool scan also looks for the Connector programs on the login PATH: `pup`, `gh`, `github-mcp-server`,
    `glab`, `bkt`, `slashdocs`, `uvx`, `npx`, `brew` and `cursor-agent`. Each entry has `kind: connector`, `used_by`
    (the Connectors that use it: `uvx` AWS; `npx` Render, Terraform, Jenkins, Azure DevOps, Outlook and Teams; `brew`
    GitHub and GitLab), `installable` and `hint`. Scan, Sync, versions, install routes per OS and the install queue are
    the Local tools' ([mcp-servers](mcp-servers.md)).
34. A run is not told about Connector programs; a `gh` or `pup` command runs in the run's shell or through
    `run_integration`.
35. GitHub's and GitLab's Connect install a missing `gh`, `github-mcp-server` or `glab` first: on macOS in one
    `brew install`, refused with "install Homebrew from brew.sh" when Homebrew is missing; elsewhere through the
    program's install route, refused with its hint when it has none.

### Connectors

#### Datadog

36. `pup` CLI. Connect runs `pup auth login`, then registers `datadog-pup` (`pup mcp serve`) when the installed `pup`
    has an `mcp` command. `pup` keeps its own sign-in. Scans: [monitor and fixes](monitor-and-fixes.md).

#### Google Docs, Google Sheets, Google Drive and Gmail

37. Each is its own Connector and may use a different Google account. Connect runs Google's sign-in from the daemon:
    authorization code with PKCE, a loopback redirect on a port picked per sign-in, the client the build ships
    (`OPS_CONSOLE_GOOGLE_CLIENT_ID` and `_SECRET` in dev, else `google-client.json` written at packaging). A build with
    none ends `auth`, "Google sign-in is not set up in this build". The refresh token, client id and secret go to
    `mcp:<server>` in the Keychain, and the Google bridge (`ops-console google-mcp <product>`) registers as
    `google-docs`, `google-sheets`, `google-drive` or `gmail`. The check mints an access token: `invalid_grant` reads
    `auth`, no answer `fail`. Disconnect revokes at Google unless another connected Google Connector has the same
    account; Delete revokes nothing.
38. Scopes are `openid`, `email` and one product scope each: `documents`, `spreadsheets`, `drive.readonly`,
    `gmail.readonly`. Drive's tools are `search_files`, `get_file`, `read_file`; Gmail's are `search_messages`,
    `read_message`, `read_thread`, `list_labels`. Neither has a write tool, so no Access mode can change Drive or the
    mailbox. Text is cut at 100,000 characters; Drive refuses binary files and files over 1 MB; Gmail never reads an
    attachment's content.

#### Jira and Bitbucket

39. Both ride Atlassian's `atlassian` server (http, Daemon sign-in). Bitbucket then signs `bkt` in with `bkt auth login
    --kind cloud --web` unless `bkt api /user` already answers, and its status follows `bkt`. No `bkt` ends `auth` with
    where to get it. Bitbucket after Jira opens no second Atlassian sign-in.

#### GitHub and GitLab

40. GitHub: `gh auth login --web --hostname github.com --git-protocol ssh --skip-ssh-key --clipboard`; the pane shows
    the copied code and `https://github.com/login/device`. It then registers `github` (`github-mcp-server stdio`) with
    the `gh auth token` as `GITHUB_PERSONAL_ACCESS_TOKEN` in the Keychain, and registers again only when the token
    changed. GitLab: `glab auth login --web` for the configured host, skipped when `glab` is already signed in there.
    GitLab has no MCP Server. `login` is the host's user name, used to tell the operator's own pull requests apart.

#### Slack

41. `slack` (http) with a pinned OAuth client and callback port 3118, signed in by Claude Code per folder. The pane's
    Slack app card picks Claude's app (default) or Your own app with a client ID (`digits.digits`), signed in with PKCE
    and no secret; redirect `http://localhost:3118/callback`. Connect keeps the choice before the sign-in, and a choice
    unlike the registered one registers the server again. Disconnect keeps the choice and client ID. `via` reads
    "Slack MCP · your own Slack app" for your own app.

#### Sentry, Figma, Notion, Shortcut, Vercel, Cloudflare and Stripe

42. Each registers its vendor's hosted http server (`sentry`, `figma`, `notion`, `shortcut`, `vercel`, `cloudflare` at
    `https://mcp.cloudflare.com/mcp` in Code Mode, `stripe`) and signs in by Behavior 21. Vercel always stays on Claude
    Code's per-account sign-in. Stripe's sign-in lasts 14 days; then the check reads `auth`.
43. Figma's run prompt tells the agent, when Figma refuses a call, to call `whoami` once and report the plan and seat
    instead of retrying. Every Stripe call logs only its `method` and `path`; Cloudflare's `execute` logs its `code`
    and `account_id`.

#### Shopify

44. `shopify` (`npx -y @shopify/dev-mcp@latest`), no sign-in. Connect registers it and reads it alone.

#### slashdocs

45. `slashdocs auth login` to the server set in the pane, or the CLI's active one when blank; skipped when `slashdocs
    auth whoami` already reads a user. No `slashdocs` ends `auth`. No MCP Server.

#### Render and Terraform

46. The pane takes an API key (Render) or a user or team token (Terraform), 8 to 200 characters. It goes to the
    Keychain as `RENDER_AUTH` or `TERRAFORM_AUTH`, `Bearer <key>`, and the server registers as `npx -y mcp-remote
    <hosted url> --header Authorization:${…}`, so the key reaches only that process. Reconnect with the field empty
    keeps the held key; Connect with none held, or while off, is `validation_failed`. Terraform reaches HCP Terraform
    (US) only. A key, a Jenkins API token or an Azure DevOps token may be a Secret reference: the Keychain keeps the
    reference, also through a Reconnect, and the launcher reads the secret when the server starts.

#### Jenkins

47. Connect takes `{ url, username, api_key }`. The URL is http or https, may carry a path, no user, query or fragment;
    the username has no `:`. The header `Basic base64(user:token)` goes to the Keychain as `JENKINS_AUTH`. Connect
    first reads `<url>/mcp-health` with no sign-in: 404 reads `fail` naming the MCP Server plugin, 503 "shutting down",
    no answer `fail` with the reason; none registers a server. Then it registers `npx -y mcp-remote
    <url>/mcp-server/mcp --transport http-only --no-oauth [--allow-http] --header Authorization:${JENKINS_AUTH}`. A
    changed username needs a new token. The check reads `/mcp-health` and the server. Logged calls show job names,
    build numbers and parameter names, never values or scripts.

#### AWS

48. Connect takes `{ profile, server_region, region, allow_writes }` and needs `aws` and `uvx` (`tool_missing`
    otherwise). A profile the AWS CLI does not list is refused with `validation_failed`, and an AWS CLI older than
    2.32.0 is refused when the profile needs `aws login`. `server_region` is one of the eight in `AWS_MCP_REGIONS`; it
    defaults to `region` when that is one of them, else `us-east-1`. A profile `aws sts get-caller-identity` accepts
    connects before Connect answers; otherwise `aws sso login` for an IAM Identity Center profile, `aws login` for the
    rest. The server is `uvx mcp-proxy-for-aws-cli@latest https://aws-mcp.<server_region>.api.aws/mcp --profile <p>
    --metadata AWS_REGION=<region>`, plus `--read-only` with writes off (on by default). An `aws` server with another
    command is left alone and Connect answers `duplicate`. No AWS secret is stored. The check is `get-caller-identity`;
    an Identity Center role shows by its permission set. AWS is separate from CloudWatch logs; both may name the same
    profile, and the pane's Add an IAM Identity Center profile form is shared with it.

#### Azure DevOps

49. Connect takes `{ organization, auth, pat }`; a pasted `dev.azure.com` or `visualstudio.com` URL is cut to the name.
    `interactive` (default) registers `npx -y @azure-devops/mcp <org>` and the server opens Microsoft's sign-in on its
    first call; the console holds nothing. `pat` takes a 20 to 200 character token, stores
    `base64("ops-console:" + pat)` as `PERSONAL_ACCESS_TOKEN` in the Keychain and adds `-a pat`. A changed organization
    or route registers again; switching to `interactive` drops the token. `via` adds "· token" on the token route.

#### Outlook and Teams

50. Softeria's `@softeria/ms-365-mcp-server` with one preset each, `outlook` or `teams`. Connect runs `--login` with
    `--org-mode` (left out for a personal Outlook account), reads the device code and link from its output, and waits
    15 minutes from when the code shows. On sign-in it runs `--verify-login`, registers `outlook` or `teams`, and keeps
    Outlook's account kind. Teams is work or school only. Each app's tokens sit in its own folder,
    `ms-365-mcp-server/ops-console-<app>/` under the OS app support folder, passed as `MS365_MCP_TOKEN_CACHE_PATH` and
    `MS365_MCP_SELECTED_ACCOUNT_PATH`; the console stores nothing else. The check is `--verify-login`. A server that
    cannot reach Graph, or an `npx` that cannot start it, reads `fail`. Logged calls never show a message body or file
    content.

#### Log sources

51. OpenTelemetry logs, CloudWatch logs, Loki logs and New Relic logs connect as
    [log sources](log-sources.md) says.

## Settled

- **Reach**: every service through an MCP Server or a CLI Claude Code also uses (ADR 0005); the console writes no API
  client per service.
- **Secrets**: a key, token or header the console holds goes to the launcher's Keychain item for the server and reaches
  only that server's process at start, never a Claude Code config file (ADR 0004).
- **Fixed reads**: checks, Scans and pull request lists call `pup`, `gh`, `glab`, `bkt`, `slashdocs` and `aws` directly,
  with no model turn.
- **Device code sign-ins**: GitHub's `gh`, and Outlook's and Teams's Softeria server, are run by the daemon, which shows
  the code in the pane.
- **Outlook and Teams token folders**: one per app, so signing one out leaves the other signed in.
- **Groups**: Code & tickets, Logs & monitoring, Docs & design, Run & ship, Chat, More services
  (`frontend/src/integrations/groups.ts`); A to Z within each.
- **Google Drive and Gmail read only**: the bridge offers no write tool, so no Access mode can change them.
- **AWS writes on by default**: the profile's IAM rights are the bound; the switch adds `--read-only`.
- **Jenkins `--no-oauth`**: Jenkins has no OAuth, so a refused token ends the start instead of waiting for a browser.

## Not required

- **Live status**: a CLI-backed status can be 10 minutes old until the list is read again.
- **Config in the UI**: Jira site, Slack channel and the like keep their defaults unless set through `PATCH`.
- **Signing CLIs out or revoking at the service**: the pane's confirm says where to revoke.
- **Read-only modes** for Notion, Render with a read and write key, Outlook, Teams, Vercel, Cloudflare and Stripe; the
  service's own permissions bound them.
- **One Slack sign-in for every account**: Slack takes only its partner clients, so each Claude Code folder signs in.
- **Several accounts, organizations or controllers per Connector**.

## Safety

The agent cannot change a Connector's config, disconnect or delete one. Through `connect_connector` it only starts a
sign-in the operator completes. In Session runs it gets every tool of every connected server, writes included, as the
Access mode allows; text it reads (a log, a page, a mail) can steer a write. Calls to the servers named in Behavior 30
have an Action Log row in Claude Code and Codex runs, and none in Cursor runs. The Hosted bridge's key sits in the
launcher's item with the exact command registered, and the launcher hands item values only to that command; a server
that wraps the launcher gets nothing, and the API refuses a server that runs `ops-console` or sets an `OPS_CONSOLE_`
variable. The launcher and bridges drop `NODE_OPTIONS`, `NODE_PATH` and `DYLD_*`. A run's own commands can still read
`~/.aws`, the Microsoft token folders and Claude config as the operator (ADR 0006).

## Database

`connectors` in `backend/src/db/schema.ts`: one row per `ConnectorId`.

- `status`: `HealthStatus`; `status_detail`: the reason shown under the step.
- `account_label`: site, workspace, org, host, profile or email shown on the row; `login`: the signed-in user.
- `config`: JSON per `connectorConfigSchemas`, never a secret.
- `last_checked_at`.

Setting `hosted_sign_ins`: `{ "refused": { "<server>": "<reason>" } }`. Check history is in `health_checks` with
target `connector`.

## API

`Connector`: the row plus `name`, `via`, `customized`, `sign_in` (`{ code, url }` or `null`), `pick` (`data_source`,
`account` or `null`) and `check` (`{ result: signed_in | needs_sign_in | not_checked | no_sign_in, detail, account,
checked_at }` or `null`).

| Method and path | Body | Returns |
| --------------- | ---- | ------- |
| `GET /connectors` | | `Connector[]` in fixed order |
| `PATCH /connectors/:id` | `{ config }` | `Connector`; 400 `validation_failed` |
| `POST /connectors/:id/connect` | `connectBodySchema`: `api_key`; `url`, `username`; `slack_app`, `client_id`; `profile`, `server_region`, `region`, `allow_writes`; `organization`, `auth`, `pat`; `microsoft_account`; log source fields | 202; 400 `validation_failed` for a bad body, 422 `validation_failed` for a bad region or pick, 422 `tool_missing`, 409 `duplicate`, 409 `pick_required`, 409 `invalid_state` when the AWS CLI is too old for the sign-in; the log sources' own codes are in [log-sources](log-sources.md) |
| `POST /connectors/:id/checks` | | `{ status, status_detail, account_label, login, last_checked_at }` |
| `DELETE /connectors/:id/sign-in` | | `Connector` (Cancel) |
| `DELETE /connectors/:id/credentials` | | `Connector`, `off` (Disconnect) |
| `DELETE /connectors/:id` | | `Connector`, `off`, default config (Delete); 502 `upstream_failed` |
| `GET /connectors/cloudwatch_logs/profiles` | | AWS profiles, `default` first, with region (AWS pane too) |
| `POST /connectors/cloudwatch_logs/profiles` | `awsSsoProfileSchema` | 201 the profile; 409 `duplicate` |
| `POST /mcp-servers/:name/share` | | 202 (Use for every account); 409 `invalid_state` |
| `POST /mcp-servers/:name/sign-ins` | | 202 (Sign in for the other accounts); 409 `invalid_state` |
| `POST /mcp-servers/signed-in-checks` | | 202, due checks run |
| `POST /mcp-servers/:name/bridge-token` | `{ key, url, refused? }` | `{ access_token }`; 403 `unauthorized`; 409 `invalid_state`; 502 `upstream_failed` |

The log source routes (`setup`, `log-groups`, `datasources`, `accounts`, `pick-folder`) are in the log source specs.
`GET /machine/local-tools`, its refresh and install are in [mcp-servers](mcp-servers.md).

## UI

- **Row**: brand mark, name, `via` and account label, a status pill (not connected, signing in, checking, connected,
  needs auth, failed, and the Signed-in check's reading, "signed in", "reachable (no sign-in needed)", "reachable,
  sign-in not checked" or "needs sign-in", with the account it was for), and one action: Connect, Sign in, Reconnect or
  Manage, plus Delete… per Behavior 20.
- **Pane** (`?open=connector:<id>`): "Connect <name> to Ops Console", "Reached through <via>.", any choice card or
  fields above one numbered step "Sign in to <name>" with Connect. Waiting: "Finish in the browser tab that opened. This
  updates on its own.", a disabled Waiting… button, Cancel, an Open <name> link, and the code with Copy for a device
  code sign-in. Connected: "Signed in as <login>" or "Signed in to <account label>", Reconnect, Disconnect… and Delete…
  with confirms that say what goes and what stays. A server Connector adds the Sign-in section: who holds the sign-in,
  accounts signed in and missing, the last check, and Use for every account or Sign in for the other accounts. When the
  Connector's own check passes and its MCP Server fails, the pane shows "MCP Server <name>: <detail>".
- **Loading**: "Loading integrations…". **Error**: `status_detail` under the step; a failed call's message under the
  step; "Could not read Connectors: <reason>" when the list fails.
- **Used by Connectors**: a section after On this machine, one tile per Connector program with version and "Used by …",
  Not installed with Install or the hint.

## Tests

- `backend/test/connectors.test.ts`: 1 to 20, 33 to 36, 39 to 47.
- `backend/test/hosted-sign-in.test.ts`: 21 to 27, 42.
- `backend/test/sign-in-google.test.ts`, `google-bridge.test.ts`, `google-client.test.ts`, `google-content.test.ts`: 37,
  38.
- `backend/test/aws-server.test.ts`, `aws-sso-profile.test.ts`: 48. `azure-devops-server.test.ts`: 49.
  `microsoft-365-sign-in.test.ts`: 18, 50. `local-tools.test.ts`: 33 to 35.
- `frontend/e2e/integrations-sign-in.spec.ts`, `integrations-groups.spec.ts`, `integration-delete.spec.ts`,
  `local-tools.spec.ts`, and one `*-connector.spec.ts` per Connector (`aws`, `azure-devops`, `figma`, `gmail`,
  `google-connectors`, `jenkins`, `notion`, `outlook-teams`, `render`, `shortcut`, `slack`, `terraform`,
  `vercel-stripe-cloudflare`): the pane text and states.

## Rejected

- **A key or header in Claude Code's registered config**: it would sit in a file in the clear (ADR 0004).
- **A key in the agent's environment for header expansion**: every command the agent runs would see it.
- **Copying Claude Code's per-account `mcpOAuth` items between accounts**: the console never writes them, and a rotating
  refresh token breaks every copy at the first refresh.
- **Handing the Hosted bridge the refresh token**: two bridges refreshing a rotating token sign each other out.
- **A Probe as the Signed-in check**: a server may list tools and still refuse each call.
- **Tool classes, where a write asks**: runs are never blocked or asked ([agent runs](agent-runs.md)).
- **Google's hosted MCP servers or claude.ai's Google connectors**: a billing account, or a sign-in tied to one Claude
  account.
- **One Microsoft 365 Connector with every tool**: over 300 tools in every run, and one token file shared by both apps.
- **Slack's client ID swapped in code for an internal app**: Slack's server takes only internal and Marketplace apps,
  so it would break every other install.
- **Signing CLIs out on Disconnect**: it would sign the operator's own terminal out.
