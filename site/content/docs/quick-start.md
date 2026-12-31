# Quick start

Go from a fresh install to the agent working on your code in about ten minutes.

## 1. Open the console

1. [Install](/docs/install/) it.
2. Run `ops-console start`, then `ops-console open`. The console opens signed in.

## 2. Add an agent account

1. Open Settings › Accounts.
2. Under Add an account, click an agent: Antigravity, Claude Code, Codex, Cursor, DeepSeek, Google Gemini or Grok.
3. Choose Sign in in this browser, or Get a sign-in link to sign in on another device. DeepSeek asks for an API key.

## 3. Add a Repo

1. Open Repos.
2. Press Choose folder… and pick a git repository on this machine.
3. Or paste a Git URL, press Choose a clone folder… once, then Clone & import.

## 4. Start a Session

1. Open Sessions and press + New.
2. Pick the Repo and a branch, or No Repo.
3. Write the task and send it.

The agent works in its own git worktree, so your checkout never changes. New Sessions run in Full access, where the agent asks nothing first. Pick Supervised in the composer to approve each step.

## 5. Connect a service

1. Open Integrations.
2. Pick a Connector, such as GitHub or Datadog, and press Connect.
3. Finish the sign-in in your browser.

To let the agent query a database, ask in a Session: "add the orders Postgres on localhost:5432, read only".

To work on a machine you reach over SSH, open Servers and click Add server. See [Servers](/docs/servers/).

## 6. Watch a Service

1. Connect a log source, such as Datadog.
2. Open Monitor and press Scan.
3. Open an Alert, press Verify with agent, read the Report and confirm the Fix.

## Find your way around

| Sidebar | What you do there |
| ------- | ----------------- |
| Sessions | Work with the agent. See [Sessions](/docs/sessions/) |
| Pull requests | Review and merge. See [Repos and pull requests](/docs/repos-and-pull-requests/) |
| Monitor | Scan logs and fix Alerts. See [Monitor and Fix](/docs/monitor/) |
| Repos | Add the repositories Sessions run in |
| Integrations | Connect services. See [Connections and integrations](/docs/connections-and-integrations/) |
| Servers | Watch machines over SSH and open terminals there. See [Servers](/docs/servers/) |
| Skills | Install Skill packs and write your own skills |
| Settings | Accounts, appearance, notifications and storage. See [Settings and privacy](/docs/settings-and-privacy/) |
