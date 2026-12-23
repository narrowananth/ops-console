# Session worktrees detach where the Repo folder holds the branch, and share branches

A Session worktree on the default branch, or on a branch the Repo's own folder holds, starts on a detached HEAD at that branch's commit and keeps the branch's name. A branch another Session's worktree holds is shared (`git worktree add --force`).

## Consequences

The operator's own folder is never checked out or moved. Several Sessions can work on one pull request's branch. Two Sessions committing on one branch at once can leave the older worktree with stale files; that is the operator's to avoid.

## Considered Options

- **One shared Repo folder**: it lost because Sessions saw each other's branches and changes.
- **Detach the operator's folder**: it lost because it moves the operator's own checkout under them.
