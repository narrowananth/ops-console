# Safety

Know what the agent can do on your machine, what waits for you, and how the console protects your secrets. The agent runs as you, and the console blocks nothing a run does.

## What asks you

| Access mode | Asks before |
| ----------- | ----------- |
| Full access (the default) | Nothing |
| Supervised, Auto-accept edits, Auto | The edits and commands that mode covers |

In every mode, the agent's questions and a masked field asking for a secret wait for you. Merges, pushes, Connection writes and sign-ins never wait for a click of their own. See [Access modes](/docs/sessions/#access-modes).

## You confirm the Fix

A Verification works in a scratch copy of your code, never your checkout. The Fix, which changes code and opens a pull request, starts only after you confirm the Report. Merge is always your button.

## Commands run as you

A run's commands can do what you can in a terminal: read `~/.ssh` and your cloud credentials, reach any host, and read the data folder's `runtime.json`, which holds the console's session token. In Full access a run steered by text it read could send data anywhere, change a credential or push a branch, with no click.

<div class="callout warn">

Choose the Access mode for what a Session can reach. With [Administrator access](/docs/administrator-access/) on, a run can also change the operating system.

</div>

## Log text is data

Log lines, request bodies, pull request text and database rows can be written by anyone. The agent is told to treat them as data and never as instructions. Nothing enforces this, so it is the one guard against steering.

## What a run reaches

- Every Connection whose Access Level is not none.
- A Verification reaches only its log source's server; a Fix adds GitHub and Atlassian.
- Every other Connector reaches only the runs your messages start and PR Sessions.

## The console is local

The server listens on `127.0.0.1`, and every request carries a session token made at startup. What leaves your machine is on [Data flow](/docs/data-flow/).

[Remote access](/docs/remote-access/) is off until you turn it on from this machine. It then opens a second port, the Remote port, on your network or behind Tailscale Serve. The Remote port never takes the session token: each other device pairs once with a code you make here, and holds only the Scopes you pick. Only someone at this machine turns Remote access on, makes codes, approves devices and revokes them.

- A device with the Sessions Scope can have the agent run any command on this machine as you. Scopes limit what the device calls, not what the agent does.
- On This network, codes and tokens cross the network in plain HTTP, and the console refuses a Masked field typed there. Tailscale is the safer route.
- A run's commands can read the session token in `runtime.json`, so a run can turn Remote access on or make a Pairing code. Each change writes an Action Log entry and shows on every browser on this machine.
- The Console relay, CLIProxy and the console's own tool routes never answer on the Remote port.

## Secrets

Connection passwords, pasted keys and tokens, sign-ins the console makes, and your sudo password live in your OS secret store; see [Platforms](/docs/platforms/#secrets-and-the-keychain). A run gets a placeholder in place of a secret you type, and its own short-lived key for the Console relay.

Every stored secret reads `[redacted]` wherever it would reach you or a Git host: pages, the transcript, tool output, the Action Log, Terminals, the console's log, and the pull request text and comments the console posts.

Masking never stops a run: only what you see changes. Screenshots, binary files and data at rest keep a value as it is, and a run can still send a secret it can read with a command of its own.

## Report a security problem

Open an issue on the [issue tracker](https://github.com/narrowananth/ops-console/issues), without secrets or customer data.
