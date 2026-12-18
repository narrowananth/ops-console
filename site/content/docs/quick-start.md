# Quick start

From a fresh install to a first Session with the agent.

## 1. Install and open the console

Follow [Install and update](/docs/install/), then run `ops-console open`. The console opens in your browser, already signed in.

## 2. Add an agent account

The agent runs on an account of Antigravity, Claude Code, Codex, Cursor, DeepSeek, Google Gemini or Grok. Open Settings › Accounts, click an agent's card under Add an account, and sign in: in this browser, or by a sign-in link you open in any browser. DeepSeek takes an API key instead. Add more accounts, of the same agent or others, and the console moves work between them, and between agents when one runs out. CLIProxy picks the account for every agent while you have it on. See [Agent accounts](/docs/claude-accounts/).

## 3. Import a Repo

Open Repos and add a repository: choose its folder on this Mac, or paste a Git URL (https or ssh) to clone it into a folder you choose once. Clone & import uses your own git login. Sessions run in a Repo, each in its own git worktree, so your checkout is never switched.

## 4. Start a Session

Open Sessions, pick the Repo and a branch, and write the task. The Session starts on the active account's agent, and the model picker moves it to another agent whenever you like. Pick No Repo for an Anonymous Session, which works in a folder of its own. The Access mode decides what the agent may do without asking. A new Session starts in Full access, where nothing asks. Pick Supervised if you want to see every edit and command before it happens. See [Sessions and Access modes](/docs/sessions/).

## 5. Connect your services

Open Integrations and connect the services you use: Datadog, OpenTelemetry logs, CloudWatch logs, Loki logs or New Relic logs for Monitor, GitHub, GitLab or Bitbucket for pull requests, Jira, and more. Most sign in in your browser. Render, Terraform and Jenkins take a key or token you paste, Azure DevOps and New Relic logs can, CloudWatch logs and AWS use an AWS profile on your Mac, and OpenTelemetry logs reads a Log folder you choose. See [Connectors](/docs/connectors/).

To let the agent use a database, ask for it in a Session: name the database and the Access Level you want, and the agent asks for the password in a masked field it never sees. See [Connections](/docs/sessions/#connections).

## 6. Watch a Service

Once a log source is connected, press Scan in Monitor to read its failing logs, and each kind of failure becomes an Alert. Start a Verification on an Alert, review the Report, and confirm it to start a Fix. See [Monitor and Triggers](/docs/monitor/).

## When something goes wrong

Run `ops-console status` to see whether the daemon is up, and `ops-console logs` to follow its log. The [issue tracker](https://github.com/narrowananth/ops-console/issues) is the place to report a problem.
