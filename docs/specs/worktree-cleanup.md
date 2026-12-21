# Worktree cleanup

**Status:** shipped
**Design:** none. The rules sit on a new Settings › Worktrees tab. Delete now, its report and log retention sit in
Settings › Storage & privacy › Maintenance, as t3code puts them on its Maintenance page. `design/` has neither.
**Depends on:** [session-lifecycle](session-lifecycle.md) for settled and archived Sessions.

## Problem

Every `repo` Session keeps its Session worktree until the operator deletes the Session. On one install, worktrees took
3.3 GB of a 6 GB data folder. Most belonged to Sessions whose pull request merged weeks ago, or that never committed
anything. Deleting the Session loses the conversation the operator still wants to read, and nothing frees the checkout
alone. The worktree is the large part, and the console can make it again from the branch.

t3code has this as Storage cleanup (`docs/user/project-settings.md`, `apps/server/src/storageCleanup.ts`): rules that
remove a worktree after days inactive, days after settling, a merged pull request (squash and rebase included), or no
commits beyond the default branch; a keep-local-changes mode; per-project Inherit, Off or Custom; deleting worktrees with
deleted threads; Delete now with a report of what was removed, kept or orphaned; and a separate retention for rotated
logs. This change brings all of it to Ops Console.

## Behavior

### When it runs

1. Storage cleanup sweeps once in the Start-up queue, then every hour. It also sweeps at once when the operator changes
   the `worktree_cleanup` or `storage_cleanup` setting or a Repo's own rules, after a Session delete the rules take
   over (17), and when the operator presses Delete now.
2. One sweep runs at a time. Automatic requests made while one runs collapse into one more sweep after it. Delete now
   waits for any running sweep, then runs its own and answers with that report.
3. Every rule starts off. A sweep with no rule on for a Repo reads none of that Repo's worktrees.

### Rules

4. Each Repo sweeps by its rules: **Inherit** (the default) takes Settings › Worktrees, **Off** turns every rule off,
   and **Custom** uses the Repo's own. Choosing Custom starts from a copy of the rules the Repo used until then.
5. A Session worktree is removed when one rule that is on matches:
   - **Inactive**: the Session's last activity is more than `inactive_after_days` days ago (1 to 3650). Last activity
     is the latest of its creation, its last message and its last run's start and end. A Git host refresh of its pull
     requests does not count. The rule does not apply to a deleted Session's worktree.
   - **Settled**: the Session settled at least `settled_after_days` days ago (0 to 3650; 0 is the next sweep), counted
     from its settle or its last activity, whichever is later. A Session settled less than 60 seconds ago is kept
     ("settled moments ago").
   - **Merged**: a pull request of the Session reads merged on the Git host, and either the worktree's commits are on
     the default branch (7), or the pull request came from the Session's branch into the default branch and its head
     commit, as stored when the console last read it, is the worktree's HEAD. A squash or rebase merge is caught by that
     head commit. A commit added after the merge keeps the worktree. A detached HEAD at the merged head commit counts.
   - **Unchanged**: the Session is settled or archived and has no commits beyond the default branch (7).
6. The pull requests the Merged rule reads are the Session pull requests and, for a PR Session, its pull request. Each
   read stores the pull request's state and head commit on the Session pull request row.
7. A worktree has no commits beyond the default branch when its HEAD is an ancestor of `origin/<default branch>`
   (fetched once per sweep per Repo), or when every commit after the fork has a patch-equivalent commit there
   (`git rev-list --cherry-pick --right-only`). A Repo with no `origin` compares with the branch its own folder has
   checked out.

### What keeps a worktree

8. A worktree a rule matched is kept, with the reason in the report, when:
   - the Session has a run going, a Queued message, an Approval or Agent question open, or a Resume at reset waiting
     ("Session is running or has pending work");
   - a Session process of the Session runs ("open terminal");
   - it is a PR Session whose Round did not submit, or an Alert Session whose Fix is between Branch and PR;
   - the folder is a link, sits outside `session-worktrees` in the data folder, or is not a linked worktree of the
     Session's Repo;
   - a rebase, merge or bisect is in progress, or the checked-out branch differs from the Session's ("repository or
     branch changed"; the Session follows the branch it is on);
   - the Session's branch no longer exists ("branch ref is missing");
   - HEAD is detached at a commit no branch or remote reaches, unless it is a merged pull request's head;
   - it has local changes as `keep_when` counts them (9), or git cannot read its status.
9. `keep_when` counts local changes:
   - **Uncommitted changes** (the default): changed or staged tracked files and untracked files git does not ignore.
     Ignored files, `.env` and build output among them, go with the worktree.
   - **Edited tracked files**: changed or staged tracked files only. Untracked and ignored files go.
   - **Any local files**: everything Uncommitted changes counts, and any ignored file or folder except `node_modules`.
   In every mode a file marked `assume-unchanged` or `skip-worktree` whose content differs from the index counts as a
   tracked change, and a status longer than 64 KB keeps the worktree ("local changes exceed the inspection limit").
10. Just before removing, the sweep reads the Session, its runs and processes, HEAD, the branch, the local changes and
    the rules again. Anything that changed keeps the worktree ("… changed since check", "commit changed since check").
11. Removal takes the folder and git's record of it. The Session's branch and commits stay in the Repo, and the Session,
    its conversation, Session pull requests, attached files and Output files stay.

### Sessions without a Repo

12. The Inactive and Settled rules also apply to the folders of Sessions without a Repo, by the global rules. A folder
    that is a link, holds a git repository (checked twice), or holds any file other than `node_modules` is kept, except
    under Edited tracked files, where its files go. Those files are in no git repository and cannot come back.

### Orphans

13. A folder under `session-worktrees` or `anonymous` that no Session and no deleted Session's record names, last
    changed more than an hour ago, is an orphan. The report lists it as kept, "No Session uses this worktree" (or "this
    folder"), with its size. A sweep never removes an orphan.

### Rotated logs

14. Logs retention, `logs_after_days` (1 to 3650, off by default), removes rotated log and trace files (`*.log.N`,
    `*.ndjson.N`) under the data folder's `traces` and `logs` folders whose last change is older than that. The active
    files stay. It runs in every sweep, whatever the worktree rules.

### After a removal

15. The next run, Session process, Commit or Push makes the worktree again, as a Session's first run does. A Session on
    a branch checks it out again: the local branch, else the branch on origin. A branch gone from both leaves the Session
    on the default branch at its newest commit, and the Session's branch becomes the default branch. Ignored files
    (installed packages, `.env`) are not there, as in any new Session worktree.
16. The Session diff and the Changes row read empty until the worktree is back.

### Deleting a Session

17. With **Delete worktrees with deleted Sessions** on for the Session's Repo, deleting the Session leaves its worktree
    for the sweep, which removes it once nothing in 8 keeps it ("Session was deleted"). A worktree with local changes
    stays until they go, listed as kept. If the rule is turned off again, the worktree stays listed, "no rules apply". A
    delete that names `worktree=remove` or `keep` does what it names instead.
18. With the rule off, deleting a `repo` Session asks "This Session is the only one using its worktree. Delete the
    worktree too?" with **Delete worktree**, **Keep worktree** and **Cancel**. Delete worktree removes it at once, as
    before this change; Keep worktree leaves the folder, which becomes an orphan (13). A delete that does not say
    (`DELETE /sessions/:id` without `worktree`) removes it at once.

### Delete now and the report

19. Settings › Storage & privacy › Maintenance has **Delete now**. With no rule on in Settings › Worktrees or in any Repo, and log
    retention off, it is disabled with the Tip "Turn on a cleanup rule to use this." While it runs it reads
    "Deleting…".
20. Below it: "Last run <time>. <bytes> recovered.", the count of failures, and a folded list of the last run's rows:
    the folder's name (an orphan's full path), the reason, the Repo, the branch and the Session (a link), with the size
    and file count. Failed rows come first, then removed, then orphans, then the other kept. The list holds at most 200
    rows and says "N more results." past that. An empty run reads "Nothing needed cleanup."
21. A removal git refuses fails that row, with git's first line of error and stored secrets masked. The sweep goes on,
    and the next sweep tries again.
22. The last automatic sweep and the last Delete now each keep their report across restarts.

### What must not regress

23. With every rule off and log retention off, no worktree or file goes, and deleting a Session without an answer
    removes its worktree as before. Privacy's Clear what no Session holds still never clears a worktree, and its Delete
    Sessions still removes their folders.

## Settled

- **t3code's rules and limits**: 1 to 3650 days, 0 for settled, the 60-second settle grace, the 64 KB status limit,
  the hour before a folder counts as an orphan, 200 report rows, hourly sweeps.
- **Off until turned on**, Inherit by default per Repo, `keep_when` Uncommitted changes.
- **Branches are never deleted**: a Session can always make its worktree again.
- **Squash and rebase merges** match by the stored head commit, or by patch-equivalence.
- **Never shared**: a worktree folder is named by its Session's id, so one folder never serves two Sessions. t3code's
  "shared by N threads" guard has nothing to read here.
- **Deleting without an answer removes the worktree**: the API's default matches the dialog's Delete worktree, so
  callers from before this change keep their behavior.
- **Delete now has no preview**, as t3code: the report says what went, and every worktree can be made again.

## Not required

- **Browser capture retention**: Ops Console keeps no browser capture files on disk; screenshots go to the agent inline.
- **Submodule commits not on a remote**: a submodule with local changes keeps the worktree through `git status`; a
  submodule commit that only exists locally is not looked for.
- **Sizes of kept worktrees**: the report sizes removed worktrees and orphans only.
- **Unpushed commits**: they stay in the Repo with the branch, so age alone may remove a worktree whose branch was
  never pushed.

## Safety

No change to the agent's reach: no tool starts a sweep. The daemon removes only folders under `session-worktrees` and
`anonymous` in the data folder that pass 8 and 10, and rotated files under `traces` and `logs`. A Repo's own folder is
never removed.

## Database

```sql
ALTER TABLE repos ADD COLUMN worktree_cleanup text;            -- JSON: null inherits, {"mode":"off"}, {"mode":"custom","rules":{…}}
ALTER TABLE session_pull_requests ADD COLUMN head_sha text;    -- the head commit when the console last read the pull request
ALTER TABLE session_pull_requests ADD COLUMN state text;       -- open, merged or closed, as last read

CREATE TABLE deleted_session_worktrees (
  path text PRIMARY KEY NOT NULL,     -- the worktree left for the sweep
  session_id text NOT NULL,
  repo_id text NOT NULL,
  branch text,
  title text NOT NULL,
  deleted_at text NOT NULL,
  last_activity_at text NOT NULL
);

CREATE TABLE storage_cleanup_runs (
  trigger text PRIMARY KEY NOT NULL,  -- automatic or manual; each keeps its newest report
  report text NOT NULL                -- the report JSON
);
```

Existing rows get nulls: every Repo inherits, and pull request states fill in at their next read.

## API

### Common

The `worktree_cleanup` setting, and a Repo's Custom rules:

```json
{
  "inactive_after_days": null,     // 1–3650 or null (off)
  "settled_after_days": null,      // 0–3650 or null (off)
  "on_merge": false,
  "on_delete": false,              // Delete worktrees with deleted Sessions
  "unchanged": false,
  "keep_when": "uncommitted_changes" // or "tracked_changes", "any_local_files"
}
```

The `storage_cleanup` setting: `{ "logs_after_days": null }` (1 to 3650, or null).

The report:

```json
{
  "trigger": "manual",
  "started_at": "2026-12-21T10:00:00.000Z",
  "finished_at": "2026-12-21T10:00:04.000Z",
  "counts": { "removed": 3, "kept": 5, "failed": 0 },
  "freed_bytes": 912000000,
  "omitted": 0,
  "entries": [
    {
      "kind": "worktree",          // or "folder", "logs"
      "outcome": "removed",        // or "kept", "failed"
      "reason": "pull request merged",
      "path": "/…/session-worktrees/<id>",
      "repo_id": "r_1",
      "repo_name": "orders",
      "session_id": "s_1",         // null for an orphan
      "session_title": "Fix retry on webhook",
      "branch": "fix/retry",
      "bytes": 304000000,
      "files": 5120
    }
  ]
}
```

| Status | Error code | When |
| ------ | ---------- | ---- |
| 400 | `validation_failed` | a day count out of range, an unknown `keep_when` or `worktree` |
| 409 | `invalid_state` | Delete now with no rule on anywhere and log retention off |

### `GET /storage-cleanup`

Scope `read`. `{ data: { automatic, manual, running } }`: the last report of each trigger, or null.

### `POST /storage-cleanup/runs`

Scope `settings`. Runs a sweep now and answers `{ data: <report> }` when it ends.

### `PATCH /repos/:id`

Takes `name`, `worktree_cleanup`, or both. `worktree_cleanup` is `{ "mode": "inherit" }`, `{ "mode": "off" }` or
`{ "mode": "custom", "rules": { … } }`, where `rules` may leave fields out. Every Repo body gains `worktree_cleanup`:
null, `{ "mode": "off" }` or `{ "mode": "custom", "rules": { … } }`.

### `DELETE /sessions/:id`

Takes `worktree=remove|keep` (18).

### WebSocket `storage_cleanup.finished`

Server to client when a sweep ends: `{ trigger, removed, failed, freed_bytes }`.

## UI

- **Settings › Worktrees › Cleanup**: Delete worktrees with deleted Sessions, Delete merged worktrees, Delete inactive
  worktrees (Off or days; turning it on opens 8 days, saved on Enter or leaving the field); under Advanced: Delete
  settled worktrees, Delete unchanged worktrees, and Keep worktrees with local changes (Any local files, Uncommitted
  changes, Edited tracked files, each with t3code's help line). A note points to Delete now. Below: each Repo's
  Automatic worktree cleanup, Inherit, Off or Custom, A→Z, with the rule rows under Custom.
- **Settings › Storage & privacy › Maintenance**: Delete old rotated logs (Off or days), Delete now and the last run's report
  (19, 20).
- **Delete Session dialog** (archive and the Session view): 18.

## Rejected

- **Delete the branch too**: frees little and loses unpushed commits.
- **Remove through Leftover clearing**: a worktree's folder name does not say whether other work owns it.
- **Rules only globally**: t3code lets a project choose Inherit, Off or Custom, and so does a Repo.
- **A worktree mark in the Sessions inbox**: t3code shows nothing until a recreate fails; the next run simply makes it.

## Glossary

- **Storage cleanup**: the daemon's sweep, at start, hourly and on Delete now, that removes Session worktrees and
  folders of Sessions without a Repo by the Worktree cleanup rules, and rotated logs by Logs retention.
- **Worktree cleanup rules**: Inactive, Settled, Merged, Unchanged and Delete with deleted Sessions, with the Keep
  worktrees with local changes mode. Global in Settings › Worktrees; a Repo inherits them, turns them off or sets its own.
- **Orphan worktree**: a folder under the data folder's worktrees no Session names. Listed by Delete now, never removed.

## Seams

- **Backend + SQLite** (`startTestDaemon`, real git repositories with a bare origin, a fake Git host): 1 to 23. Each
  rule matching and not, squash merge by head commit, rebase by cherry-pick, each `keep_when` mode on tracked,
  untracked, ignored and assume-unchanged files, a running Session kept, an orphan listed, Inherit, Off and Custom, both
  delete flows, a push making the worktree again, log retention, the 409, one sweep at a time.
- **Browser** (Playwright, routes answered by the spec): 4, 18 to 20. The Worktrees tab, a Repo's override, Delete now
  and its report, the delete dialog.

## Out of scope

- Worktrees of Opened Repos: [multi-repo-sessions](multi-repo-sessions.md).
- Checkpoint refs of a removed worktree: they live in the Repo and go with the Session
  ([turn-checkpoints](turn-checkpoints.md)).
