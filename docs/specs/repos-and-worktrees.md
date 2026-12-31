# Repos and Session worktrees

**Status:** current
**Screens:** Repos page (Add a repo, the Repo cards), New Session's workspace choice, the Session panel's branch chip and Repos list, the composer's `&` menu, the conversation's Setup card, the delete-Session dialog

The operator imports the git repositories on this machine, or clones one from a Git host, and each becomes a Repo that
Sessions run in. Every Session in a Repo gets a Session worktree of its own under the data folder, so Sessions on
different branches work at once and the operator's own folder keeps its branch and changes. A Repo's checked-in
Project file says how its worktrees are made and which Actions it has. A Session can open other Repos with `&name`, and
an Anonymous Session can move into a Repo with `join_repo`.

## Behavior

### Importing a Repo

1. Importing a path stores a Repo. A leading `~` is expanded and a path inside a repository resolves to its top folder.
   The name is the folder name. A path that does not exist or is in no git repository is `not_a_repo` ("Not a git
   repository"); an empty one is `validation_failed`.
2. A top folder already imported is `duplicate` ("`<name>` is already imported"). A folder removed with its Sessions kept
   imports again as the same Repo, under its old name and id, with host, slug and default branch read again, and its
   Sessions, Agent Reviews and agent comments come back.
3. The host comes from the `origin` URL, over HTTPS or SSH: `github.com` is `github`; `gitlab.com` is `gitlab`;
   `bitbucket.org`, `ssh.bitbucket.org` and `altssh.bitbucket.org` are `bitbucket`; `dev.azure.com`, `ssh.dev.azure.com`,
   `vs-ssh.visualstudio.com` and `*.visualstudio.com` are `azure_devops`; `codeberg.org` is `forgejo`. `remote_slug` is
   `owner/name` (GitLab `group/subgroup/name`, Azure DevOps `org/project/repo`). No `origin`, or any other server, is
   `local`. The default branch is `origin/HEAD`, else the current branch, else `main`.
4. Local folder opens the machine's folder dialog: macOS's (one or several folders), PowerShell's on Windows (one
   folder), zenity then kdialog on Linux. It answers paths and imports nothing itself; the page imports each in turn and
   lists each refused folder with its reason. Closing the dialog imports nothing. Linux with no display or neither
   program is `invalid_state`; a failed dialog is `upstream_failed`. The dialog gives up after 10 minutes.
5. A picked folder that is no repository imports every git repository in it, one level down and one more inside
   folders that are none, skipping hidden folders and `node_modules`. Only a folder whose `.git` is a folder counts. The
   folder's own Project file may leave some out with `ignoreRepositories`; the page names what it left out. None found
   is `not_a_repo` ("No git repository in that folder").
6. `POST /repos/new` makes a new repository in the Clone folder with a README and an "Initial commit" on `main`, imports
   it, and with `publish` publishes it (Behavior 13), answering `publish_error` when that failed.

### Cloning from a Git URL

7. The Clone folder is `clone_folder` of the `repos` setting: an absolute path (`/`, `C:\` or `\\server`), at most 1000
   characters, null until the operator picks one. With none, Clone & import is off and `POST /repos/clone` is
   `validation_failed` ("Choose a clone folder first"). Picking one saves it at once and affects only later clones.
8. Only `https` and `ssh` addresses clone: `https://host/owner/name`, `ssh://user@host[:port]/owner/name`,
   `git@host:owner/name.git`, and `host/owner/name`, read as `https://host/owner/name.git`. Refused with
   `validation_failed` before git runs: any other scheme, a local path, a leading `-`, a space, over 500 characters, no
   owner and name, and a password in the address, which the answer never repeats. `parseCloneAddress` in
   `shared/src/repos.ts` is shared by the page and the daemon.
9. The new folder is `name` (or the repository's name): letters, digits, dots, dashes and underscores, starting with a
   letter or digit, at most 100 characters. A folder or file already there is `duplicate` and is left alone.
10. The clone runs as the operator with prompts off (`GIT_TERMINAL_PROMPT=0`, ssh `BatchMode=yes` unless
    `GIT_SSH_COMMAND` is set), with hooks and `core.fsmonitor` off, at most 10 minutes. Progress goes out as
    `repo.clone_progressed` with a percent and phase. A failure on GitHub, GitLab, Bitbucket or Codeberg is tried once
    over the other protocol, with its own 10 minutes. A refused clone is `upstream_failed` "Could not clone: " and git's
    last line that is not progress.
11. Cancel (`DELETE /repos/clones/:clone_id`) kills git and deletes the folder; the answer is "Could not clone:
    Cancelled". Retry is offered after a failure or a cancel.

### The Repo list

12. `GET /repos` lists Repos pinned first, then by name, then path, with branch, dirty state and `missing` read from git:
    one status read per Repo, kept 10 seconds, 8 Repos at a time. A detached HEAD reads as the 7-character commit. A
    folder that is gone is `missing: true` with no branch. `GET /repos/:id` always reads git again.
13. Publish, on a `local` Repo with no `remote_slug`, runs `gh repo create <name> --private --source --remote origin
    --push` (10 minutes). A Repo that already has an `origin` is `invalid_state`; a refusal is `upstream_failed` "Not
    published to GitHub: " and `gh`'s last line.
14. `PATCH /repos/:id` takes `name`, `issue_tracker_url`, `color` (`#RRGGBB`), `icon` (an emoji or up to two letters, at
    most 8 characters), `pinned`, `hidden`, `group_name` (at most 60 characters, `""` clears it), `auto_pull` and
    `default_access_mode`. An empty body is refused. Pin and hide keep their first time. The name is a display name
    only.
15. Repo groups show as headings on the Repos page, with "Other Repos" for the ungrouped once any Repo has a group. The
    Sessions list leaves hidden Repos out of its Repo filter and can group Sessions under their Repo.
16. A Repo's `default_access_mode` is the Access mode of a new Session in it unless the request names one or the Managed
    policy locks the default Access mode, which also refuses a new value here with 409 `setting_locked`.
17. With `auto_pull`, after a background fetch that changed something, a Repo folder on its default branch with no
    changes (untracked files count) is moved with `merge --ff-only` to `origin/<default>`. Anything else is left.
18. Removing a Repo leaves the folder alone. With Sessions it needs `sessions=keep` or `sessions=delete`, else
    `repo_has_sessions`. Kept, the Repo and its Sessions leave every list and come back on import (Behavior 2). Deleted,
    the Sessions go with the Repo, refused with `session_busy` while one runs. Either way Services linked to it lose the
    link.
19. `GET /repos/:id/branches` reads git each time: local branches by newest commit with the current one marked, then
    the branches only `origin` has, as last fetched, marked `remote`, each with `has_open_pr` from the pull request list
    (none marked when the host fails). After answering it fetches `origin --prune` (8 s timeout) at most once a minute
    per Repo and sends `repo.branches_changed` when a branch came or went; the background fetch sends it too. A missing
    folder is `not_found`.

### Repo follows its host's owner

20. In the background, at start and when the list is read, at most once a minute, a Repo whose `origin` now names a known
    host takes that host and `owner/name`. A missing folder, or an `origin` on no known host, changes nothing. The
    folder's `origin` is never edited.
21. When an owner's pull request list holds a repository under an owner no imported Repo has, and exactly one imported
    Repo on that host has that repository name and no match in the list, that Repo takes the host's `owner/name`. Two
    candidates on either side map nothing. `origin_slug` keeps what `origin` last said, so the next read does not undo
    it, and a later change of `origin` is followed.
22. While `origin` and `remote_slug` differ (compared ignoring case), `Repo.origin_slug` holds `origin`'s and the card
    says "The Git host now calls this `<remote_slug>`. The folder's origin still says `<origin_slug>`."

### Project file and Actions

23. A Repo may hold `ops-console.json` at its top folder: JSON with comments, trailing commas and a byte-order mark
    allowed. Read keys: `$schema`, `iconPath`, `worktreeSparsePatternsPath`, `worktreeCopy` (at most 50), `ignoreRepositories`
    and `scripts` (at most 50). Other keys are ignored and listed in `unknown_keys`. A file that does not parse or breaks
    the schema is ignored whole, with its first error and place (`scripts[1].command: …`). A missing file changes
    nothing. The schema is published at `https://opsconsole.org/schema/ops-console.json`.
24. The file is read when needed and never watched: from the Session worktree for its Actions, from the commit a new
    worktree starts at when making one, and from the Repo folder for the Repos page.
25. An Action is a named command: a file script, or one of the Repo's own (`PUT /repos/:id/actions`, at most 50, names at
    most 60 characters). The Repo's own come first; a file script whose id matches one is left out. Each has `name`,
    `command`, `icon` (`play`, `test`, `lint`, `configure`, `build`, `debug`) and the flags `runOnWorktreeCreate`,
    `async`, `runOnSettle`, `stopOnSettle`, `previewUrl` and `autoOpenPreview`. Its id is the name in lowercase letters,
    digits and dashes, at most 24 characters (`script` when empty), with `-2` and on for repeats. Two Repo Actions whose
    names are equal ignoring case are `validation_failed`.
26. An Action runs as a Session process named after it, in the Session's worktree, from the Session panel's Actions list,
    the Terminals dock's script menu or the `script.<id>.run` keybinding, with `OPS_CONSOLE_PROJECT_ROOT`,
    `OPS_CONSOLE_WORKTREE_PATH`, `OPS_CONSOLE_SESSION_ID`, `NO_COLOR=1` and `FORCE_COLOR=0`. A `previewUrl` gives its
    terminal Open preview; `autoOpenPreview` opens it as the Action starts.
27. The Setup script, the first Action marked `runOnWorktreeCreate`, starts as a Session process when the console makes a
    Session worktree. With `async: false` the Session's first run waits for it to exit. A failed Setup script does not
    stop the run. The agent is told it started and its state. A Session made by `spawn_sessions` runs it only in Full
    access. PR Sessions, a pull request's Fix sessions, Verifications and Fixes run none.
28. The Settle script, the first Action marked `runOnSettle`, runs in the worktree when the Session settles, after the
    processes of Actions marked `stopOnSettle` stop. Settle scripts run one at a time across the console; one that exits
    0 leaves no terminal. Sessions that run no Setup script (27) run none from the Project file either; a Settle Action
    the operator made for the Repo runs for them too.
29. The Repo's icon is the file's `iconPath`, else the usual favicon places (`shared/src/project-file.ts`), else its Git
    host's mark: svg, ico, png, jpg, gif or webp, inside the Repo by its real path.

### Session worktrees

30. A Session in a Repo works in a Session worktree, `<data>/session-worktrees/<session id>`, or, with `workspace_mode:
    folder`, in the Repo folder itself. New Session defaults to the worktree.
31. A new Session's worktree is made at once with `git worktree add`, from the default branch as last fetched; the newest
    commits follow in a background pull. A worktree made later, when the first is gone, fetches first. Before each run
    the console fetches the default branch, and a clean Session on the default branch's detached HEAD moves to its
    newest commit.
32. On the default branch the worktree is detached at `origin/<default>` (or the local branch with no origin ref). On a
    branch the Repo folder holds it is detached at that branch, fast-forwarded to origin, and the Session keeps the
    branch's name. On a branch another Session's worktree holds it checks out with `--force`, so they share it. Any other
    branch checks out and is pulled. A branch missing locally is tracked from origin when there; when origin says no the
    Session moves to the default branch; when origin cannot be reached it fails with `upstream_failed`. A Session whose
    first worktree cannot be made is deleted.
33. With a Project file, a new worktree applies `worktreeSparsePatternsPath` as non-cone sparse patterns read from the
    starting commit (a missing file, or a path with `..`, fails it with `project_file_invalid`), runs `git submodule
    update --init --recursive` (a failure leaves the worktree and an Action Log row), and copies each `worktreeCopy` file
    from the Repo folder, skipping a missing one, one already there, `..` or absolute paths, and a file or target
    folder that is a link out of the Repo folder or the worktree. A Fix session copies none, since the pull request's
    branch wrote the list; the same goes for its side chats and for forks of either. When one needs such a file, `.env`
    for example, the operator copies it into the Session's worktree by hand, or opens a Session of their own on the
    branch.
34. While the worktree is made the conversation shows the Setup card ("Making the worktree", "Running the Setup
    script", "Worktree ready", "Setup failed", "Setup cancelled") with the script's last 8 lines and Cancel, from
    `worktree_setup.changed` and `GET /sessions/:id/worktree-setup`. The card is kept in memory only.
35. When a run in an idle or failed `repo` Session ends, the Session moves to the branch its worktree is on. A detached
    HEAD keeps the Session's branch. A run that worked outside the Session's folder never moves it.
36. Checking out a branch (`POST /sessions/:id/checkout`) moves the Session's worktree only. Uncommitted changes there are
    stashed first (`stashed: true`). `create` makes the new branch from the current one. A branch the Repo folder holds
    checks out detached, as in Behavior 32. Refused with `invalid_state` for a non-`repo` Session, while the Session is
    not idle or failed, and while another Session works in the Repo folder. Each git step writes an Action Log row of kind
    `git` first.
37. In Repo folder mode the Session makes no worktree: runs, processes, diff and Git actions use the Repo folder, its
    branch is the folder's, checkout stashes and checks out there, and deleting the Session leaves the folder.
38. `POST /sessions/:id/workspace` moves an idle Session between the modes. To the folder: the folder checks out the
    Session's branch (a dirty folder already on that branch is allowed), and the old worktree is detached and kept. To a
    worktree: the kept worktree is used as it is, or a new one is made on the Session's branch. The move is the composer's
    workspace dialog (`composer.workspace`, mod+shift+x).
39. Deleting a Session (`DELETE /sessions/:id?worktree=remove|keep`) removes its worktree unless `keep`, after its
    background pull ends. The folder is first renamed to a hidden sibling `.<name>.removing-<id>`, then git prunes and it
    is deleted. Branches and commits stay in the Repo. Opened Repo worktrees are removed even with `keep`.
    With the On Session delete rule on, Delete does not ask about the worktree, and one with uncommitted changes stays
    ([worktree-cleanup.md](worktree-cleanup.md), Behavior 13).

### Opened Repos

40. The operator opens another Repo by typing `&name` in a message: `&` at the start or after a space, a line break,
    `(`, `[`, `{`, a quote or a backtick, then the Repo's exact name. A dot belongs to the name when a name character or
    dot follows. `&&` and a `&` inside a word name nothing. Typing `&` opens a menu of the other imported Repos A to Z that
    are not missing and whose name can be tagged; the pick is a chip in the box and the sent message.
41. What the operator types in the message box of a `repo` or `anonymous` Session opens each Repo it tags, after the open
    ones, in the order typed, once, saved before the run starts and sent as `session.updated`. Every non-removed Repo with
    that exact name opens. Unknown names, a removed Repo and the Session's own are ignored. A Queued message and one
    steered into a turn open theirs on arrival; an edit of a Queued message opens the ones it adds. Only typed text tags a
    Repo: a `&name` in a cited passage, a picked element, a Session or pull request link, a Fix prompt, an approved plan,
    a message from another agent or from an MCP app, or the text a restart, Play, Retry or Resume sends opens none, nor
    does a PR Session or a job. The composer sends the typed part as `typed` when it adds text of its own to the message.
    Opened Repos live in `sessions.extra_repo_ids`.
42. The Session panel lists the Opened Repos A to Z with a close button; closing applies from the next run.
43. In worktree mode each Opened Repo gets `<data>/opened-repo-worktrees/<session id>/<repo id>`, detached at its
    default branch as last fetched, made before each run and on a Git action or status read for it. If it cannot be made
    the run uses the Repo's own folder and an Action Log row says why. A closed Opened Repo's worktree goes at the next
    sync if it is clean, else when the Session is deleted. In Repo folder mode and in an Anonymous Session the Repo's own
    folder is used.
44. From the next run, a chat run on the Claude agent adds each Opened Repo's folder as an additional folder, and the
    agent is told it may read, edit and run `git` there, and to commit there on its own branch. Verifications, Fixes, PR
    Session Rounds and read-only runs get none. The agent cannot open a Repo itself.

### Anonymous Session joins a Repo

45. An Anonymous Session works in `<data>/anonymous/<session id>`. Its `branch` is set by the console's own clone or
    checkout there. Deleting it deletes the folder.
46. In a run the operator started in an Anonymous Session no Alert made, the agent has `join_repo` (`{ repo }`) and is told
    to call it first when the operator names a repository or describes an issue in one. Matching ignores case, trailing
    slashes and `.git`, in order: a path equal to a Repo's or inside it, then `remote_slug` equal to the query or at its
    end, then the name or the query's last path part. The first tier with a match decides; two matches are `invalid_state`
    naming each as `name (folder)`; none is `not_found` with advice to clone it and ask the operator to import it.
47. A match moves the Session at once, in every Access mode, with no Approval, writing an Action Log row of kind `query`.
    It becomes a `repo` Session on the Repo's default branch. The run in progress ends; after it ends `done`, the console
    sends the next turn in the Session's worktree, telling the agent to make a branch, commit and call
    `open_pull_request`. A `repo` Session has no `join_repo`.

### Search in files

48. The command palette's Search the Repo's files looks for text in the files of a Session's folder, from two characters
    on, with match case, whole word and regular expression as options. It returns at most 200 lines, 20 from one file,
    each cut to 300 characters.

## Settled

- **Identity**: a Repo is its top folder. Two Repos may share a name.
- **Live, not stored**: branch, dirty state and the branch list are read from git.
- **Git without programs**: the daemon's own `git` reads run with `core.hooksPath=/dev/null` and
  `core.fsmonitor=false`, since runs write in these folders ([ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md)).
  Git actions are the exception ([git-and-diffs](git-and-diffs.md)).
- **No default clone folder**: a folder the operator did not choose would surprise them on disk.
- **https and ssh only, no password**: a password in the URL would be saved in `.git/config` and shown on screen.
- **Detached HEAD on the default branch**: git refuses a second worktree on a branch another one holds, and the Repo
  folder usually holds the default branch.
- **Shared branches**: Sessions on one branch share it (`--force`); two committing at once is the operator's to avoid.
- **Repo folder untouched by worktree Sessions**: a branch the operator's folder holds is never taken from it.
- **Project file read live**: every teammate's console reads the same file; nothing is imported into settings.
- **One Setup and one Settle script**: the first marked, as t3code runs one of each.
- **`&name` by the operator only**: the agent has no tool that opens a Repo, so text a run reads does not choose its
  folders.

## Not required

- **Dependencies in a new worktree**: untracked files are absent unless `worktreeCopy` lists them; the agent installs.
- **Live reload of the Project file**: an edit takes effect at the next read.
- **Clone of a private https repository without a credential helper**: the clone fails; the advice under it says what
  to do.
- **Scanning the machine for repositories**: the operator imports each.
- **Moving a joined Session back to anonymous**, and choosing its branch when joining.

## Safety

Importing reads git metadata only; the agent cannot import or remove a Repo. Clones, worktrees, Actions and Setup and
Settle scripts run in the daemon as the operator with no sandbox
([ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md)), with an Action Log row for each git step. `join_repo` writes
no file and runs no command. PR Sessions, a pull request's Fix sessions, Verifications and Fixes run no Project file
script. A PR Session and a Fix session copy no `worktreeCopy` file. A Session on any other branch copies the ones its
starting commit lists, a colleague's branch included, each checked by its real path. A branch name that starts with a
dash is refused, since git would read it as an option.

## Database

`backend/src/db/schema.ts` holds the columns. Not obvious from it:

- `repos.origin_slug`: what `origin` named at the last read; `remote_slug` may differ after Behavior 21.
- `repos.removed_at`: removed with Sessions kept; hidden until imported again.
- `repos.preferences` (JSON, only what is set): the Repo's own `actions` (an array), `color` (`#RRGGBB`), `icon` (an
  emoji or letters), `pinnedAt`, `hiddenAt`, `groupName`, `autoPull`, `defaultAccessMode` and `issueTrackerUrl`, as
  Behavior 14.
- A Repo's own model and effort are two of its Repo overrides (`settings-and-appearance.md`).
- `sessions.workspace_mode`: `worktree` (default) or `folder`. `sessions.extra_repo_ids`: JSON array of Opened Repo ids.
- `session_processes.action_id`, `role` (`setup` | `settle`), `stop_on_settle`, `preview_url`, `env`.
- `GitHost` enum (code only): `github`, `gitlab`, `bitbucket`, `azure_devops`, `forgejo`, `local`.

Worktree paths are not stored; they follow from the ids.

## API

`Repo`: every `repos` column but `removed_at`, plus `branch`, `dirty`, `missing`, `session_count`, `project_file`
(`status` `ok` | `missing` | `invalid`, `error`, `unknown_keys`, `script_count`, `scripts`, `icon_path`,
`sparse_patterns_path`, `ignore_repositories`, `worktree_copy`) and `actions`.

| Method and path | Body / query | Returns, errors |
| --- | --- | --- |
| `GET /repos` | | `Repo[]` (Behavior 12) |
| `GET /repos/:id` | | `Repo`; `not_found` |
| `POST /repos` | `{ path }` | 201 `Repo`; `not_a_repo`, `duplicate`, `validation_failed` |
| `POST /repos/pick-folder` | `{ multiple?, prompt? }` | `{ paths }`; `invalid_state`, `upstream_failed` |
| `POST /repos/folder-imports` | `{ path }` | `{ imported, ignored, skipped }`; `not_a_repo` |
| `POST /repos/clone` | `{ url, name?, clone_id? }` | 201 `Repo`; `validation_failed`, `duplicate`, `upstream_failed` |
| `DELETE /repos/clones/:clone_id` | | 204; `not_found` |
| `POST /repos/new` | `{ name, publish }` | `{ repo, publish_error }` |
| `POST /repos/:id/publish` | `{ name }` | `Repo`; `invalid_state`, `upstream_failed` |
| `GET /repos/browse` | `path` | `{ path, parent, entries: [{ name, path, repo }] }`, hidden folders left out; 400 relative, 404 none |
| `PATCH /repos/:id` | Behavior 14 | `Repo` |
| `DELETE /repos/:id` | `sessions=keep\|delete` | 204; `repo_has_sessions`, `session_busy` |
| `GET /repos/:id/branches` | | `{ name, current, remote, has_open_pr }[]`; `not_found` |
| `PUT /repos/:id/actions` | `{ actions: [...] }` | `Repo`; `validation_failed` |
| `GET /repos/:id/project-file`, `GET /repos/:id/icon` | | the text; the icon bytes; `not_found` |
| `GET /repos/:id/issue-tracker` | | the Repo's issue tracker |
| `GET /repos/:id/session-defaults`, `PUT` the same | `{ model, effort }` | the Repo's own model and effort for new Sessions; null inherits the Session defaults |
| `GET /project-search` | `session_id`, `q`, `case_sensitive`, `whole_word`, `regex` | Behavior 48 |
| `PATCH /settings` | `{ repos: { clone_folder } }` | the setting |
| `GET /sessions/:id/actions` | | the Actions read from the worktree, `meta.error` when invalid |
| `POST /sessions/:id/actions/:actionId/runs` | | the new Session process |
| `POST /sessions/:id/checkout` | `{ branch, create? }` | `{ session, stashed }`; `invalid_state`, `not_found`, `upstream_failed` |
| `POST /sessions/:id/workspace` | `{ mode }` | `Session`; `invalid_state` |
| `GET /sessions/:id/worktree-setup` | | the Setup card or null |
| `POST /sessions/:id/worktree-setup/cancel` | | the card; `invalid_state` with no script running |
| `DELETE /sessions/:id` | `worktree=remove\|keep` | 204 |

`POST /sessions` takes `repo_id`, `branch`, `from_origin`, `new_branch` and `workspace_mode`. `409
project_file_invalid`: the sparse pattern file is not in the starting commit.

WebSocket, server to client: `repo.branches_changed` `{ repo_id }`; `repo.clone_progressed` `{ clone_id, percent,
phase }`; `worktree_setup.changed` with the whole card (`session_id`, `state` `making` | `setup` | `done` | `failed` |
`cancelled`, `started_at`, `script`, `lines`, `error`); `session.updated` carries `branch`, `workspace_mode` and the
Opened Repos.

## UI

- **Repos page**: "Add a repo" with the Local folder tile ("Waiting for the folder dialog…" while open; "Imported
  `<name>` · branch `<branch>`" per import, then one line per refused folder) and the Git URL tile. The Git URL tile
  shows "Clones into …" or Choose a clone folder…, reads the host and `ssh` or `https` as typed ("read as" when
  completed), says why an address cannot clone, and while cloning shows the elapsed time, `<phase> N%`, Cancel, then
  the git line with advice for the common causes (`clone-advice.ts`), and Retry.
- **Imported repos**: cards, three across wide, four with the sidebar folded and at least 77.5rem, two medium, one
  narrow. A filter ("Filter by name, path or branch") and All N / Needs attention N (changes or a missing folder);
  empty notes "No repos match “q”." and "No repo needs attention.". A card shows the Repo icon, name, host, folder,
  branch, "uncommitted changes" or "folder missing" ("This folder is gone from the machine."), its Sessions, Publish on a
  local Repo, the moved-owner line, and Remove on hover with "Remove from the list?" or, with Sessions, "It has N
  Sessions. Kept ones come back when you import this folder again." and Keep Sessions, Delete Sessions, Cancel. Loading
  "Reading repos…"; error "Could not read repos:"; empty "No repos yet. Add one above.". The list order (`name`,
  `added`, `sessions`) is kept per browser.
- **Session panel**: the branch chip, its menu "Branches in <Repo>" A to Z with "open PR" marks and "New branch from
  current", disabled with "This Session is running." or "A Session in this Repo is running."; "Uncommitted changes were
  stashed." after a stash; the Actions list (with the invalid-file line); the Opened Repos list.
- **Composer**: the `&` menu and Repo chips; the workspace dialog.
- **Conversation**: the Setup card.
- **Delete dialog**: Delete worktree or Keep worktree for a `repo` Session, unless the On Session delete rule is on.

## Tests

- `backend/test/repos.test.ts`: 1 to 4, 12, 18 to 22.
- `backend/test/repos-clone.test.ts`, `clone-address.test.ts`: 6 to 11.
- `backend/test/repo-identity.test.ts`: 13 to 17, 33 (`worktreeCopy`), 39 (move aside), 10 (protocol fallback).
- `backend/test/repo-project-file.test.ts`: 5, 23 to 29, 33, 34.
- `backend/test/workspace.test.ts`: 30 to 32, 35, 36, 45.
- `backend/test/git-actions.test.ts`: 37, 38, 43.
- `backend/test/anonymous-joins-repo.test.ts`, `anonymous-session-folder.test.ts`: 45 to 47.
- `backend/test/run-options.test.ts`: 40, 41, 44. `session-delegation.test.ts`, `pr-actions.test.ts`: 41.
- `frontend/e2e/repos.spec.ts`: 4, 7, 10, 11, 22, the Repos UI. `repo-project-file.spec.ts`: 26.
  `workspace.spec.ts`: 30, 40 to 42. `git-actions.spec.ts`: 30, 34.

## Rejected

- **Duplicate check by name**: two folders may share a name.
- **Storing branch and dirty state**: they change with every checkout and edit in the operator's terminal.
- **Rewriting `origin` when the host owner moves**: it changes a repository's config unasked.
- **Mapping a moved Repo by commit**: needs the branch fetched, so quiet Repos stay unmapped.
- **Importing the Project file into settings** (t3code's way): every teammate would import again after each change.
- **A shared Repo folder for every Session**: two Sessions could not work on different branches at once.
- **Detaching the Repo's own folder**: it would move the operator's folder unasked.
