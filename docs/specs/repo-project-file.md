# Repo project file

**Status:** shipped
**Design:** none. The Repo card gains a line about the file and an Actions dialog, the Session panel an Actions
section, the Terminals dock's script menu a group for the file, and Settings › Worktrees a Submodules and a Worktree
layout section.

## Problem

Each new Session worktree is a fresh checkout. Every time, the operator or the agent installs packages, copies a `.env`
and starts the dev server by hand before anything runs. A team wants to write those steps once, in the repository, so
every teammate's console and every Session runs them the same way: a setup step when the worktree is made, a clean-up
step when the Session settles, a dev server whose address opens in the Browser panel, and the worktree checked out the
way the repository needs (sparse, with or without submodules, or laid out by its own script). t3code does this with a
checked-in `t3.json`; the console reads the same keys from `ops-console.json`.

## Behavior

### The file

1. A Repo may hold `ops-console.json` at its top folder, checked in like any file. Its keys are t3code's `t3.json`
   keys: `$schema`, `iconPath`, `worktreeSubmodules`, `worktreeSparsePatternsPath`, `ignoreRepositories`,
   `worktreeLayout` and `scripts`.
2. The file is JSON. Comments (`//` and `/* */`), trailing commas and a byte-order mark are accepted. Keys the console
   does not read are ignored, and the Repo card names them.
3. A file that does not parse, or whose values break the schema, is ignored as a whole. The Repo card shows
   "ops-console.json is invalid" with the first error and its place in the file (`scripts[1].command: …`); the Session
   panel's Actions and the Terminals menu say the same.
4. A missing file changes nothing.
5. The console reads the file each time it needs it and watches nothing: from the Session worktree for that Session's
   Actions, from the commit a worktree starts at when it makes one, and from the Repo's own folder for the Repos page.
6. The console publishes the file's JSON Schema at `https://opsconsole.org/schema/ops-console.json`, so an editor checks
   the file once it names that address in `$schema`.

### Actions

7. An Action is a named shell command of a Repo: one of the file's `scripts` (at most 50), or one the operator keeps for
   the Repo in the console from the Repo card's Actions dialog. The Repo's own come first; a file script whose name
   gives the same id as one of them is left out. Each has a `name`, a `command`, an `icon` (`play` by default, `test`,
   `lint`, `configure`, `build` or `debug`) and t3code's flags: `runOnWorktreeCreate`, `async`, `runOnSettle`,
   `stopOnSettle`, `previewUrl` and `autoOpenPreview`.
8. An Action's id comes from its name: lowercase letters, digits and dashes, at most 24 characters. Two Repo Actions
   whose names differ only in case are refused.
9. The operator runs an Action from the Session panel's Actions list, from the Terminals dock's script menu, where the
   Actions come first under "Repo actions" and "ops-console.json", or with a keybinding on `script.<id>.run`. Settings ›
   Keybindings lists a row for each Action of each Repo. An Action runs as a Session process named after it, in the
   Session's worktree, as the operator, in the login environment Session processes get, with
   `OPS_CONSOLE_PROJECT_ROOT` (the Repo's folder), `OPS_CONSOLE_WORKTREE_PATH`, `OPS_CONSOLE_SESSION_ID`, `NO_COLOR=1`
   and `FORCE_COLOR=0`. Its output is masked as every Session process's is.
10. An Action with a `previewUrl` shows Open preview on its terminal, which opens the address in the Session's Browser
    panel. With `autoOpenPreview` the console opens it as the Action starts.

### Setup and Settle scripts

11. The Setup script is the first Action marked `runOnWorktreeCreate`, as t3code runs one. When the console makes a
    Session worktree, for a new Session or again after Worktree cleanup took it, the Setup script starts as a Session
    process. With `async` true (the default) the Session's first run starts at once; with `async: false` the run waits
    for the script to exit. A failed Setup script does not stop the run.
12. The Settle script is the first Action marked `runOnSettle`. When a Session settles, by the operator or by
    auto-settle, the processes its Actions started with `stopOnSettle` stop, then the Settle script runs in the
    worktree. Settle scripts run one at a time across the console. One that exits 0 leaves no terminal; one that fails
    stays in the Terminals dock for the operator.
13. The agent of a chat run is told the Setup script started for its worktree and its state, so it does not run it again
    or start a second dev server.
14. A Session an agent started with `spawn_sessions` runs the Setup script only in Full access, as t3code skips
    agent-initiated worktrees below Full access.

### Worktrees

15. `worktreeSparsePatternsPath` names a file of git sparse-checkout patterns (non-cone) in the Repo. A new worktree then
    checks out only what the patterns match. Both files are read from the commit the worktree starts at; a pattern file
    that commit lacks fails the worktree with that reason, and a path with `..` counts as missing.
16. `worktreeSubmodules` says how a new worktree fills submodules: `recursive`, `top-level` or `none`. The value comes
    from the first that sets it: the Repo's own choice, this machine's (Settings › Worktrees › Submodules), the file,
    then `recursive`. Settings › Worktrees shows each Repo's value and where it comes from. A submodule checkout that
    fails leaves the worktree as it is, with an Action Log row; `git submodule update --init` in the Session's folder
    finishes it.
17. `worktreeLayout.create` makes the Session worktree in place of the console. It runs in the Repo's folder with
    `OPS_CONSOLE_PROJECT_ROOT`, `OPS_CONSOLE_WORKTREE_ROOT`, `OPS_CONSOLE_WORKTREE_PROJECT_PATH` (the Session's folder),
    `OPS_CONSOLE_WORKTREE_BRANCH`, `OPS_CONSOLE_WORKTREE_BASE` and `OPS_CONSOLE_WORKTREE_REPOSITORIES`, one command per
    Repo at a time, for at most ten minutes. What it leaves must be a git worktree of the Repo on the Session's branch
    (detached is allowed for a Session on the default branch); a clone or another branch is refused and the folder is
    taken away. `worktreeLayout.remove` runs before the console removes a Session worktree, on delete or in Worktree
    cleanup; its failure does not stop the removal.
18. A layout command runs only once the operator approved its exact text on this machine, from the Repo card or
    Settings › Worktrees › Worktree layout. One changed character asks again. Until then a Session in that Repo does not
    start: + New says so and opens the commands to approve. No agent tool approves, and a Session an agent started runs
    the layout only in Full access.

### Repos

19. The Repo card shows "ops-console.json: N scripts" with View, which opens the file in the Viewer, and the Repo's
    icon: the file's `iconPath`, then the usual places t3code looks (`favicon.svg`, `public/favicon.ico` and the rest),
    else its Git host's mark. An icon is a file inside the Repo; a link out of it is not followed.
20. Picking a folder that is no repository in Add a repo imports every git repository in it, one level down and one
    more inside folders that are none. The folder's own `ops-console.json` may leave some out with
    `ignoreRepositories`; the page names what it left out.

### Where it does not apply

21. A PR Session, an Alert's Verification and its Fix run no Setup script. A PR Session's worktree holds pull request
    code (ADR 0002).

### What must not regress

22. A Repo without the file behaves as before: the script menu, worktree creation and the Repos page stay as they were.

## Settled

- **Name and keys**: `ops-console.json`, t3code's camelCase keys, one file at the Repo's top folder.
- **Live file, plus the Repo's own Actions**: the console reads the file each time rather than importing it into
  settings, and keeps the operator's own Actions per Repo beside it.
- **No model, effort or Access mode defaults**: `t3.json` has none (operator decision, 2026-12-22).
- **One Setup and one Settle script**: the first marked, as t3code runs one of each.
- **Precedence for Submodules**: Repo, machine, file, built in.
- **Approval by hash**: the SHA-256 of the exact command text, per Repo and kind, in `layout_command_approvals`.

## Not required

- **Managed policy's switch for layout commands** (t3code's `worktreeLayoutCommands`): managed policy belongs to its own
  change; until it lands, the per-machine approval is the only gate.
- **`defaultThreadEnvMode`**: every `repo` Session works in a worktree of its own, so there is no local mode to default.
- **Fast worktree checkout and a worktree location setting**: Labs and per-machine options of t3code outside this file.
- **Live reload**: an edit to the file takes effect the next time the console reads it.

## Safety

The daemon runs a Repo's Actions as the operator in a Session worktree, as Session processes, with an Action Log row for
each layout command and each git step. The agent gains no tool: it can already edit the file and start processes; a
change it makes takes effect at the next read. Layout commands, which run before any worktree exists, need the
operator's approval of their exact text. A Session an agent started runs the Setup script and the layout only in Full
access. PR Sessions, Verifications and Fixes run none of it.

## Database

```sql
ALTER TABLE repos ADD actions text;              -- JSON array of the Repo's own Actions
ALTER TABLE repos ADD worktree_submodules text;  -- the Repo's own choice; null inherits
CREATE TABLE layout_command_approvals (
  repo_id text NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  kind text NOT NULL,                            -- create | remove
  command_hash text NOT NULL,                    -- SHA-256 of the exact command text
  approved_at text NOT NULL,
  PRIMARY KEY (repo_id, kind)
);
ALTER TABLE session_processes ADD env text;                -- JSON variables beside the login environment
ALTER TABLE session_processes ADD action_id text;
ALTER TABLE session_processes ADD role text;               -- setup | settle
ALTER TABLE session_processes ADD stop_on_settle integer NOT NULL DEFAULT false;
ALTER TABLE session_processes ADD preview_url text;
```

No existing row changes.

## API

### `GET /repos`, `GET /repos/:id`

Each Repo gains `project_file` (`status` `ok` | `missing` | `invalid`, `error`, `unknown_keys`, `script_count`,
`scripts`, `icon_path`, `worktree_submodules`, `sparse_patterns_path`, `ignore_repositories`, `layout` with each
command's `kind`, `command` and `approved`), `actions` (the Repo's own) and `worktree_submodules` (its own choice or
null).

### `PATCH /repos/:id`

Takes `worktree_submodules`: `recursive`, `top-level`, `none` or `inherit`.

### `PUT /repos/:id/actions`

`{ "actions": [ { "name", "command", "icon", "run_on_worktree_create", "async", "run_on_settle", "stop_on_settle",
"preview_url", "auto_open_preview" } ] }` replaces the Repo's own Actions. Two names that differ only in case: 400
`validation_failed`.

### `GET /repos/:id/project-file`, `GET /repos/:id/icon`

The file's text for the Viewer, and the icon's bytes; 404 `not_found` when there is none.

### `POST /repos/:id/layout-approvals`, `DELETE /repos/:id/layout-approvals/:kind`

`{ "kind": "create", "command": "<exact text>" }` approves; 409 `invalid_state` when the file holds other text now.

### `POST /repos/folder-imports`

`{ "path" }` imports the repositories in a folder that is none; answers `imported`, `ignored` and `skipped`.

### `GET /sessions/:id/actions`, `POST /sessions/:id/actions/:actionId/runs`

The Session Repo's Actions read from its worktree, with `meta.error` for an invalid file; and a run, answering the new
Session process. `GET /sessions/:id/scripts` lists the Actions first (ids `action:<id>`, with `icon`) and
`action_error`. A Session process carries `action_id`, `role`, `preview_url` and `stop_on_settle`.

### Errors

| Status | Error code | When |
| ------ | ---------- | ---- |
| 409 | `layout_approval_required` | the Repo's layout command waits for approval |
| 409 | `project_file_invalid` | the sparse pattern file is not in the commit |
| 502 | `upstream_failed` | a layout command failed or left no worktree of the Repo |

## UI

- **Repo card**: the file line with View and Actions, the invalid line, unknown keys, and "needs your approval" with
  Review. The Actions dialog lists the Repo's own Actions (add, edit, delete) and the file's, read-only.
- **Session panel**: an Actions section; each row runs its Action and opens the Terminals.
- **Terminals dock**: the Actions first in the script menu with their icons; Open preview on an Action's terminal.
- **Settings › Worktrees**: Submodules for this machine and per Repo with the tier each value comes from; Worktree
  layout with Review for each Repo that has one.
- **Settings › Keybindings**: a row for each Action's `script.<id>.run`.
- **+ New**: a layout that waits for approval offers Review the commands.

## Rejected

- **Import the file into settings** (t3code's way): every teammate would import by hand after each change.
- **Every create script runs**: t3code runs one Setup script; one keeps the order of work plain.

## Glossary

- **Project file**: a Repo's checked-in `ops-console.json`.
- **Action**: a named command of a Repo, from its Project file or kept for it in the console, run as a Session process.
- **Setup script**, **Settle script**: the first Action marked to run when a worktree is made, or when the Session
  settles.
- **Worktree layout**: the Project file's own commands that make and remove a Session worktree, run once the operator
  approves their exact text.
