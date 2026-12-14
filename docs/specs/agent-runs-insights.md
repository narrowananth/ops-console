# Agent runs insights and failures table

**Status:** shipped
**Design:** Agent runs page in `design/ops-console-sidebar.html` (`#p-runs`): the Runs view, Insights and Failures. The page had no mockup before; the Runs view keeps the screen as shipped by `agent-runs-page`.

## Problem

The Agent runs page says "Failed 2", and Accounts & Privacy › Usage says "general-purpose: 37 agents · 5 failed", but nothing lists those failures or says why each happened. A run card says only that "the agent ran a command and it failed", and a subagent that failed shows red step rows, so the reason sits several clicks down. The page also shows today's runs only. The operator wants to see how runs go over a week or a quarter: how many fail, how long they take, what they cost, and which account, model, Repo, tool or subagent type the time and money go to.

## Behavior

1. Under the summary the page has three views: Runs, Insights and Failures. Runs is the default and reads as `agent-runs-page` describes. The view, the range and each filter live in the address, so Back, Forward and a copied link open the same table.
2. The Failed tile counts the failed runs on the page and splits them into Limit, Signed out, Error and Interrupted by how each run ended. Error is every failed run that is none of the other three. A part opens Failures with the Class filter set to that part and no other filter: Limit is the usage limit class, Signed out and Interrupted are their own classes, Error is every other class. A part with no run still opens the table.
3. Failures lists every failed run and failed subagent the console kept, newest first, 25 at a time with Show more. A row shows when it failed, the Session, the account, the Failure class as a badge, the first line of the exact error, the tool of the last failed step, the subagent (type and id), whether a Retry may work and, for a usage limit, when it resets.
4. The Session in a row opens that Session. A row whose Session was deleted reads "Deleted Session" with no link, keeps its other cells, and shows the title it had in a tooltip.
5. The error shows its first line. A longer error opens to the whole text, which the console keeps redacted and cut to 500 characters. An error the console kept no text for says so.
6. Failures filters by range (Today, 7 days, 30 days, 90 days; 7 by default), by account (each account, CLIProxy, Not attributed) and by class (each class, or Any error). Account and class are the console's own dropdown, never the operating system's menu: its arrow keys open it on the ticked item, Escape closes it, and the chosen item carries a check. A subagent type, set by a link, shows as a chip that removes it. A filter that matches nothing says so, and an empty range says no run or subagent failed in it.
7. A failed run's card and its tray row show the Failure class and the first line of its error, with whether a Retry may work and, for a usage limit, when it resets, without opening anything. A run that ended before the console kept Run outcomes shows its health line only.
8. A failed subagent's row, in an opened run and in the tray's list of subagents, shows its Failure class and the first line of why it failed, under the row.
9. In Usage, a subagent type's "N failed" is a link. It opens Failures for subagents of that type, in the Usage range (All time reads as 90 days) and for the account picked there.
10. Insights has the same range picker. Its strip shows runs ended, success rate, failures, the median run time, the time 9 runs in 10 stay under (the slowest 10%), estimated cost and tokens. Failures there links to the Failures table for the range.
11. Success rate is the runs that finished done over the runs that finished done or failed (failed, usage limit, signed out or interrupted). A run the operator stopped or paused counts in neither. With no run of either, it reads as a dash.
12. Runs per day draws one column per local day, stacked by how the runs ended: done, stopped, failed, and runs counted before outcomes were kept.
13. Breakdown has five tabs. By account gives runs, failed runs, tokens and cost. By model gives tokens and cost; tokens the SDK did not split by model read "Not split by model". By Repo gives runs, failed runs, tokens and cost, with the Sessions that were deleted since in one row. By tool gives calls, failed calls, run time and the average wait on the operator. By subagent type gives agents, how many failed and the failure rate, the average time and the cost; its failed count links to the Failures table for that type. Rows with a name list A to Z, and rows that are no name (CLIProxy, not attributed, deleted, not split) come last. A removed account reads by the email kept when it was removed, with a Removed chip, and lists with the names; one removed before emails were kept reads "Unknown account" with the chip and lists with the rows that are no name. A Failures row names a removed account the same way, chip included; an opened run names it by the kept email alone.
14. An opened run adds to its facts: the account it ran on (the Session may use another account now, and the fact says so), the models it used with each one's share of its cost, its purpose, effort, the skill its message named, the Approvals it asked for and the Sessions its agent spawned, each a link. A run with no model mix, purpose, skill or spawned Session leaves that row out.
15. Insights and Failures show loading, empty and error states, and refresh every 30 seconds while open. An error offers Try again.
16. For a range, the runs, tokens and cost in Insights equal the Usage page's totals for the same range, since both read the Usage history.
17. An opened run's timeline has a sticky time axis with a tick and a gridline at regular intervals (seconds or minutes, by how far it is zoomed) that stays in view while the lanes scroll, and a lane for each agent: the main agent first, then each subagent with its type and short id, and its description under them. The lane names sit in a fixed column that stays while the lanes scroll sideways. Every tick reads its clock time and the time since the run began, the main agent's lane reads its count of calls, and the last tick shows whole; the tray's popover draws the same with a narrower name column. A bar for each stretch of a lane takes its phase's colour from "Where the time went", has rounded ends, and has the width of its time.
18. Hovering or focusing a bar shows its phase, the call it is, when it starts and how long it lasts, and the error of a failed call. Clicking a bar that is one call opens that step. A stretch in which no lane did anything folds into a striped band across the lanes that reads, horizontally, how long it idled, such as "21s idle"; a click opens it, and Fold puts it back. A run going draws a now line at its right edge. Fit shows the whole run; 1m and 5m put that much time across the view at the newest end; the plus and minus buttons and a trackpad pinch (or ctrl and the wheel) zoom around the pointer; a sideways scroll or a drag moves along the run. A run with no call says so. In the tray's popover the lanes are compact: one line of name and a bar of about half the height.

## Settled

- **Two tiers**: runs, outcomes, tokens, cost, models, accounts and subagent types come from the Usage history, kept forever. Run time, Repo and tool come from the run detail, kept 90 days. The ranges stop at 90 days, so both cover them.
- **Run time**: from the run's start to its end in the Run outcome, waiting on the operator included. Runs from before Run outcomes were kept have none; the figure says how many runs it counts.
- **Tool run time** leaves out the time a call waited on the operator, as the time split does. A call the operator stopped is not a failed call.
- **Repo** is the Repo of the run's Session today. A Session deleted since has no Repo and counts under Deleted Sessions.
- **Effort** is the Session's effort now; the console does not keep it per run.
- **Failed tile** keeps counting the runs on the page, which is what the operator can act on. The table is the history.
- **Timeline scale**: widths are time, in pixels per millisecond; Fit solves it so the run fills the view, and the others fix it. A folded band is a fixed width whatever it hides. A drag pans.
- **No OS controls**: the console draws its own menus. Number inputs keep their box and lose the browser's spinner, and search boxes their clear button.
- **Order**: named lists run A to Z (`CODING_STANDARDS`), so the tables do not sort by cost. The cost is a column.
- **Class filter** takes several classes, so Error is one request.
- **A subagent's tokens across runs**: a resumed subagent, or one still going in the background when its run ends, keeps naming the Agent call that first started it, so its usage often arrives in a later run. The console keeps which call started each subagent (`run_agents.tool_use_id`) and looks it up across the Session's runs, so those tokens count under the subagent and its type. Usage kept under a bare call id before the link was kept is shown under its subagent wherever the run detail is read. The Usage history (`usage_daily`) already added those tokens with no subagent type and keeps them that way. A call no subagent of the Session made still reads "not tracked".
- **Subagent type filter** matches a failed subagent of that type, and a failed run whose last failed step ran in one. A link from Usage also sets the source to subagents, so its count and the rows agree.

## Not required

- **Time, Repo and tool for runs before Run outcomes**: they have none. The time figures count only runs with an outcome, and say how many.
- **Effort per run**: it needs a column the console does not have.
- **One count per subagent across runs**: a subagent whose tokens arrive in a later run counts as an agent of its type in each run that has them.
- **Live updates**: the two views refresh every 30 seconds, not on each event.

## Safety

No change. The page reads rows the console already keeps. The new endpoints change nothing and the agent has no tool for them.

## API

### `GET /agent-runs/failures`

Adds to `analytics-kept-forever`:

- `class` takes one or several classes, comma separated: `class=usage_limit,signed_out`. An unknown class is `validation_failed`.
- `agent_type`: only failures of a subagent of this type, or of a run whose last failed step ran in one.
- `source`: `run` or `subagent`.

### `GET /agent-runs/insights?range=today|7d|30d|90d`

`range` defaults to `7d`; `all` is refused with `validation_failed`. Returns `{ data }`:

```json
{
  "range": "7d", "from": "2026-12-03", "to": "2026-12-09",
  "totals": {
    "runs": 51, "done": 43, "failed": 6, "stopped": 2, "success_rate": 0.88,
    "tokens": 3400000, "cost_usd": 14.2,
    "timed_runs": 49, "median_ms": 161000, "p90_ms": 665000
  },
  "days": [{ "date": "2026-12-03", "done": 6, "failed": 1, "stopped": 0, "other": 0 }],
  "by_account": [{ "account_id": "a1|cliproxy|null", "runs": 31, "failed": 2, "tokens": 2100000, "cost_usd": 8.4 }],
  "by_model": [{ "model": "claude-sonnet-5-5", "tokens": 2100000, "cost_usd": 8.1 }],
  "by_repo": [{ "repo_id": "r1|null", "repo_name": "apis|null", "session_exists": true, "runs": 36, "failed": 5, "tokens": 2600000, "cost_usd": 11.2 }],
  "by_tool": [{ "tool": "Bash", "calls": 412, "failed": 19, "total_ms": 4320000, "waited_calls": 12, "avg_wait_ms": 48000 }],
  "by_subagent_type": [{ "type": "Explore|?", "agents": 44, "failed": 3, "avg_ms": 38000, "cost_usd": 1.1 }]
}
```

`model` is `""` for tokens the SDK did not split by model. `type` is `?` for subagents whose type was not kept. `median_ms` and `p90_ms` are null without a timed run, and `avg_ms` and `avg_wait_ms` without one to average.

### `GET /agent-runs`

Each run gains `reason`: `{ failure_class, message, code, retryable, resets_at, failed_tool, agent_type }` for a run that ended failed and has a Run outcome, else null.

### `GET /agent-runs/:id`

The detail gains `facts`: `{ account_id, purpose, models: [{ model, tokens, cost_usd }], skill: { kind, name } | null, approvals, subagent_errors: [{ agent_id, failure_class, message, retryable }] }`.

## UI

Agent runs, as the design draws it: the summary on top, then a Runs, Insights and Failures switch. Insights and Failures take their range from one picker in the address. Every panel has loading, empty and error states. A table scrolls sideways before it cuts a column.

## Rejected

- **A separate Failures page**: the operator asked for it on Agent runs, where the Failed tile and the cards already point at it.
- **The Failed tile counting history**: it would stop being the count of runs to act on.
- **Sorting tables by cost**: `CODING_STANDARDS` lists tools and Repos A to Z.
- **A native select for the filters**: it opens the operating system's menu, which looks and behaves unlike every other menu in the console.
- **A new column for each run's effort**: a migration for one fact the Session already shows.

## Glossary

- **Insights**, **Failures table**: added. **Agent runs page** and **Failure class**: updated.

## Seams

- **Daemon** (`backend/test/agent-runs-insights.test.ts`): 3 and 6 (the filters and cursor of the list), 7, 8, 10 to 14 and 16 (what the endpoints return).
- **Browser** (`frontend/e2e/agent-runs.spec.ts`): 1 to 8, 10, 11, 13 to 15, 17 and 18.
- **By hand**: 9 from the Usage page, and the look of the chart and tables.

## Out of scope

- Exporting failures, or alerts on a failure rate.
- A Retry from a Failures row. The Session it links to has Retry.
