# Agent run hardening

**Status:** shipped
**Design:** none. No screen changes.

## Problem

An agent run writes in folders the daemon's own `git` later works in, and some runs work on code the operator never
imported: a pull request's head, or a clone of a URL. A hook or `core.fsmonitor` program a run wrote there would run as
the daemon's `git`, a `.git` file a run rewrote would point the daemon at another repository, and that code's own
`.claude` settings, hooks and MCP servers would load into the run.

## Behavior

1. The daemon's `git` runs no hook and no `core.fsmonitor` program, whatever the repository's config says. A clone URL
   that starts with a dash is not read as an option.
2. A PR Session commits and pushes, and moves its worktree to a new head commit, only while the worktree's `.git` still
   names a worktree under the Repo's own `.git/worktrees`. Otherwise nothing is pushed or posted and the call fails with
   "the scratch copy was changed outside the console".
3. A run on pull request code (a PR Session, an answer in a review thread) loads only the user's settings: no `.claude`
   settings, hooks, `.mcp.json` servers or CLAUDE.md from the pull request. A Verification on a clone of a URL the
   operator never imported does the same.
4. An agent's answer in a review thread runs with no output folder and none of the console's tools.
5. The key file of a Connection's MCP Server is written under `mcp-files` in the data folder while the server runs, and
   removed after, not in the user temp folder.

## Not required

- **A run in the operator's own checkout loading that Repo's settings**: a Repo Session or Fix runs in code the operator
  imported, and still loads its project settings.

## Safety

These limit what the daemon itself runs on a run's behalf. A run's own commands run as the operator
([ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md)).
