# Usage

**Status:** current
**Screens:** the Usage page (`/usage`), its Prices dialog, the sidebar's account card and its popover, the usage bars and reset credits on Settings › Accounts

Usage answers where the operator's credit went: what each Agent account spent by day, how full each account's usage
windows are now, and what is left to claim. The console reads every account's windows on a timer and on Refresh, and
keeps a Usage history of every ended run on this machine for as long as it runs here. What the agents did inside those
runs is Insights, on the Activity page (`agent-runs.md`).

## Behavior

### Usage reads

1. The daemon reads each signed-in account's usage at start, right after it signs in, every 5 minutes, and on Refresh.
   Claude accounts are read through a Claude Code process under the account's folder that never gets a prompt (the
   SDK's usage request), so no quota is spent. Codex accounts are read by a short-lived app-server (5-hour and weekly
   windows), Cursor accounts by its CLI (the monthly billing cycle, as a Monthly bar), Antigravity accounts by Cloud
   Code (the 5-hour quota). DeepSeek, Grok and Gemini name no window and show none.
2. Each rate-limit event from a Claude run, and the rate-limit headers of each answer through the Console relay
   (Anthropic's unified headers, ChatGPT's `x-codex-*`), update the account's windows as they arrive. A window past its
   reset reads 0%; a window that has not started ("starts with your first message") reads 0% with no reset. An event
   that names one window leaves the other as it was.
3. A Claude or Codex account with a run going is not read: its run reports usage. A signed-out account, an account
   with a Custom endpoint and an account with `read_usage` off are not read.
4. The timer and Refresh ask about an account at most once in 30 seconds, counting every read of it. A Refresh inside
   that window asks nothing and answers with the numbers kept and when they were read (`throttled`). A Refresh while
   another read goes waits for it, then runs. Reads run one at a time, in order; the timer's read is dropped when one
   is going.
5. A failed read keeps the last numbers and stores the failure on the account (`usage_error { message, reason, at }`,
   in memory) until a good read, a new sign-in or a restart. The timer then leaves that account alone for twice as long
   after each failure in a row, up to an hour; Refresh does not wait out that pause. A sign-in reads at once and ignores
   the 30 seconds.
6. A failure that names a 401, "unauthorized", "not logged in", a `/login` hint, or a token, session or credential as
   expired, revoked or invalid has reason `auth` and reads "Sign-in expired. Re-login to read usage again"; a bare
   "expired" (a TLS certificate) does not. Anything else reads "Couldn't read usage: <first line, 200 characters>".
7. A read that comes back as another account than the row's email is not stored; the account is checked again, and a
   folder signed in as another added account is signed out and hands the active role on.
8. Before an account counts as used up or is picked by switching, a live read checks it, queued behind any read going
   and within the same 30 seconds.
9. Every failed read and every change sends `account.updated`, so each open tab reads the account again.

### Reset credits

10. A Claude account's usage read also reads its reset credits, grouped by kind (5-hour, Weekly, Fable, Full), each with
    how many are left and when it ends (`reset_credits`, in memory). Claim asks first; the answer is Reset, Nothing to
    reset, Already used or No credit. A claim whose answer never came keeps its request id, so a retry claims once.
    After a claim the usage is read again, past the 30 seconds. Claude's endpoint failing is 502 `upstream_failed`.

### Usage history

11. Each run that ends adds itself to the Usage history in the same transaction as its Run outcome: tokens and cost per
    day, account, work, model, Session kind and agent type (`usage_daily`), and the run with its subagents and outcome
    (`run_daily`). The cost is priced when written and kept with `PRICE_VERSION`. Days are the machine's local days, by
    the day the run ended.
12. A run counts for the account it ended on: a run that moved after a limit counts whole for the last account; through
    the Console relay, for the account that served most of its requests; through CLIProxy, for `cliproxy`. A run the
    console cannot name an account for counts as Not attributed. The Session's account is never used to fill it in.
13. A run that used no tokens still counts. A run a restart cut off is recorded at the next start as interrupted, once,
    ending at the last thing it saved.
14. Deleting Sessions (one, ended, all, the daily clean-up, a Repo removed with its Sessions), dismissing a run, deleting
    a prompt, a fork, clearing Leftovers and compacting the Monitor delete nothing from the Usage history or the run
    detail.
15. Retention deletes run detail past 90 days (`run_steps`, `run_agents`, then `runs`, and `health_checks`), oldest
    first, 250 rows a statement with a 25 ms pause between, each batch its own transaction. It runs a minute after start
    and then daily, never when a run starts, and never touches the Usage history. Each pass, whether or not it deleted
    anything, rebuilds the file when 5% of its pages or 20 MB are free. With a run going it looks again every 10 minutes
    until it has rebuilt; with too little disk it says so in the log and leaves it to the next daily pass. The same sweep
    deletes a transcript, a Codex thread or a Cursor conversation no Session holds after 14 days with no write. The
    thread of a Codex subagent stays while the thread that started it is held.
16. A removed account's runs stay, named by the email kept in `removed_provider_accounts` (its label with none), with a
    Removed chip; an id with no account and no kept row reads "Unknown account". Adding the account back gives a new id.

### Prices

17. Cost is an estimate from raw token counts at the console's list price per model family (`backend/src/agent/pricing.ts`),
    labelled at API prices, not billed. A model no family matches is priced at the dearest family's price. Families a
    plan or the operator's own key pays for (`gpt-`, `deepseek-`, `grok-`, `gemini-`, `antigravity-`) are not priced:
    their tokens are counted and their cost reads as a dash.
18. The Prices dialog sets a price per million tokens for a model (input, output, cache read, cache write; an id or its
    start, up to 100) in `usage_prices`, and Model aliases (ids starting with the alias are priced as another model, up
    to 100, no chaining) in `usage_model_aliases`. The longest match wins. A row the operator's price or an alias covers
    is costed again at that price, past usage included; every other row keeps the cost it was written with.

### Usage page

19. The sidebar's account card opens the Usage page at `/usage`, also on `mod+U`; `/settings?tab=usage` and the old
    `/agents?tab=usage` address go there. The address carries `account` (an id, `cliproxy` or `none`), `agent`, `range`
    (`today`, `7d`, `30d`, `90d`, `all`; 7 days by default and left out) and `view` (`cost` by default, `tokens`,
    `limits`); C, T and L pick the view and the period keys the range.
20. Chips narrow it: All agents, one per agent with accounts, CLIProxy while runs through it exist, Not attributed while
    runs with no account exist, and one per account. An unknown account or range reads as all accounts and 7 days.
21. Cost and Tokens show four figures (Tokens with input, output and cache; Estimated cost; Agent runs; Subagents), the
    day chart stacked by account (by work with one account picked; Cost per hour for Today), By kind of token, and the
    By account table with share bar, tokens, cost, runs and subagents, and a total. Days, accounts and work rows each sum
    to the totals. One account adds its 5-hour and weekly bars and its ENABLED or DISABLED pill. Under the table a line
    links to Insights for the account and range picked; All time opens 90 days.
22. Limits shows each signed-in account's 5-hour and weekly windows with their resets, or why the read failed, narrowed
    like the rest.
23. All time starts at the first day of the Usage history and says it is kept on this machine for as long as Ops
    Console runs here, since that day, and that deleting Sessions never removes it. A range over 120 days labels bars by
    date.
24. States: skeleton lines while reading; "No agent runs in the last 7 days" with the other ranges as links; "No runs
    counted for <account> in this range yet"; a read error with Try again; every account disabled, with Open Accounts;
    a CLIProxy note that CLIProxy picks the account for new runs.

### Sidebar account card

25. The open sidebar shows the account card under the Activity card: the active account's initial and short name (the
    email before `@`, the whole email when two share it) with its agent's badge, the count of accounts, and its 5-hour
    and weekly windows as labelled bars with their percent. A 5-hour window at 90% or a weekly one at 80% turns its bar
    and the initial to the accent. With no active account it reads "No active account"; with no account and CLIProxy
    off it is absent. Collapsed it is a gauge icon whose dot takes the same colours, with the numbers in its tip.
26. The card's arrow opens a popover beside the sidebar, 8 px past its edge: one header row with Agent accounts and the
    count, what the last read did ("Reading…", "Read 2m ago", the error, or "Not read yet"), Refresh all and a link to
    Settings › Accounts; then each agent that has an account under its name, the active account first, then the Smart
    pick, then the rest A to Z. A row has the label, plan, ACTIVE, PICK or DISABLED, bars with resets, the smart note,
    the last failure, and Use, Refresh and the Enable switch (which asks first when it would disable the active
    account). Escape, a click outside and a page change close it; Escape returns focus to the card.
27. With CLIProxy on the card reads CLIProxy with its status in place of the bars, the dot shows accent when CLIProxy
    does not answer, and the popover's actions are dimmed "CLIProxy picks the account".

## Settled

- **Two tiers**: the Usage history is kept forever; the run detail and Run outcomes 90 days. Neither is tied to a
  Session.
- **Usage source**: the SDK's rate-limit events (their per-window fields are undocumented) and its experimental usage
  request, plus the relay's headers. The console never calls `api/oauth/usage` itself.
- **Poll every 5 minutes, 30 seconds per account**: Anthropic answers 429 to a client that asks often, and Claude Code
  then holds off for minutes; the operator's click is the extra read.
- **Failure and read times in memory**: nothing to migrate; a restart clears them.
- **Colours**: the sidebar uses the 90% and 80% marks, not the Auto-switch threshold.
- **Batch size**: a single delete of 360,000 rows held the daemon 1.2 s; batches of 250 about 20 ms.

## Not required

- **Quota percent over time**: only the current windows are shown.
- **Exact split of a run across accounts**: a run counts whole for one.
- **Failure history**: only the last failed read is kept.
- **Usage per account through CLIProxy**: runs count under CLIProxy.
- **Subagents of runs kept before subagents were recorded**: they read "Type not kept (earlier runs)".

## Safety

No change to what a run can do. A usage read starts the agent's program under the account's own folder with no prompt;
the console never writes a Claude token. A reset credit claim is the operator's and asks first.

## Database

See `backend/src/db/schema.ts`. `usage_daily` is keyed by day, account (`''` none), model (`''` unsplit), purpose,
Session kind, agent type (`''` main agent, `?` not kept) and price version; `run_daily` by day, account, purpose, kind
and outcome (`''` for backfilled runs). `runs.account_id` is the account the run ended on, `cliproxy` through
CLIProxy. Settings keys `usage_prices`, `usage_model_aliases`.

## API

| Method and path | Returns |
| --- | --- |
| `GET /agent-accounts/usage?range=&account=` | `{ range, account_id, from, to, totals { tokens, total_tokens, cost_usd, runs, subagents }, days [{ date, cost_usd, tokens, runs, by_account, by_work }], accounts [{ account_id, label, removed, enabled, tokens, cost_usd, runs, subagents }], hours? }`; 400 `validation_failed` for a bad range |
| `POST /agent-accounts/usage-reads` | `{ accounts, read_at, throttled }` for every signed-in account |
| `POST /agent-accounts/:id/usage-reads` | the same for one; 404 `not_found` |
| `POST /agent-accounts/:id/reset-credits { credit_id }` | `{ outcome: reset \| nothing_to_reset \| already_used \| no_credit }`; 502 `upstream_failed` |
| `PATCH /settings { usage_prices, usage_model_aliases }` | the settings |

`label` is the email, else the label, "CLIProxy" for `cliproxy`, "Not attributed" for `null`, the kept email for a
removed account, "Unknown account" otherwise. WebSocket `account.updated` fires on every read and failure.

## UI

The Usage page, the Prices dialog, the sidebar card and popover as above; Settings › Accounts shows the same bars,
"Read just now" beside Refresh all, the failure line and reset credits with Claim on each account row.

## Tests

- `backend/test/agent-accounts.test.ts`, `usage-failure.test.ts`, `usage-source.test.ts`, `account-depth.test.ts`: 1
  to 10.
- `usage-history.test.ts`, `run-usage.test.ts`: 11 to 14, 16. `retention.test.ts`: 15. `account-usage.test.ts`,
  `usage-breakdown.test.ts`: 17 to 21. `store.test.ts`: the backfill.
- `frontend/e2e/account-usage.spec.ts`: 19 to 24. `sidebar-usage.spec.ts`: 25 to 27. `accounts.spec.ts`: Refresh and
  the failure line.

## Rejected

- **A faster timer**: Anthropic answers 429 to frequent callers.
- **Polling usage with a small run per account**: spends quota to measure quota.
- **Backfilling `account_id` from the Session**: a Session may have moved.
- **Usage as a tab beside the accounts**: Usage is about spending and has a page of its own, as t3code's.
- **By work, By subagent type and Top spenders on Usage**: they say what the agents did, so they are Insights'.
- **A list of accounts in the open sidebar**: ten accounts do not fit beside the nav; the popover has the room.
