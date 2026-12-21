# Turn checkpoints

**Status:** shipped
**Design:** Session page: the conversation's prompt actions, the Edit from here question, the delete question and the
composer's revert note. No screen in `design/ops-console.html` shows Edit from here; it follows T3 Code's
(`docs/user/composer.md`).

## Problem

An operator who lets the agent run for a few turns and then sees it went wrong three prompts back has no way back. Edit
and Delete reach only the last prompt, and only Claude Code's own file rewind puts files back: it misses what the agent
changed through the shell, and Codex and Cursor Sessions get no edit or delete at all. T3 Code snapshots the worktree
after every turn into hidden git refs and can take the conversation and the files back to any turn ("Edit from here");
Ops Console does the same, with the same refusals.

## Behavior

1. After every turn of a Session that takes messages, run in the Session's own folder, the console saves a Turn
   checkpoint: the whole folder, tracked and untracked files but not ignored ones, as a git commit whose parent is
   HEAD, under `refs/ops-console/checkpoints/<session id>/<n>`. `n` counts the Session's turns; 0 is the folder before
   the first turn, saved when the first turn starts. The branch, HEAD, the index and the files stay as they were.
2. A folder that matches HEAD exactly (nothing staged, changed or untracked) is saved from HEAD's tree without staging
   any file.
3. A folder that is not the top of a git repository, or a save git refuses, leaves the turn's checkpoint `missing`. The
   turn runs and ends as before; only file restore to that point is lost.
4. Each checkpoint keeps its turn's own files with lines added and removed against the checkpoint before it. A turn in
   which HEAD moved leaves out what a pull, merge or rebase brought in (T3 Code's authored paths). The turn's files are
   those uncommitted at its start or end, those of commits HEAD left behind, and those of commits made since the last
   checkpoint that no fetch brought in. A commit counts as fetched when a remote-tracking ref's reflog since then shows
   a fetch (not a push) delivering it and no branch or HEAD reflog shows it made here. Merges are read with remerge
   diffs; git older than 2.36 reads them as dense combined diffs plus every path two parents changed.
   `GET /sessions/:id/checkpoints` lists the checkpoints oldest first, with why Revert files too is refused in the
   Session, and `GET /sessions/:id/checkpoints/:n/diff` gives the patch.
5. The next turn does not start before the last turn's checkpoint is saved, so a queued message's edits never land in
   the checkpoint of the turn before it.
6. **Edit from here** on any sent prompt, while no run is going, rewinds the conversation to just before that prompt
   and puts the prompt back in the composer: its words, files, skill and picked elements. The operator picks **Revert
   and keep changes**, which leaves the files, or **Revert files too**, which puts the folder back as the checkpoint
   before that prompt held it, including edits the operator made since. Later turns and their checkpoints are gone; the
   next message is turn `n` again.
7. Edit of the last prompt and Delete of the last prompt rewind the same way. Delete asks with a **Revert files too**
   box, ticked when the prompt has a checkpoint before it; Edit's Revert and rerun puts the files back when it can. The
   note above the composer names the files put back with their line counts, or says the files were left.
8. Refused, with nothing changed, conversation or files:
   - a run is going in the Session (`session_busy`);
   - the Session has run in two conversation stores (ADR 0014);
   - Revert files too, when the checkpoint before the prompt is missing;
   - Revert files too, when another Session works in a folder inside this Session's folder, or holding it: "File
     restore needs a folder only this Session works in."
9. Claude Code and the harness agents rewind by cutting the transcript before the prompt, as Delete did. Codex rewinds
   its thread with the app-server's `thread/revert`, before the turn that holds the prompt. Cursor, whose ACP has no
   rewind, drops the turns the console recorded from the prompt on, and its Cursor session; the next turn starts a new
   session with the kept turns handed over (T3 Code's ACP agents). The conversation rewinds first; a rewind the agent
   refuses fails the request with the files untouched.
10. Files in another Repo opened to the Session are not in its checkpoints and stay as they are; the response and the
    note name those Repos.
11. Fork from this response, in a Repo Session, copies the source's checkpoints up to that response to the new
    Session, refs and rows. The fork's own turns follow on from them.
12. Deleting a Session deletes its checkpoint rows and refs.
13. Must not regress: send, queue, stop, retry, warm start, fork of Claude transcripts, the Diff panel, commit and push.
    A checkpoint never moves a branch, and the commits never reach a remote: `refs/ops-console/` is not pushed.

## Settled

- **Turn**: one run of the Session in its own folder, retries and account moves included. A run in a Scratch copy or
  in a Session that takes no messages has no checkpoint.
- **Ordinal**: `n` per Session, from 0. A rewind deletes the rows and refs at and after the prompt's turn.
- **Which prompt a turn holds**: after the turn, the newest prompt in the Session's conversation store; kept on the row
  as `message_id`.
- **Capture**: a temporary index file, `read-tree HEAD`, `add -A`, `write-tree`, `commit-tree -p HEAD`, `update-ref`;
  hooks and fsmonitor off, as every daemon `git` call. Clean fast path: `commit-tree HEAD^{tree} -p HEAD`.
- **Restore**: `restore --source <commit> --worktree --staged -- .`, then `clean -fd -- .`, then the index back to HEAD.
  Ignored files stay. HEAD does not move: commits the agent made after the checkpoint stay, with the files back as
  uncommitted changes.
- **Authored paths**: T3 Code's `listAuthoredPaths`, read when the checkpoint is saved. HEAD's own reflog is read only
  while the turn made at most 200 commits; without readable reflogs every commit stays the turn's own.
- **Refusal order**: busy, two stores, unknown prompt, checkpoint, shared folder; then the conversation; then the
  files.
- **Codex rewind**: `thread/read` finds the turn holding the prompt's user message; `thread/revert` with that turn as
  `beforeTurnId`. The method is taken from T3 Code's generated bindings, which support Codex 0.153 and later; the
  console pins 0.178.0.
- **Cursor rewind**: the recorded turns from the prompt's `created_at` on are deleted and `cursor_session_id` cleared.
  The Session's Cursor turns show whether or not a Cursor session is open.
- **Shared folder**: the Session's folder against every other Session's folder and Opened Repo folders; one inside the
  other counts.
- **Fork**: Repo Sessions only; an Anonymous Session's fork gets an empty folder, a different repository.

## Not required

- **Agent edits apart from operator edits in a turn's diff**: T3 Code does not tell them apart either; the diff is
  checkpoint to checkpoint, without what a fetch brought in.
- **Snapshots of Opened Repos**: T3 Code's multi-repo rewind restores each repository it snapshotted. Ops Console's
  Opened Repos are the operator's own folders, which the console does not snapshot; they are named in the response and
  left as they are (Behavior 10).
- **Recreating a removed worktree on rewind**: the Session's worktree is made before each run already.
- **A lock against a git command the operator runs in the folder during a restore**: git's own index lock refuses one
  of the two.

## Safety

The daemon, not the agent, writes refs under `refs/ops-console/checkpoints/` and, on Revert files too, the Session's
own folder. Each write is a git command in the Session's folder, logged to the Action Log as the operator's. Nothing is
pushed or fetched. The agent's reach is unchanged.

## Database

```sql
CREATE TABLE session_checkpoints (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,          -- 0: before the first turn; n: after turn n
  message_id TEXT,                   -- the prompt turn n began with, in the agent's store; null for 0
  status TEXT NOT NULL,              -- ready | missing
  commit_sha TEXT,                   -- null when missing
  files TEXT NOT NULL DEFAULT '[]',  -- JSON [{path, additions, deletions}] against checkpoint n-1, the turn's own
  created_at TEXT NOT NULL,
  CHECK (status IN ('ready', 'missing'))
);
CREATE UNIQUE INDEX session_checkpoints_ordinal ON session_checkpoints (session_id, ordinal);
```

No existing rows: a Session's first checkpoint is taken at its next turn.

## API

### Common

`SessionCheckpoint`:

```json
{
  "ordinal": 2,
  "message_id": "b1f…",
  "status": "ready",
  "files": [{ "path": "src/a.ts", "additions": 3, "deletions": 1 }],
  "additions": 3,
  "deletions": 1,
  "created_at": "2026-12-21T10:00:00.000Z"
}
```

`Reverted`, the files a rewind put back, null when it left them:

```json
{ "files": ["src/a.ts"], "insertions": 3, "deletions": 1 }
```

`unrestored`: names of Opened Repos whose files stayed.

| Status | Error code | When |
| ------ | ---------- | ---- |
| 404 | `not_found` | no such Session, prompt or checkpoint |
| 409 | `session_busy` | the Session's run is going |
| 409 | `invalid_state` | two stores; no checkpoint before the prompt; shared folder; a kind that takes no messages |
| 502 | `upstream_failed` | the agent or git refused the rewind |

### `GET /sessions/:id/checkpoints`

`{ data: SessionCheckpoint[], meta: { files_restore_refused: string | null } }`, oldest first.
`files_restore_refused` is the shared-folder message while another Session works in this one's folder, else null.

### `GET /sessions/:id/checkpoints/:ordinal/diff`

`{ data: { ordinal, patch, truncated } }`: the patch from checkpoint `ordinal - 1` to `ordinal`, cut at 1 MB. 404 when
either checkpoint is missing. The Diff panel reads a turn through `GET /sessions/:id/diff?source=turn` instead
(`diff-panel-sources`).

### `POST /sessions/:id/messages/:message_id/rewind`

Body `{ restore_files: boolean }`. 200 `{ data: { reverted, unrestored } }`. Any prompt of the Session.

### `POST /sessions/:id/messages/:message_id/edit`

Body adds `restore_files` (default: when they can). Response `{ message_id, reverted, unrestored }`.

### `DELETE /sessions/:id/messages/:message_id`

Query `restore_files` (default: when they can). Response `{ reverted, unrestored }`.

## UI

- Each sent prompt, while no run is going and the agent can rewind, shows **Edit from here**. It opens a question:
  **Revert and keep changes**, **Revert files too**, Cancel. Revert files too is disabled, with why, when the prompt
  has no checkpoint before it or another Session works in the folder. A refusal shows in the question. On success the
  prompt's text, files, skill and elements go into the composer and the note shows what happened.
- The last prompt's pencil is **Edit**: the edit box in place, whose Revert and rerun puts files back when a checkpoint
  before the prompt holds them.
- The delete question has a **Revert files too** box, ticked when the prompt has a checkpoint before it, disabled with
  why otherwise.
- Every agent's Sessions show Edit, Delete and Edit from here.

## Rejected

- **Claude Code's own file rewind**: sees only its edit tools, not shell writes, and only on Claude Code.
- **Edit from here sends the prompt again at once**: T3 Code returns it to the composer so the operator can change it.
- **Branch commits for checkpoints**: would move the operator's branch and show in `git log`.
- **No rewind on Cursor**: ACP cannot rewind, but the console holds Cursor's turns, so a new session with the kept ones
  does what T3 Code does for ACP agents.
- **A commit counts as fetched when any `origin` branch holds it**: simpler, but a commit the turn made and pushed
  would leave its turn; T3 Code reads the fetch from the reflogs.

## Glossary

- **Turn checkpoint**, **Edit from here** (new); **Delete prompt** (Revert files too).

## ADR

- **ADR 0017**, Turn checkpoints in hidden git refs (new).
- **ADR 0011** rewritten: Codex rewinds its thread with `thread/revert`; edit and delete are offered on Codex.
- **ADR 0013** rewritten: Cursor rewinds by dropping its recorded turns and its ACP session.
- **ADR 0014** rewritten: files go back from checkpoints; the two-store refusal stays, now also for Edit from here.

## Seams

- **Checkpoint git (unit, real repositories)**: 1, 2, 3, 4 (pulls left out), restore of 6, 13
  (`backend/test/checkpoint-git.test.ts`).
- **Daemon + SQLite with the fake SDK and the fake `cursor-agent`**: 1, 4, 5, 6, 7, 8, 9, 11, 12
  (`backend/test/turn-checkpoints.test.ts`, `cursor-driver.test.ts`, `agent-sessions.test.ts`).
- **Frontend (Playwright, mocked API)**: the UI items under 6 and 7 (`frontend/e2e/diff-panel.spec.ts`,
  `workspace.spec.ts`).

## Out of scope

- The Diff panel's sources and controls: `diff-panel-sources`.
- Fork of Codex threads: still refused (ADR 0014).
- Rewind of Opened Repos.
