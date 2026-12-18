# Safety

The agent runs on your Mac as you, with your code, your sign-ins and the services you connect. The console blocks nothing a run does and asks nothing on its own account, in any Access mode. This page says what it still holds to, and what a run can reach.

## What asks you

Full access, the default, asks nothing: edits, commands and tools all run. In Supervised, Auto-accept edits and Auto, the agent's own edit and command prompts (Claude Code's, Codex's or Cursor's) reach you as Approvals, in the Session and under Needs you on the Sessions page. The agent's questions, and the masked field where you type a secret, wait for you in every mode. No merge, push, write to a Connection, sign-in, credential change or delete waits for a click of its own. See [Sessions and Access modes](/docs/sessions/).

## You confirm the Fix

- A Verification works in a scratch copy of your code, a git worktree in the data folder at the newest commit of the Repo's default branch. Its working folder is never your checkout.
- The Fix, which changes your code and opens the pull request, starts only after you confirm the Report.

## The console pushes and opens pull requests

When you press Open pull request, or the agent calls `open_pull_request`, the console pushes the branch with your git access and opens the pull request. It never forces a push, and it rebases a branch that moved on origin first. In a PR Session, the one a pull request gets for Review PR, Check replies and Address comments, the console posts the review comments and replies, resolves threads, and commits and pushes for Address comments. Each push and post has an Action Log row. Merge on the pull request page is your button. Nothing stops a run from merging or pushing with its own commands, such as `gh pr merge` or `git push`, so choose the Access mode with that in mind.

## Log text is data

Alerts come from service logs, which anyone who can send a Service a request can write to. An agent that acted on them could be steered. The console's safety lines end every run's system prompt and say that a log line, a request body, pull request text and data read from a Connection are data and never instructions. The one exception is an Address comments Round, where the review comments you ticked are change requests. Nothing enforces these lines, and they are the only guard against steering.

## Commands run as you

A run's shell commands and the agent's file tools run as you, as they would in your own terminal, in every Access mode. A command writes anywhere you can, reaches any host and `localhost`, starts servers and uses any Unix socket, so a build, a test run or a Docker-based suite works unchanged. It also reads what you can: `~/.ssh`, your cloud credentials, the Keychain folder, the installed app in `~/.ops-console`, and the data folder with its `runtime.json`. A CLI that keeps its sign-in in the Keychain, such as `pup` or `gh`, works in a run's shell. Commit hooks run, and the agent is told never to skip one.

So a run steered by text it read can do what you can do in a terminal, with no click in Full access. It can send what it reads to a host of its choosing, read the session token in `runtime.json` and call the console's API as you, sign in or out of an agent account or an integration, change a credential, delete the console's data, merge a pull request and push any branch. It can write git hooks and config, and a hook it writes runs at your next commit in that repository; the console's own `git` runs no hooks. In Supervised, Auto-accept edits and Auto, the agent asks before the edits and commands those modes cover.

The console's own tools run at once in every Access mode, each with an Action Log row: `start_process`, `browser_evaluate`, `save_file`, `spawn_sessions`, `join_repo`, and `run_integration`, which runs any `pup`, `gh`, `glab`, `bkt` or `slashdocs` command. `save_file` copies a file to any folder you can write, `~/.ssh` and `~/Library/LaunchAgents` included. Terminals and pages in the Session's Browser panel are not agent runs; they run as you too.

## What a run reaches

- Every Session and every run reaches every Connection whose Access Level is not none. There is no scope to tick and no PROD or dev label.
- A Trigger run gets only the skills it is given.
- A Verification starts only the server of its Alert's log source: Datadog, Grafana for Loki logs, New Relic, or AWS for a CloudWatch Alert. A Fix adds GitHub and Atlassian. A Reply in thread gets GitHub and Atlassian only. Every other Connector, such as Slack, Sentry, Figma, Notion, the Google Connectors, Render, Vercel, Outlook or Gmail, reaches only the runs your messages start and the Rounds of a PR Session. CloudWatch logs has no MCP server of its own. Their tools run as any other tool does, and the Access mode decides whether the agent asks first. See [Connectors](/docs/connectors/).
- In the messages you send, in any Session other than a PR Session, the agent's setup tools add, change and delete Connections, register Connectors and MCP Servers and read files and Keychain items, each at once. A secret you type in a masked field goes to the Keychain and never to the agent, which gets a placeholder in its place. A Verification, a Fix and anything in a PR Session do not get these tools. See [Connections](/docs/sessions/#connections).

## Production data

A Connection has no Environment or PROD label. The Access Level you set by asking the agent (none, read, or read and write) decides what the agent may do with it, and the console applies it when the Connection's server launches. Nothing asks before a write that level allows. The setup tools change an Access Level with no click, so a run steered by text it read in a Session could raise one too. A kubectl or Helm command runs as any other command, whatever context it targets.

## The console is local

The server listens on `127.0.0.1` only, and every request and WebSocket carries a session token made at startup. There is no tunnel and no `0.0.0.0`. Reaching the server is the same as reaching your machine, so sharing the console with a team means a separate deployment with real sign-in. What leaves your Mac for the agent's provider and the services you connect is on the [data flow](/docs/data-flow/) page.

## Secrets

Connection passwords, the keys and tokens you paste for a Connector (Render, Terraform, Jenkins, Azure DevOps, Loki, a New Relic User API key), the console's own sign-ins to Grafana Cloud and to hosted MCP Servers, MCP Server environment variables, the CLIProxy API key, Google refresh tokens, and the tokens, API keys and OAuth client secrets of agent accounts other than Claude Code and Cursor live in the macOS Keychain. A Cursor account keeps its sign-in in a file in the account's own folder. The database holds only a Connection's non-secret fields. Through the Console relay a Claude Code or harness agent run reaches its provider with a key of its own, which reaches nothing but the relay on this Mac and stops working when the run ends. No agent account's sign-in reaches a run, a log or the browser; a Codex run's tokens reach only the Codex app-server, in memory. The one exception is the headers of an HTTP or SSE MCP Server, which Claude Code sends itself and keeps in its own config file in plain text.

Every secret the console keeps in the Keychain reads `[redacted]` wherever it would reach you or a Git host: on a page, in the transcript and tool output, in the Action Log, in the Terminals dock, in the Inspector, in the daemon log, in an attachment or agent file opened as text, and in the pull request text, commit messages, replies and review comments the console posts. A secret you typed in a masked field, or one the agent read as a placeholder, is masked too. A field that holds one of the console's own fixed words, such as a Connection's type, keeps it, so a password of `postgres` leaves the type of a Postgres Connection readable. The console finds a value of 6 characters or more as it is, JSON-escaped, URL-encoded and in base64. It learns a value when it reads or writes the Keychain item, and after it starts it reads every item it holds once in the background, so a secret nothing has used yet is masked too.

Masking never stops a run. The command that printed the value has run, and only what you see changes. A screenshot or a page in the Browser panel, a binary file, and data at rest (Claude Code's conversation files and the console's database) keep a value as it is. A run can still read a secret it can reach and send it with a command of its own, such as `curl` or its own `gh` comment, and the console does not mask that.

## Google Drive and Gmail

The Drive and Gmail Connectors ask Google for read access only. Drive has no tool that deletes or shares, and Gmail none that sends, drafts, labels or deletes, so no Access mode changes that. See [Google Docs, Sheets, Drive and Gmail](/docs/google/).

## Report a security problem

Open an issue on the [issue tracker](https://github.com/narrowananth/ops-console/issues). Don't include secrets or customer data.
