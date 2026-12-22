# Worktrees

Each Session in a Repo works in a git worktree of its own, so Sessions never step on each other or on your own checkout.

## Where a Session works

A new Session opens at once in a worktree under the data folder's `session-worktrees`, made from the default branch. The console fetches the default branch before each run, so the agent starts from the newest commit. Your own folder keeps its branch and its changes.

- A Session on the default branch works on a detached HEAD at its newest commit, since your own folder may hold the branch.
- A Session on another branch checks it out, moved forward to origin when it is behind.
- Switching a Session's branch moves only its worktree.

When the agent makes a branch, the Session follows it once the run ends. The Session panel shows the branch, its added and removed lines, and the pull requests the Session opened.

Deleting a Session removes its worktree, or keeps it as you answer or as the cleanup rules say. The branch and its commits stay in the Repo.

To shape how worktrees are made (submodules, sparse checkouts, your own commands), see [Project file and Actions](/docs/project-file/).

## Cleanup

Old worktrees take disk space. Settings › Worktrees has rules that remove them. Every rule starts off.

| Rule | Removes a worktree when |
| ---- | ----------------------- |
| Inactive | The Session has had no activity for the days you set |
| Settled | The Session settled at least the days you set ago |
| Merged | A pull request of the Session merged, and the worktree has nothing after it |
| Unchanged | The Session is settled or archived and has no commits beyond the default branch |
| Delete worktrees with deleted Sessions | The Session was deleted |

Each Repo takes Inherit (the Settings rules), Off, or Custom rules of its own, from its card.

A matched worktree is kept when its Session has a run, a queued message or a question going, a process running, a rebase or merge in progress, or local changes. What counts as local changes is your pick: Uncommitted changes (the default), Edited tracked files, or Any local files.

The console sweeps once at start and then every hour. Settings › Storage & privacy › Cleanup rules has Delete now, and a report of the last sweep: what went, what stayed and why, and how much space came back. A folder no Session uses is listed but never removed.

A removed worktree comes back by itself at the Session's next run, process, commit or push. Ignored files, such as installed packages and `.env`, are not there, as in any new worktree.
