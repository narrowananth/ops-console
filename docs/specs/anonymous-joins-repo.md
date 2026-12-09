# Anonymous Session joins a Repo

**Status:** shipped
**Design:** none, no screen changes.

## Problem

An Anonymous Session works in an empty folder of its own. When the operator names a Repo in it and describes an issue,
the agent has no Repo to work in: its folder is empty, and the pull request tool exists only inside an imported Repo.
The agent could only clone a copy that never reached the Repo's branches and pull requests.

## Behavior

1. An Anonymous Session's agent is told it has no Repo and to call `join_repo` first when the operator names a
   repository, a service or a folder, or describes an issue in one.
2. `join_repo` takes the Repo's name, its path or its Git URL (`https://`, `git@host:` or `owner/name`). A path, or a
   folder inside it, beats a Git URL, and a Git URL beats a name. A name that two imported Repos share is refused,
   naming both, and the agent asks which one.
3. A call that matches no imported Repo is refused. The agent is told to clone the repository into its
   folder when it is on a Git host, and to tell the operator to import the Repo for branches and pull requests.
4. A match moves the Session at once, in every Access mode, with no Approval. The call is an Action Log row.
5. The move turns the Session into a `repo` Session on that Repo, on its default branch. The run
   in progress ends with the agent's one line, and the console starts the next turn at once in the Session's own
   worktree of the Repo (`session-worktrees`), with the conversation so far. That turn tells the agent to work on a new branch (`git switch -c`), commit (the repo's hooks
   run and must pass) and call `open_pull_request` when done; the console pushes the branch and
   opens the pull request at once, with no Approval (ADR 0002). A Repo with no Git host the console can open on has
   no such tool; the agent says so and leaves the commit on its branch. From then on the Session has a branch, the Changes panel, commit hooks and the pull request
   button like any `repo` Session, and it shows its Repo, not "No Repo", in the Sessions list.
6. The tool is offered only in a run the operator started, in an Anonymous Session no Alert made. A Verification and a
   Fix keep working in their own clone.
7. A Session that already has a Repo cannot call it again.

## Not required

- **Choosing the branch when joining**: the Session starts from the Repo's default branch. The agent makes a branch
  like any `repo` Session.
- **Importing a Repo from a Git URL**: the operator imports it on Repos; until then the agent works in a clone.
- **Moving a Session back to anonymous.**

## Safety

Joining changes the Session's working folder, so the Session's later work is the same as a `repo` Session's, under its
Access mode ([ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md)). Joining writes no file and runs no command.

## Seams

- **Daemon** (`backend/test/anonymous-joins-repo.test.ts`): 1 to 7.
