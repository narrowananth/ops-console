# Privacy policy

Effective 31 December 2026.

Ops Console is open-source software that runs on your own computer: macOS, Linux or Windows. This page says what it stores, what leaves your machine and where it goes, and how to remove it.

## Who runs what

The project publishes the code and the release downloads. It runs no server that your installation talks to for your work, and it receives no accounts, files, prompts or usage statistics from you. Ops Console has no telemetry or analytics.

The console's own server listens on `127.0.0.1` only, and every request carries a session token made at startup. Other devices on your network cannot reach it.

## This website

opsconsole.org is a static site on Cloudflare. It sets no cookies, runs no analytics or trackers, and loads no fonts or scripts from other sites. Cloudflare, like any host, sees your IP address and browser details in its request logs. The release notes page asks GitHub's API for the list of releases from your browser, so GitHub sees that request. The app itself never calls the site.

## What stays on your machine

The data folder is `~/Library/Application Support/ops-console` on macOS, `~/.local/share/ops-console` on Linux (under `XDG_DATA_HOME` when you set it) and `%LOCALAPPDATA%\ops-console\data` on Windows. It holds:

- the console's database (`state.db`): Connections without their secrets, Sessions, Alerts with the sample log lines they were raised from, Reports, Skills, settings, the detail of each run (its steps, subagents, cost and how it ended) and the Usage history (tokens, estimated cost and runs, added up per day and account)
- in the same database, each Server you add (a machine the console reaches over SSH): its name, address, port, user, how you sign in, the path of a key file you named, its Access Level, its host key, what the last check read (such as its host name, network addresses, disks, containers, busiest programs and failed services), and its CPU, memory, disk, load and network readings, at most one a minute
- a folder for each Server with the settings and host key file `ssh` reads, and no secret. While `ssh` uses a private key you pasted, the key is in a file there that only your user can read; the console deletes it when that `ssh` ends
- a copy of the database from before an update that changed its tables
- on macOS, a copy of your Google Chrome app, which the console runs for the Browser panel and page previews
- the Claude Code home, one folder every agent run shares through the Console relay: the conversation of every Session, the notes Claude Code may keep for each Repo it works in (a Verification, an Agent Review reply and a Session on a pull request's code neither read them nor add to them), and the sign-ins Claude Code keeps for MCP Servers
- each Claude account's configuration folder, which holds its Claude sign-in, and, with Per-account folders as the hub, that account's conversations, notes and MCP sign-ins; and local MCP Server files
- the Codex home, one folder every Codex run shares: the conversation of every Session that ran on Codex, and Codex's list of them with each one's title and first message. The folder of a ChatGPT account holds a copy of each Codex conversation you imported
- each Cursor account's folder, where Cursor keeps its sign-in, the conversations that ran on it, the output of its commands and a copy of your own Cursor settings, made again at the start of each run
- files you attach to a Session, and files the agent writes for you
- a git worktree for each Session in a Repo, a folder of its own for each Session with no Repo, scratch copies of repositories the agent works in, and each Session's Chrome profile for its Browser panel, which holds that page's cookies and site data
- the Repos you clone from a Git URL, in the clone folder you chose

An IAM Identity Center profile you add in the AWS or CloudWatch logs pane is written into your AWS CLI config file (`~/.aws/config`, or the file `AWS_CONFIG_FILE` names). It holds the portal address, account, role and regions, and no secret; `aws sso login` keeps the sign-in.

The daemon log is `daemon.log` in `~/Library/Logs/ops-console` on macOS, `~/.local/state/ops-console` on Linux (under `XDG_STATE_HOME` when you set it) and `%LOCALAPPDATA%\ops-console\logs` on Windows.

Secrets are kept in your OS secret store (the Keychain: the login Keychain on macOS, the Secret Service on Linux, Credential Manager on Windows), not in the database, the log or the browser: Connection passwords, a Server's password, pasted private key and key passphrase, service tokens, the CLIProxy API key, an MCP Server's environment variables, the Google refresh token and, while Administrator access is on, your sudo password on macOS and Linux. Each Claude account's sign-in stays where Claude Code keeps it: the Keychain item it made on macOS, or its `.credentials.json` file on Linux and Windows; the Console relay reads it there to send the agent's requests to Anthropic, keeps it in memory only and never writes it. One exception is the headers of an HTTP or SSE MCP Server, which Claude Code sends itself and keeps in its own configuration file in plain text. The form that adds one says so.

The console shows, keeps and sends text as it was written and does not look for secrets in it. A password or key that a command, a process or a service prints is readable in the Session, the Action Log, the Terminals dock, the daemon log and the log lines on an Alert. It also goes out in plain text in anything that holds it: a commit message, a pull request, a comment or a review the console posts, a feedback report you file as a GitHub issue, and the logs and traces sent to an OpenTelemetry collector you set up. A password you type in a masked field goes to the console, and the agent gets a placeholder in its place.

Text the agent reads or writes, including what a tool returned from a database or a service, is saved in your Session history on your machine until you delete it. The Monitor deletes Scans, their results and Alert events older than 30 days by itself, and resolves an open Alert that no Scan has seen for 14 days. It keeps an Alert's sample log lines until you clear them. The detail of each run and the history of health checks are deleted after 90 days, also for a Session you deleted. A Server's readings are deleted after 30 days, and the copy of the database from before an update after 3 days, or when the next update starts. The Usage history holds no text, only counts and costs, and is kept for as long as Ops Console runs on your machine: deleting Sessions or the daily clean-up never removes it. Nothing else is deleted by itself unless you turn it on.

To show programs in Integrations and find the databases on your machine for the agent, the console reads each program's version, the names of kubectl contexts, Docker's current context and AWS profiles, whether nginx's Homebrew log folder exists, Docker's running containers and ports, and the ports programs on your machine listen on. It reads no database, no kubectl or cloud credential and no config file, and keeps the result in memory only.

## Data flow

Three parties handle your data: your machine, Anthropic's API and the services you connect (Connectors). The project's own servers are not one of them.

- **Your machine** holds the console, its database, your Session history and your secrets. The console's own checks and lists, such as a Scan, a Health check or a pull request list, go from your machine to the service and back. No model reads them, and the results stay on your machine.
- **Anthropic's API**, the AI provider behind your Claude account, receives what the agent works with: your prompts, the files it reads and what each tool it calls returns. That includes a Connector's answer to an agent request and rows from a Connection. Through the Console relay, the default, Claude Code sends each request to a relay inside the console, on `127.0.0.1`, which sends it from your machine straight to Anthropic's API, signed in as one of your Claude accounts; no other server sits between them. With CLIProxy, the same data goes to a CLIProxy server on your machine and from there to the providers you configured.
- **A Log folder** is read on your machine. No service is involved, and its records reach Anthropic's API only as Samples in a prompt.
- **CloudWatch logs** are read by the AWS CLI, which the console runs on your machine with your AWS profile. The console registers no MCP server for them. The agent reads more of them through the AWS Connector's MCP server, when you connected it, or with the AWS CLI in its own shell, both on your machine with your profiles. The events reach Anthropic's API only as Samples in a prompt or as the agent's tool output.
- **Loki logs** are read on one of three routes. On Grafana Cloud, the console signs in to Grafana's hosted MCP server itself and keeps the token in your Keychain, the daemon calls the server's tools on your machine for each Scan, and the agent reaches Loki through the same server, registered with Claude Code. On a self-hosted Grafana or a Direct Loki, the daemon calls the address you entered, with the token you gave, which sits in your Keychain, and the agent has no server for it. The lines reach Anthropic's API only as Samples in a prompt or, on the Grafana Cloud route, as the agent's tool output.
- **New Relic logs** are read through New Relic's hosted MCP server. The sign-in belongs to Claude Code, and the daemon reads the token Claude Code stored for that server at the moment of each call. It never writes or refreshes it. The agent reaches New Relic through the same server, registered with Claude Code. The events reach Anthropic's API only as Samples in a prompt or as the agent's tool output.
  If an administrator turned that server off, you can give the console a New Relic User API key instead. The key goes to your Keychain and never to the database, a log or the browser. The daemon calls New Relic's own API with it, from your machine, and the agent asks the console to run its NRQL queries, so the agent never holds the key.
- Figma, Notion, Shortcut, Vercel, Cloudflare and Stripe are called from your machine, with the console's own sign-in from your Keychain where the service allows it, or else the sign-in Claude Code holds. Render, Terraform and Jenkins are called by a server Claude Code starts on your machine, with a key or token that comes from your Keychain when it starts and reaches that process only. Jenkins is the one at the address you entered, on your machine or elsewhere. Their answers go to the agent, then to Anthropic's API.
- **AWS** is called by AWS's proxy, which Claude Code starts on your machine. It signs each request to AWS's hosted MCP server with your AWS profile, from where the AWS CLI keeps its credentials; the console holds no AWS key. AWS's server then calls the AWS APIs, and runs any script the agent sends in AWS's own sandbox. What it returns goes to the agent, then to Anthropic's API.
- **Azure DevOps** is called by Microsoft's Azure DevOps MCP server, which Claude Code starts on your machine. With Microsoft sign-in, the server opens Microsoft's sign-in in your browser the first time a Session calls it, and keeps whatever it keeps itself; the console holds none of it. With a personal access token, the token goes to your Keychain and reaches only that server process when it starts. What the server returns goes to the agent, then to Anthropic's API.
- **Outlook** and **Teams** are called by Softeria's open-source Microsoft 365 MCP server, which Claude Code starts on your machine with Outlook's or Teams's tools and which calls Microsoft Graph as you. Connect runs the server's own device code sign-in, once for each: you enter a code at Microsoft, and Microsoft hands the tokens to the server, which keeps each Connector's in its own encrypted file. The files sit in `ops-console-outlook` and `ops-console-teams`, two folders under `ms-365-mcp-server` in `~/Library/Application Support` on macOS, `~/.config` (or `$XDG_CONFIG_HOME`) on Linux and `%APPDATA%` on Windows. The file's key sits in your operating system's secret store, or in a file beside the tokens when the server cannot reach that store. The console holds none of it. Disconnect has the server sign that Connector out; remove the app's access in My Apps to revoke it at Microsoft. Mail, calendar events, chats, channel messages and the rest that the server returns go to the agent, then to Anthropic's API.
- Programs on your machine, such as Docker, kubectl and Helm, run only when the agent runs them in your Session, as you would in a terminal. What they print goes to the agent and on to Anthropic's API.
- **A Server** is reached by your machine's own `ssh`, which also reads your `~/.ssh/config`. The console signs in with your password, your key or your SSH agent, and sends the commands that check the Server and list what runs on it, the container and service actions you press, what you type in its terminal, the commands the agent runs there, and the traffic of a Connection that goes through it. To find databases in containers it reads their settings, and a password it finds there goes to your Keychain when you save the Connection. The answers to the console's own checks stay on your machine. An answer to the agent goes on to Anthropic's API.
- **A Connector** receives the requests you or the agent make with your sign-in, and answers them. An answer to one of the console's own checks stays on your machine. An answer to the agent goes on to Anthropic's API.

None of this reaches an Ops Console server. The only requests tied to the project go to GitHub: the update check asks for the latest release, and an update downloads from it. The app never calls opsconsole.org. Claude Code, which the console runs, has its own traffic to Anthropic under Anthropic's terms and your Claude Code settings. The console does not change it.

[What stays on your machine](https://opsconsole.org/docs/settings-and-privacy/#what-stays-on-your-machine) lists where each kind of data goes.

## What leaves your machine

Ops Console sends nothing to the project. These things go elsewhere, because you asked for them:

| To | What | When |
| -- | ---- | ---- |
| The AI provider behind your Claude account, or the CLIProxy you set up | Your prompts, the files the agent reads, and the results of every tool it uses, which can include database rows, logs, pull requests, messages and documents | Whenever the agent runs. That provider handles it under its own terms. Through the Console relay, the default, the console sends each request from your machine to Anthropic's API with the sign-in of the Claude account it picked. CLIProxy runs on your own machine and passes it to the providers you configured. |
| The services you connect: Datadog, GitHub, GitLab, Bitbucket and Atlassian, Slack, Sentry, Shopify, slashdocs, Google, AWS (sign-in, CloudWatch Logs and the AWS MCP Server), Grafana Cloud, New Relic, Figma, Notion, Shortcut, Render, HCP Terraform, Vercel, Cloudflare, Stripe, the Jenkins at the address you entered, Azure DevOps, Microsoft (Outlook and Teams) | Requests the console or the agent makes with your sign-in, and what they return | When you connect, check or use the service, or the agent calls one of its tools |
| A Grafana or Loki at an address you entered | Log queries the console sends for each Scan, with the token you gave, and the log lines that come back | On each Scan of that Loki logs setup. The address may be on your machine or elsewhere. |
| Your databases and other servers added as Connections or MCP Servers | Queries the agent runs and what they return | When the agent uses them. The Access Level you set on a Connection limits what it may do. |
| A Server you add, at the address you entered | Your sign-in, the console's checks, the actions and commands you or the agent run there, and what they return | When you add, check or open it, every 30 minutes for its health check unless you change or turn that off, and when you or the agent use it. The Access Level you set limits what the agent's tools may do there. |
| GitHub | A request for the latest release, and the download of an update | When you run `ops-console update`, and when the console checks for a new version |
| An OpenTelemetry collector, at an OTLP address you save in Settings › Diagnostics or set in the console's environment (`OPS_CONSOLE_OTLP_TRACES_URL`, `OPS_CONSOLE_OTLP_LOGS_URL`, `OPS_CONSOLE_OTLP_METRICS_URL` or OpenTelemetry's own `OTEL_EXPORTER_OTLP_*` names) | The daemon's log lines as they are written; the time, length, ids and failure of each API request, page view, agent run and Scan; and counts such as memory use, requests and runs by how they ended | Every 10 seconds while an address is set, and an empty message when you press Test. No address is set by default, and then nothing is sent. |
| Any host a command the agent runs reaches | A build, a test, a package install or `curl` that a run executes, and the agent's web tools | When the agent runs such a command. Nothing limits the hosts a run's commands reach, so this can be any server your machine can reach. |
| Websites | The pages you or the agent open in a Session's Browser panel | When a page is opened. The Inspector (Chrome's DevTools) comes with the console and calls no other host, not even Google's field-data and module hosts |
| npm, PyPI, Homebrew and other package sources | Package downloads for tools such as an MCP Server that starts with `npx` or `uvx`, and a program Integrations installs with Homebrew | When that server starts, or when you press Install |

Rows the agent reads from a production database are part of what goes to the AI provider. Decide which Connections the agent may read before you give it one.

## Google data

You can connect Google Docs, Google Sheets, Google Drive and Gmail. Each connection asks Google for one permission, which you approve on Google's own sign-in page:

| Connector | Permission | What it allows |
| --------- | ---------- | -------------- |
| Google Docs | `documents` | Read and edit your Google Docs |
| Google Sheets | `spreadsheets` | Read and edit your Google Sheets |
| Google Drive | `drive.readonly` | Search and read your Drive files, and change nothing |
| Gmail | `gmail.readonly` | Search and read your mail and labels, and change nothing: no send, draft, label or delete |

Each connection also asks for your email address, to show which Google account is connected.

Ops Console reads or changes a file, or reads a mail, only when the agent calls one of these tools. It does not browse your files or mail in the background. It never reads an attachment's content. The refresh token stays in your Keychain, and the agent never sees it. An access token lasts at most an hour and lives in memory. File contents and mail a tool returns go to the agent and the AI provider, as in the table above. The project does not receive them, does not sell, rent or share them, and does not use them for advertising or to train AI models.

Ops Console's use and transfer of information received from Google APIs adheres to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements.

## Your control

- **Disconnect** a Connector in Integrations to stop the console using it. Its MCP Server leaves Claude Code. Google's access is revoked, unless another connected Google Connector uses the same Google account; Outlook and Teams sign out on your machine; Loki's sign-in or token and New Relic's key leave your Keychain. Other keys and tokens stay in your Keychain until you Delete the Connector.
- **Delete** a Connector in Integrations to remove everything Ops Console keeps for it. Its MCP Server leaves every Claude account, with Claude Code's sign-in to it. Every Keychain item the console holds for it is deleted: keys, tokens, its own sign-in and Google refresh tokens. Its settings go back to their defaults, and its status and check history are cleared. Delete revokes nothing at the service, and your own command-line tools stay signed in.
- **Delete** a Server in Servers to remove its password, key and passphrase from your Keychain, its folder, its readings and its check history. Delete changes nothing on the machine itself. While a Connection goes through the Server, Delete is refused.
- **Revoke access at the service**, for example on your [Google account's third-party access page](https://myaccount.google.com/connections) or in GitHub's settings.
- See and delete what your machine keeps in Settings › Storage & privacy. It shows how much each kind of data takes. It deletes Sessions that have ended, or every Session, each with its worktree, its conversation (in the Claude Code home, the Codex home and every Claude, ChatGPT and Cursor account's folder), its attached files and the files the agent made. Its run detail stays for its 90 days, and the Usage history for good. It clears what no Session holds any more and the sample log lines of resolved Alerts. Two of these can run once a day: deleting ended Sessions and clearing resolved Alerts' log lines. Both are off until you turn them on. It also removes git worktrees nothing needs, and its cleanup rules, off until you turn them on, can remove old logs, old browser data and such worktrees by themselves. Deleting one Session in Sessions removes the same things. Your Git host, the Repo and its branches are not touched.
- Deleting a Session that ran on Codex has Codex take the conversation out of its own databases too, `state_5.sqlite` and `thread_history_1.sqlite` in the `codex-home` folder. If Codex does not do so within 30 seconds, the conversation's file is deleted all the same, its title and first message stay in `state_5.sqlite`, and the daemon log says so. The bytes of a deleted entry can stay in a database file until Codex uses that space again.
- Deleting a Session that ran on Cursor leaves the output of Cursor's commands and the conversations of its subagents in the Cursor account's folder, `accounts/<account id>`, until you remove that account. The console deletes nothing in your own Cursor folder, `~/.config/cursor`: conversations under `acp-sessions` there are yours to delete.
- A conversation no Session holds any more, such as one you replaced by editing its first message, goes in the daily clean-up, 14 days after its last write.
- Deleting a Session, a Claude account or a Repo leaves the notes Claude Code keeps for each Repo in the Claude Code home. They are the `memory` folders under `projects` there; delete them yourself. With Per-account folders as the hub, an account's notes go with its folder when you delete the account.
- Delete everything by deleting the data folder.
- **Uninstall** with `ops-console uninstall`. It leaves the data folder and logs. Delete them yourself, and the Keychain items under the service `ops-console`, to remove everything.

## Children

Ops Console is a developer tool and is not meant for children.

## Changes and contact

When this policy changes, the new text is committed to this repository with its date. Questions go to the project's [issue tracker](https://github.com/narrowananth/ops-console/issues).
