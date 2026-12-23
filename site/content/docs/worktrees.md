# Worktrees

Each Session in a Repo works in a git worktree of its own, so Sessions never step on each other or on your own checkout.

## Where a Session works

A new Session opens at once in a worktree under the data folder's `session-worktrees`, made from the default branch. The console fetches the default branch before each run, so the agent starts from the newest commit. Your own folder keeps its branch and its changes.

- A Session on the default branch works on a detached HEAD at its newest commit, since your own folder may hold the branch.
- A Session on another branch checks it out, moved forward to origin when it is behind.
- Switching a Session's branch moves only its worktree.

When the agent makes a branch, the Session follows it once the run ends. The Session panel shows the branch, its added and removed lines, and the pull requests the Session opened.

The branches the console makes, as when a commit moves work off the default branch, start with `ops/`. Submodules are checked out recursively.

You can also start a Session in the Repo's own folder: pick Repo folder under Works in when you start it. It then works on your checkout, on the branch it has.

## Deleting a Session

Deleting a Session in a Repo asks about its worktree: Delete worktree removes the folder now, Keep worktree leaves it on disk. The branch and its commits stay in the Repo either way.

To shape how worktrees are made (sparse checkouts, ignored files copied in), see [Project file and Actions](/docs/project-file/).
