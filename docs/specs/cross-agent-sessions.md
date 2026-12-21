# Cross-agent Sessions

**Status:** shipped
**Design:** the composer's settings popover in `design/ops-console-sidebar.html`, with the agent rail it shows before a
Session's first run kept after it.

## Problem

A Session keeps the agent of its first run (`docs/specs/agent-platform.md`). When that agent's accounts run out of
tokens mid-task, the work stops until a reset, even when the operator has other agents signed in with room. The operator
wants any agent to carry on any Session: picked by hand from the model picker, or moved to automatically when the
Session's agent has no account left.

## Behavior

1. (P1) The model picker shows the agent rail in every Session, with each agent that has a signed-in account and
   models. Picking another agent's model moves the Session to that agent from its next run.
2. (P1) Claude Code and the harness agents (DeepSeek, Grok, Google Gemini, Antigravity) share the Session's Claude Code
   transcript. A move between them resumes the same conversation: the new agent sees every earlier turn.
3. (P1) Thinking that a harness agent wrote carries no Anthropic signature: the harness relay opens each such block's
   signature with `ops-console-harness:`. The Console relay drops marked or unsigned thinking blocks from a request
   before it reaches Anthropic, so Claude Code takes over a transcript a harness agent wrote.
4. (P1) Codex keeps its own thread. A move keeps the Session's Harness when the Console relay can carry the new agent
   there, and the next run resumes the same conversation (`relay-shared-accounts`). A move that changes the harness
   opens the next run with a handoff: the turns the new program has not seen, picked to fit Handoff size
   (`handoff-token-budget`), then the operator's message (or the carry-on text).
5. (P1) A Session's messages are both stores' turns, in time order. A run that starts on a new agent shows a step
   naming the move: `Moved from Codex to Grok`.
6. (P1) A run of any agent stopped by a usage limit carries on on the next account of its agent with room, as Claude
   Code runs do today. With none left, and Auto-switch or Smart usage on, it moves to the best account of any other
   agent, ranked as the one active account is, and carries on there. With none left anywhere a Claude Code run waits
   for the first reset, as today; another agent's run ends as a usage limit. A run whose agent has no account left
   because its provider refused every one (a harness agent's, through the relay) or each is signed out (Codex, Cursor)
   moves the same way, with a note that the agent before could not go on.
7. (P1) A move picks the new agent's model: the operator's default model when it is that agent's, else the first model
   the agent lists. The effort stays when the model takes it, else High, else the model's highest.
8. (P2) Edit, delete and fork are refused with 409 `invalid_state` in a Session that has run on Codex and on another
   agent (edit and delete), or on Codex at all (fork): Codex's thread and the Claude Code transcript cannot go back or
   be copied together.
9. (P1) Before a run starts, with Auto-switch or Smart usage on: when no account of the Session's agent can take it
   (each is used up, at its limit, signed out, off, or refused by its provider now), the Session moves to the active account's agent when that
   account has room, else to the best account of another agent, and the run starts there (Behavior 7 picks the model).
10. (P1) A run keeps its agent to its end. Another agent's model picked while a run goes is refused with 409
   `session_busy`; a model of the same agent applies from the next run, as today.

## Settled

- **One store per agent family**: Codex's thread and Cursor's session cannot be resumed from a Claude Code transcript or
  the other way, so each keeps its own id: `sdk_session_id` for the Claude Code transcript, `codex_thread_id` for
  Codex, `cursor_session_id` for Cursor (`docs/specs/cursor-agent.md`).
- **What a handoff holds**: text parts and each tool step's one-line summary, by role. No thinking, no tool output.
  The console writes it from the turns it holds: no model call summarises it, so a move spends no tokens beyond the new
  agent reading it once ([ADR 0014](../adr/0014-sessions-move-between-agents.md)).
- **Order**: agents are listed by name, A to Z, wherever the console lists them.
- **Who moves on a limit**: the run, between attempts, as an account switch does; a move never cuts a turn.

## Not required

- **A move in the middle of a turn**: a move happens between attempts.
- **Rewinding across a Codex move**: see Behavior 8.
- **A move to Claude Code through CLIProxy, or after the relay fell back to an account's folder**: those requests skip
  the Console relay, so a harness agent's thinking reaches Anthropic and the request is refused.

## Database

- `sessions.codex_thread_id` (text, null): the Codex thread. Migration copies `sdk_session_id` into it for Sessions whose
  agent is Codex and clears `sdk_session_id` there.
- `sessions.last_run_agent` (text, null): the agent of the Session's last run, so the next run on another agent names
  the move and hands over. Migration sets it to `agent`.
- `sessions.agent` is the agent of the Session's next run; picking a model sets it.

## API

- `PATCH /sessions/:id` takes a model of any agent with a driver; the Session's `agent` follows the model.

## Seams

- `AccountsService.switchAcross(tried)`: the best account of any agent after a limit, made active.
- `AgentRuntime` decides a move between attempts; `handoffText` renders the unseen turns.
