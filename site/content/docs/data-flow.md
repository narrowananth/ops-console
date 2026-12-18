# Data flow

This page says what moves between your Mac, the agent's provider and each Connector, and that none of it reaches an Ops Console server. The project runs no server your installation talks to. The [privacy policy](PRIVACY.md) has the short version.

## Who calls the service

- **The console's own calls.** A Scan, a Health check, a Recheck, a pull request list and a Pull request opening go from the daemon on your Mac to the service. No model turn is involved. What comes back stays on your Mac.
- **The agent's calls.** An MCP Server tool, the output of a `run_integration` command and a file the agent reads each return their result to the agent, and that result goes on to the agent's provider as part of the run.
- **The agent's commands.** A command a run executes, such as a build, a test, a package install or `curl`, goes from your Mac straight to the host it names. Nothing limits the hosts a run's commands reach, so a command in a run can reach any server your Mac can, and the agent's web tools are open. Whatever such a command returns goes to the agent and on to Anthropic's API.
- **The Browser panel and Terminals.** A page in a Session's Chrome calls whatever hosts it calls, as in your own browser, and a Terminals process runs as you. Neither goes through a model, and the panel lists the outside hosts a page called.

Samples and Reports the console stores reach the agent's provider only when a Verification or a Fix puts them in a prompt. This holds for the records of a Log folder too: the daemon reads the folder on your Mac, and the agent never does.

## By route

| Route | Connectors | Who calls the service | Where the result goes |
| ----- | ---------- | --------------------- | --------------------- |
| CLI the daemon calls | Datadog (`pup`), GitHub (`gh`), GitLab (`glab`), Bitbucket (`bkt`), slashdocs | The daemon, for the console's own reads. For the agent, the daemon runs any command it asks for through `run_integration`, at once. | A console read stays on your Mac. A command the agent asked for returns its output to the agent, so it goes to the agent's provider. |
| Hosted MCP server | Loki logs, New Relic logs | The daemon, for Scans of Loki on the Grafana Cloud route and of New Relic, with no model turn. It calls Grafana Cloud's tools with a token it holds in your Keychain, which it got by signing in itself. It calls New Relic's tools with the sign-in Claude Code stored for that server, which it reads at the moment of the call and never writes or refreshes. For the agent, Claude Code calls the same servers, registered by Connect, with its own sign-in. When you choose the User API key route for New Relic, the daemon calls New Relic's own API (NerdGraph) with your key, which sits in your Keychain, and the agent asks the console to run its NRQL queries, so the agent never holds the key. | A console read stays on your Mac. What a server returns to the agent goes to the agent's provider. Loki lines and New Relic events reach the agent's provider only as Samples in a prompt or as the agent's tool output. |
| Loki's own address | Loki logs on a self-hosted Grafana or a Direct Loki | The daemon, for Scans, with no model turn. It calls the Grafana or Loki URL you entered, which may be on your Mac or elsewhere, with the token you gave, which sits in your Keychain. The agent gets no MCP server for it and works from the Samples in its brief. | A console read stays on your Mac. Lines reach the agent's provider only as Samples in a prompt. |
| MCP Server Claude Code calls | Jira, Slack, Sentry, GitHub, Datadog, Figma, Notion, Shortcut, Vercel, Cloudflare, Stripe, and Bitbucket through Atlassian | Claude Code, from your Mac. A hosted server that lets the console register gets the console's own sign-in, kept in your Keychain, through the Hosted bridge the console registers in its place, which asks the daemon for each access token. Any other server keeps Claude Code's own sign-in. | The agent, then its provider |
| Local MCP server with no sign-in | Shopify | Claude Code starts Shopify's Dev MCP server with `npx` on your Mac. It reads Shopify's public docs and API schemas, and no account. | The agent, then its provider |
| AWS's proxy | AWS | Claude Code starts AWS's proxy with `uvx` on your Mac. It signs each request to AWS's hosted MCP server with your AWS profile, and that server calls the AWS APIs, or runs a script in AWS's sandbox. | The agent, then its provider. The console holds no AWS key. |
| MCP Server with a key | Render, Terraform, Jenkins | Claude Code starts the server through `npx mcp-remote` on your Mac. The key or token comes from your Keychain when the server starts and reaches that process only. The server calls Render, HCP Terraform or your own Jenkins with it. | The agent, then its provider. The agent never sees the key. |
| Microsoft's Azure DevOps server | Azure DevOps | Claude Code starts Microsoft's server with `npx` on your Mac. With Microsoft sign-in, the server signs in itself in your browser on the first call, and the console holds nothing. With a personal access token, the token comes from your Keychain when the server starts and reaches that process only. | The agent, then its provider. The agent never sees the token. |
| Softeria's Microsoft 365 server | Outlook, Teams | The daemon runs the server's own device code sign-in with `npx` on your Mac, once for each Connector; you enter the code at Microsoft. The server keeps each Connector's tokens in its own encrypted file in the server's folder, with the file's key in your login Keychain, or in a file beside the tokens when it cannot reach the Keychain. Claude Code starts the server for the agent, and it calls Microsoft Graph as you. The console holds nothing. | The agent, then its provider. The agent never sees a token. |
| Program on your Mac | Docker, kubectl, Helm, Terraform, OpenTofu, AWS, gcloud, az, nginx | The agent, when it runs the command in your Session, as you would in a terminal. The console's own check of which programs exist runs each program's version command, and reads no config file or credential. | A command the agent ran returns its output to the agent, so it goes to the agent's provider. The console's own check stays on your Mac. |
| Log folder | OpenTelemetry logs | The daemon, which reads the folder on your Mac as you, read only. No service is called. | A console read stays on your Mac. The records reach the agent's provider only as Samples in a prompt. The agent never reads the folder. |
| AWS CLI and MCP Server | CloudWatch logs | The daemon, which calls the AWS CLI as you with your profile, for the console's own reads. CloudWatch logs has no MCP server: for the agent, Claude Code starts the AWS Connector's proxy on your Mac when you connected it, and it calls AWS from there with that Connector's profile. Otherwise the agent runs the AWS CLI in its own shell. | A console read stays on your Mac. What the AWS server or CLI returns goes to the agent, then its provider. Events reach the agent's provider only as Samples in a prompt or as the agent's tool output. |
| Google bridge | Google Docs, Google Sheets, Google Drive, Gmail | The bridge the console ships, which calls the product's REST API when the agent calls a Google tool. Gmail's tools only read. | The agent, then its provider. The agent never sees the refresh token, which stays in your Keychain. |

Where a row says Claude Code starts or calls a server, a Codex or Cursor run has its own CLI do it, with the same servers the console hands it for the run.

Secrets stay in your Keychain and are read at the moment of use. Where one would reach you or your Git host, in the console's pages, logs and Terminals or in the pull requests, commits and comments it posts, the console shows `[redacted]` in its place. A command the agent runs itself sends a value it read as it is. See [Safety](/docs/safety/#secrets).

When you ask, the agent finds the databases already running on your Mac: the console reads `docker ps` and the programs listening on local ports, and gives the agent each one's type, name, host and port. It reads nothing from a database and guesses no login. A Verification starts only the server of its Alert's log source, a Fix adds GitHub and Atlassian, and a Reply in thread gets GitHub and Atlassian only. Every other Connector reaches only the runs your messages start and the Rounds of a PR Session.

## The agent's provider

The agent's prompts, the files it reads and every tool result go to the provider of the agent the Session runs on, under one of your accounts there, and that provider handles them under its own terms:

| Agent | Provider |
| ----- | -------- |
| Antigravity | Google's Cloud Code |
| Claude Code | Anthropic's API |
| Codex | OpenAI, through the Codex app-server |
| Cursor | Cursor, through `cursor-agent` |
| DeepSeek | DeepSeek's API |
| Google Gemini | Google's Code Assist |
| Grok | xAI |

A Claude Code or harness agent run sends them to the Console relay inside the daemon on `127.0.0.1`. The relay passes each request to Anthropic, or to the harness agent's provider, with the sign-in of the account the switching rules pick. It keeps that sign-in in memory and never hands it to the run. A Codex run hands its account's tokens to the Codex app-server in memory, and a Cursor run uses the sign-in `cursor-agent` keeps in that account's folder.

When a Session moves to another agent, the next run sends the new agent's provider what that agent needs to carry on: the shared transcript for Claude Code and the harness agents, or for a move to or from Codex or Cursor a handoff of the turns it has not seen, with their text and one line per tool step.

While CLIProxy is on, they go to a CLIProxy server on your Mac, which sends them on to the providers you configured. The address must be a loopback address.

Claude Code, Codex and Cursor, which the console runs, have their own traffic to their makers and their own settings. The console sets no opt-out for them and makes no promise about them. Each maker's terms and your settings for that tool decide.

## Production data

Rows the agent reads from a Connection to production data are part of what goes to the agent's provider. The Access Level you set on a Connection limits what the agent may do with it.

## What your Mac keeps

The console keeps its data in `~/Library/Application Support/ops-console`. Open the Privacy tab of Settings to see how much of it each kind takes: Session worktrees, Claude transcripts, attached files, Sessions without a Repo, files the agent made, the database, browser data and MCP packages. The tab also deletes it:

- Clear what no Session holds removes the attached files, agent files and Session folders of Sessions that are gone.
- Shrink the Monitor's saved log lines clears the sample log lines of resolved Alerts older than 7, 30 or 90 days, or of every resolved Alert. The Alerts, their counts and their history stay. Open Alerts keep their samples.
- Delete Sessions that have ended removes each Session with no run going, with its worktree, conversation and files.
- Delete every Session stops each run that is going, then deletes every Session. You type the word DELETE first.
- Clean up by itself runs once a day. It can delete ended Sessions after 7, 30, 90 or 180 days, and clear resolved Alerts' log lines after 7, 30 or 90 days. Both are off until you turn them on.

A deleted Session takes its worktree, its conversation in the Claude Code home and every Claude account folder, its attached files, the files the agent made and its Browser tabs. Your Git host, the Repo and its branches are not touched, and nothing here can be undone. The Monitor also deletes Scans and Alert history older than 30 days by itself, keeping each Service's newest good Scan, and resolves an open Alert no Scan has seen for 14 days. Run details (steps, subagents, usage and outcomes) and health checks go after 90 days, and transcripts no Session holds after 14 days. The Action Log is never trimmed. Secrets in your Keychain are removed when you Disconnect a Connector, not here.

## The project's servers

None of the above goes to the project. The only requests tied to the project go to GitHub: the update check asks for the latest release, when the console checks for a new version and when you run `ops-console update`, and an update downloads from it. GitHub sees those requests. The app never calls opsconsole.org, which is a static site.

See [Safety](/docs/safety/) for what keeps the server local, and the [privacy policy](PRIVACY.md) for what is stored on your Mac and how to remove it.
