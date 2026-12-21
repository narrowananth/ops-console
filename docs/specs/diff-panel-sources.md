# Diff panel sources

**Status:** shipped
**Design:** the Diff panel in the Session's right column (`design/ops-console-sidebar.html` shows only Changes). The
controls follow T3 Code's Diff pane (`apps/web/src/components/DiffPanel.tsx`, `docs/user/diffs.md`).

## Problem

The Diff panel showed one thing: the branch against where it forked from the default branch, and only once it changed
something. An operator could not see what one turn did, what is uncommitted, or one commit; could not compare with
another branch; and could not point the agent at lines. T3 Code's Diff pane does all of it, with split view, wrapping,
hiding whitespace and test files, a file tree, Find, and comments on picked lines that go to the agent in one message.

## Behavior

1. The Diff panel opens for any Session with a folder, `repo` or anonymous, from the Session panel's Diff row, the
   `/diff` command or `diff.toggle`, whatever the folder changes.
2. **Sources**, in one picker:
   - **Changes**: the branch against its base, committed or not, untracked files included. The base is Automatic (the
     default branch on origin when origin has it, else the local one) or a branch the operator picks.
   - **Uncommitted**: the working tree against HEAD, untracked files included; a repository with no commit compares with
     the empty tree.
   - **Latest turn** and **Turn n**, each with its time and counts: the turn's Turn checkpoint against the one before,
     its own files only (`turn-checkpoints` Behavior 4). A turn whose checkpoint is missing shows but cannot be picked.
   - **Commits**: the branch's own commits since it forked from its base, newest first, at most 100, each with its
     subject and age; "Showing latest 100 commits" past that, "No commits on this branch." with none. One commit shows
     against its first parent, a root commit against the empty tree. Picking the shown commit again goes back to
     Changes. Its short SHA links to the commit on the Repo's Git host.
3. A Session opens on the last of Changes, Uncommitted or Latest turn the operator picked; each Session keeps its own
   pick. A picked turn a rewind took away falls back to the latest turn.
4. **Repository picker**: a Session with Opened Repos picks, for the git sources, its own folder or one of them. Moving
   to another Repo drops the base and commit picked in the last one. Turns read the Session's own folder.
5. **Base picker**, on Changes: `head →` then Automatic and every local branch but the head, and every `origin` branch,
   marked Remote, or Remote only when no local one has its name. It searches as the operator types.
6. **Toolbar**: the totals; Refresh (git sources); Expand all files or Collapse all files; Unified or Split, which
   Settings › Diffs keeps too; Wrap; hide whitespace (`git diff -w`); hide test files, shown while the diff has test
   files, by T3 Code's path rules for tests and their mocks, fixtures and snapshots, a lockfile or generated file never
   counting; the file tree; Close. With every shown file hidden as a test the panel says how many and offers Show test
   files.
7. Each file shows its status letter, path, Copy path and counts. Clicking the path opens the file in the editor of the
   machine the daemon runs on, in the Session's folder or the Opened Repo's. Files start expanded or collapsed as
   Settings › Diffs says; each folds on its own per source, and a file the operator has not touched follows the
   setting.
8. The **file tree** lists the shown files by folder, single-child folders joined, folders first; a file picked there
   opens and scrolls into view.
9. **Find**: mod+f with the focus in the panel opens a find bar. It marks every match in the shown files, unfolds the
   files that hold one, and Enter and Shift+Enter move to the next and the previous match, which scrolls into view.
   Escape closes it.
10. **Review comments**: clicking a line number picks the line; shift-click or a drag down the numbers picks a range. A
    box under the range takes a comment: Comment (mod+Enter) adds the words, Quote sends the lines alone, Escape or
    Cancel drops it. Each comment shows under its line with Remove and waits as a chip above the composer with its file
    and range, `+12 to +15` when every line is added. Comments on any number of files and sources go with the next
    message, Steer and Queue included, each as a `<review_comment>` block after the operator's words with its section,
    file, range, words and the lines in a `diff` fence. A message the daemon refuses gives them back.
11. A diff cut at 1 MB says "This preview exceeds the size limit. Changes shown are incomplete."; a file cut at 3000
    lines says so under it; a binary file says it is not shown.
12. A folder that is not a git repository says diffs are unavailable; Turn sources with no turn say "No completed turns
    yet."; a source with nothing says "No net changes in this selection."
13. **Settings › Diffs**: diff layout (Unified, Split; default Unified), wrap long lines (on), hide whitespace changes
    (on), default file state (Collapsed), diff colors (Red & green, or Blue & orange for red-green color blindness), and
    Open Changes proactively (off). The toolbar's Wrap and hide whitespace last until the page reloads.
14. **Open Changes proactively**: when a turn ends having changed at least 3 files or 50 lines and the setting is on,
    the panel opens on Latest turn, unless the operator moved the right panel while the turn ran.
15. Must not regress: the Diff row's counts, the commit dialog's counts, resize and width, the Browser and Session
    panels sharing the column, the pull request page's own diffs.

## Settled

- **One read for every source**: `GET /sessions/:id/diff` with `source`; commits and refs have reads of their own.
- **Base refs**: `for-each-ref refs/heads refs/remotes/origin`, joined by name, as T3 Code's `buildBaseRefChoices`.
  T3 Code's per-row local or remote switch is two rows here, the remote one tagged.
- **Selection key**: lines are picked by their place in the file's diff; the range label numbers removed lines on the
  old side and the rest on the new, as T3 Code's.
- **Where comments live**: in this browser, per Session, beside its draft, through reloads, until sent or removed.
- **Settings**: kept in the browser, as T3 Code keeps its client settings.
- **Open in editor**: VS Code on the path when it is there; macOS opens it with the folder. A path that leaves the
  folder is refused.

## Not required

- **Tool-call diffs** (T3 Code's `tool-call` selection): a Claude edit already shows its lines in the conversation.
- **The workspace file viewer and image previews**: Ops Console has no file viewer; files open in the editor.
- **Multi-repo turn sections** (All repositories in a turn): Ops Console's checkpoints hold the Session's folder only
  (`turn-checkpoints`, Not required).
- **Lazy loading of file patches past the size limit**: git's own diff is read whole up to 3000 lines a file and 200
  untracked files; past those the panel says the diff is cut.
- **Open pull requests in T3 Code**, the other half of T3 Code's "Diffs & pull requests" settings: it belongs to the
  pull request pages.
- **Diff-specific remote file access** (`filesystem:write` scopes): remote devices reach the panel through the
  `sessions` Scope as before.

## Safety

The reads are git commands in the Session's folder or an Opened Repo's, which the Session already reaches; they write
nothing. Opening a file runs the editor on a path inside that folder only.

## API

### `GET /sessions/:id/diff`

Query: `source` (`branch` default, `uncommitted`, `commit`, `turn`), `repo_id` (an Opened Repo), `base` (a ref),
`commit` (7 to 64 hex), `turn` (≥ 1), `ignore_whitespace` (`true`). Answers `{ data: SessionDiff }`, which adds
`source`, `commit` (`{ sha, subject }` or null), `turn` and `truncated` to `07-workspace`'s.

| Status | Error code | When |
| ------ | ---------- | ---- |
| 400 | `validation_failed` | a base or commit the repository lacks; `turn` or `commit` missing for its source |
| 404 | `not_found` | no such Session, checkpoint, or Repo opened to the Session |
| 409 | `invalid_state` | a Session with no folder, or an anonymous folder that is not a git repository |
| 502 | `upstream_failed` | git refused |

### `GET /sessions/:id/diff/commits`

Query `repo_id`, `base`. `{ data: { base, commits: [{ sha, subject, committed_at }], truncated } }`, subjects cut at 300
characters.

### `GET /sessions/:id/diff/refs`

Query `repo_id`. `{ data: { automatic, head, choices: [{ label, local, remote }] } }`.

### `POST /sessions/:id/open-folder`

Body adds `path`, a file inside the folder, and `repo_id`. 400 for a path outside it.

## UI

As Behavior; the toolbar's labels: Refresh, Expand all files / Collapse all files, Unified / Split, Wrap, ¶ Whitespace,
Tests, Tree, ×. Settings › Diffs is a tab under Console.

## Rejected

- **Turn changes only in the conversation**: T3 Code puts them in the Diff pane's source picker.
- **Comments posted at once**: T3 Code batches them in the composer so they go in one message.

## Glossary

- **Diff source**, **Review comment** (new); **Session diff** (rewritten: any source, always openable).

## ADR

None: the panel reads what git and the Turn checkpoints (ADR 0017) already hold.

## Seams

- **Daemon + SQLite with real repositories**: 2, 4, 5, open in editor (`backend/test/turn-checkpoints.test.ts`).
- **Frontend (Playwright, mocked API)**: 1 to 14 (`frontend/e2e/diff-panel.spec.ts`, `workspace.spec.ts`).

## Out of scope

- Multi-repo Sessions (`multi-repo-sessions`).
