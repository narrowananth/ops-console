# Runs survive limits

**Status:** shipped
**Design:** Running tray in `design/ops-console-sidebar.html`; no new screen.

## Problem

With several Claude accounts, a heavy run still dies on the second limit it meets. It moves to another account once
and then fails, even with a fifth account free. When the operator picks an account with Use, a run cut off by a limit
resumes on it without checking it, and Smart usage moves away from it at the next usage read. When a run ends
unfinished, every subagent still working is marked failed or stopped, and Play or Retry tells the agent to carry on
with no word about them. The agent starts that work again from scratch.

## Behavior

1. A run rejected for a limit moves to another signed-in, enabled account it has not tried, and on, until one takes
   it. The active account comes first while it has room; then the best-ranked (the Smart rank with Smart usage on,
   lowest 5-hour usage otherwise); then the accounts with no usage read yet. An account used up (5-hour usage at the
   threshold, or no weekly quota left) is skipped. Each move makes the account active with reason `rate_limited`.
2. Only when every account is used up, or Auto-switch is off, does the run end `rate_limited`. With Auto-switch on it
   waits on the account that frees up first, and the tray shows that reset.
3. Two runs at once each keep their own list of accounts tried.
4. With Smart usage off, an account with no weekly quota left is skipped, and an active one counts as used up.
5. Use of an account that is not the Smart pick makes it the Held account. Smart usage and Auto-switch leave it active
   on each usage read and rate-limit event while it has room. Once it is used up, or a run on it hits a limit, the hold
   ends and the usual pick follows.
6. Use of the Smart pick ends the hold. So does a change to the Smart usage, Auto-switch or threshold setting: turning
   Smart usage on moves to the Smart pick at once.
7. A run that ends stopped, paused, rate-limited, signed out or failed, or that a restart cut off, marks each subagent
   still working `interrupted`. A run that finished marks them `done`, as before.
8. Play and Retry keep the interrupted subagents in the Session's list and send a prompt that, after the usual Play or
   Retry line, names each with its id, type, description and the last step it took. It tells the agent to resume each
   with `SendMessage`, the id as `to`, so it carries on from its own transcript, and to check that a step that changes
   something did not already take effect before repeating it.
9. A resumed subagent's `task_started` comes with the same task id: it goes back to working, then done or failed.
10. A dismissed run leaves its interrupted subagents behind: a later Play or Retry names none.
11. A resume on another account after a limit or a failed sign-in sends the same kind of prompt ("Your last turn was cut
    short and now goes on under another Claude account. Carry on from where you stopped.") in place of the operator's
    message again.
12. A Session resumes on its own at most 3 times in 5 minutes. The run that would go past that ends instead, its error
    saying the console moved it 3 times in 5 minutes and that Retry carries on.
13. Play after a stop or pause, and Retry after a restart, set `CLAUDE_CODE_RESUME_INTERRUPTED_TURN=1` for the run.
    A run that ended on a refused request (limit, sign-in, failure) and the resume after a limit do not.
14. While Claude Code waits to send a failed request again (`api_retry`), the run carries `retry` and the tray's line
    reads `Retrying n/m in Xs`; the Session's streaming message has one step saying the same. A reply streaming
    clears it.
15. Must not regress: one resume on the next account when that one works, the run on a disabled account, CLIProxy
    (no switching), and a Session with no subagents.
16. Resume at reset: a run that ends `rate_limited` with every account used up waits for the first reset. A minute
    past it, the run starts again as Retry does, on the account that freed up, its interrupted subagents named. It
    counts toward the cap of 3 automatic resumes in 5 minutes.
17. The tray and the Agent runs card read "Resumes at 14:05 when `<account>` frees up", with Resume now (Retry at once)
    and Don't resume (the run stays ended).
18. A new message in the Session, a dismiss, a run going, the setting turned off, or a reset more than a day overdue
    drops the resume. With every account still used up at the reset, it waits for the next reset, only ever a later
    one; with none known, it is dropped.
19. A waiting resume survives a daemon restart.
20. Through CLIProxy no resume is armed, and the tray says the run does not resume on its own.
21. Resume at reset, and the moves of Behavior 1, work while Auto-switch or Smart usage is on; there is no switch of
    their own. A `resume_at_reset` setting an earlier version stored is deleted at start.
22. A usage read whose 5-hour or weekly window has not started (claude.ai's "starts with your first message", as after
    a reset) writes it as 0% with no reset time, clearing a stored limit. A run's rate-limit event, which carries part
    of the picture, leaves the windows it does not name as they were.
23. Before a cut-off run moves on, and whenever an account reads at or past the threshold, the console reads usage live
    for the accounts it is about to skip or pick, queued behind any read going and at most once per account in 30
    seconds. An account the database called spent that reads as having room is used.
24. The second pass: once every account is past the threshold, a cut-off run takes the account with the most room left
    below 100%, then the next. Auto-switch and Smart usage keep the active account until it is spent, then move to the
    one with the most room. A run stops and waits for Resume at reset only when every account reads 100%.
25. An account that is signed out, or whose live read says its sign-in no longer works, is skipped, and the active
    account moves off it.
26. Automatic retry: a run cut by an overloaded or failing API (529, 5xx), a broken connection or stream, or a Claude
    Code process that died waits 5 s, 30 s, then 2 min, and carries on the same conversation with "Your last turn was
    cut short by an error between the console and Claude. Continue where you left off.", its cut subagents named and
    the check before a repeated change. The run reads "Retrying n/3 in Xs" with Stop meanwhile; Stop ends it stopped.
    After the third retry it ends failed with the reason, and Retry is offered. Each retry counts toward the cap of
    Behavior 12. A failure the console already explained (the Run sandbox, the Session folder, the Skills) is not
    retried.
27. The silence watchdog: a turn that hears nothing from Claude Code for 10 minutes, while no tool call is open and no
    Approval or question waits on the operator, is cut as a transport error, and Behavior 26 carries it on.
28. Carry on after a restart: while Auto-switch or Smart usage is on, each run the restart cut off carries on by itself
    once the daemon is up, as Play does, on the same conversation, with "The console restarted. Continue where you
    left off. Before you repeat anything that changes state, confirm it did not take effect.", the interrupted
    subagents named, and `CLAUDE_CODE_RESUME_INTERRUPTED_TURN` set. Its message opens with "Resumed after the console
    restarted". A run the operator stopped or dismissed, a Session that takes no messages, and a Session past 3
    carry-ons in 5 minutes stay as they are.
29. A resume (Play, Retry, an automatic one) whose turn ends with interrupted subagents neither resumed nor done sends
    one follow-up: "These subagents are still unfinished: …. Resume each with SendMessage by its id; do not start them
    again." Once per resume; after it they stay interrupted.
30. An ended run's interrupted subagent has Resume in the tray: a message that has the agent resume that one by its
    id, the others staying listed.

## Settled

- **What counts as passing**: the run's error classed as a retryable provider or transport error, a process that died
  with no error the console can name, or the watchdog's cut. Everything else ends the run as before.
- **The watchdog reads open steps**: a tool call that started and has not ended (a long build, a Bash command) is not
  silence, and neither is a wait on the operator.
- **Restart carry-ons are counted in settings** (`restart_continuations`), since a daemon that keeps restarting would
  forget a count kept in memory.
- **The restart carry-on sets the resume flag**: the turn was cut mid-way, not ended by a refused request.

- **Held account in settings**: the `agent_account_hold` key, an account id or null. It applies only while it is the
  active account.
- **Order of tries**: active first, so concurrent runs follow the account the operator or another run picked.
- **Resume prompt over re-sending the message**: the transcript already holds the operator's message; sending it again
  starts the work over. The resume after a limit also drops the `resumeSessionAt` of an edited message, so it goes on
  from the attempt that was cut.
- **Interrupted, not stopped**: stopped and failed stay for subagents that ended that way themselves.
- **The cap counts every automatic resume**: a run whose accounts all read as having room but refuse it reaches the
  fourth account it tries, then stops.
- **Env var after a stop only**: following t3code, a turn that ended on a failed request is not re-run by Claude Code.
  A resume at reset follows a refused request, so it does not set it either.
- **Resume at reset in settings**: `pending_resumes` maps a Session to its reset, the run it belongs to and the account
  that frees up. The daemon looks every 30 seconds, so a restart picks them up.
- **Two switches**: Auto-switch and Smart usage both move runs between accounts, so either one turns on the moves and
  Resume at reset.
- **Second pass stays put**: the active account is spent to 100% before the next one, so two accounts near the top do
  not trade places at every rate-limit event.
- **Live reads are debounced**: an account read in the last 30 seconds keeps that read, so a burst of limits does not
  start a Claude Code process per account each time.
- **When it resumes**: a minute past the reset the Session's `run_limit_resets_at` names. That is the earliest of the
  accounts' resets and the run's own limit, and the one `run_outcomes.resets_at` copies.

## Not required

- **Per-subagent checkpoints**: a subagent resumes from its own transcript through the agent; the console keeps no
  state of its own.
- **Resume when the agent ignores the prompt**: the agent decides; the subagent stays interrupted in the list.
- **The Held account in the UI**: the Accounts page does not mark it.
- **A ticking countdown**: `Retrying n/m in Xs` counts from when the tray last read the run.
- **A second follow-up**: after one, unresumed subagents wait for the operator's Resume.
- **The restart notice after the run**: "Resumed after the console restarted" shows while the run streams; the
  transcript then holds the carry-on message itself.
- **Watchdog on a warm process**: it aborts the run's controller, which the spare process shares, so it is covered;
  a turn waiting on the model with no tool open for 10 minutes is cut even if the model was about to answer.

## Safety

No change. A resumed subagent runs under the Session's Access mode, Approvals and Run sandbox. Moving through accounts
uses only accounts the operator signed in and left enabled.

## Database

No schema change. The Held account is a `settings` row:

```sql
-- key 'agent_account_hold', value a JSON string (account id) or null
INSERT INTO settings (key, value) VALUES ('agent_account_hold', 'null');
```

## API

`GET /agent-runs` adds `retry`: `{ attempt, max_retries, retry_at }` or null. `subagents[].status` gains
`interrupted`. `GET /settings` lists `agent_account_hold` and `pending_resumes`.

`GET /agent-runs` adds `resume`: `{ at, account }` or null. `at` is when the run starts again, null through CLIProxy;
`account` is the email of the account that frees up, null when not known.

`DELETE /agent-runs/:id/resume` is Don't resume: 204, and the run stays ended. 404 for a Session that does not exist.

## UI

- **Running tray**: an interrupted subagent's chip is amber, and its hover says Play or Retry has the agent resume it.
  A running run's line reads `Retrying n/m in Xs` while Claude Code retries.
- **Subagent row and Session panel**: the state word `Interrupted` in amber with the same hover; the row's sub-label
  counts `N interrupted`.

## Rejected

- **Retrying each subagent from the console**: the SDK has no call to resume one subagent from outside the agent.
- **Only the env var**: undocumented, and it may yield to the prompt; the prompt is the mechanism that always runs.
- **No cap**: an account list whose usage reads wrong would send one run round every account.

## Glossary

- **Held account**: added.
- **Resume at reset**: added.
- **Auto-switch**, **Smart usage**, **Subagent**: changed.

## Seams

- **Daemon + SQLite, accounts** (`backend/test/agent-accounts.test.ts`): 1 to 6, 11, 12, 15, 22 to 25.
- **Unit** (`backend/test/usage-source.test.ts`): 22.
- **Daemon + SQLite, runs** (`backend/test/agent-sessions.test.ts`): 7 to 10, 13, 14.
- **Daemon + SQLite, resume at reset** (`backend/test/resume-at-reset.test.ts`, `backend/test/cliproxy.test.ts`): 16, 18
  to 21.
- **Daemon + SQLite, recovery** (`backend/test/run-recovery.test.ts`): 26 to 30.
- **Browser** (`frontend/e2e/session-links.spec.ts`): the tray parts of 7, 14, 17 and 30.

## Out of scope

- Showing the Held account on the Accounts page.
- Live subagent text in the Session.
