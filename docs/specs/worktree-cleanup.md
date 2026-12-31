# Worktree cleanup

**Status:** current
**Screens:** Settings › Storage & privacy (Cleanup rules, the Worktrees section, the Storage list); the delete dialog of a
Session with a Repo

The console finds the Session and Subagent worktrees of the operator's Repos, says which ones nothing needs, and removes
those by rule or when the operator asks. Creating a Session's worktree is in
[repos-and-worktrees.md](repos-and-worktrees.md).

## Behavior

### What counts

1. The console looks at two kinds of worktree, both found through `git worktree list` of each Repo. A Session worktree is a
   folder `session-worktrees/<id>` in the data folder, where `<id>` is a Session id. A Subagent worktree is a folder
   `.claude/worktrees/agent-*` inside a Repo's own folder or inside a Session worktree. A folder Git does not list as a
   worktree of a Repo is never touched, and a Repo whose folder is gone lists none.
2. `GET /privacy/storage` answers the kind `subagent_worktrees` beside `session_worktrees`, in bytes as `du` counts them:
   the Subagent worktrees in Repo folders. One inside a Session worktree counts with that Session worktree.

### What is always kept

3. A Session worktree whose Session still exists.
4. A worktree inside the folder a run works in: a Session worktree whose Session has a run going, a Subagent worktree
   inside it, and the Subagent worktrees of a Repo whose own folder a run works in.
5. A worktree with uncommitted changes, tracked or untracked, or whose status Git cannot read. Ignored files do not count
   and go with the worktree.
6. A worktree with a process whose working folder is inside it, reported as in use with the process count. The processes
   are read with `lsof` on macOS and from `/proc` on Linux. When they cannot be read, the list and Clean up now fail with
   the reason and nothing is removed.
7. A worktree on a detached HEAD whose commit no branch, local or remote, holds: removing it would lose the commits.
8. A worktree holding a kept worktree inside it: `git worktree remove` takes every folder inside, and a repository that
   ignores `.claude` hides the inner one's changes from the outer one's status.
9. A worktree changed less than one hour ago, so a subagent that has not committed yet keeps its folder. Changed is the
   newest of its HEAD commit time and its index file's modified time.

### The rules

10. **Unchanged**: the worktree's HEAD is in the history of `origin/<default branch>` as last fetched. Production already
    holds everything on it.
11. **Merged**: a merged pull request on the Repo's Git host has the worktree's branch and its HEAD as head commit, so
    squash and rebase merges count. The host's recent merged list is read once per Repo per pass, and only for a worktree
    that Merged alone could still remove. A host that does not answer leaves the rule unmet; the worktree stays.
12. **Idle**: the worktree has not changed (9) for more than the set days. Its branch keeps its commits.
13. **On Session delete**: deleting a Session takes its worktree without asking, and leaves it when it has uncommitted
    changes. With the rule off, Delete asks Delete worktree or Keep worktree.
14. Removal is `git worktree remove` without `--force`, run in the Repo, the deepest worktree first. Git refuses a worktree
    with changes, which backs up 5. The branch and its commits stay. A removal Git refuses leaves the worktree, reported
    with Git's first line.

### Clean up by itself

15. The `storage_cleanup` setting holds `worktree_unchanged`, `worktree_on_merge`, `worktree_on_delete` (booleans) and
    `worktree_after_days` (null or 1 to 3650). All start off. Storage cleanup's sweep, at start, hourly and on a settings
    change, applies the worktree rules that are on and keeps what 3 to 9 keep. With Unchanged, Merged and Idle off it reads
    no worktree.

### Clean up now

16. `GET /privacy/worktrees` lists each Session and Subagent worktree with what Clean up now would do: remove it, or keep it
    and why. Clean up now applies Unchanged and Merged, whatever the setting says.
17. `POST /privacy/worktrees/clean` does what 16 lists, reading the worktrees again first, and answers how many it removed,
    the bytes they held and the list of what it kept.
18. `POST /privacy/worktrees/stop-processes` takes the path of a listed worktree and stops the processes whose working
    folder is inside it: TERM, then KILL after 5 seconds. It never stops the daemon. On Windows no process is found and
    none is stopped.

### Agent runs

19. The run's Subagents instruction tells the agent not to start a subagent with `isolation: "worktree"`. Subagents work in
    the run's own folder, each on its own files.

### Page

20. Storage lists Subagent worktrees beside Session worktrees.
21. The Worktrees section's row Remove worktrees nothing needs names how many worktrees it would remove and their size, and
    says removing may free less because copied packages share disk blocks. With none to remove it reads "No worktree is
    ready to remove." Remove asks first. Under it each kept worktree other than a live Session's shows its folder name,
    branch ("detached" with none) and reason, by folder name. An in-use one has Stop processes, which asks first.
22. Cleanup rules has three switches (Remove worktrees production holds, Remove worktrees of merged pull requests, Remove a
    Session's worktree when it is deleted) and a day count (Remove idle worktrees).
23. With Remove a Session's worktree when it is deleted on, Delete on a Session asks only what it asks for a Session with no
    Repo, and nothing when the delete confirmation is off in Settings.
24. A failure shows the daemon's message.

## Settled

- **Storage cleanup owns it**: the rules live in `storage_cleanup` and run in its sweep. Clean up now sits with the other
  Privacy cleanups.
- **Both kinds**: Subagent worktrees sit in the Repo's own folder, so covering only the console's folder would miss them.
- **Off until turned on**: every rule starts off, as automatic deletes do on this page.
- **In use is skipped and reported**: cleanup never stops a process by itself; the operator does, from the row.
- **Unchanged and Merged are separate rules**: Unchanged reads only Git, so it works offline and with any host. Merged needs
  the host and catches squash merges.
- **`git worktree remove` without force**: Git's own refusal backs up the uncommitted-changes check made a moment before.
- **Freed bytes are `du` bytes**: the page says removal may free less; measuring clone sharing is not worth it.
- **Delete with no answer**: `DELETE /sessions/:id` with no `worktree` takes the worktree. With the On Session delete rule
  on, a worktree with uncommitted changes stays.

## Not required

- **Branches**: cleanup never deletes a branch. Stale `worktree-agent-*` branches stay until the operator deletes them.
- **Other worktrees**: a worktree made elsewhere, an Opened Repo worktree, or `.claude/worktrees/<name>` from
  `claude --worktree` is not touched.
- **Exact freed bytes**: the page shows `du` bytes.
- **Repos the console does not know**: only Repos in Settings › Repos are read.
- **Shared packages**: each worktree keeps its own `node_modules`.

## Safety

The daemon removes a worktree only with `git worktree remove`, no `--force`, on a path its Repo's `git worktree list` names
and that is a Session or Subagent worktree. It never deletes a branch. It stops processes only when the operator presses Stop
processes and confirms, and only those whose working folder is inside that worktree.

## API

### Common

`WorktreeEntry`:

```json
{
  "path": "/Users/example/repo/.claude/worktrees/agent-a0076944417ee11c",
  "kind": "subagent",
  "repo_id": "a1b2",
  "branch": "example-branch",
  "action": "keep",
  "reason": "uncommitted_changes",
  "processes": 0,
  "bytes": null,
  "detail": null
}
```

- `kind`: `session` or `subagent`.
- `branch`: null on a detached HEAD.
- `action`: `remove` or `keep`.
- `reason`: for `remove`, the rule: `unchanged`, `merged`, `idle`. For `keep`: `session_exists`, `run_going`,
  `uncommitted_changes`, `in_use`, `unique_commits`, `holds_kept_worktree`, `recently_changed`, `rule_unmet`, `git_refused`.
- `processes`: processes with their working folder inside it.
- `bytes`: `du` bytes for a worktree to remove; null for one kept.
- `detail`: Git's first line for `git_refused`, else null.

| Status | Error code | When |
| ------ | ---------- | ---- |
| 502 | `upstream_failed` | `git worktree list` failed in a Repo, or the processes could not be read. Nothing is removed. |

### `GET /privacy/worktrees`

`{ data: { worktrees: WorktreeEntry[] } }`, removals first.

### `POST /privacy/worktrees/clean`

No body. `{ data: { removed: number, freed_bytes: number, kept: WorktreeEntry[] } }`.

### `POST /privacy/worktrees/stop-processes`

Body `{ "path": string }`. `{ data: { stopped: number } }`.

| Status | Error code | When |
| ------ | ---------- | ---- |
| 400 | `validation_failed` | The path is not a Session or Subagent worktree of a Repo. |

### `PATCH /settings`

`storage_cleanup` takes `worktree_unchanged`, `worktree_on_merge`, `worktree_on_delete` (default false) and
`worktree_after_days` (default null).

## Tests

- `backend/test/worktree-verdict.test.ts`: 3 to 12, a pure function from a worktree's facts and the rules to a verdict.
- `backend/test/worktree-cleanup.test.ts`: 1, 2, 8 and 13 to 18, against real Git and a real process, with a fake Git host.
- `backend/test/storage-cleanup.test.ts`: 13, Keep worktree and Delete worktree.
- `backend/test/agent-guards.test.ts`: 19.
- `frontend/e2e/privacy.spec.ts`: 20, 21 and 24.
- `frontend/e2e/storage-and-background.spec.ts`: 22 and 23.

## Rejected

- **Rules in the `privacy` setting**: Storage cleanup already sweeps on a schedule with its own rules; a second rule set and
  job for the same page would split them.
- **Remove with `--force`**: would delete uncommitted work.
- **Rules on by default**: an automatic delete of a person's work is never the default.
- **Stop processes by itself**: a dev server the operator still uses would die without warning.
- **Measure freed space from free disk**: other writes on the Mac make the number wrong both ways.
