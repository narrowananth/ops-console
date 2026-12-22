# Plan mode and goals

Have the agent plan before it edits, give it a goal to work toward across turns, and compact or clear a long conversation.

## Plan mode

Each Session has an Interaction mode beside its Access mode: default or plan. Turn on Plan in the composer's settings popover, beside the Access chip. The chip then shows a Plan pill, and the change applies from the next run.

In plan mode the agent reads, searches and thinks, and asks before any edit or command. Each of those asks reaches you as an Approval, in Full access too. Plan mode covers your own messages only: a Trigger, a Verification, a Fix and a PR Round run in default.

Claude Code and Codex have plan mode. On Cursor, Gemini, Grok, DeepSeek and Antigravity the Plan switch is off, with the reason beside it.

## The Plan card

When the agent proposes a plan, it shows as a Plan card and the run ends. A long plan folds to its first 10 lines, with Expand plan.

| Button | Does |
| ------ | ---- |
| Edit | Turns the plan into a text box. Done shows it as Markdown again |
| Approve | Turns plan mode off and sends the plan, as the card holds it, as your next message |
| Copy | Puts the plan's Markdown on the clipboard |
| Save | Writes the plan to the Session's [Output files](/docs/output-files/), named from its title |

A plan travels with the Session when you [move it to another agent](/docs/handoffs/).

## Goals

`/goal <criteria>` sets the Session's goal, and the agent works toward it over as many turns as it takes. A row above the composer shows the goal's state, its tokens, time and checks, and what the last check said is still missing.

| Command | Does |
| ------- | ---- |
| `/goal <criteria>` | Sets the goal. While a turn runs, it stops the turn and starts next |
| `/goal` | Shows the goal |
| `/goal clear` | Removes it. Clear on the goal row does the same |
| `/goal pause`, `/goal resume` | Codex only. Stopping a Codex run pauses its goal |

On Claude Code, Claude Code keeps the goal itself, and Stop ends the turn but keeps it. Codex takes an objective of at most 4,000 characters and needs `features.goals = true` in its config. Cursor has no goals.

## Compact, clear and restart

- `/compact` shrinks the conversation so far. The turn shows "Compacted the conversation". Cursor has no compact.
- `/clear` starts a fresh agent conversation in the same Session, with nothing handed over. What was said stays on the page above a New session line, and the goal goes.
- `/restart`, or Restart agent session in the Session header's menu, starts a new agent process for the next message, so it reads skills, plugins and MCP Servers again. The conversation goes on.

Slash commands wait for the run to end, except the goal commands. The `/` menu lists the ones the Session's agent has.
