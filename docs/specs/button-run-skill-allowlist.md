# Trigger runs see only the skills they are given

**Status:** shipped
**Design:** none. No screen changes.

## Problem

A Verify, a Fix or a pull request action burns tokens and wanders off its Playbook. The Built-in Playbooks hold no
Skills, and a run is limited to its Playbook's Skills only when the Playbook holds at least one. So a built-in Verify sees
every skill in reach: the Repo's own skills, Claude Code's bundled ones and the Default skills. Claude Code ships bundled
skills named `verify` and `run` that build, launch and drive the app, and `ship` and `steward` that commit, push, open and
watch pull requests, which ADR 0002 keeps for the console. Nothing stops the agent loading whichever looks
close, and the operator has seen runs spend most of their tokens driving a browser. A pull request action Round has no
skill list at all, so it sees the same bundled skills. The operator wants each Trigger run to see only the skills it is
given.

## Behavior

1. A job run gets a skill list every time, whether or not its Playbook holds Skills: each Playbook step, the closing turn
   of a Verification, and the Ticket, commit and pull request description turns of a Fix. The list is the Skills the
   Playbook holds plus the two Default skills. A Playbook that holds none gives the Default skills alone. The agent sees
   only the listed skills' names and descriptions, and the `Skill` tool refuses any other. A Reply in thread run gets the
   same kind of list: the Skills its Playbook holds plus the two Default skills.
2. A pull request action Round (Review PR, Check reply, Address comments) gets an empty skill list: no skill loads, as no
   Default skill loads there today. The Skills its Playbook holds keep arriving as text in the opening prompt, as today.
3. A Session message keeps today's behaviour: under a Playbook that holds Skills it gets that Playbook's list, otherwise
   it gets no list and sees every skill in reach. A skill message adds its own skill and leaves the others available.
4. Every run, Session messages included, blocks the bundled skills that commit, push, open or watch pull requests: `ship`
   and `steward`. The console pushes and opens pull requests, and the agent never does (ADR 0002). The block holds for the
   run's subagents too.
5. Job runs, pull request action Rounds and Reply in thread also block the bundled `verify`, `run` and `code-review`
   skills, for the run and its subagents. Their method comes from the Playbook.
6. A Session message that starts with `/ship` or `/steward` runs the console's own skill of that name when one is
   installed, such as the Ops Console pack's `ship`, as a skill message does today. When the console has none, the send is
   refused as a skill that is not found is today: no run starts, the reason shows, and the text stays in the message box.
   Claude Code's bundled `ship` and `steward` never run.
7. When the agent calls a skill outside its list or a blocked one, the call is refused with Claude Code's reason, the
   transcript shows the refused call, and the run goes on.
8. A spare process started ahead of a job message gets the same skill list and blocks as the run it serves. When the
   message's list differs, the spare is not used and a new process starts.
9. Must not regress: a Playbook that holds Skills keeps its limit of 8 and its allowlist; the Default skills load in every
   run but a pull request action's; a skill message's own skill; the Action Log's `skill` action when a skill loads; the
   operator's Project skills and Custom Skills in Session messages.

## Settled

- **Which runs get a list**: job runs (Verify, Fix and their console turns), Reply in thread and pull request action
  Rounds. Session messages and skill messages keep what they get today.
- **After `trigger-skills-replace-playbooks`**: the list becomes the run's Trigger skill, its Helper skills and the
  Default skills, and a pull request action Round's list holds its Trigger skill and Helper skills.
- **Blocked everywhere**: the bundled `ship` and `steward`, by name. They act on the Git host, which ADR 0002 keeps for
  the console. This is the one place Session messages lose a skill, and the block comes from ADR 0002.
- **Blocked in Trigger runs**: the bundled `verify`, `run` and `code-review`, by name, besides the two above.
- **The console's own `ship` stays**: the block reaches only Claude Code's bundled skills. The Ops Console pack's
  `ship`, which a run sees as `ops-console-skills:ship`, still runs from a skill message. If a deny rule by name would
  also stop the plugin's skill, the block in Session messages comes from the console's check in Behavior 6 instead, and
  a test pins both.
- **How**: the skill list is the SDK's `skills` option; the blocks are deny rules in `disallowedTools`, which hold in every
  permission mode and reach subagents, which the skill list alone does not.
- **Dispatch by name**: Claude Code runs `/<name>` without checking the skill list, so the console decides first: its own
  skill of that name runs, and with none the send is refused before any run starts (Behavior 6), whatever the deny rules
  would do. The refusal reuses the one for a skill that is not found, so it needs no new storage or screen.
- **Block list**: the five names above are the whole list. A bundled skill Claude Code adds later
  is not blocked until a spec names it.

## Not required

- **Every other bundled skill**: `simplify`, `dataviz`, `claude-api` and the rest stay available in Session messages. The
  skill list keeps them out of Trigger runs.
- **Proof the agent would have needed a blocked skill**: the transcript shows refused calls; the console does not count
  them.

## Safety

Narrower than before. Trigger runs lose every skill they were not given, and every run loses the bundled skills that act
on the Git host. No connection, command or folder is added.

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

- **Run options the fake Agent SDK receives** (backend + SQLite): 1, 2, 3, 4, 5, 8, 9.
- **A refused skill call in a run's transcript** (backend + SQLite, fake Agent SDK replying with a refusal): 7.
- **Session message starting with `/ship`** (backend + SQLite): 6.

## Out of scope

- Which skill a Trigger runs and where it comes from: `trigger-skills-replace-playbooks` and `trigger-skill-picker`.
- Shipped skills that tell the agent to fetch or stash: `shipped-skills-console-rules`.
