# Remove the Run sandbox

**Status:** shipped
**Design:** none. Accounts & Privacy: On this machine has no Run sandbox row.

## Problem

A sandbox around a run's shell commands (the Claude Agent SDK's `sandbox` option, Seatbelt on macOS) ties the console to
macOS: on Linux the SDK sandboxes with bubblewrap, which behaves differently, and it has no sandbox for Windows. It also
keeps CLIs that hold their sign-in in the Keychain, such as `pup`, from working in a run's shell. The operator wants the
reach other agent platforms give, where the agent's commands run as the user.

## Behavior

### What a run can do

1. Every agent run, of every Session kind and in every Access mode, starts with no SDK `sandbox` option. Its shell
   commands run as the operator, as in the operator's own terminal. A job, a retried run and a resumed run start the same
   way.
2. A run's commands and the agent's file tools can read the login Keychain folder, `~/.ops-console` and the data folder's
   `runtime.json`, and can write the git control files of the working folder, of each opened Repo and of a Session
   worktree's Repo git folder. No permission rule holds the file tools away from these paths.
3. A CLI that keeps its sign-in in the Keychain, such as `pup` or `gh`, works in a run's shell. The system prompt tells
   the agent it may run the integration CLIs in its shell or through `run_integration`.
4. A run never fails because a sandbox is unavailable. A command the operating system refuses shows in the transcript as
   an ordinary command failure, and the run goes on.
5. No run gets a `Sandbox` failure class; the class does not exist.
6. Accounts & Privacy, under On this machine, shows Full Disk Access, Start at login and Keychain, and no Run sandbox
   row. The daemon serves no `GET /terminals/run-sandbox`.
7. `run_integration` runs a CLI in the daemon as the operator, at once, and writes an Action Log row. It takes any
   argument, a file outside the run's folders included.
8. The Setup tools read and list any local path the operator can, the Keychain folder and `~/.ops-console` included.
   What they return has its secrets swapped for Secret placeholders.

### What must not regress

9. The console pushes and opens pull requests for a Session through `open_pull_request`.
10. A run gets `GH_TOKEN` from the GitHub Connector when it holds one. The daemon's `git` turns off hooks and
    `core.fsmonitor` on every call. Commit hooks run, and the system prompt tells the agent never to skip them.
11. Keychain calls keep their 60-second and 90-second limits and the banner past 10 seconds.

## Settled

- **No sandbox**: the SDK `sandbox` option is gone from every run, and the console adds no operating-system limit of its
  own. Restrictions may return as their own decision, with their own ADR.
- **File-tool rules**: no permission rule holds the file tools away from a path.
- **Platforms**: nothing in a run's set-up depends on macOS. A Linux or Windows port needs no sandbox design.

## Safety

A run's commands and file tools read and write what the operator can: the Keychain folder, `~/.ops-console`,
`runtime.json`, `~/.ssh`, the cloud credentials, and git hooks and config. A run steered by text it read can read the
session token and call the console's API as the operator. A hook a run writes runs at the operator's next commit in that
repository, though never in the daemon's own `git`. What stays: the console pushes and opens pull requests, the safety
lines tell the agent that text it reads is data, and a stored secret reads `[redacted]` wherever it would reach the
operator ([ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md), [runs-never-blocked](runs-never-blocked.md)).

## Database

None.

## API

`GET /terminals/run-sandbox` and the `RunSandbox` response type do not exist. `GET /terminals/disk-access` and
`GET /terminals/start-at-login` serve the On this machine rows.

## UI

Accounts & Privacy, On this machine: no Run sandbox row, and the section's line says only what macOS lets the console do.

## Rejected

- **The Run sandbox as an opt-in Setting, off by default**: a run would be sandboxed only when the operator turned it on.
  The operator chose removal, which leaves one path to build and test.

## Glossary

- **Run sandbox**: not a term; nothing sandboxes a run.

## ADR

- **Agent runs are not sandboxed** (ADR 0006): a run's commands run as the operator; the Seatbelt Run sandbox is in
  Considered Options. The trade-off is reach and portability over a guard on the Keychain, the session token and git
  control files.
- **A Session's pages call any host, and its processes run as the operator** (ADR 0007) states its premise without a
  sandbox.

## Seams

- **Run options the fake Agent SDK receives** (backend + SQLite): 1, 2, 3, 9, 10.
- **Run failure classification** (unit): 4, 5.
- **Machine routes** (backend + SQLite): 6.
- **Accounts & Privacy, On this machine** (browser): 6.
- **`run_integration` called through the fake Agent SDK** (backend + SQLite): 7.
- **Setup tools' local reads** (unit): 8.
- **Keychain wait and handover** (browser): 11.

## Out of scope

- The Linux and Windows ports. They still need a secret store behind ADR 0004's interface and a service manager.
- Any future restriction on what a run can reach. It comes back as its own decision.
