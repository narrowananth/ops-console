# Agent accounts

The agent runs on an account of one of seven agents: Antigravity, Claude Code, Codex, Cursor, DeepSeek, Google Gemini and Grok. The console keeps several accounts of each, moves work between accounts and between agents, and signs runs in through the Console relay. While Use CLIProxy is on, CLIProxy picks the account for every agent instead.

## The agents

| Agent | How a run goes | What it signs in with |
| ----- | -------------- | --------------------- |
| Antigravity | Claude Code, with the Console relay sending its requests to Google's Cloud Code | A Google account |
| Claude Code | The Claude Agent SDK | A Claude account |
| Codex | `codex app-server`, which comes with the console | A ChatGPT account |
| Cursor | `cursor-agent acp`, Cursor's CLI on your Mac | A Cursor account |
| DeepSeek | Claude Code, with the Console relay sending its requests to DeepSeek | An API key |
| Google Gemini | Claude Code, with the Console relay sending its requests to Google's Code Assist | A Google account |
| Grok | Claude Code, with the Console relay sending its requests to xAI | An xAI account |

Antigravity, DeepSeek, Google Gemini and Grok are harness agents. Each of their runs is Claude Code in the Claude Code home, and the Console relay translates its requests for the agent's provider and sends them on the agent's own account. None of their requests goes to Anthropic. Claude Code's prompts are written for Claude models, so these models may follow them less closely than their own CLIs would. Google no longer serves Gemini to individual Google accounts this way: a Gemini run on one ends at once with Google's words, and a Workspace or paid Code Assist account works.

The console runs the `cursor-agent` on your login PATH. When it is missing, the Cursor sign-in offers Install, which runs `brew install --cask cursor-cli` and then starts the sign-in. Nothing installs without that click.

## Add an account

Open Settings › Accounts. Add an account shows one card per agent, and a click on a card opens its sign-in options:

- **Sign in in this browser.** The provider's sign-in page opens in a new tab, and the account signs in with the email and plan the provider names.
- **Get a sign-in link.** The console shows the page to open on any device. Codex and Grok show a code to enter there. Claude Code gives you a field for the code the page shows, or the address it ended on. Google Gemini and Antigravity have no link: Google's sign-in comes back to a page on this Mac, so they sign in in this browser.
- **API key.** DeepSeek has no sign-in. Its card asks for an API key, and the console checks it with one read-only request before it keeps it.

Google Gemini and Antigravity ask once for their OAuth client secret, with where Google publishes it, since this public project holds none. The console keeps it in the Keychain. Claude Code signs in through its own CLI. Cursor signs in with `cursor-agent login` in the account's own folder, which keeps that sign-in in a file there, so Cursor accounts never share one. Every other agent's tokens and keys stay in the Keychain.

While a sign-in waits, its card reads Awaiting authorization. Closing the dialog, or a click outside it, keeps the sign-in waiting in its account's row: Show link (Show sign-in for the other agents) opens it again. Delete sign-in, in the dialog or the row, stops it and removes an account that never signed in; one left waiting is removed once its link runs out. When another sign-in is already waiting on the same port on this Mac, the browser sign-in fails and offers the link instead.

Each agent's accounts are listed in a group of their own, with Sign in again, Sign out, Use, Refresh, the enable switch and Remove. Claude Code and Codex accounts show their 5-hour and weekly usage. Antigravity, Cursor, DeepSeek, Google Gemini and Grok name no usage window, so their rows show none. The Usage tab of Settings shows the tokens, the estimated cost, the runs and the subagents recorded for each account, by day, by account, by kind of run and by subagent type, with the top spenders. Runs on agents other than Claude Code count in tokens, and their cost reads "—".

## In the sidebar

The Agent accounts card at the foot of the sidebar names the active account, says how many accounts you have, and draws the active account's 5-hour and weekly usage as two bars. A bar takes the accent colour once the 5-hour window reaches 90% or the weekly one 80%. Click the card for a popover beside the sidebar with every signed-in account under its agent's name: its plan, both windows with the percent and the time to the reset on one line, and the Use, Refresh and Enabled controls it has on the Accounts tab. Refresh all reads every signed-in account's usage at once. While CLIProxy is on, the card shows CLIProxy's status and the controls pause.

## Moving between accounts

One account is active at a time, whatever its agent, and the others read Signed in. A new Session starts on the active account's agent, with that agent's default model.

- **Auto-switch** moves the active account when its 5-hour usage reaches the threshold, choosing among the enabled, signed-in accounts of every agent. A run cut off by a limit moves on to the next account of its agent with room.
- **Smart usage** ranks accounts by the weekly quota left per day until the weekly reset, so quota that would go unused is used first. While it is on, the console moves to the top pick on its own.
- **The threshold** is the share of the 5-hour window, from 1 to 100% (95 at first), at which both move away from an account. Once every account is past it, they spend each account to 100% before a run stops.
- **Use** makes any account the active one. On an account that is not the Smart pick, it holds that account until it is used up or a run on it hits a limit.
- **Disabled accounts** are skipped by Use, Smart usage, Auto-switch and the retry after a limit. A disabled account stays signed in, and a run already going on it finishes.

## Moving between agents

A Session uses every account of its agent first. Only when none has room left, and Auto-switch or Smart usage is on, does a run that hit a limit move to the best-ranked account of another agent with room and carry on there. A run moves the same way when the provider refuses every account of its agent, or each is signed out. A Session also moves before a run starts when no account of its agent can take the run, because each is used up, at its limit, signed out, disabled or refused by its provider. It moves to the active account's agent when that account has room, and otherwise to the best account of another agent. A run keeps its agent until it ends.

You can move a Session yourself, in any Session. The model picker has a rail of the agents you have signed in; pick another agent's model and the Session moves to that agent from its next run. While a run is going, the picker refuses another agent's model.

On a move, the Session takes your default model when it belongs to the new agent, and otherwise the first model that agent lists. The effort stays when the model takes it. The first run on the new agent shows a step that names the move, such as Moved from Codex to Grok.

When every account of every agent is used up, a Claude Code run stops and starts again by itself a minute after the first account resets, while Auto-switch or Smart usage is on. A new message, a dismiss or Don't resume drops that. A run on another agent ends as a usage limit.

### What the new agent knows

Claude Code and the harness agents share the Session's Claude Code transcript, so a move between them picks up the exact conversation, with every earlier turn. Codex keeps its own thread and Cursor its own session. A move to or from Codex or Cursor opens the next run with a handoff the console writes itself from the turns the new agent has not seen: their text and one line for each tool step, keeping the newest 60,000 characters, then your message. Thinking and tool output stay out. No model is called to summarise the turns, so the only tokens a move spends are the new agent reading the handoff once, as part of its next turn.

A Session that has run on Codex or Cursor and on another agent offers no edit or delete of a sent message, and one that has run on Codex or Cursor at all cannot be forked.

## The Console relay

Every run of Claude Code or a harness agent reaches the Console relay as its Anthropic API, on `127.0.0.1`, with a key made for that run that stops working when the run ends. For Claude Code, the relay sends each request to Anthropic on the Claude account the switching rules pick at that moment, with that account's own sign-in, and a request a usage limit refused goes on the next account with room, as CLIProxy does. For a harness agent, the run's key is bound to its agent, so the relay sends each request to that agent's provider on that agent's accounts. Codex and Cursor runs do not use the relay: each runs its own CLI with the account's sign-in.

Every Claude Code and harness run works in one Claude Code home in the data folder. An integration you sign in to once, Slack or New Relic for example, serves every agent, including an account you add later, and stays signed in until you disconnect it. Codex and Cursor runs get the same MCP Servers for each run, and the console's own tools reach them through the Console tools bridge. A server only Claude Code can sign in to, with no sign-in of the console's, reaches Claude Code and the harness agents only. Each Claude account keeps its own folder for its Claude sign-in and its usage.

If Anthropic refuses an account through the relay, the relay skips that account for an hour, or until you press Try relay again, and sends the request on your next account. The run stays in the shared home, so its integrations stay signed in. If Anthropic refuses every account, runs keep working and the Session says so once; the Accounts tab offers Try relay again. The Accounts tab reads Relay: working, or Relay: skipping an account with the reason.

## CLIProxy

Turn on Use CLIProxy and CLIProxy picks the account and tracks the quota for every agent it can sign in. Claude Code, Antigravity, Google Gemini and Grok runs send their requests to a CLIProxy server on this Mac with CLIProxy's API key. A Codex run uses CLIProxy as its model provider. DeepSeek and Cursor pause, because CLIProxy has no sign-in for them. Every agent's cards and accounts are greyed out, Auto-switch and Smart usage pause, and the console moves no run between accounts or agents. The model picker lists the models CLIProxy's accounts serve. The CLIProxy address must be a loopback address, because every prompt and file the agent reads goes there. Runs through CLIProxy show as CLIProxy in Account usage. Turn it off and runs go back to the Console relay and the console's own accounts.

## MCP Servers with the relay and CLIProxy

The console registers each MCP Server in the Claude Code home and in every Claude account's folder, and Remove takes it out of all of them. When one of these folders lacks a server another holds, the console adds it at start, when CLIProxy turns on or off, and on Connect or Reconnect, so no integration is left unregistered. Sign-ins Claude Code makes stay in the folder they were made in: after CLIProxy turns on or off, an integration such as Slack or Figma may ask for one sign-in again. Sign-ins the console makes itself, for Google, Grafana Cloud and the hosted MCP Servers that let it register, work with every agent and with CLIProxy on or off, so switching accounts or agents doesn't lose them.
