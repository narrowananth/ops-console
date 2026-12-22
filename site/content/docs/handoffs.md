# Moving between agents

A Session can move from one agent to another between runs, and keep its conversation. This page says what goes with it.

## Move a Session

Pick another agent's model in the model picker. The agent rail lists each agent with a signed-in account. The Session moves from its next run, and that run shows a step such as "Moved from Codex to Grok". A run in progress keeps its agent to the end.

With Auto-switch or Smart usage on (see [Agent accounts](/docs/claude-accounts/)), the console moves a Session by itself when no account of its agent has room, and carries a run a usage limit stopped on to another agent.

## What goes with it

- Claude Code, Gemini, Grok, DeepSeek and Antigravity share one Claude Code transcript. A move between them resumes the same conversation, every turn included.
- A move the Console relay can carry keeps the conversation too.
- Any other move opens the next run with a handoff: the earlier turns, written as context, cut to fit Handoff size.

A proposed plan goes with the handoff. Thinking, tool output and attachments do not.

## Handoff size

Settings › Chat › Handoff size sets the most tokens a handoff takes: 1,024 to 64,000, 16,000 by default. It also stays under the room the new model has left.

When everything does not fit, the console picks your newest instruction first, then the newest agent text, your first instruction, the newest step and the newest file change, then the rest, newest first. The handoff lists what it left out, and the agent can read any of it with its `read_session` tool. The move step's tip says how many items went and how many were left out.

Your message itself is never cut. One too large for the new model is refused before the run, with a note to shorten it or pick a model with a larger window.

## What a move cannot undo

[Edit from here, Delete and Fork](/docs/edit-and-rewind/) are refused in a Session that has run on Codex and on another agent, and Fork in any Session that has run on Codex.
