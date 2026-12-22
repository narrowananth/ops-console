# Usage

See what each agent account spent, day by day, and how close each is to its limits.

## The Usage page

Open Usage from the sidebar's usage card, or press `mod+u`. Pick all accounts or one, and a range: today, 7, 30 or 90 days, or all time.

- Four figures: tokens (input, output and cache), estimated cost, agent runs and subagents.
- Cost per day, stacked by account.
- By account: each account's share, tokens, cost, runs and subagents, with a total row.

One account adds its 5-hour and weekly bars. A link under By account opens [Insights](/docs/agent-runs/) on the same range and account.

Cost is an estimate at API prices from the token counts. It is not what you are billed. Days are your machine's local days.

A run counts for the account it ended on. With CLIProxy on, runs count under CLIProxy. Runs from before the console recorded an account count as Not attributed.

## The sidebar's usage card

The card at the foot of the sidebar shows the active account, how many accounts you have, and its 5-hour and weekly windows as bars. A bar turns to the accent colour at 90% (5-hour) or 80% (weekly). Click it for every account with its bars, resets and buttons: Use, Refresh and Refresh all.

## Reading usage

The console reads each signed-in account's usage on a timer, at most once every 30 seconds. An account with a run going reports through the run instead. A failed read shows its reason on the account's card and keeps the last numbers; when the sign-in expired, the card offers Re-login.

## How long it is kept

The daily totals behind Usage are kept forever. Run steps, subagents and per-run detail are kept 90 days. See [Privacy and cleanup](/docs/privacy-and-cleanup/).
