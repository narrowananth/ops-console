# Sessions move between agents, keep their program where they can, and hand over the rest by a token budget

A Session is not bound to the agent it first ran on. It moves when the operator picks another agent's model, before a
run when no account of its agent can take it, and on a usage limit once every account of its agent is used up; with
Auto-switch or Smart usage on, the run goes to the best account of another agent and carries on there
([agents and accounts](../specs/agents-and-accounts.md)).

Each program keeps the conversation where its own host keeps it: Claude Code's transcript, Codex's thread, and
Cursor's session, whose turns the console records. A Session has a Harness, the program its runs go through. A move to
an agent the Console relay can carry on that harness keeps the harness, so the next run resumes the same conversation
with nothing handed over ([ADR 0012](0012-harness-agents-through-the-relay.md)). Only a move the harness cannot carry
(to or from Cursor, or a harness the operator changed) opens the next run with a handoff: the items of the turns the
new program's store has not seen, written out by the console from what it already holds, picked by priority to fit a
token budget the operator sets and the room the new model has, with the rest readable through the `read_session` tool
([composer and conversation](../specs/composer-and-conversation.md), after t3code's portable handoffs).

## Consequences

A move costs no model call: the console builds a handoff from stored turns, so no tokens go to summarising, and none
of a drained account's are needed. A move that keeps the harness costs nothing extra: the new agent resumes the same
transcript or thread, with every tool result and thought. A handoff is read once, as input to the next turn, and it
is capped at Handoff size (16,000 tokens by default, 1,024 to 64,000) and the room the model has left, so a
small-context model is not filled by it. The first request survives a long Session, since it is picked third, after
the newest request and the newest reply.

A handoff is still lossy: thinking and tool output stay behind, and what does not fit is named by id, for the agent to
read with `read_session` only when the request needs it. Two stores cannot rewind together, so edit, delete
and Edit from here are refused once a Session has run in two, and fork once it has run on Codex or Cursor. Files are
not the stores' business: they go back from the console's Turn checkpoints (ADR 0017) whichever agent ran the turn. Thinking a harness agent wrote
carries no Anthropic signature, so the Console relay drops it before a request reaches Anthropic.

## Considered Options

- **A model call that summarises the conversation for the new agent**: shorter handoffs, but it spends tokens on every
  move, needs an account with room at the very moment none has any, and can drop what matters.
- **The newest 60,000 characters of the unseen turns**: the earlier handoff. Simple, but it dropped the first request
  first, cost the same on every model whatever its window, and what it cut was gone for the new agent.
- **Every move hands over, whatever the program**: the earlier design, before the relay could carry every agent on
  Claude Code and Codex. Each move between programs re-read a summary where the native conversation could carry on.
- **Replaying one program's conversation into another's native store**: no shared format exists between Claude Code's
  transcript, Codex's thread and Cursor's session, and each host owns its own.
- **A Session keeps its first agent**: the earliest design; work stopped until a reset while other agents had room.
