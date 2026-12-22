# Delegation, history import and turn history

**Status:** shipped
**Design:** Sessions page: the transcript, Batch card, Diff panel and Session panel; Welcome and Import history pages

## Problem

An agent that starts Spawned Sessions could not follow them. It got no result back, could not wait for one, stop one or
answer its question, and could not message another Session. The operator who had worked in Claude Code or Codex before
the console had to start over, because those conversations stayed in the CLIs' own stores. Inside a Session, the
operator could not see the agent's todo list, a background shell's output while it ran, or what a subagent did. The
Diff panel showed one turn at a time, of the Session's own folder only, and Revert files too left every Opened Repo as
it was.

## Behavior

1. `spawn_sessions` takes a Spawn role per entry and starts at most 8 Spawned Sessions per call. The role shapes the
   task each one gets: Implementation changes code and opens a pull request; Research, Review and Test change nothing
   and report.
2. When a Spawned Session's run ends, its last reply is kept as its result, masked and cut. The result reaches the
   starting Session as a message marked with its sender, unless a wait or a status read already gave it to the agent.
   A message to an idle starting Session starts its turn.
3. `session_status` reads the starting Session's Spawned Sessions (all, or those named): state, branch, pull request,
   open question and result. Reading a result delivers it.
4. `wait_for_sessions` returns once every named Spawned Session has finished, one asks a question or needs the
   operator, the timeout passes (600 s by default, at most 1,800 s) or the run stops. A timeout stops nothing.
5. `cancel_sessions` stops the named Spawned Sessions' runs and drops their queued messages; the Sessions, their
   results and branches stay.
6. A Spawned Session's Agent question reaches the starting Session too. Its agent may answer it with
   `answer_session_question`, except a question asking for a secret, which only the operator answers. An Approval
   waits on the operator.
7. `send_to_session` sends a message to any Session, marked as from the sender. `auto` steers a running turn or starts
   an idle Session; `queue` waits for the running turn. A Session cannot message one whose Access mode allows more than
   its own.
8. The Batch card shows each Spawned Session's role, its result once its run ends and whether the starting agent has
   read it, with Stop per run and Stop all. A message from another Session reads "From Session" with a link to it.
9. Claude Code's `TodoWrite` and Codex's plan updates become a todo list part. The latest list stays above the
   composer; folded, it names the step in progress. Mod+Alt+T shows or hides it.
10. A background shell shows its output while it runs, read from the task's output file, and after it ends, from the
    transcript. A workflow's progress reports draw its phases and agents.
11. Each subagent in a turn's row has a Transcript button. It opens what the subagent was told, did and handed back,
    read from the file Claude Code keeps beside the conversation, read again every 2 s while the subagent works.
12. Welcome, on a fresh console, finds the folders Claude Code and Codex worked in and imports them as Repos, with
    their conversations as Sessions that resume where they left off. The CLIs' files are copied, never changed.
13. Import history lists every past conversation in a git folder, filtered by agent and searched by title, folder or
    branch, and imports the picked ones, each into its folder's Repo. A conversation imported once shows its Session
    and cannot be picked again. The command palette opens the page.
14. Every turn saves a Turn checkpoint of each Opened Repo at the Session's ordinal, in a hidden ref of that Repo. A
    Repo opened since the last turn gets the checkpoint that turn ended on, so its next turn has a before. A folder
    that is not a repository's top, or a save git refuses, leaves a `missing` checkpoint.
15. Revert files too puts the Session's folder back, then each Opened Repo whose checkpoint at the same turn is ready
    and whose folder no other Session works in. Its files count as `<repo>/<path>`. The note names the Opened Repos
    left as they are.
16. Turn changes in the Diff panel read one turn, or a range from an earlier turn up to the shown one, from the
    checkpoint before the range's first turn. The files are those the range's checkpoints list. The Repository picker
    works on Turn changes too and reads the Opened Repo's own checkpoints; a turn with none there cannot be picked.
17. In the Session's own folder, each turn in the Diff source list says how many files its Opened Repos changed.
18. Deleting a Session deletes its checkpoint refs in its own Repo and in each Opened Repo it still has. A rewind drops
    the Opened Repos' checkpoints from the rewound turn on, with their refs.

## Settled

- **Result delivery**: one of a wait, a status read or the report message; `spawn_delivered_at` keeps the starting agent
  from getting it twice.
- **Spawn limit**: 8 Spawned Sessions working at once per call.
- **Access between Sessions**: a message may go only to a Session whose Access mode allows no more than the sender's.
- **Opened Repo checkpoint ordinal**: the Session's own, so one turn number reads every folder.
- **Range order**: `from_turn` at or before `turn`; one turn when left out.

## Not required

- **Checkpoints of a Repo closed to the Session**: its refs stay, unused, until the Repo goes.
- **A range across a missing checkpoint**: the diff reads from the checkpoint before the first turn to the last one;
  a turn in between with no checkpoint is not checked.
- **Codex subagent transcripts**: only Claude Code keeps one per subagent.

## Safety

The delegation tools reach only the Sessions the calling Session started, except `send_to_session`, which is held to
the Access mode rule above. A Session's agent never answers a secret question or an Approval for another. Restoring an
Opened Repo writes only its folder for this Session, and only where no other Session works in it. Import reads the CLIs'
stores and writes only the console's data directory. A result is masked like any stored secret (ADR 0004).

## Database

```sql
ALTER TABLE sessions ADD spawn_role text;         -- SpawnRole; null for any Session not spawned
ALTER TABLE sessions ADD spawn_result text;       -- the last reply when its run ended, masked and cut
ALTER TABLE sessions ADD spawn_result_at text;
ALTER TABLE sessions ADD spawn_delivered_at text; -- when the starting agent got that result

CREATE TABLE opened_repo_checkpoints (
  id text PRIMARY KEY NOT NULL,
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  repo_id text NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  ordinal integer NOT NULL,                       -- the Session's own Turn checkpoint ordinal
  status text NOT NULL CHECK (status IN ('ready', 'missing')),
  commit_sha text,                                -- null when missing
  files text NOT NULL DEFAULT '[]',               -- JSON [{ path, additions, deletions }] against the one before
  created_at text NOT NULL
);
CREATE UNIQUE INDEX opened_repo_checkpoints_ordinal ON opened_repo_checkpoints (session_id, repo_id, ordinal);

CREATE TABLE imported_sessions (
  id text PRIMARY KEY NOT NULL,
  agent text NOT NULL CHECK (agent IN ('claude', 'codex')),
  native_id text NOT NULL,                        -- Claude Code's session id, Codex's thread id
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  imported_at text NOT NULL
);
CREATE UNIQUE INDEX imported_sessions_native ON imported_sessions (agent, native_id);
```

Existing rows: Sessions get nulls; no checkpoints are made for past turns.

## API

### `GET /sessions/:id/checkpoints`

Each checkpoint gains `repos`:

```json
{ "repo_id": "r2", "status": "ready", "files": [{ "path": "a.ts", "additions": 1, "deletions": 0 }], "additions": 1, "deletions": 0 }
```

### `GET /sessions/:id/diff`

`source=turn` takes `repo_id` and `from_turn` (an integer of 1 or more). The body gains `from_turn`, null for one turn.

| Status | Error code         | When                                         |
| ------ | ------------------ | -------------------------------------------- |
| 400    | `validation_failed` | `from_turn` after `turn`                     |
| 404    | `not_found`        | no checkpoint there, or the Repo is not opened to the Session |

### `POST /sessions/:id/messages/:message_id/rewind`

`unrestored` names the Opened Repos left as they are: no ready checkpoint at that turn, or another Session works in
them. `reverted.files` lists an Opened Repo's files as `<repo>/<path>`.

### `GET /sessions/:id/subagents/:agent_id/messages`

A subagent's own transcript as messages; `agent_id` is letters, digits, `_` and `-`.

### `GET /welcome`, `POST /welcome/complete`, `GET /welcome/past-work`, `POST /welcome/import`, `POST /welcome/import-conversations`

Welcome's state, marking it done, the past work found, importing whole folders and importing picked conversations.
Settings scope.

## UI

- **Batch card**: role, result, read or not, Stop and Stop all.
- **Transcript**: "From Session" messages, the todo list part, background shell output, workflow progress, a Transcript
  button per subagent.
- **Todo list** above the composer, Mod+Alt+T.
- **Diff panel**: a Turn range picker beside the Diff source while it shows a turn; the Repository picker on Turn changes.
- **Welcome** and **Import history** pages; the palette's Import history.

## Rejected

- **One checkpoint holding every folder**: the Opened Repos are other repositories, and a commit lives in one.
- **Polling tools for the agent**: a result arrives as a message, so the agent ends its turn instead of polling.

## Glossary

- **Spawn role**, **Spawned Session result**, **Session-to-Session message**, **Todo list**, **Imported conversation**
  added; **Turn checkpoint**, **Edit from here**, **Diff source**, **Spawned Session** and **Batch card** changed.
