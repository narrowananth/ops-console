# Repos and pull requests

A Repo is a git repository on your machine that Sessions work in. This page covers adding Repos, the worktree each Session gets, the Diff panel, commits, and reviewing pull requests.

## Add a Repo

Open Repos in the sidebar.

- **Local folder**: press Choose folder… and pick one or more folders. A folder that is not a repository imports every repository one level down.
- **Git URL**: press Choose a clone folder… once, paste the address and press Clone & import. The console clones with your own git login over `https` or `ssh`.

The console reads the Git host from the `origin` remote: GitHub, GitLab or Bitbucket. Any other remote makes a local Repo. Rename changes only the name the console shows; Remove takes the Repo off the list and leaves the folder alone.

## Project file

`ops-console.json` at the top of a Repo, checked in like any file, gives the Repo its Actions and shapes its worktrees. A Repo without it works as before.

```json
{
  "$schema": "https://opsconsole.org/schema/ops-console.json",
  "scripts": [
    { "name": "Install", "command": "pnpm install", "runOnWorktreeCreate": true },
    { "name": "Dev", "command": "pnpm dev", "previewUrl": "http://localhost:5173", "stopOnSettle": true }
  ],
  "worktreeCopy": [".env"]
}
```

| Key | Does |
| --- | ---- |
| `scripts` | Actions: named commands you run from the Session panel or the Terminals script menu |
| `runOnWorktreeCreate` | Makes an Action the Setup script, run in each new Session worktree |
| `runOnSettle`, `stopOnSettle` | Run an Action, or stop its process, when the Session settles |
| `previewUrl` | Opens the address in the Browser panel |
| `worktreeCopy` | Ignored files, such as `.env`, copied into each new worktree |
| `worktreeSparsePatternsPath` | A file of sparse-checkout patterns for new worktrees |
| `iconPath` | The Repo's icon |

An editor checks the file against the [schema](/schema/ops-console.json). A file that does not parse is ignored, and the Repo card shows the first error.

## Worktrees

Each Session in a Repo works in a git worktree under the data folder's `session-worktrees`, so Sessions never step on each other or on your checkout. The console fetches the default branch before each run, so the agent starts from the newest commit.

- A Session on the default branch works on a detached HEAD.
- A Session on another branch checks that branch out.
- When the agent makes a branch, the Session follows it. Branches the console makes start with `ops/`.

To work on your own checkout instead, pick Repo folder under Works in when you start the Session. Deleting a Session asks whether to delete its worktree; the branch and its commits stay either way.

## Diffs

Press Diff in the Session panel, type `/diff`, or press `mod+d`.

| Source | Shows |
| ------ | ----- |
| Changes | The branch against its base, committed or not |
| Uncommitted | The working tree against HEAD |
| Latest turn, Turn n | One turn's own changes |
| Commits | The branch's own commits, newest first |

Click a line number, or drag down several, type a comment and press Comment. Comments wait above the composer and go to the agent with your next message. Settings › Diffs & pull requests sets the layout, wrapping, whitespace and colours.

## Commit, push and open a pull request

The Session panel's split button does the next step:

1. **Commit** while files are uncommitted. A blank message gets one from the file names.
2. **Create PR** when the branch has commits its base lacks and no open pull request.
3. **Push** otherwise.

Push never forces. Commits run the Repo's own git hooks, and the agent is told never to skip them. Create PR, `/pr`, or asking the agent to "open a PR" opens the pull request with your sign-in on the GitHub, GitLab or Bitbucket Connector. The Session panel lists the pull requests the Session opened, with their state and checks.

## Review pull requests

Connect your Git host in Integrations and import the repository. The Pull requests page groups pull requests by what you do next: Changes requested, Checks failing, To review, Waiting on review, Ready to merge, and Merged or closed.

| Button | The agent |
| ------ | --------- |
| Review PR | Reads the change and may run the tests. The console posts each finding on its line and one summary comment |
| Check replies | Checks each reply against the code. The console posts the verdicts and resolves the fixed threads |
| Address comments | Changes the code for the comments you ticked. The console commits, pushes, replies and resolves |

All of this runs in the pull request's one PR Session, so the agent remembers earlier rounds. Delete the PR Session to start fresh.

Approve or Request changes on a teammate's pull request. Merge stays off until a reviewer approves and while the branch conflicts with its base, and always asks you to confirm.
