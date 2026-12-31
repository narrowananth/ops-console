<div align="center">

<img src="site/assets/favicon.svg" width="88" alt="Ops Console logo">

# Ops Console

**Your coding agents, pull requests, logs, databases and servers in one local app.**

[![Release](https://img.shields.io/github/v/release/narrowananth/ops-console?style=flat-square&color=ec3013&label=release)](https://github.com/narrowananth/ops-console/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-ec3013?style=flat-square)](LICENSE)
![Runs on macOS, Linux and Windows](https://img.shields.io/badge/macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-201e1e?style=flat-square)

[Website](https://opsconsole.org) · [Quick start](https://opsconsole.org/docs/quick-start/) · [Docs](https://opsconsole.org/docs/) · [Contributing](CONTRIBUTING.md)

<img src=".github/readme/session.webp" width="860" alt="A Session in Ops Console: the agent finds why an empty cart breaks the total, fixes it with a test, and the pull request is open">

</div>

A route starts failing in production. Ops Console turns the log lines into an Alert, and the agent reproduces it in a
scratch copy of your code and writes a Report. You read it and confirm. Then the agent fixes the code and the console
opens the pull request.

## Install

macOS and Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/narrowananth/ops-console/main/install.sh | sh
```

Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/narrowananth/ops-console/main/install.ps1 | iex
```

Then start it and open it:

```sh
ops-console start
ops-console open
```

[Homebrew, Scoop, the desktop app](https://opsconsole.org/docs/install/) and
[every command](https://opsconsole.org/docs/install/#commands) are in the docs.

## What you get

| Area | What it does |
|---|---|
| **Sessions** | Work with an agent in your Repos, each Session in its own git worktree, with a browser you both drive and terminals beside it |
| **Pull requests** | Every pull request across your Git hosts, with checks, threads and conflicts, and an agent that reviews and answers comments |
| **Monitor** | Alerts from Datadog, OpenTelemetry, CloudWatch, Loki and New Relic, from the failing Route to a Fix |
| **Servers** | Any machine you reach over SSH: load, containers, Kubernetes, Terraform, services, logs and terminals |
| **Databases** | Ask in plain words. The agent queries your Connections, each with the Access Level you gave it |
| **Integrations** | Thirty Connectors, such as GitHub, Jira, Slack, Sentry, Figma, Notion and AWS, signed in once for every agent account |
| **Accounts** | Claude Code, Codex, Cursor and more, with usage, cost and an automatic switch when one reaches its limit |

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/readme/servers-dark.webp">
  <img src=".github/readme/servers-light.webp" width="860" alt="The Overview of a Server: CPU, memory, disk and network now and over the last 24 hours, and what needs attention">
</picture>
</div>

## Before you run it

- The agent works as you. Nothing it runs is blocked, and it has administrator access unless you turn that off
  ([ADR 0006](docs/adr/0006-agent-runs-are-not-sandboxed.md), [ADR 0015](docs/adr/0015-administrator-access-by-default.md)).
- It listens on 127.0.0.1 only. The agent's requests go from your machine to its provider, and nothing goes to a server
  this project runs ([Privacy](PRIVACY.md)).
- Passwords and keys live in the OS secret store, but a secret that a command prints shows as it is
  ([ADR 0004](docs/adr/0004-secrets-in-keychain.md)).

## Build it yourself

Needs Node 24 and pnpm (`mise install` gets both).

```sh
pnpm install
pnpm dev         # beside the installed app, with its own data
pnpm dev:open    # opens it signed in
```

[CONTRIBUTING.md](CONTRIBUTING.md) covers the layout, checks and releases, [docs/specs](docs/specs/system.md) says how
each area works, and [docs/adr](docs/adr) says why.

## License

[MIT](LICENSE)
