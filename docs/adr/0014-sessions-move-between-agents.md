# Sessions move between agents with a handoff the console writes

A Session is not bound to the agent it first ran on. It moves when the operator picks another agent's model, before a
run when no account of its agent can take it, and on a usage limit once every account of its agent is used up; with
Auto-switch or Smart usage on, the run goes to the best account of another agent and carries on there
(`docs/specs/cross-agent-sessions.md`).

Each agent family keeps the conversation where its own host keeps it: Claude Code's transcript, shared by Claude Code
and the harness agents; Codex's thread; and Cursor's session, whose turns the console records. A move inside a family
resumes the same conversation. A move between families opens the next run with a handoff: the turns the new agent's
store has not seen, written out by the console from what it already holds (each turn's text and one line per tool step,
the newest 60,000 characters).

## Consequences

The handoff costs no model call: the console builds it from stored turns, so no tokens go to summarising, and none of a
drained account's are needed. The new agent reads the handoff once, as input to its next turn; that reading is the only
cost, and it is input, not output. A move inside a family costs nothing extra, since the new agent resumes the same
transcript.

A handoff is lossy: thinking and tool output stay behind, so the new agent may look again at what the last one read.
Two stores cannot rewind together, so edit, delete and Edit from here are refused once a Session has run in two, and
fork once it has run on Codex or Cursor. Files are not the stores' business: they go back from the console's Turn
checkpoints (ADR 0017) whichever agent ran the turn. Thinking a harness agent wrote carries no Anthropic signature, so the Console relay drops it
before a request reaches Anthropic.

## Considered Options

- **A model call that summarises the conversation for the new agent**: shorter handoffs, but it spends tokens on every
  move, needs an account with room at the very moment none has any, and can drop what matters.
- **Replaying one agent's conversation into another's native store**: no shared format exists between Claude Code's
  transcript, Codex's thread and Cursor's session, and each host owns its own.
- **A Session keeps its first agent**: the earlier design; work stopped until a reset while other agents had room.
