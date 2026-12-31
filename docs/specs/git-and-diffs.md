# Git actions and the Diff panel

**Status:** current
**Screens:** Session panel (Git actions row, progress card, commit dialog, push hook dialog, default-branch dialog, ahead and behind counts, a Git section per Opened Repo), Diff panel, Settings › Diffs

The operator commits, pushes, opens a pull request and pulls a Session's checkout from the Session panel, and the
daemon runs each step as the operator with the Repo's own hooks. The Diff panel beside the conversation shows what the
Session changed from one Diff source, and lets the operator comment on picked lines for the agent.

## Behavior

### Git actions

1. A Git action is Commit, Push, Create PR, Commit & push, Commit, push & PR or Pull (`POST /sessions/:id/git-actions`),
   run in the Session's checkout: its Session worktree, the Repo folder in Repo folder mode, or an Opened Repo's
   checkout with `repo_id`. Each git step writes an Action Log row of kind `git` before it runs.
2. The row's one-click action (`quickGitAction` in `shared/src/git-actions.ts`): with uncommitted files, Commit when the
   branch is behind or the host is unsupported, Commit & push when a pull request is open or on the default branch, else
   Commit, push & PR. With none: Pull (diverged) when ahead and behind, Pull when behind; then disabled with a reason
   when the host is unsupported or on the default branch; Push when ahead with an open pull request, Push & create PR
   when ahead (or with no upstream and openable) with none, Create PR when openable, else disabled with "The branch is
   up to date". The menu lists all six, each disabled with its reason.
3. Commit and the chains that start with it open the commit dialog: the uncommitted files, each ticked, and an optional
   message. Only ticked files are committed (`file_paths`). A blank message becomes `Update a.ts, b.ts and N more`.
   A typed message stays in the dialog until its commit is made.
4. Commit, push & PR with no `pull_request` text writes the title and description as Create PR's form does (Behavior
   12) and opens without stopping. Create PR from the menu opens the form.
5. A commit runs the checkout's `pre-commit`, `prepare-commit-msg`, `commit-msg` and `post-commit` hooks from
   `core.hooksPath` or `.git/hooks`, in the operator's login environment, with output streamed line by line. A
   hook that fails stops the action with `hook_failed` and nothing is committed.
6. Before the commit, a checkout with a `package.json`, no `node_modules`, and a hook tool (husky, lint-staged,
   lefthook, simple-git-hooks, `@commitlint/cli`, yorkie or pre-commit in its dependencies, a `lint-staged` or
   `simple-git-hooks` key, a `.husky` folder or `lefthook.yml`) gets its packages installed: `packageManager` first, else
   the lockfile (`pnpm install`, `yarn install`, `bun install`, `npm ci`, else `npm install`), with `CI=1`, at most 15
   minutes. A failed install stops the action with `hook_failed`.
7. A push runs the Repo's `pre-push` hook only once the operator approved that hook's exact text: the SHA-256 over its
   files' paths and text, one approval per Repo. An unapproved or changed hook stops before anything runs with
   `push_hooks_unapproved`; the panel shows the files (with nothing out of sight, as on an Approval card) and a
   button named for the action, such as Approve and push. Scripts and programs the hook starts are outside the approval: they run as they are at each push, a
   change in them asks nothing, and the panel says so. A push with its hook gets an hour, a commit 15 minutes.
8. A push is never forced. A branch that moved on origin is rebased onto it and pushed again, up to 3 times; a rebase
   that conflicts is aborted with `branch_moved` and nothing pushed. The hook is compared with the approved text before
   each push. One the rebase changed stops the action with `push_hooks_unapproved` and nothing pushed; the branch stays
   rebased, so the panel shows the new text.
9. On the default branch, or on its detached HEAD, Push and Create PR are refused (`invalid_state`, "move the work to a
   new branch first"), and a commit needs `new_branch`. The UI offers to move the work to a new branch and run the same
   action there.
10. A new branch is `ops/` and the first line of the commit message, lowercased, with a conventional prefix such as
    `fix(x):` dropped, non-alphanumerics as dashes, at most 40 characters (`changes` when empty), with `-2` and on when
    taken. It is made from the current branch and the Session follows it.
11. `expected_branch` stops the action with `branch_changed` when the checkout is on another branch.
12. Pull runs `git pull --ff-only origin <branch>` (the default branch on a detached HEAD) and no hooks. A diverged branch
    or changes git cannot carry stop it with git's reason.
13. A Git action is refused with `invalid_state` while the Session is not idle or failed, with no worktree yet, while
    another Session works in the same checkout, with nothing to commit, and on a host the console cannot push to.
14. Progress goes out as `git_action.progressed` (started, phase, output, finished, failed). The progress card shows the
    step (Installing packages, Committing, Making branch, Pushing, Opening the pull request, Pulling), the hook output and
    the elapsed time, then the result and a next step. It stays until closed or the next action, and a reload mid-action
    shows the result once it ends.
15. The panel shows ahead and behind against `origin/<branch>` as last fetched; reading never fetches.
    `session.git_changed` refreshes them after a Git action, a run's end and a background fetch of the Repo.
16. `POST /sessions/:id/commit` is Commit as a Git action (every change, hooks run); `POST /sessions/:id/push` is Push.
17. Each Opened Repo has a Git section in the Session panel with its branch, counts and own Git actions row, Create PR
    included. Its detached checkout stands for its default branch.

### Diff panel

18. The Diff panel opens for any `repo` or `anonymous` Session with a folder, from the Session panel's Diff row, `/diff`
    or `diff.toggle`. Another kind of Session is `invalid_state`. A `repo` Session with no worktree yet has an empty diff.
19. Sources (`GET /sessions/:id/diff?source=`):
    - **Changes** (`branch`, the default): the branch against its base, committed or not, untracked included. The base is
      Automatic (the default branch on origin when origin has it, else local) or a picked ref.
    - **Uncommitted**: the working tree against HEAD, untracked included; no commit compares with the empty tree.
    - **Turn**: a turn's Turn checkpoint against the one before, its own files only; with `from_turn`, a Turn range from
      an earlier turn up to the shown one. Latest turn is the newest. A turn whose checkpoint is missing cannot be picked.
    - **Commit**: one of the branch's own commits since it forked, newest first, at most 100 ("Showing latest 100
      commits"; "No commits on this branch."), against its first parent or the empty tree. Its short SHA links to the
      host.
20. Each Session keeps its last pick of Changes, Uncommitted or Latest turn in the browser. A turn a rewind took away
    falls back to the latest.
21. The Repository picker picks the Session's folder or an Opened Repo, Turn sources included (the Opened Repo's own
    checkpoints). Moving to another drops the picked base and commit. In the Session's own folder each turn says how many
    files its Opened Repos changed.
22. The Base picker on Changes lists Automatic, every local branch but the head, and every `origin` branch, tagged
    Remote, or Remote only when no local one has its name, searchable.
23. Toolbar: totals; Refresh; Expand all files / Collapse all files; Unified / Split; Wrap; hide whitespace (`git diff
    -w`); hide test files (shown when the diff has test files, by T3 Code's path rules, lockfiles and generated files
    never counting; "Show test files" when every file is hidden); the file tree; Close.
24. Each file shows its status letter, path, Copy path and counts. Clicking the path opens it in the editor of the
    daemon's machine (`POST /sessions/:id/open-folder` with `path`), refused for a path outside the folder. Files start
    as Settings says and fold one by one per source.
25. The file tree lists shown files by folder, single-child folders joined, folders first; a pick scrolls to the file.
26. Find (mod+f in the panel) marks matches, unfolds files that hold one, Enter and Shift+Enter step, Escape closes.
27. Review comments: clicking a line number picks it, shift-click or a drag picks a range. Comment (mod+Enter) adds
    words, Quote sends the lines alone, Escape or Cancel drops. Each waits as a composer chip with file and range and
    goes with the next message, Steer and Queue included, as a `<review_comment>` block. A refused message gives them
    back. They are kept in the browser per Session until sent or removed.
28. Limits: a file's diff stops at 3000 lines ("Cut here: the rest of this file's changes are not shown."); a binary
    file, or an untracked one over 512 KB, shows without lines ("Binary file, not shown."); at most 200 untracked files.
    An untracked link shows the path it points at, not the text there.
    A Turn diff cut at 1 MB says "This preview exceeds the size limit. Changes shown are incomplete.".
29. Empty states: a folder that is no git repository says diffs are unavailable; Turn with no turn "No completed turns
    yet."; nothing to show "No net changes in this selection.".
30. The first 8 files draw at once; the rest hold a box of about their height and draw as a scroll nears them. With Wrap
    on, a line over 100,000 characters is hidden from screen readers and its line number says to turn wrapping off.
31. The diff is read again as the agent works: at most every 4 seconds for its steps and edits, at most every 1.5
    seconds when the Session's state or its checkout changes, and at once when a run ends.
32. Open Changes proactively: when a turn changed at least 3 files or 50 lines and the setting is on, the panel opens on
    Latest turn, unless the operator moved the right panel during the turn.

### Settings › Diffs

33. Diffs: Diff layout (Unified), Wrap long lines (on), Hide whitespace changes (on), Default diff file state
    (Collapsed), Diff colors (Red & green, or Blue & orange), Open Changes proactively (off), kept in the browser. The
    file tree (closed) and hide test files (off) are kept too. The toolbar's Wrap and hide whitespace last until the page reloads.
34. Pull requests: Default merge method (null starts with the repository's default) and Open pull requests in Ops
    Console (on; desktop app only; [pull-requests](pull-requests.md)).

## Settled

- **Hooks are the Repo's**: Git actions run what the checkout's git would run; the daemon's other reads turn hooks off.
- **Push hooks approved by content**: one approval per Repo, the latest digest, over the hook's own files. What a hook
  starts cannot be known from its text.
- **No install without hook tooling**: a Repo with none never gets an install from a Git action.
- **Ahead and behind as last fetched**: reading them never fetches.
- **One diff read for every source**: `GET /sessions/:id/diff` with `source`; commits and refs have reads of their own.
- **Base refs**: `for-each-ref refs/heads refs/remotes/origin`, joined by name, as T3 Code's `buildBaseRefChoices`.
- **Diff settings and review comments in the browser**, as T3 Code keeps its client settings.

## Not required

- **Live counts during a run**: a commit the agent makes mid-run shows once the run ends.
- **Hook output for the agent's own commits**: it shows in its transcript.
- **Tool-call diffs**: a Claude edit already shows its lines in the conversation.
- **Lazy diff data**: the daemon sends every file's lines; only drawing waits for the scroll.

## Safety

A Git action runs the Repo's hooks and, when they need it, its package install, as the operator with no sandbox
([ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md)): the checked-out branch's code runs on the operator's machine.
A push hook runs only after the operator approved its exact text, which leaves out the scripts it starts. A diff the
console reads runs no external diff or textconv program, so a file with a textconv shows as its raw lines, or as binary.
A branch name that starts with a dash is refused, and a checkout takes its name as a branch or a commit, never as a
file. The Diff panel's reads write nothing; opening a file runs the editor on a path inside the folder
only.

## Database

`push_hook_approvals (repo_id PK → repos ON DELETE CASCADE, digest)`: the latest approved digest per Repo.

## API

`POST /sessions/:id/git-actions`:

```json
{
  "action_id": "optional client id, echoed in progress",
  "action": "commit | push | create_pr | commit_push | commit_push_pr | pull",
  "repo_id": "an Opened Repo, optional",
  "message": "optional, at most 2000",
  "file_paths": ["optional, 1 to 5000"],
  "new_branch": false,
  "expected_branch": "optional",
  "pull_request": { "title": "", "description": "", "base_branch": "" }
}
```

200 `{ action, branch, commit: { sha, message, files } | null, pushed, pull_request: { number, url, created } | null,
pulled: { from, to } | null }`. Errors: 409 `invalid_state`, `branch_changed`, `push_hooks_unapproved`, `hook_failed`,
`branch_moved`; 502 `upstream_failed` for other git failures.

| Method and path | Body / query | Returns |
| --- | --- | --- |
| `POST /sessions/:id/commit` | `{ message?, new_branch? }` | 201 `{ sha, branch, message, files }` |
| `POST /sessions/:id/push` | | 200 `{ branch }` |
| `GET /sessions/:id/push-hooks` | `repo_id?` | `{ repo_id, digest, approved, files: [{ path, text }] } \| null` |
| `POST /repos/:id/push-hook-approvals` | `{ digest }` | 204; `invalid_state` when the hook changed |
| `GET /sessions/:id/pull-request` | `repo_id?` | adds `branch`, `ahead`, `behind`, `has_upstream`, `on_default_branch`, `host_supported` |
| `GET /sessions/:id/diff` | `source`, `repo_id`, `base`, `commit` (7 to 64 hex), `turn`, `from_turn`, `ignore_whitespace` | `SessionDiff` |
| `GET /sessions/:id/diff/commits` | `repo_id`, `base` | `{ base, commits: [{ sha, subject, committed_at }], truncated }` |
| `GET /sessions/:id/diff/refs` | `repo_id` | `{ automatic, head, choices: [{ label, local, remote }] }` |
| `POST /sessions/:id/open-folder` | `{ target, path?, repo_id?, editor?, line?, column? }` | 204 |

`SessionDiff`: `branch`, `base`, `additions`, `deletions`, `files` A to Z (`name`, `old_name`, `status`, `additions`,
`deletions`, `binary`, `lines`, `truncated`), `source`, `commit`, `turn`, `from_turn`, `truncated`. Diff errors: 400
`validation_failed` (a missing ref or commit, `turn` or `commit` not named), 404 `not_found` (an Opened Repo not on the
Session, no checkpoint), 409 `invalid_state` (no folder, a folder that is no git repository, a Session kind with no
diff), 502 `upstream_failed`.

WebSocket, server to client: `git_action.progressed` `{ session_id, action_id, repo_id, action, kind, phase, label,
stream, text, result }`; `session.git_changed` `{ session_id }`.

## UI

- **Session panel**: the Git actions row and menu, the progress card, the commit dialog with file ticks, the push hook
  dialog, the default-branch dialog, the counts, the Diff row with `+N −M`, a Git section per Opened Repo.
- **Diff panel**: as Behavior 18 to 32; toolbar labels Refresh, Expand all files / Collapse all files, Unified / Split,
  Wrap, ¶ Whitespace, Tests, Tree, ×.
- **Settings › Diffs**: the two sections of Behavior 33 and 34.

## Tests

- `backend/test/git-actions.test.ts`, `session-commit-push.test.ts`: 1, 3 to 13, 15, 16, 17.
- `backend/test/turn-checkpoints.test.ts`: 19, 21, 22, 24.
- `backend/test/git-safety.test.ts`: the daemon's own reads with hooks off.
- `frontend/e2e/git-actions.spec.ts`: 2, 3, 7, 9, 14, 15, 17. `diff-panel.spec.ts`, `workspace.spec.ts`: 18 to 33.

## Rejected

- **Committing with `--no-verify`**: a Repo's lint and format hooks never ran and CI was the first to find a broken
  commit.
- **Turn changes only in the conversation**: T3 Code puts them in the Diff pane's source picker.
- **Comments posted at once**: T3 Code batches them in the composer so they go in one message.
