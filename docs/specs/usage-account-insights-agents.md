# Usage shows accounts, Insights shows agents

**Status:** shipped
**Design:** `design/agent-insights-redesign.html` for Insights and Usage; `design/settings-hub.html` for Settings and the sidebar, expanded and collapsed; `design/pr-redesign.html` for the pull request page. It replaces the Insights pane of `#p-runs` in `design/ops-console-sidebar.html`, and the Usage tab drops the three blocks the move takes away.

## Problem

Usage and Insights answer the same questions twice and leave the deeper ones unanswered. Usage is meant to say what each Claude account spent. It also carries By work, By subagent type and Top spenders, which describe what the agents did. Insights repeats By account and By subagent type as plain tables under Every split.

The operator who opens Insights wants to know how the agents behave: which subagent type fails, where tool calls fail and in which agent, what a run costs and which runs cost the most, and what each of those runs' agents did. Today that means reading five tabs of tables one at a time. A number on one panel can't narrow the others, so a question like "what do `fork` subagents fail on, and in which Repo" needs several pages.

## Behavior

1. Usage shows the four figures, Cost per day and the By account table, for all accounts or the one picked. It no longer shows By work, By subagent type or Top spenders, or the note that All time leaves them out.
2. Under By account, Usage has a link to Insights. With one account picked, the link opens Insights filtered to that account and to the range shown when Insights has it; All time opens 90 days.
3. Insights has one row of controls above every panel: the range picker and the active filters as chips. Each chip has a remove button, and with two or more chips there is also Clear all. The range and each filter live in the address, so Back, Forward, a reload and a copied link open the same slice.
4. Clicking a mark adds its filter. A mark is a day in Runs per day, a row in Who did the work, the Subagent scorecard, By work, Repos or Models, or a cell in Where tool calls fail. Clicking the same mark again removes the filter. One filter per dimension: clicking another day replaces the day. Esc clears every filter.
5. Every panel, figure and table reads the same slice. A panel ignores its own dimension's filter and dims every mark but the picked one, so the operator still sees what they picked against the rest.
6. A filter selects runs. A day keeps the runs that ended that day. An account, work, Repo or model keeps the runs that match it; a run that used several models matches each of them. A subagent type keeps the runs that started at least one subagent of that type. A cell keeps the runs where that agent made at least one call to that tool. Panels add up the whole of each kept run, except Who did the work and Models, which split each run by agent and by model.
7. The figures are Runs, Success rate, Failures, Cost, Cost per run and Median run. Each shows its change against the range of equal length before, under the same filters, and a sparkline of the range day by day. Tokens move into Cost's line, and subagents per run into Cost per run's.
8. Hovering a day in any sparkline or in Runs per day marks that day in every sparkline and in Runs per day. Each figure's line then reads that day's value. Leaving restores the totals.
9. Runs per day stacks Done, Failed and Stopped per day on the console's day chart, the one Usage's Cost per day uses: runs ended, a day on average, the peak day and failed runs above it, a scale with its top, middle and zero, the count over each column, and a legend with each outcome's total and share. Its tooltip gives each count and the day's cost. Every Insights panel is framed as Usage's are: its heading and note above a card.
10. Who did the work splits the cost into the main agent and subagents, then lists the main agent and each subagent type by cost with share, count and cost each. Subagent types are filters; the main agent row is not, since every run has one.
11. The Subagent scorecard lists each subagent type, worst failure rate first: agents, failure rate, failed, the failure rate per day, average time, cost per agent and cost. A type that fails a quarter or more of the time carries a "fails often" tag. The failed count opens the Failures table for that type and range, as it does today. A row is a filter.
12. Where tool calls fail is a grid of tools against agents (the main agent first, then each subagent type). Each cell shows the share of that agent's calls to that tool that failed, shaded from light to dark accent. A cell with no calls is blank and can't be clicked. A cell's tooltip gives the failed and total calls, the run time and the average wait on the operator. Tools are ordered by calls.
13. By work lists what the runs were for, by cost. Each row has its share, runs, cost per run, subagents per run and failed runs.
14. Cost per run plots one dot per run on a log cost axis, with a ring for failed runs, grey for stopped runs and a dashed line where the costliest 10% start. A dot's tooltip names the run, its cost, time, subagents, work and Repo. Clicking a dot opens that run in Top spenders, and scrolls to it if it is not in the top ten.
15. Latest failures lists the five newest failed runs in the slice, each with its Failure class, the first line of the error, the agent the failure came from, and a See all link to the Failures table.
16. Repos and Models list cost per Repo and per model, as filters.
17. Top spenders lists the ten costliest runs in the slice: run, work, Repo, time, subagents, tokens and cost. A row opens to its agents on one time axis: the main agent, then each subagent with its type, short id, its span and its cost. A failed subagent's span is in the accent colour with a Failed tag. Open the run opens it on the Agent runs page.
18. Every mark has a tooltip on hover and the same on keyboard focus. Each panel with a chart (Runs per day, Where tool calls fail and Cost per run) has a Table switch that shows the same numbers as a table.
19. When the range or a filter changes, the panels keep their last render at reduced opacity until the new numbers arrive, then bars and dots move to their new places and figures count to their new values. With reduced motion on, they change in place.
20. Insights loads, empties and fails as today, and refreshes every 30 seconds while open. A slice with no runs says so in each panel and offers to clear the filters.
21. With no filter, or only an account filter, Runs, Cost and tokens in Insights equal Usage's totals for the same range and account.

### Settings and the sidebar

22. The sidebar has two groups, Work (Sessions, Pull requests, Monitor) and Set up (Repos, Integrations, Skills). Accounts & Privacy and Agent runs leave it; Settings sits at its foot, above the theme and collapse buttons, with the count of agent runs waiting on the operator.
23. Settings uses the list column of the Sessions and Pull requests pages: the title and fold button on top, the tabs as rows under two folding groups, Claude accounts (Accounts, Usage, Privacy) and Agents (Runs, Insights, Failures), and a picked row tinted as every pick in the console is. Each tab is in the address (`/settings?tab=`), and Accounts is the default. Arrow keys move between tabs. Alerts, Play all, Stop all and Dismiss ended sit atop the three Agents tabs only.
24. A Failed part, a failure count or See all opens the Failures tab. `/agent-runs` opens Runs, or Failures or Insights as its `view` said, with its other filters kept. `/agents` opens Accounts, or Usage or Privacy as its `tab` said, with its account, range and section kept.
25. Collapsed (the button or `[` outside a text field), the sidebar shows icons only: a short rule between the groups, a count on the corner of an icon (7914 reads 7.9k), the page open as a raised tile, and the name and count beside an icon on hover or focus. Hovering Settings opens a menu headed Settings with the six tabs, each with its icon, its line of what it holds and its count, the tab open tinted.
26. The Settings list folds to its strip as the other list pages do, and the strip keeps every tab: the six icons in their two groups, the open one raised, each named on hover, Runs with its count. A click opens that tab without unfolding the list.
27. The Pull requests list's header reads as Sessions' does: the search with its action (Refresh) on the first line, then Mine, Others and All as text tabs with the project filter on the right.

### The pull request page

28. A pull request opens with its avatar, title and number, then one line of facts: branch and base, author, age, lines added and removed, and Open on the host. Review PR and Merge sit beside it; a Merge that cannot run says on hover or focus what it waits on.
29. Ready to merge? sits atop Overview and Commits as one card: the count of the five merge checks that pass with a dot per check, then each check as a chip with its mark and what it says. A chip opens Overview where that check stands and marks it; its tooltip says why.
30. Overview puts its headings above their cards: the description folded to a preview with Show all, the activity with the comment box that grows as it takes focus, threads as cards that fold, and beside them the next steps, CI checks, people and Sessions as cards. Files changed has the tree as a card, a bar of files viewed, and viewed files struck through. Commits is a timeline; a merge from the base is dimmed, and a click on a hash copies it.

## Settled

- **Usage is about the account, Insights is about the agents.** Each fact has one page. Usage keeps the totals, the cost per day, the account split and the All time history. Insights takes the work, subagent and run views and drops Every split and its By account tab.
- **Filters select runs.** Amounts are whole runs except in the two panels that split runs by agent or model. A filter that splits cost (only the cost of `fork` subagents) would make the figures disagree with each other.
- **Where the numbers come from:** with no filter, or only account, counts, tokens and cost come from the Usage history, as today. Any other filter reads the run detail, which covers every Insights range, since Insights stops at 90 days.
- **The main agent is not a filter.** It matches every run.
- **Day hover is page state, not a filter.** It changes no number, only which day each figure reads.
- **Status colours:** green for done, accent for failed, grey for stopped. Agent identity uses one hue (info) against dark ink for the main agent, with no palette per subagent type, so a new type never needs a new colour.
- **Top spenders' timeline** reuses the start and end of each run agent already kept in the run detail. It opens in place: one run open at a time.
- **Tools panel and By tool table** fold into Where tool calls fail. Calls, run time and average wait stay in its tooltips and its Table view.

## Not required

- **Cost split by filter:** a filtered figure still counts each kept run whole. The operator reads the split cost in Who did the work and Models.
- **Insights for All time:** it stays at 90 days. Usage keeps All time for the account totals.
- **Per-run dots past 5,000:** Cost per run draws the 5,000 newest runs of the slice and says how many it left out. 90 days at today's pace is far below that.
- **Live filter counts while a run is going:** the slice covers runs that ended. A run still going shows on the Runs view, as today.

## Safety

No change.

## API

### `GET /agent-accounts/usage`

The response drops `work`, `subagent_types` and `runs`. `days[].by_work` stays: Cost per day with one account picked still stacks by work.

### `GET /agent-runs/insights`

New query params, each optional, each one value. The page keeps them in its address as `day`, `account`, `work`, `repo`, `model`, `agent`, `tool` and `tool_agent`.

```json
{
  "range": "today | 7d | 30d | 90d",
  "account": "an account id, `cliproxy`, or `none`",
  "day": "YYYY-MM-DD, a local day inside the range",
  "work": "a RunPurpose, or `kind:<session kind>` for a run kept before purposes were recorded",
  "repo": "a Repo id, `none` for a Session with no Repo, `deleted` for deleted Sessions",
  "model": "a model id",
  "agent_type": "a subagent type",
  "tool": "a tool name",
  "tool_agent": "`main` or a subagent type; needs `tool`: only that agent's calls"
}
```

The response drops `by_account`, `by_tool` and `by_subagent_type`. It keeps `totals`, `days`, `previous`, `by_model` and `by_repo`, and adds the following:

```json
{
  "totals": { "...as today": 0, "subagents": 0 },
  "from_detail": false,
  "days": [{ "...as today": 0, "median_ms": null }],
  "previous": "as today, under every filter but the day",
  "by_work": [{ "work": "", "runs": 0, "failed": 0, "tokens": 0, "cost_usd": 0, "subagents": 0 }],
  "agents": [{
    "type": "null for the main agent, `?` when not kept",
    "agents": 0, "failed": 0, "avg_ms": null, "tokens": 0, "cost_usd": 0,
    "days": [{ "date": "YYYY-MM-DD", "agents": 0, "failed": 0 }],
    "previous_agents": 0, "previous_failed": 0
  }],
  "tool_agents": [{ "tool": "Bash", "agent_type": "null for the main agent", "calls": 0, "failed": 0, "total_ms": 0, "waited_calls": 0, "avg_wait_ms": null }],
  "run_costs": {
    "runs": [{ "session_id": "", "run_started_at": "", "title": "", "outcome": "RunOutcome or null", "cost_usd": 0, "took_ms": null, "subagents": 0, "work": "", "repo_name": null }],
    "left_out": 0
  },
  "latest_failures": [{ "session_id": "", "session_title": "", "session_exists": true, "at": "", "failure_class": "FailureClass", "message": null, "failed_tool": null, "agent_type": null, "agent_id": null, "repo_name": null }],
  "top_runs": [{
    "session_id": "", "run_started_at": "", "title": "", "session_exists": true, "work": "", "repo_name": null, "model": null,
    "outcome": "RunOutcome or null", "finished_at": "", "took_ms": null, "tokens": 0, "cost_usd": 0,
    "agents": ["RunAgent: as Usage's runs[].agents were"]
  }]
}
```

- `from_detail` is true when a filter other than the account is set, so the figures come from the run detail.
- `days` ignores the day filter, `by_work` the work filter, `by_repo` the Repo filter, `by_model` the model filter, `agents` the subagent type filter, and `tool_agents` the tool filters.
- `run_costs` lists at most 5,000 runs, newest first. `latest_failures` lists the five newest failed runs. `top_runs` lists the ten costliest runs, and its `model` is the one the run spent most on.

| Status | Error code | When |
| ------ | ---------- | ---- |
| 400 | `VALIDATION` | `day` outside the range, `tool_agent` without `tool`, or a `work` that is neither a RunPurpose nor `kind:<kind>` |

## UI

Agent runs › Insights follows `design/agent-insights-redesign.html`. From top to bottom: the controls row; six figures; Runs per day beside Who did the work; the Subagent scorecard; Where tool calls fail beside By work; Cost per run beside Latest failures; Repos beside Models; Top spenders. It keeps loading, empty and error states per panel.

The page fits every width without hiding a number. Widths are of the Insights section itself, not the window, so they hold with the sidebar open or collapsed:

- 1000px or wider: six figures in a row.
- 560 to 1000px: figures in two rows of three. Under 560px: two to a row.
- Under 760px: each pair of panels stacks, and Runs per day and Cost per run keep a fixed chart height. Repos and Models stack under 520px.
- Under 840px: the Subagent scorecard and Top spenders turn from tables into cards. Each scorecard card lists its numbers under small labels, three to a row. Each Top spenders card shows the title and cost on one line, with work, Repo, time, subagents and tokens under the title. An opened run's timeline stays full width.
- Under 560px: the controls and chips wrap, and day labels shorten to the weekday, with Today last. Where tool calls fail scrolls sideways with its tool column pinned, and says so.
- Where tool calls fail shows the 12 tools with the most failed calls, then the busiest, and Show all lists the rest. An MCP tool shows its tool name first and its server after it, so a cut name still tells two tools apart.

Accounts › Usage keeps its account chips and range, the four figures, Cost per day and By account. The three blocks that left are replaced by one line linking to Insights for the account picked.

## Rejected

- **Keep both pages as they are, and tidy the layout:** the same number would still live in two places, and Usage would still need its All time exception.
- **Move everything into Insights and drop Usage:** Usage is the only page with All time history and the per-account Cost per day. It answers the billing question, which is a different question.
- **Filters that split cost (only the `fork` share of each run):** every figure would need a second meaning, and Runs and Cost per run would no longer agree.
- **A colour per subagent type:** types are open-ended. A new one would need a new hue, and the palette tops out at a handful before colour-blind readers can't tell them apart.
- **Every split kept as tabs under the panels:** each tab was a panel already on the page, and the tabs didn't filter anything.

## Glossary

- **Account usage**: drops "By work, By subagent type and Top spenders come from the run detail, kept 90 days, and All time does not show them." It now ends at the By account table.
- **Insights**: "The Agent runs page's view of what the agents did in the runs that ended in a range, narrowed by any filters: how many runs, how they ended, how long they took and what they cost, each against the range before and day by day; who did the work, the subagent scorecard, where tool calls fail, by work, cost per run, the latest failures, Repos, models and the top spenders with their agents. Counts, tokens and cost come from the Usage history when nothing but an account is filtered, otherwise from the run detail, kept 90 days."
- **Insights filter** (new): one value of one dimension (day, account, work, Repo, model, subagent type, tool, or a tool in one agent) that narrows every panel of Insights to the runs that match it. Set by clicking a mark, shown as a chip, kept in the address.
- **Subagent scorecard** (new): Insights' table of each subagent type: agents, failure rate and its trend, average time and cost per agent.
