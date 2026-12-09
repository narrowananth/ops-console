# Trigger runs see only the skills they are given

**Status:** shipped
**Design:** none. No screen changes.

## Problem

A Verify, a Fix or a pull request action burns tokens and wanders off its method when it sees every skill in reach: the
Repo's own skills, Claude Code's bundled ones and the Default skills. Claude Code ships bundled skills named `verify` and
`run` that build, launch and drive the app, and `ship` and `steward` that commit, push, open and watch pull requests,
which ADR 0002 keeps for the console. Nothing stops the agent loading whichever looks close, and the operator has seen
runs spend most of their tokens driving a browser. The operator wants each Trigger run to see only the skills it is
given.

## Behavior

1. A Trigger run gets a skill list every time: a Verification's and a Fix's every turn, and a Reply in thread. The list
   is the job's Trigger skill plus the two Default skills; Reply in thread gets the Default skills alone. The agent sees
   only the listed skills' names and descriptions, and the `Skill` tool refuses any other.
2. A Round in a PR Session (Review PR, Check reply, Address comments), and the operator's messages between Rounds, get
   a skill list that holds only the Round's Trigger skill: no Default skill loads there.
3. A Session message gets no list and sees every skill in reach. A skill message adds its own skill and leaves the
   others available.
4. Trigger runs block the bundled `ship` and `steward`, for the run and its subagents: they act on the Git host, which
   the console keeps (ADR 0002). A Session message blocks no skill by name; Behavior 6 keeps the bundled two from
   running there.
5. Trigger runs also block the bundled `verify`, `run` and `code-review`, for the run and its subagents: their method
   comes from the Trigger skill. A name the run holds stays open, so a skill message for the Ops Console pack's
   `code-review` or `ship` in a PR Session runs it.
6. A message that starts with `/ship` or `/steward` runs the console's own skill of that name when one exists, a Custom
   Skill first, then the Ops Console pack's `ship` when its pack is installed. When the console has none, the send is
   refused as a skill that is not found is: no run starts, the reason shows, and the text stays in the message box.
   Claude Code's bundled `ship` and `steward` never run from a message.
7. When the agent calls a skill outside its list or a blocked one, the call is refused with Claude Code's reason, the
   transcript shows the refused call, and the run goes on.
8. A spare Claude Code process started ahead of a Session message serves it only when it was started with the same
   skill list and blocks; otherwise it closes and the message starts its own. A Trigger run never uses one.
9. Must not regress: the Default skills load in every run but a PR Session's; a skill message's own skill; the Action
   Log's `skill` action when a skill loads; the operator's Project skills and Custom Skills in Session messages.

## Settled

- **Which runs get a list**: Trigger runs (Verify, Fix and their console turns, Reply in thread, and every turn of a PR
  Session). Session messages and skill messages in other Sessions get none.
- **Blocked in Trigger runs**: the bundled `ship`, `steward`, `verify`, `run` and `code-review`, by name, less any name
  the run holds.
- **The console's own `ship` stays**: Claude Code matches a deny rule `Skill(ship)` on a plugin's skill of that name too,
  so a Session message gets no deny rule. The console's check before the run (Behavior 6) stops the bundled `ship` and
  `steward` there instead.
- **How**: the skill list is the SDK's `skills` option; the blocks are deny rules in `disallowedTools`, which hold in every
  permission mode and reach subagents, which the skill list alone does not.
- **Dispatch by name**: Claude Code runs `/<name>` without checking the skill list, so the console decides first: its own
  skill of that name runs, and with none the send is refused before any run starts (Behavior 6). The refusal reuses the
  one for a skill that is not found, so it needs no new storage or screen.
- **Block list**: the five names above are the whole list. A bundled skill Claude Code adds later is not blocked until a
  spec names it.

## Not required

- **Every other bundled skill**: `simplify`, `dataviz`, `claude-api` and the rest stay available in Session messages. The
  skill list keeps them out of Trigger runs.
- **Proof the agent would have needed a blocked skill**: the transcript shows refused calls; the console does not count
  them.

## Safety

Trigger runs lose every skill they were not given, and no run starts Claude Code's bundled `ship` or `steward` from a
message. No connection, command or folder is added.

## Rejected

- **Turn off all bundled skills**: Claude Code's `disableBundledSkills` would take `dataviz`, `claude-api` and the rest out
  of Session messages, where the operator uses them.
- **Deny rules alone**: the Repo's own skills and the console home's would still load in a job run and still be picked.
- **A sentence in the prompt**: it leaves the choice to the model, and nothing stops a Verification picking the bundled
  `verify`, whose name matches its job.

## Glossary

- **Bundled skill**: a skill Claude Code itself ships, such as `verify`, `run`, `code-review`, `ship` and `steward`. Not a
  Built-in skill, which the console ships in a Skill pack.

## Seams

- **Run options the fake Agent SDK receives** (backend + SQLite, `backend/test/skill-allowlist.test.ts`): 1, 2, 3, 4, 5,
  8, 9.
- **A refused skill call in a run's transcript** (backend + SQLite, fake Agent SDK replying with a refusal): 7.
- **Session message starting with `/ship`** (backend + SQLite, `backend/test/skill-kinds.test.ts`): 6.

## Out of scope

- Which skill a Trigger runs: `trigger-skills-replace-playbooks` and `trigger-runs-its-own-skill`.
- Shipped skills that tell the agent to fetch or stash: `shipped-skills-console-rules`.
