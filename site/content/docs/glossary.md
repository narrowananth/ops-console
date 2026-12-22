# Glossary

Look up a word the console uses. Each is defined in a line, with the page that covers it.

## Agents and accounts

| Term | Meaning |
| ---- | ------- |
| Agent | A coding agent the console runs on your machine: Antigravity, Claude Code, Codex, Cursor, DeepSeek, Google Gemini or Grok |
| Agent account | An account an agent runs on, named by its email |
| Harness agent | An agent run on Claude Code with requests sent to its own provider: Antigravity, DeepSeek, Google Gemini, Grok |
| Auto-switch | Moves to another account when the active one is used up |
| Smart usage | Uses first the account with the most weekly quota left per day |
| Threshold | The share of the 5-hour window at which Auto-switch and Smart usage move on |
| Console relay | The local endpoint that signs each Claude Code or harness agent request in with the right account |
| CLIProxy | A server on your machine that can pick accounts for every agent instead of the console |

See [Agent accounts](/docs/claude-accounts/).

## Sessions

| Term | Meaning |
| ---- | ------- |
| Session | One conversation with the agent, in one Repo and branch, or none |
| Repo | A local git repository you imported, where Sessions run |
| Anonymous Session | A Session with no Repo, in a folder of its own |
| Session worktree | The git worktree a Session works in, so your checkout never changes |
| Access mode | What the agent may do without asking: Full access, Supervised, Auto-accept edits or Auto |
| Approval | Your yes or no on one of the agent's edit or command prompts |
| Output file | A file the agent wrote for you, opened in the Viewer |
| Spawned Session | A Session the agent started in another Repo |
| Subagent | A helper agent the main agent starts inside one run |
| Running tray | The sidebar list of runs going and unfinished |
| Masked field | A password box the agent cannot read |

See [Sessions](/docs/sessions/).

## Pull requests

| Term | Meaning |
| ---- | ------- |
| PR Session | The one Session of a pull request, where Review PR, Check replies and Address comments run |
| Round | One press of those buttons inside the PR Session |
| Agent Review | The findings and verdict the agent posts on a pull request |

See [Pull requests](/docs/pull-requests/).

## Monitor

| Term | Meaning |
| ---- | ------- |
| Log source | Where a Scan reads failures: Datadog, a Log folder, CloudWatch logs, Loki or New Relic |
| Service | A deployed app the console watches, by name and env |
| Route | One HTTP method and path of a Service |
| Scan | A read of the failing logs over a time window |
| Alert | One kind of failure in a Service's logs |
| Severity | An Alert's tier: high, medium or low |
| Suspicious | A badge on an Alert that looks like an attack probe |
| Sample | One log event kept on an Alert, with secrets redacted |
| Verification | The agent explaining an Alert from the code, in a scratch copy |
| Report | What a Verification found: evidence, root cause and proposed fix |
| Fix | The agent's code change after you confirm a Report, ending in a pull request |
| Setup | The Local or Prod configuration of Loki logs and OpenTelemetry logs |

See [Monitor and Fix](/docs/monitor/).

## Integrations

| Term | Meaning |
| ---- | ------- |
| Connector | A service you sign in to once, or a log source the console reads |
| MCP Server | A server that gives the agent tools |
| Connection | A database the agent may query |
| Access Level | What the agent may do on a Connection: none, read, or read and write |
| Result | The rows one Connection returned, shown as a table |
| Comparison | Results from two Connections matched field by field |
| Local tool | A program already on your machine, such as Docker or kubectl |
| Action Log | The record of every action the agent took outside its own process |

See [Connectors](/docs/connectors/) and [Connections](/docs/connections/).

## Skills

| Term | Meaning |
| ---- | ------- |
| Trigger | A button that starts the agent, such as Verify with agent or Review PR |
| Trigger skill | The console's own skill a Trigger runs |
| Skill | Named instructions the agent loads when the work fits |
| Skill pack | A set of skills the console ships, installed together |

See [Skills and Triggers](/docs/skills-and-triggers/).

## Your machine

| Term | Meaning |
| ---- | ------- |
| Keychain | Your OS secret store: login Keychain, Secret Service or Credential Manager |
| Masking | Showing a stored secret as `[redacted]` wherever it would reach you |
| Administrator access | The console's power to run admin commands |
| Service manager | What keeps the console running: launchd, systemd or Task Scheduler |
| Start at login | The Service manager starting the console when you log in |

See [Platforms](/docs/platforms/) and [Administrator access](/docs/administrator-access/).

## Remote access

| Term | Meaning |
| ---- | ------- |
| Remote access | Whether other devices reach the console: Off, This network or Tailscale |
| Remote port | The second port Remote access opens, which never takes the console's own sign-in |
| Pairing code | A one-time link, QR code and typed code that lets one device in, valid 10 minutes |
| Paired device | A browser on another machine that paired, with its own Scopes |
| Pending device | A paired device waiting for you to approve it |
| Verification code | The 8-character code a Pending device and this machine both show |
| Scope | What a Paired device may do: read, sessions, connections, terminal, settings |

See [Remote access and devices](/docs/remote-access/).
