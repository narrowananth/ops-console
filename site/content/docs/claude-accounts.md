# Agent accounts

Add the accounts the agent runs on, and let the console move work between them when one runs out.

## The agents

| Agent | Signs in with | Runs through |
| ----- | ------------- | ------------ |
| Antigravity | A Google account | Claude Code, with the Console relay sending requests to Google |
| Claude Code | A Claude account | The Claude Agent SDK |
| Codex | A ChatGPT account | `codex app-server`, which ships with the console |
| Cursor | A Cursor account | `cursor-agent`, Cursor's CLI on your machine |
| DeepSeek | An API key | Claude Code, with the Console relay sending requests to DeepSeek |
| Google Gemini | A Google Workspace or paid Code Assist account | Claude Code, with the Console relay sending requests to Google |
| Grok | An xAI account | Claude Code, with the Console relay sending requests to xAI |

## Add an account

1. Open Settings › Accounts.
2. Under Add an account, click an agent.
3. Choose Sign in in this browser, or Get a sign-in link to open on any device. DeepSeek asks for an API key.

Google Gemini and Antigravity ask once for their OAuth client secret, with where Google publishes it. Cursor needs `cursor-agent`; its sign-in offers Install when it is missing.

Each account row has Sign in again, Sign out, Use, Refresh, an enable switch and Remove. Claude Code and Codex accounts show their 5-hour and weekly usage, also on the card at the foot of the sidebar.

## Moving between accounts

One account is active at a time, and new Sessions start on its agent.

| Setting | What it does |
| ------- | ------------ |
| Auto-switch | Moves to another account when the active one reaches the threshold |
| Smart usage | Uses first the account with the most weekly quota left per day |
| Threshold | The share of the 5-hour window, 1 to 100%, at which both move on |
| Use | Makes an account active by hand |
| Enable switch | A disabled account is never picked |

Once every account is past the threshold, both spend each account to 100% before a run stops.

## Moving between agents

A Session uses every account of its agent first. When none has room and Auto-switch or Smart usage is on, it moves to another agent with room. You can also move it yourself from the model picker; see [Sessions](/docs/sessions/#move-a-session-to-another-agent).

Claude Code and the harness agents (Antigravity, DeepSeek, Google Gemini, Grok) share the conversation. A move to or from Codex or Cursor starts with a written handoff of the turns the new agent has not seen.

## The Console relay

Every run of Claude Code or a harness agent reaches the Console relay as its API, on `127.0.0.1`, with a key that dies with the run. The relay sends each request on the account the switching rules pick, and moves a request a usage limit refused to the next account with room. Codex and Cursor runs do not use the relay.

If Anthropic refuses an account, the relay skips it for an hour, or until you press Try relay again.

## CLIProxy

Turn on Use CLIProxy in Settings › Accounts to have a CLIProxy server on this machine pick accounts for every agent instead. While it is on, the console's own accounts, Auto-switch and Smart usage pause, and DeepSeek and Cursor do not run. Its address must be a loopback address.

## Defaults for new Sessions

Under Defaults for new sessions in Settings › Accounts, set the Default model and the Default access.
