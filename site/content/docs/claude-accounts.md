# Claude accounts

The agent runs on a Claude account. The console keeps several, moves work between them, and signs each run in through the Claude account hub you pick on the Accounts tab: the Console relay, CLIProxy or Per-account folders.

## Add an account

A Claude account is one Claude subscription signed in on this Mac, named by its email, with its own 5-hour and weekly usage windows. Add each account once, on the Accounts tab of Accounts & Privacy, in one of two ways:

- **Add in this browser.** The console opens Anthropic's sign-in.
- **Add by sign-in link.** The console shows Anthropic's sign-in link, you or someone else opens it in any browser, and the one-time code Anthropic shows goes back to the console.

The agent runs under the active account. The Usage tab of Accounts & Privacy shows the tokens, the estimated cost, the runs and the subagents recorded for each account, by day, by account, by kind of run and by subagent type, with the top spenders.

## In the sidebar

The Claude accounts card at the foot of the sidebar names the active account, says how many accounts you have, and draws the active account's 5-hour and weekly usage as two bars. A bar takes the accent colour once the 5-hour window reaches 90% or the weekly one 80%. Click the card for a popover beside the sidebar with every account: its plan, both windows with the percent and the time to the reset on one line, and the Use, Refresh and Enabled controls it has on the Accounts tab. Refresh all reads every signed-in account's usage at once. With CLIProxy as the hub, the card shows CLIProxy's status and the controls pause.

## Moving between accounts

- **Auto-switch** moves the active account when its 5-hour usage reaches the threshold, and carries each Session's conversation over. A run cut off by a limit moves on to the next account with room.
- **Smart usage** ranks accounts by the weekly quota left per day until the weekly reset, so quota that would go unused is used first. While it is on, the console moves to the top pick on its own.
- **The threshold** is the share of the 5-hour window, from 1 to 100% (95 at first), at which both move away from an account. Once every account is past it, they spend each account to 100% before a run stops.
- **Use** on an account that is not the Smart pick holds it until it is used up or a run on it hits a limit.
- **Disabled accounts** are skipped by Use, Smart usage, Auto-switch and the retry after a limit. A disabled account stays signed in, and a run already going on it finishes.

When every account is used up, a run stops and starts again by itself a minute after the first account resets, while Auto-switch or Smart usage is on. A new message, a dismiss or Don't resume drops that.

## The Console relay

The Console relay is the default hub. Every run reaches it as its Anthropic API, on `127.0.0.1`, with a key made for that run that stops working when the run ends. The relay sends each request to Anthropic on the Claude account the switching rules pick at that moment, with that account's own sign-in, and a request a usage limit refused goes on the next account with room, as CLIProxy does.

Every run works in one Claude Code home in the data folder, so an integration you sign in to once, Slack or New Relic for example, serves every Claude account, including one you add later, and stays signed in until you disconnect it. Each account keeps its own folder for its Claude sign-in and its usage.

If Anthropic refuses an account through the relay, the relay skips that account for an hour, or until you press Try relay again, and sends the request on your next account. The run stays in the shared home, so its integrations stay signed in. Only if Anthropic refuses every account do runs use each account's own folder, and the Session says so once. The Accounts tab reads Relay: working, or Relay: skipping an account with the reason.

## CLIProxy

With CLIProxy as the hub, runs send CLIProxy's API key to a CLIProxy server on this Mac, and CLIProxy picks the account and tracks the quota. Auto-switch and Smart usage pause. The CLIProxy address must be a loopback address, because every prompt and file the agent reads goes there. Runs through CLIProxy show as CLIProxy in Account usage.

## Per-account folders

With Per-account folders, each run works in its Claude account's own Claude Code folder and talks to Anthropic directly. An integration that Claude Code signs in to, such as Slack, then signs in once per account.

## What works the same with any hub

The console registers each MCP Server in the Claude Code home and in every Claude account, whichever hub you pick, and Remove takes it out of all of them. When one of these folders lacks a server another holds, the console adds it at start, when you switch hub, and on Connect or Reconnect, so switching hub never leaves an integration unregistered. Sign-ins Claude Code makes stay in the folder they were made in: after a switch, an integration such as Slack or Figma may ask for one sign-in in the new folder. Sign-ins the console makes itself, for Google, Grafana Cloud and the hosted MCP Servers that let it register, work with every Claude account and with CLIProxy on or off, so switching accounts doesn't lose them.
