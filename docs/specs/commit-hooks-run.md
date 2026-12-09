# Commit hooks run

**Status:** shipped
**Design:** none, no screen changes.

## Problem

A repo's commit hooks (husky, lefthook, pre-commit, a `core.hooksPath` folder) must run inside an agent run on Node, Java,
Rust and Go repos. An agent whose hook fails can commit with `--no-verify` and say the check could not run.

## Behavior

1. A run's commands run as the operator, with no sandbox ([ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md)), so
   they write the package-tool caches under the home folder (`~/.npm`, `~/.cargo`, `~/go`, `~/.m2`, `~/.gradle` and the
   rest) and reach every registry.
2. Every run's system prompt tells the agent to let the repo's commit hooks finish and never skip them (no
   `--no-verify`, no `-n` on `git commit`, no `HUSKY=0`, `SKIP=` or `LEFTHOOK=0`, and no moving, disabling or editing a
   hook), to fix what they report (run the repo's formatter or lint fixer, install the documented dependencies, correct
   the code, including files that came in from a merge), and to commit again until they pass. It tells the agent to
   find the repo's own commands and run them the way the repo does, and never to say a hook or linter cannot run
   without having run it.
3. Nothing refuses a command that skips hooks: it runs as any other command does in the Session's Access mode. The
   prompt rule in 2 is the only guard.

## Not required

- **Hooks that need a tool the daemon cannot see**: a run finds `node`, `cargo`, `go` and `java` on the PATH the
  daemon started with.
- **Daemon commits**: the console's own commit of the Changes panel and of a PR action Session's worktree skips hooks,
  because the daemon runs `git` outside the run and a worktree may have no installed packages.
- **Cache poisoning**: a run can write a package cache; nothing checks what it wrote.

## Safety

A hook runs with the operator's rights, as any command in a run does.

## Seams

- **Daemon** (`backend/test/agent-guards.test.ts`): 2, 3.
