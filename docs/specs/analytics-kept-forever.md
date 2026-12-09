# Usage history kept forever, run detail kept past its Session

**Status:** shipped
**Design:** Accounts & Privacy › Usage, as `account-switch-and-usage`, plus All time in the range control. No new screen: the failures list is served for the Agent runs page to show.

## Problem

Deleting a Session deleted every step, subagent and cost line of its runs, and retention dropped all of them after 90 days, so the Usage tab could never show more than 90 days and lost runs whenever the operator cleaned up. The operator wants deleting to take Sessions, their files and big storage only, never usage or run history. They also could not see why a run failed: the console kept the error text of one kind of refusal only and forgot it at the next restart.

## Behavior

1. Deleting Sessions (one, ended, all, the daily clean-up, a Repo removed with its Sessions) deletes no row of the Usage history (`usage_daily`, `run_daily`) and no row of the run detail (`run_steps`, `run_agents`, `run_usage`, `run_outcomes`). The Usage tab's totals and accounts read the same after the delete; Top spenders names a run whose Session is gone "Deleted Session".
2. Removing a Repo with its Sessions deletes each Session the way one is deleted, so its worktree and conversation go too.
3. Retention deletes run detail past 90 days, Run outcomes included, and never deletes the Usage history. Nothing else deletes either: dismissing a run, deleting a prompt, a fork and its rollback, clearing leftovers and compacting the Monitor leave both whole. A prune that leaves 5% of the file's pages or 20 MB free rebuilds the database file, once no agent run is going, and logs what it freed; with a run going the next daily pass looks again.
4. Each run that ends adds itself to the Usage history in the same transaction as its Run outcome: tokens and cost per model and agent type, each agent with how it ended and how long it took, and the run with its subagents. The cost is priced when written and kept with the price version. The run counts for the account it ended on, as its usage row says.
5. A run that used no tokens counts: in the totals, its account, its work and the day total of the run tray.
6. A run the daemon's restart cut off is recorded at the next start, as interrupted, and counted once. It ends at the last thing it saved (a step, a subagent or its usage), not at the restart, and its open steps and subagents close at that time.
7. The Usage tab has All time, from the first day of the Usage history. The four figures, cost per day and By account come from the Usage history for every range. By work, By subagent type and Top spenders come from the run detail. All time hides them: one note says they cover the last 90 days, and its 90 days button switches the range. All time also says the Usage history is kept on this Mac for as long as Ops Console runs here, since its first day, and that deleting Sessions never removes it.
8. Every failed run keeps its exact error, redacted and cut to 500 characters, in its Run outcome: the SDK's result text, the words of an API error with its code, or what was thrown. A run retried on another account keeps the error and code of the attempt that ended it. A failed subagent keeps the SDK's summary; one the run's end cut off, with no error of its own, is not counted as failed in the Usage history.
9. The failure class is read from the outcome first (usage limit, signed out, interrupted), then the error code, then the error's words, then the last failed step (tool error). It says whether a Retry may work, and for a usage limit when it resets.
10. `GET /agent-runs/failures` lists failed runs and failed subagents, newest first, a page at a time, filtered by range, account, one or several failure classes, a subagent type, and runs or subagents only. A row stays after its Session is deleted, with the title copied when the run ended and `session_exists` false.
11. Privacy says under its delete actions: "Usage history is never deleted here. Run details are kept 90 days, then cleared automatically."

## Settled

- **Two tiers**: the Usage history is kept forever; the run detail and Run outcomes 90 days. Neither is tied to a Session.
- **Written at the run's end**: from the run's final usage row, so a run that moved accounts after a limit counts whole for the second one.
- **Price version**: `PRICE_VERSION` in the price table goes up with every price change; history keeps the cost it was written with.
- **Dismiss**: unchanged; it clears the tray's outcome on the Session and leaves the Run outcome.
- **Backfill**: the migration fills the Usage history from the run usage still kept, at most 90 days, priced at version 1. Older history was already pruned and is gone. Runs counted by the backfill have the outcome `''`; zero-token runs from before have no row and do not count. A run still going when the daemon stopped for the upgrade is left out of the backfill and counted once at the next start.
- **Migration time**: 48 ms on a copy of a 200 MB install with 68 runs and 4,831 steps.

## Not required

- **Run outcomes of runs before this change**: the failures list starts empty.
- **Attachments and output files of a removed Repo's Sessions**: they stay as Leftovers, which Privacy clears.
- **Undo of a classification**: the class is the console's reading of the error; the raw text sits beside it.

## Safety

No change. The agent has no tool for any of it; the failures list reads the console's own rows.

## Database

```sql
-- run_steps, run_agents and run_usage are rebuilt without the key to sessions; every row is copied.
ALTER TABLE run_agents ADD error text; -- a failed subagent's summary, redacted, 500 characters
CREATE TABLE run_outcomes (
  id text PRIMARY KEY NOT NULL,
  session_id text NOT NULL, -- no key: the row outlives its Session
  session_title text NOT NULL, -- copied when the run ended
  session_kind text NOT NULL,
  run_started_at text NOT NULL,
  ended_at text NOT NULL,
  account_id text, -- cliproxy through CLIProxy; null when no account can be named
  purpose text NOT NULL,
  outcome text NOT NULL, -- RunOutcome
  failure_class text, -- FailureClass; null when the run did not fail
  message text, -- the exact error, redacted, 500 characters
  code text,
  retryable integer,
  resets_at text,
  failed_tool text,
  failed_agent_id text
);
CREATE UNIQUE INDEX run_outcomes_run ON run_outcomes (session_id, run_started_at);
CREATE INDEX run_outcomes_ended_idx ON run_outcomes (ended_at);
CREATE TABLE usage_daily (
  day text NOT NULL, -- the machine's local day
  account_id text NOT NULL, -- '' when no account can be named
  model text NOT NULL, -- '' for unsplit tokens and for the agent counts
  purpose text NOT NULL, -- '' before purposes were recorded
  session_kind text NOT NULL,
  agent_type text NOT NULL, -- '' main agent, '?' a subagent whose type was not kept
  price_version integer NOT NULL,
  input integer DEFAULT 0 NOT NULL, output integer DEFAULT 0 NOT NULL,
  cache_read integer DEFAULT 0 NOT NULL, cache_write integer DEFAULT 0 NOT NULL,
  tokens integer DEFAULT 0 NOT NULL, -- every token, also of runs kept only as a total
  cost_usd real DEFAULT 0 NOT NULL,
  agents_run integer DEFAULT 0 NOT NULL, agents_failed integer DEFAULT 0 NOT NULL,
  agent_ms integer DEFAULT 0 NOT NULL, agents_timed integer DEFAULT 0 NOT NULL,
  PRIMARY KEY (day, account_id, model, purpose, session_kind, agent_type, price_version)
);
CREATE TABLE run_daily (
  day text NOT NULL, account_id text NOT NULL, purpose text NOT NULL, session_kind text NOT NULL,
  outcome text NOT NULL, -- RunOutcome; '' for runs counted by the backfill
  runs integer DEFAULT 0 NOT NULL, subagents integer DEFAULT 0 NOT NULL,
  PRIMARY KEY (day, account_id, purpose, session_kind, outcome)
);
```

## API

### `GET /agent-accounts/usage`

`range` also takes `all`. For `all`, `from` is the first day of the Usage history and `work`, `subagent_types` and `runs` are empty: the run detail is not read.

### `GET /agent-runs/failures?range=today|7d|30d|90d&account=<id>&class=<FailureClass>[,…]&agent_type=&source=run|subagent&limit=&cursor=`

`range` defaults to `7d`; `all` is refused with `validation_failed`. `account` is an id, `cliproxy`, or `none`. `class` takes one or several Failure classes, comma separated. `agent_type` keeps failures of a subagent of that type, or of a run whose last failed step ran in one. `limit` 1 to 200, default 50. Returns `{ data: RunFailure[], meta: { next_cursor } }`:

```json
{
  "id": "…", "source": "run|subagent",
  "session_id": "…", "session_title": "Fix cart", "session_exists": true,
  "run_started_at": "…", "at": "…",
  "account_id": "a1|cliproxy|null", "purpose": "chat|null", "outcome": "failed|rate_limited|signed_out|interrupted|null",
  "failure_class": "usage_limit|signed_out|provider_error|transport_error|permission_error|tool_error|interrupted|unknown",
  "message": "…|null", "code": "overloaded|null", "retryable": true, "resets_at": "…|null",
  "failed_tool": "Bash|null", "agent_id": "t1|null", "agent_type": "Explore|null"
}
```

## UI

Usage: All time in the range control. On All time a quiet line under the picker reads "Usage history is kept on this Mac for as long as Ops Console runs here, since Tue 1 Dec. Deleting Sessions never removes it.", and one note card stands in for By work, By subagent type and Top spenders: "By work, By subagent type and Top spenders cover the last 90 days. Pick 90 days or less to see them.", with 90 days a button. Ranges of 90 days or less show those three sections. A range over 120 days labels bars by date. Privacy: under the delete actions, "Usage history is never deleted here. Run details are kept 90 days, then cleared automatically."

## Glossary

- **Usage history**, **Run outcome**, **Failure class**: added. **Account usage**: says which parts come from which tier.

## Seams

- **Daemon** (`backend/test/usage-history.test.ts`): 1, 2, 3, 5, 6, 8, 9, 10.
- **Daemon** (`backend/test/account-usage.test.ts`, `backend/test/retention.test.ts`): 3, 4, 7.
- **Migration** (`backend/test/store.test.ts`): 4, backfill.
- **Browser** (`frontend/e2e/account-usage.spec.ts`, `frontend/e2e/privacy.spec.ts`): 7, 11.

## Out of scope

- The Failures table on the Agent runs page, which reads this API.
