# Git actions, workspaces and Repo identity

**Status:** shipped
**Design:** Session panel (`design/ops-console-sidebar.html`): the Commit, push & PR row becomes the Git actions row,
with a progress card under it. Repos page: the Repo card gains Look and Defaults. Sessions list: a Group by Repo choice.

## Problem

The console commits with `--no-verify`, so a Repo's lint and format hooks never run on its own commits, and the host's
CI is the first to say a commit is broken. Commit, push and opening a pull request are three clicks with no word on
what runs or how long it takes, there is no Pull and no ahead or behind count, and the console only commits every
changed file. Every Session gets a worktree even when the operator wants the agent in their own folder, a Repo opened
with `&name` is worked on in the operator's folder with no commit or push from the console, and new branches always
start with `ops/`. On the Repos side, a Repo has no colour or icon of its own, Repos cannot be pinned, hidden or
grouped, and the Sessions list cannot show Sessions under their Repo.

## Behavior

### Git actions

1. A Git action is one of Commit, Push, Create PR, Commit & push, Commit, push & PR, and Pull, run by the daemon as the
   operator in a Session's checkout: its Session worktree, its Repo folder in Repo folder mode, or an Opened Repo's
   worktree. Each step writes an Action Log row before it runs.
2. The Session panel's Git actions row runs the next useful action in one click and lists the others in its menu. With
   uncommitted files it is Commit, push & PR, or Commit & push when the branch has an open pull request, or Commit
   alone when the branch is behind origin. With no uncommitted files it is Pull when the branch is behind, Push when it
   is ahead and has a pull request, Push & create PR when it is ahead with none, Create PR when the branch has commits
   its base lacks and none is open, and otherwise disabled with the reason. A branch that is both ahead and behind
   says so and offers Pull first.
3. Commit and the chains that start with it open the commit dialog. It lists the uncommitted files, each ticked; the
   operator unticks the ones to leave out. The message is optional: a blank one is written by the Text generator, or
   from the file names. The dialog's button names the chain (Commit, Commit & push, Commit, push & PR).
4. Commit, push & PR writes the pull request's title and description the way Create PR's form does (the Text
   generator, or the branch's commits) and opens it without stopping for the form. Create PR from the menu keeps the
   form.
5. A commit runs the Repo's own git hooks (`pre-commit`, `prepare-commit-msg`, `commit-msg`, `post-commit`), from the
   folder `core.hooksPath` names or `.git/hooks`. Their output streams to the progress card line by line. A hook that
   fails stops the action: nothing is committed, the card shows the hook's output and the failure, and the error says
   which step failed.
6. Before a commit whose hooks need the Repo's packages, the console installs them: when the checkout has a
   `package.json`, no `node_modules`, and uses husky, lint-staged, lefthook, simple-git-hooks or commitlint (or has a
   `.husky` folder). It picks the package manager from `packageManager` in `package.json`, else the lockfile (pnpm,
   Yarn, Bun, npm), and streams the install's output. A failed install stops the action with its output.
7. A push runs the Repo's `pre-push` hook only once the operator approved that hook's exact text for the Repo. A push
   that would run an unapproved or changed hook stops before anything runs, with `push_hooks_unapproved`; the Session
   panel shows the hook's files and their text and offers Approve and push. The approval is kept by the SHA-256 of the
   files' text, so one changed byte asks again.
8. A push is never forced. A branch that moved on origin is rebased onto it and pushed again, as Pull request opening
   does. The push and Create PR on the Repo's default branch are refused; Commit, Commit & push and Commit, push & PR on
   it offer to move the work to a new branch first, named by the Branch naming rule, and run the same action there.
9. A request may name `expected_branch`. When the checkout is on another branch by the time the action runs, it stops
   with `branch_changed` and nothing runs.
10. Pull fetches the branch from origin and moves the checkout forward when that is a fast-forward. A diverged branch,
    or uncommitted changes git cannot carry, stop it with git's reason and leave the checkout as it was. Pull runs no
    hooks.
11. A Git action is refused while the Session runs, and, for a checkout another Session also works in (Repo folder
    mode), while that Session runs.
12. While an action runs, the progress card under the row shows the step (Installing packages, Committing, Running
    hooks, Pushing, Opening the pull request, Pulling), the hook output and the elapsed time. It ends with the result
    and a next step: Open PR for a pull request, Push or Create PR when that is what is left. The card stays until the
    operator closes it or runs another action. A reload mid-action shows the result once the action ends.
13. The Session panel shows the branch's ahead and behind counts against its branch on origin, as last fetched. They
    change after every Git action, after each run, and after the background fetch, without a reload
    (`session.git_changed`).

### Branch naming

14. Settings › Worktrees has Branch naming: a prefix (`ops/` by default; empty for none), or Semantic, which picks
    `feat/`, `fix/`, `docs/`, `chore/` or `refactor/` from the commit message's type or first word. Commit on new
    branch and the default-branch move use it.

### Workspace mode

15. A Session in a Repo works in a Session worktree (the default) or in the Repo folder. New Session has the choice
    beside the branch; a Repo's Defaults set which one it starts with.
16. A Session in Repo folder mode makes no worktree. Its runs, processes, diff and Git actions use the Repo folder, its
    branch is the branch the folder has checked out, switching its branch checks out in the folder, and deleting it
    leaves the folder alone.
17. The Session panel moves a Session between the two. Moving needs an idle Session and a clean source checkout; it
    says so otherwise. Moving to the Repo folder checks out the Session's branch there (the folder must be clean) and
    leaves the old worktree for Worktree cleanup. Moving to a worktree makes one on the Session's branch.

### Opened Repos

18. In a Session in worktree mode, a Repo opened with `&name` gets a worktree of its own for that Session, made at the
    newest commit of its default branch before the next run. The run works there instead of the operator's folder.
19. The Session panel shows a Git section for each Opened Repo: its branch, its counts and its own Git actions row,
    with commit, push and Create PR there. The agent's `open_pull_request` still opens for the Session's own Repo.
20. Closing an Opened Repo, or deleting the Session, removes its worktree; its branch and commits stay in the Repo.

### Repos

21. A Repo has a colour and an icon (a monogram by default, an emoji, or the Project file's icon), set from the Repo
    card's Look menu, shown on its badge in the Sessions list and on the Repo card.
22. A Repo can be pinned (it sorts first), hidden (left out of New Session and the Sessions list's Repo filter) and put
    in a Repo group, a name several Repos share. The Repos page lists groups as headings; the Sessions list can group
    Sessions under their Repo, and Repos under their Repo group.
23. A Repo's Defaults set New Session's workspace mode and Access mode for it.
24. A Repo with Auto-pull on has its folder moved forward to origin's default branch after each background fetch, when
    the folder is on the default branch with no changes. Anything else leaves the folder as it is.
25. A local Repo with no `origin` can be published from its card: a private GitHub repository through `gh`, set as
    `origin` and pushed.
26. A Clone shows git's progress as a percentage, can be cancelled from the Repos page, and offers Retry after a
    failure. An https address that fails to clone is tried once over ssh, and an ssh one over https.
27. A Session worktree that Worktree cleanup or a Session's deletion removes is first moved aside under the data folder
    and then deleted, so a removal cut short leaves no half-deleted worktree in place.
28. A Repo's Project file may list `worktreeCopy`: ignored files, such as `.env`, copied from the Repo folder into each
    new Session worktree. A missing file is skipped.
29. When the console makes a Session worktree, the conversation shows a Setup card: making the worktree, then the Setup
    script, with its last lines and a Cancel that stops the Setup script.

## Settled

- **Hooks are the Repo's**: Git actions run the hooks the checkout's git would run, with the operator's environment.
  The daemon's other `git` reads still turn hooks off.
- **Push hooks are approved by content**: one approval per Repo, the latest digest. A Repo whose hook changes asks again.
- **No install without hooks that need it**: a Repo with no hook tooling never gets an install from a Git action.
- **Ahead and behind**: against `origin/<branch>` as last fetched; reading them never fetches.
- **PR Sessions**: the Address comments commit of a PR Session keeps skipping hooks; it is the agent's commit on
  someone's pull request and its Round already runs the checks.
- **Opened Repo worktrees** live under the data folder beside the Session's own, one per Opened Repo, on a detached HEAD
  at the default branch until a Git action or the agent makes a branch.

## Not required

- **Copy-on-write worktree cache**: worktrees are made with `git worktree add`; making one takes as long as a checkout.
- **Live status without an action**: a commit the agent makes mid-run shows in the counts once the run ends.
- **Hook output for the agent's own commits**: those run in the agent's shell and show in its transcript.

## Safety

A Git action runs the Repo's hooks and, when they need it, the Repo's package install, as the operator with no
sandbox ([ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md)): the code of the checked-out branch runs on the
operator's machine, as it does when the agent runs the tests. A push hook runs only after the operator approved its
exact text. Hook and install output is masked as every Session process's output is.

## Database

```sql
CREATE TABLE push_hook_approvals (
  repo_id text PRIMARY KEY NOT NULL REFERENCES repos(id) ON DELETE cascade,
  digest text NOT NULL, -- SHA-256 over the pre-push hook files' paths and text
  approved_at text NOT NULL
);
ALTER TABLE sessions ADD workspace_mode text DEFAULT 'worktree' NOT NULL; -- 'worktree' | 'folder'
ALTER TABLE repos ADD color text;          -- a theme accent name; null for the default
ALTER TABLE repos ADD icon text;           -- an emoji, or null for the monogram
ALTER TABLE repos ADD pinned_at text;
ALTER TABLE repos ADD hidden_at text;
ALTER TABLE repos ADD group_name text;
ALTER TABLE repos ADD auto_pull integer DEFAULT false NOT NULL;
ALTER TABLE repos ADD default_workspace_mode text;  -- null: worktree
ALTER TABLE repos ADD default_access_mode text;     -- null: the console's default
```

Existing Sessions keep worktree mode.

## API

### `POST /sessions/:id/git-actions`

```json
{
  "action_id": "client id, echoed in progress events",
  "action": "commit | push | create_pr | commit_push | commit_push_pr | pull",
  "repo_id": "an Opened Repo; omitted for the Session's own",
  "message": "optional commit message",
  "file_paths": ["optional; omitted commits every change"],
  "new_branch": false,
  "expected_branch": "optional",
  "pull_request": { "title": "", "description": "", "base_branch": "" }
}
```

200 `{ data: { action, branch, commit: { sha, message, files } | null, pushed, pull_request: { number, url, created } | null, pulled: { from, to } | null } }`.

| Status | Error code | When |
| ------ | ---------- | ---- |
| 409 | `invalid_state` | the Session runs, nothing to commit, the default branch, no Git host |
| 409 | `branch_changed` | the checkout is not on `expected_branch` |
| 409 | `push_hooks_unapproved` | the push would run a hook the operator has not approved |
| 409 | `hook_failed` | a hook or the package install failed |
| 409 | `branch_moved` | origin moved and the rebase conflicts |

`POST /sessions/:id/commit` and `POST /sessions/:id/push` run the same steps.

### `GET /sessions/:id/push-hooks?repo_id=`

`{ data: { digest, approved, files: [{ path, text }] } | null }`: the pre-push hook a push would run.

### `POST /repos/:id/push-hook-approvals`

Body `{ digest }`. 204. 409 `invalid_state` when the hook changed since it was read.

### `GET /sessions/:id/pull-request?repo_id=`

Adds `branch`, `ahead`, `behind`, `has_upstream` and `on_default_branch`; `repo_id` reads an Opened Repo's checkout.

### `POST /sessions/:id/workspace`

Body `{ mode: "worktree" | "folder" }`. 200 with the Session.

### `POST /sessions`

Takes `workspace_mode`; the Repo's default when omitted. `Session` carries `workspace_mode`.

### `PATCH /repos/:id`

Takes `color`, `icon`, `pinned`, `hidden`, `group_name`, `auto_pull`, `default_workspace_mode` and
`default_access_mode`; `Repo` carries them.

### `POST /repos/:id/publish`

Body `{ name }`. 200 with the Repo.

### `POST /repos/clone`

Takes `clone_id`; `DELETE /repos/clones/:clone_id` cancels it.

### WebSocket `git_action.progressed`

Server to client: `{ session_id, action_id, repo_id, kind: "started" | "phase" | "output" | "finished" | "failed", phase, label, stream, text }`.

### WebSocket `session.git_changed`

Server to client: `{ session_id }` after a Git action, a run's end, and a background fetch of its Repo.

### WebSocket `repo.clone_progressed`

Server to client: `{ clone_id, percent, phase }`.

### WebSocket `worktree_setup.changed`

Server to client: `{ session_id, state: "making" | "setup" | "done" | "failed" | "cancelled", lines }`.

## UI

- Session panel: the Git actions row with its menu, the progress card, the commit dialog with file ticks, the push hook
  approval dialog, the default-branch dialog, the ahead and behind counts, a Git section per Opened Repo, and Move to
  Repo folder or Move to worktree.
- New Session: Worktree or Repo folder beside the branch.
- Conversation: the Setup card while a worktree is made.
- Repos page: the Repo card's Look (colour, icon), Pin, Hide, Group, Defaults, Auto-pull and Publish; clone progress,
  Cancel and Retry; Repo groups as headings.
- Sessions list: Group by Repo.
- Settings › Worktrees: Branch naming.

## Glossary

- **Git action**: the console's commit, push, Pull request opening or pull for a Session's checkout, alone or chained.
- **Push hook approval**: the operator's OK for a Repo's `pre-push` hook as its text is now.
- **Workspace mode**: where a Session in a Repo works: its Session worktree or the Repo folder.
- **Opened Repo worktree**: the worktree a Session in worktree mode gets for an Opened Repo.
- **Branch naming**: the prefix rule for the branches the console makes.
- **Repo group**: a name several Repos share, shown as one heading.
- **Auto-pull**: a Repo's choice to move its clean folder forward to origin's default branch after each fetch.

## Seams

- **Daemon** (`backend/test/git-actions.test.ts`, `backend/test/session-commit-push.test.ts`): 1, 3-11, 13, 14.
- **Daemon** (`backend/test/git-actions.test.ts`, Workspace mode and Opened Repos): 15-20.
- **Daemon** (`backend/test/repo-identity.test.ts`): 21-25.
- **Browser** (`frontend/e2e/git-actions.spec.ts`): 2, 3, 7, 8, 12-15, 17, 19, 21, 22, 26, 29.

## Out of scope

- Other Git hosts and their wording (merge request): the hosts slice.
- Draft and labelled pull requests, PR templates: the hosts slice.
