# Goals, compact, clear and Restart agent session

**Status:** shipped
**Design:** none. The goal row sits above the composer, like the queue card; Restart agent session is in the Session
header's Session actions menu.

## Problem

t3code's composer has conversation commands the console lacks (`docs/user/composer.md`, "Commands and skills" and
"Goals"): `/goal <criteria>` keeps the agent working across turns until a condition holds, `/compact` frees up context,
`/clear` starts a fresh agent session in the same thread with the old messages kept above a line, and Restart agent
session makes the next message pick up changed skills, plugins and MCP servers. In the console, `/compact` went to the
agent as plain text, and there was no goal, no fresh session short of a new Session, and no restart.

## Behavior

### Goals

1. `/goal <criteria>` sets the Session's goal, and the agent works toward it across turns until it is met. `/goal` (or
   `/goal edit`) shows the goal, `/goal clear` removes it.
2. On Claude Code (Claude and the harness agents), `/goal …` goes to Claude Code as the prompt, which keeps the goal
   itself. The console follows it from Claude Code's replies: "Goal set: …" sets it with 0 checks, "Goal active: … (N
   turns)" keeps it with N checks, "Goal cleared: …" and "No goal set" clear it, "Goal cleared after an unrecoverable
   error (…)" clears it, and each Stop hook feedback that starts with `[<objective>]: ` counts one more check and keeps
   what it says is missing. The reply that only acknowledges a goal change is left out of the conversation, live and
   when read again.
3. Claude Code has no pause or resume: `/goal pause` and `/goal resume` are refused with 409 `invalid_state`, saying Stop
   ends the turn and keeps the goal, and `/goal clear` removes it. Stopping a Claude run keeps the goal.
4. On Codex, the console drives the goal through the app-server: `/goal <criteria>` and `/goal resume` start a run that
   calls `thread/goal/set` (status `active`) and follows the turn Codex starts for it. A turn that completes while the
   goal is active waits 5 seconds for the next turn Codex starts toward the goal, and follows it ("Working toward the
   goal"). `/goal pause`, `/goal clear` and `/goal` call `thread/goal/set` (status `paused`), `thread/goal/clear` and
   `thread/goal/get`: through the running turn's app-server while one runs, else through a short-lived one. Every
   `thread/goal/updated` and `thread/goal/cleared` becomes the Session's goal, with its tokens, budget and time.
5. A Codex goal objective over 4,000 characters is refused before anything changes: "The goal is N characters; Codex
   takes at most 4000. Shorten it and send /goal again. The current goal was not changed."
6. A Codex with goals turned off fails the run with how to turn them on (`features.goals = true` in Codex's config).
7. Stopping a Codex run with an active goal pauses the goal.
8. Cursor has no goals: `/goal` is refused with 409 `invalid_state`.
9. While a turn runs, `/goal <criteria>` and `/goal resume` stop it and go first in the queue, with the note "The goal
   stops the current turn and starts next." `/goal clear` and `/goal pause` act at once on Codex, and stop the turn on
   Claude only while the goal is active; otherwise they wait in the queue as any command does. `/goal` shows at once
   on Codex.
10. The goal row above the composer shows the goal's state (Goal set while active and idle, Pursuing goal while the agent
    works, Goal paused, Goal blocked, Goal hit a usage limit, Goal reached its token budget, Goal complete), its usage
    (tokens, with the budget when there is one; time once a minute or more; checks), the objective (in full on hover)
    and what the last check said is missing. **Clear** sends `/goal clear`. **Resume** sends `/goal resume`, offered
    only by an agent that pauses goals, while idle, on a goal that is neither active nor complete.

### Compact

11. `/compact` goes to Claude Code as the prompt; where Claude Code compacted, the turn shows the step "Compacted the
    conversation", live and when read again. On Codex it starts a run that calls `thread/compact/start` and follows the
    turn Codex starts for it. Cursor refuses it with 409 `invalid_state`.
12. Slash commands wait for the turn to end rather than steering in; goal commands are the exception (Behavior 9).

### Clear

13. `/clear` with no run going starts a fresh agent session in the same Session: the next message starts a new Claude
    Code conversation, Codex thread or Cursor session, with no handoff. The goal goes. What was said stays on the page
    above a **New session** line, every `/clear` adding one. While a run goes, `/clear` waits in the queue.
14. The transcripts of conversations `/clear` closed are deleted with the Session.
15. The commands themselves (`/clear`, `/goal …`, `/compact`) do not show as a message the moment they are sent.

### Restart agent session

16. **Restart agent session** (Session actions in the Session header, the `/restart` command, and
    `session.restartAgent`, unbound by default as in t3code) closes the Session's spare agent process, so the next
    message starts a new one that reads skills, plugins and MCP servers again. The conversation goes on. It is refused
    with 409 `session_busy` while a run goes.

### Menu

17. The `/` menu lists `goal` and `compact` where the Session's agent has them, and `clear` and `restart` (idle only).

## Settled

- **Support per agent**: `supports.goals` is `native` on Claude Code, `controls` on Codex, `none` on Cursor;
  `supports.compact` is true on Claude Code and Codex.
- **Console commands**: `/clear` on every agent, and `/goal` and `/compact` on Codex, go through `SessionCommands`,
  which the operator's message, a released queued message and Send now all go through. Refusals are checked before a
  command waits in the queue.

## Not required

- **Restart while a run goes**: t3code's restart is for an idle thread; the console refuses it while one runs.
- **Goal usage on Claude Code**: Claude Code reports no tokens or time for a goal; the row shows its checks.
- **A goal continuing after a console restart**: a Codex goal turn the restart cut off is carried on as any cut run.

## Safety

No change. The goal, compact and clear commands run what the agent could already be asked to do.

## Database

```sql
ALTER TABLE sessions ADD goal TEXT; -- JSON SessionGoal, null with none
CREATE TABLE cleared_conversations (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  messages TEXT NOT NULL,  -- JSON Message[], as the Session page showed them
  sdk_session_id TEXT,     -- the Claude Code transcript it closed, deleted with the Session
  codex_thread_id TEXT,
  cleared_at TEXT NOT NULL
);
CREATE INDEX cleared_conversations_session_idx ON cleared_conversations (session_id, cleared_at);
```

Migration `0092_goals_and_clear`.

## API

### Common

`Session` gains `goal` and two `supports` fields:

```json
{
  "goal": {
    "objective": "all tests in packages/api pass",
    "status": "active",
    "tokens_used": 12000,
    "token_budget": null,
    "time_used_seconds": 300,
    "checks": 2,
    "last_check": "two tests still fail"
  },
  "supports": { "goals": "native", "compact": true }
}
```

`status` is `active`, `paused`, `blocked`, `usage_limited`, `budget_limited` or `complete`. A `divider` part
(`{ "kind": "divider", "text": "New session" }`) is the only part of the message that marks a `/clear`.

### `POST /sessions/:id/messages`, `/queue`, `/steer`

`/goal`, `/compact` and `/clear` as above. 409 `invalid_state` for a command the agent cannot take; 409 `session_busy`
for `/clear` while a run goes.

### `POST /sessions/:id/agent/restart`

Scope `sessions`. 204; 409 `session_busy` while a run goes.

## UI

- **Goal row** (Behavior 10), above the queue card.
- **New session line** in the conversation.
- **Session actions** menu in the Session header with Restart agent session.

## Glossary

- **Goal**: what the agent works toward across turns until it holds, set with `/goal`.
- **Clear**: `/clear`, a fresh agent session in the same Session; the conversation before it stays above a New session
  line.
- **Restart agent session**: the next message starts a new agent process, which reads skills, plugins and MCP servers
  again.

## Seams

- **Daemon HTTP + SQLite with the fake SDK and the fake Codex app-server** (`backend/test/goals-and-compact.test.ts`):
  1 to 9, 11, 13, 14, 16.
- **Browser** (`frontend/e2e/goals-and-compact.spec.ts`): 10, 13 (the line), 15, 16, 17.
