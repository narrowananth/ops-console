# Remove the Run sandbox

**Status:** shipped
**Design:** none. Accounts & Privacy: On this machine loses the Run sandbox row.

## Problem

Every agent run's shell commands ran in the Run sandbox, the Claude Agent SDK's `sandbox` option, which is Seatbelt on
macOS. It kept a run out of the login Keychain folder, `~/.ops-console`, `runtime.json` and the git control files, and a
run failed when the sandbox was unavailable. That ties the console to macOS: on Linux the SDK sandboxes with bubblewrap,
which behaves differently, and it has no sandbox for Windows. It also kept CLIs that hold their sign-in in the Keychain,
such as `pup`, from working in a run's shell. The operator wants the reach other agent platforms give, where the agent's
commands run as the user, and decided on 2026-12-08 to remove the sandbox. Restrictions may return later as their own
decision.

## Behavior

### What a run can do

1. Every agent run, of every Session kind and in every Access mode, starts with no SDK `sandbox` option. Its shell
   commands run as the operator, as in the operator's own terminal. A job, a retried run and a resumed run start the same
   way.
2. A run's commands and the agent's file tools can read the login Keychain folder, `~/.ops-console` and the data folder's
   `runtime.json`, and can write the git control files of the working folder, of each opened Repo and of a Session
   worktree's Repo git folder. No permission rule holds the file tools away from these paths.
3. A CLI that keeps its sign-in in the Keychain, such as `pup` or `gh`, works in a run's shell. The system prompt tells
   the agent it may run the integration CLIs in its shell or through `run_integration`, and no longer says it cannot.
   It no longer forbids `git fetch` and `git pull`, which failed only for want of git keys in the sandbox; it still says
   never to push.
4. A run never fails because a sandbox is unavailable, and the console no longer marks a run's failure from result text
   that mentions a sandbox. A command the operating system refuses shows in the transcript as an ordinary command
   failure, and the run goes on.
5. No new run gets the `Sandbox` failure class. A Run outcome recorded with it keeps its label on the Agent runs page.
6. Accounts & Privacy, under On this machine, shows Full Disk Access and Start at login and no Run sandbox row. The daemon
   no longer serves `GET /terminals/run-sandbox`.
7. `run_integration` runs a CLI in the daemon as the operator and writes an Action Log row: a read runs at once, a write
   asks in every Access mode but full unless the operator chose "Don't ask again this Session" for that CLI, and sign-in,
   tokens and merges are refused. It no longer refuses an argument that names a file outside the run's folders, since the
   run's own shell reads those files.
8. The setup tools of an Anonymous Session read and list any local path the operator can, the Keychain folder and
   `~/.ops-console` included. What they return still has its secrets swapped for placeholders.

### What must not regress

9. Every run denies the merge commands, the GitHub and GitLab MCP merge tools and the hosts' merge endpoints, in every
   Access mode.
10. The console pushes and opens every pull request. A PR action Session and a Verification deny `git push`, the host
   CLIs' comment, review and `api` commands and the host MCP write tools.
11. A Crucial operation asks in every Access mode, `full` included, among them a command that names `runtime.json` and a
    call to the console's `/api` with a sign-in header. A PROD write asks in every Access mode.
12. `start_process` asks in every Access mode but full. A read-only run has no file-editing tools.
13. A run gets `GH_TOKEN` from the GitHub Connector when it holds one. The daemon's `git` turns off hooks and
    `core.fsmonitor` on every call. Commit hooks run, and the agent may not skip them.
14. Keychain calls keep their 60-second and 90-second limits and the banner past 10 seconds. Session processes and the
    Session's browser page behave as before.

## Settled

- **No sandbox**: the SDK `sandbox` option is gone from every run, and the console adds no operating-system limit of its
  own. Restrictions may return as their own decision, with their own ADR.
- **File-tool rules**: the permission rules that mirrored the sandbox's closed paths go with it. The merge denials, the
  Git host write denials and the read-only denials stay.
- **Failure class**: `Sandbox` stays in the shared type and the Agent runs page's labels, for old Run outcomes only. The
  classifier no longer produces it.
- **Platforms**: nothing in a run's set-up depends on macOS. A Linux or Windows port needs no sandbox design.

## Safety

Wider than before. A run's commands and file tools read and write what the operator can: the Keychain folder,
`~/.ops-console`, `runtime.json`, `~/.ssh`, the cloud credentials, and git hooks and config. A run steered by text it
read can read the session token and call the console's API as the operator. A command that names the token's file, or
calls the API with a sign-in header, asks as a Crucial operation, but the deny list cannot catch every spelling and does
not cover the agent's `Read` tool. A hook a run writes runs at the operator's next commit in that repository. A
read-only run has no file-editing tools, but its shell commands can change the checkout it runs in; the answer to a
reply in a pull request thread runs in the Repo's own folder. The guards
that stay are the merge denials, the console's pushing, the Git host write denials in a PR action Session and a
Verification, the Crucial operation and PROD write Approvals, `run_integration`'s lists and Approvals, and read-only runs
without editing tools ([ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md)).

## Database

None.

## API

### `GET /terminals/run-sandbox`

Removed, with the `RunSandbox` response type. `GET /terminals/disk-access` and `GET /terminals/start-at-login` are
unchanged.

## UI

Accounts & Privacy, On this machine: the Run sandbox row is removed, and the section's line says only what macOS lets
the console do. The Full Disk Access and Start at login rows are unchanged. The Agent runs page still shows the Sandbox
label on an older failed run, with a tip saying it comes from before the sandbox was removed.

## Rejected

- **The Run sandbox as an opt-in Setting, off by default**: a run would be sandboxed only when the operator turned it on.
  The operator chose removal, which leaves one path to build and test.

## Glossary

- **Run sandbox**: removed.
- **Failure class**: a new run no longer gets sandbox; an older Run outcome may still read it.
- **Integration command**, **Opened Repo**, **Session process**: no longer name the Run sandbox.

## ADR

- **Agent runs are not sandboxed** (ADR 0006, rewritten in place under a new file name): a run's commands run as the
  operator, and the Seatbelt Run sandbox moves to Considered Options. The trade-off is reach and portability over a guard
  on the Keychain, the session token and git control files.
- **A Session's pages call any host, and its processes run as the operator** (ADR 0007, renamed): states its premise
  without a sandbox. ADR 0002, 0003, 0004, 0005, 0009 and 0010 drop their sandbox lines.

## Seams

- **Run options the fake Agent SDK receives** (backend + SQLite): 1, 2, 3, 9, 10, 12, 13.
- **Run failure classification** (unit): 4, 5.
- **Machine routes** (backend + SQLite): 6.
- **Accounts & Privacy, On this machine** (browser): 6.
- **`run_integration` called through the fake Agent SDK** (backend + SQLite): 7.
- **Setup tools' local reads** (unit): 8.
- **Crucial operation check** (unit): 11.
- **Keychain wait and handover** (browser), **Session processes** (backend + SQLite): 14.

## Out of scope

- The Linux and Windows ports. They stay on hold in the roadmap and still need a secret store behind ADR 0004's
  interface and a service manager.
- Any future restriction on what a run can reach. It comes back as its own decision.
