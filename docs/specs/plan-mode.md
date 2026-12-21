# Plan mode

**Status:** shipped
**Design:** none in `design/`. The Plan switch sits in the Session's settings popover beside the Access chip, and the
Plan card in the conversation, both after t3code's composer and proposed plan card.

## Problem

The operator often wants the agent to look before it touches anything: read the code, work out the change, and say
what it would do. Today the only way is to ask in words and hope the agent does not start editing, and in Full access,
the default, nothing stops it. Once a plan comes back it is plain text in the conversation: carrying it out means
copying it into a new message, and keeping it means pasting it into a file. t3code has an interaction mode beside its
access modes: in plan mode the agent proposes a plan, the client shows it as a card, and Implement sends it back.

## Behavior

### The Interaction mode

1. Each Session has an Interaction mode, default or plan, beside its Access mode. A new Session starts in default.
   The Plan switch in the settings popover, beside the Access chip, turns it on and off; while it is on the chip shows
   a Plan pill. A change applies from the Session's next run.
2. Plan mode applies to the operator's own messages. A Trigger, a Verification, a Fix, a PR Round and every other run
   that is not an operator's chat message runs in default, whatever the Session's Interaction mode.
3. Claude Code and Codex have plan mode. On Cursor and the harness agents (Google Gemini, Grok, DeepSeek, Antigravity)
   the Plan switch is off and disabled with the reason ("Cursor runs through ACP, which has no plan mode."; "Grok runs
   on Claude Code through the Console relay, which offers no plan mode for it."), and a run of theirs works in default
   even if the Session's mode reads plan, as it does after a move between agents.

### Claude Code in plan mode

4. A run in plan mode starts Claude Code with the `plan` permission mode, in every Access mode, Full included. Claude
   Code reads, searches and thinks, and asks before any edit or command.
5. Every edit or command Claude Code asks about in plan mode reaches the operator as an Approval, in Full access too
   (ADR 0006). In default mode Full access still asks nothing.
6. When Claude Code calls `ExitPlanMode`, the plan in its input shows as a Plan card. The call is refused with
   t3code's message ("The client captured your proposed plan. Stop here and wait for the user's feedback or
   implementation request in a later turn."), its step closes as done, and the run ends. Claude Code stays in plan
   mode for the next message until the operator turns it off or approves.

### Codex in plan mode

7. Every Codex turn names its mode: `collaborationMode` is `{ mode, settings: { model, reasoning_effort } }` with the
   Session's Interaction mode, so a default turn after a plan turn leaves plan mode.
8. The plan Codex proposes arrives as a completed `plan` item and shows as a Plan card. Its streamed deltas are not
   drawn. An empty plan draws nothing.

### The Plan card

9. The card shows the plan's title, the text of its first Markdown heading (or "Proposed plan" with none), and the plan
   as Markdown under it with that heading left out. A plan over 20 lines or 900 characters folds to its first 10 lines
   with text and "...", with Expand plan and Collapse plan.
10. **Edit** turns the plan into a text box; Done shows it as Markdown again. The edits stay on the card and are what
    Approve, Copy and Save use.
11. **Approve** sets the Session's Interaction mode to default and sends the plan, as the card holds it, as the
    operator's next message, prefixed `PLEASE IMPLEMENT THIS PLAN:` on its own line (t3code's words). The button then
    reads Approved and the card can no longer be edited or approved.
12. **Copy** puts the plan's Markdown on the clipboard.
13. **Save** writes the plan to the Session's output folder as Markdown, named from its title as a lowercase slug
    (`ship-the-release.md`), or `plan.md` with no title, and says "Saved as <name>". A file of that name is
    replaced. A name Windows keeps for a device gets `-plan` added; a long title is cut to fit the file name. The write
    never follows a symlink.
14. A blank plan disables Approve, Copy and Save, and the routes refuse it.
15. A Plan card shown where no Session can be acted on (a run's detail) shows the plan with no buttons.

### Moving between agents

16. A handoff to another agent carries a proposed plan in its turn text as `Proposed plan:` and the plan.

### What must not regress

17. Default mode runs exactly as before: the Access mode's permission mode, and Full access asks nothing.
18. An Agent question and a Masked field wait for the operator in plan mode as in default.

## Settled

- **Plan mode is an Interaction mode, not an Access mode**: the two are independent, as in t3code, so plan works on top
  of whatever the Access mode is.
- **Prompts in Full access**: in plan mode Claude Code sends every write it wants to the operator, Full included, as
  t3code installs its permission callback for plan mode in every runtime mode. ADR 0006 holds the exception.
- **`ExitPlanMode` refused**: as in t3code; the card is drawn from the call's input, and the refusal stops the run.
- **Approve turns plan mode off first**: as t3code's Implement, so the plan runs in default mode.
- **Operator's messages only**: a Trigger or a Round runs its skill as before; plan mode would stop it at the plan.
- **Codex per turn**: the mode goes on every `turn/start`, not on the thread, so turning it off needs no new thread.
- **No plan mode on Cursor or the harness agents**: ACP has none, and through the Console relay Claude Code's plan
  mode is not offered for another provider's model. The switch says why.
- **Save into the output folder**: the Session's output folder is where the console already keeps the agent's files
  for the operator; the saved plan shows there.

## Not required

- **A plan history**: a newer plan is a new card; an older card stays where it was in the conversation.
- **Streaming the plan as Codex writes it**: the card appears when the plan is complete.
- **Approve on a card from an earlier turn after a newer one**: it still sends that plan; the operator picks.
- **A UI screenshot**: the Vite UI is fixed to port 4555, which another session uses.

## Safety

Plan mode narrows what the agent does without asking: in plan mode every edit and command Claude Code asks about waits
for the operator, Full access included. Nothing else changes: the console's own tools still run at once, and default
mode is as before ([ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md)). Save writes only into the Session's
output folder, under a name built from the plan's title, and never follows a symlink.

## Database

```sql
ALTER TABLE sessions ADD interaction_mode text DEFAULT 'default' NOT NULL; -- default | plan; read at each run's start
```

Existing Sessions read `default`.

## API

### Common

```json
// PlanBody: the plan as the card holds it, edits included
{ "markdown": "# Ship the release\n\n1. Build.\n2. Release." }
```

| Status | Error code | When |
| ------ | ---------- | ---- |
| 400 | `validation_failed` | `markdown` blank or missing, or another field |
| 404 | `not_found` | no Session has the id |

### `PATCH /sessions/:id`

Takes `interaction_mode`: `default` or `plan`. The Session answers it with `interaction_mode` and `supports.plan`.

### `POST /sessions/:id/plan/approve`

Body `PlanBody`. `202` with `{ "data": { "message_id": "…" } }`: the Session is set to default and the plan goes as
the operator's message, as Send does.

### `POST /sessions/:id/plan/save`

Body `PlanBody`. `201` with `{ "data": OutputFile }`: `name`, `size`, `modified_at` of the file written.

| Status | Error code | When |
| ------ | ---------- | ---- |
| 409 | `invalid_state` | the file cannot be written, such as a symlink by that name |

### Parts

A `plan` part, `{ "kind": "plan", "text": "<markdown>" }`, in a message's parts and in `session.output`.

## UI

- **Settings popover**: the Plan switch at the foot, left of the Access chip. Off and disabled with the reason on an
  agent with no plan mode. The settings chip shows a Plan pill and says "Plan mode." in its tip while it is on.
- **Plan card** in the conversation: a Plan pill and the title, the plan folded when long, Expand plan, and Approve,
  Edit (Done while editing), Copy and Save; "Saved as <name>" after a save, and the error when a route fails.

## Rejected

- **Plan as a fourth Access mode**: it would replace the operator's Access mode instead of sitting on it, and a plan
  approved would have to guess which mode to go back to.
- **Let Full access skip the prompts in plan mode**: see ADR 0006's Considered Options.
- **Approve by sending "go ahead"**: the agent would act on its memory of the plan, not on the plan as the operator
  edited it.

## Glossary

- **Interaction mode**: default or plan, beside the Access mode; set by the Plan switch.
- **Plan card**: the card for a proposed plan, with Approve, Edit, Copy and Save.
- **Access mode**: Full asks nothing, except while the Interaction mode is plan.
- **Approval**: raised in any Access mode while the Interaction mode is plan.

## ADR

- [ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md) rewritten in place: in plan mode Claude Code's prompts reach
  the operator in Full access too. The replaced design (Full asks nothing in every Interaction mode) is in its
  Considered Options.

## Seams

- **Run options and permission callback the fake Agent SDK receives** (backend + SQLite): 1, 2, 4, 5, 6, 17, 18.
- **Codex app server fake** (backend): 7, 8, 11.
- **Plan routes** (backend over HTTP): 11, 13, 14.
- **Driver support and the reason** (backend, shared): 3.
- **`planFileName`, `planTitle`, `planBody`** (unit): 9, 13.
- **Handoff text** (unit): 16.
- **Plan card and Plan switch** (browser, routes mocked): 1, 3, 9, 10, 11, 12, 13, 14, 15.

## Out of scope

- Plan mode for Cursor, once ACP has one, and for the harness agents.
- A saved plans list or a plan picker.
