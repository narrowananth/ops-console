# Open other Repos to a Session

**Status:** shipped
**Design:** none. A typed `&name` opens a Repo; the Session panel lists and closes them.

## Problem

A chat in one Repo often finds the fix in another: a log in `apis` points at a change in `admin-panel`. A checkout
outside the Session's working folder is none of the run's folders: the agent is not told it exists, and `run_integration` refuses it as a file argument. The operator wants the agent to work in the other Repo as in
its own.

## Behavior

1. The composer has no Repos icon. The operator opens another Repo by typing `&name` in a message, as `#name` ticks a
   Connection ([session-connections](session-connections.md) 13 to 18): `&` at the start of the message or after a space,
   a line break, an opening bracket or a quote, then the Repo's exact name, case and all. A dot is part of the name only
   when a name character follows, so a full stop ends it. `&&` and a `&` inside a word name nothing.
2. Typing `&` opens a menu of the other imported Repos, A to Z, that are not missing and whose name can be tagged
   (letters, digits, `_`, `-` and dots between them). It does not list the Session's own Repo. Enter or Tab picks, and the
   pick is a chip like a `#name` chip: a folder icon and the name, in the box and in the sent message, anywhere in the
   message. A name typed in full becomes one at the next space. The message still reads `&name`.
2a. The operator's own message in a `repo` or `anonymous` Session opens each Repo it tags, after the ones the Session has
    and in the order typed, once. A name that is no imported Repo, a removed one and the Session's own are ignored. A PR
    Session, a job the console starts and a message the agent sends to a Session it spawned open none. The change saves
    before the run starts, applies to that run, and sends `session.updated`.
2b. The Session panel lists the open Repos A to Z, each with a button that closes it. Closing applies from the next run.
3. From the Session's next run, the operator's own runs in that Session (a chat turn) work in each ticked checkout (an
   Opened Repo) as in the working folder. The run adds it as an additional folder, `git` checkout, branch, add and commit run there, and
   `run_integration` accepts files in it as arguments.
4. A ticked Repo's git control files (`.git/hooks`, `.git/config` and the rest the working folder closes) stay closed.
   The agent never pushes and `open_pull_request` opens a pull request for the working folder's branch only.
5. A Playbook step, a Verification, a Fix, an Agent Review and every read-only run get no extra Repo.
6. The agent is told which checkouts are open. It cannot open one: the choice is the operator's `&name` or a click in the
   Session panel, never a path in a message or a tool call.
7. A Repo removed from the console drops out of the next run. A Session never lists its own Repo, and the same Repo is
   kept once.
8. Everything else about the Run sandbox is unchanged ([ADR 0006](../adr/0006-agent-runs-sandboxed-by-the-os.md)): the
   Keychain folder and the installed app stay unreadable, and the Access mode still decides which commands ask.

## Settled

- **Per Session, by click**: a global list of Repos, or a path typed in a message, would let a run steered by log text
  take in a folder the operator never chose ([ADR 0002](../adr/0002-operator-approves-agent-never-merges.md),
  [ADR 0006](../adr/0006-agent-runs-sandboxed-by-the-os.md)).
- **No separate Setting**: the sandbox still has no off switch.
