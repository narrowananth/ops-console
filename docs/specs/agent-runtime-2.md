# Agent runtime, round 2

**Status:** shipped
**Design:** none. The changes sit in existing screens: the Model, effort and access pill, the `$` skill menu, Settings › Accounts and Settings › Text generation, the question panel, the Manage panel of an MCP Server, and the pull request view.

## Problem

The operator runs Sessions on several agent programs and accounts, and the console fell behind what those programs do on their own. The model picker stopped at Claude 5.5. The `$` menu hid skills Claude Code, Codex and Cursor find by themselves, and its search only matched the start of a name. Usage bars filled only for Claude, so a Codex, Cursor or Antigravity account looked idle until a run. Claude's usage reset credits could only be claimed from Claude Code. Titles and commit messages needed an API key even with a signed-in Agent account. A tool call showed nothing until its whole input arrived. Agents could not read an attached Word or Excel file, and an answer to a question could not carry a file. The Access picker offered Full access even when Claude's own settings refuse it. Every stdio MCP Server started with every Session, slow or not. A pull request had no guided read. Dictated text came in unpunctuated. A rewind left Claude's auto-memory notes as the rewound turns wrote them.

## Behavior

### Models

1. Claude Opus 5.6 and Sonnet 5.6 take the plain `opus` and `sonnet` ids; Opus 5.5 and Sonnet 5.5 stay as their own rows below them. A new Session defaults to Sonnet 5.6.
2. Session defaults still on Sonnet 5.5 move to Sonnet 5.6 once, at migration. A Session already on 5.5 keeps it.

### Skill menu

3. The `$` menu ranks skills by score: exact name, name prefix, a word inside a name, the same three on the description, then names holding the typed letters in order (`cvcm` finds `caveman-commit`).
4. Skills the Session's agent program finds by itself show as Agent skills under the program's name: Claude Code's account folder, plugins, claude.ai sync and the Repo; Codex's skill list; Cursor's skill folders. They are read for five minutes and never stored.

### Account usage

5. The Accounts timer and Refresh read Codex (5-hour and weekly), Cursor (its monthly billing cycle, as a Monthly bar in the long window's place) and Antigravity (5-hour quota) accounts outside runs, with Claude's backoff.

### Reset credits

6. A Claude account's usage read also reads its reset credits, grouped by kind (5-hour, Weekly, Fable, Full). The account card lists each kind with how many are left and when it ends.
7. Claiming one asks first. The answer is Reset, Nothing to reset, Already used or No credit. A claim whose answer never came keeps its request id, so a retry claims once. After a claim the usage is read again, past the read gap.

### Text generation

8. A signed-in Agent account can be a text generator: kind `agent_account`, no base URL and no key. Its models and replies go through the Console relay with the account's own sign-in.
9. Show models and Save on the Add generator form act on the new generator, not on a saved row of the same name.

### Tool calls

10. A Claude tool call shows its command, path or URL while its input streams, grown from the partial JSON. The finished block takes the same place.
11. A call whose input stops streaming before the turn ends is marked failed: it never ran.

### Attachments

12. A docx, xlsx, pptx, odt, ods, odp, rtf, epub or ipynb attachment gets its text written to a `.txt` beside the upload, and the message points the agent at it. The composer chip says "text read". A damaged file is attached as it is.
13. The question panel takes files by picker, drop or paste on each question that is not secret. They upload to the Session's attachments and are listed under that question's answer. The daemon refuses a file from outside the Session's folder and any file on a secret question.

### Access limits

14. For a Claude Session the daemon reads the managed, user, remote and folder Claude settings. `permissions.disableBypassPermissionsMode: "disable"` turns off Full access; `disableAutoMode: "disable"` turns off Auto.
15. The Access picker greys out a mode they turn off, with the reason as its title and under the list. A PATCH to that mode is refused with 409.

### MCP servers

16. Every stdio MCP Server, except the console's own helpers, is registered through the launcher (`ops-console mcp-exec <name> -- <command>`), its argv bound in the Keychain even with no env vars.
17. Start with every Session is off by default. The launcher answers `initialize` and `tools/list` from the tools the server listed at its last start, kept 4 hours, and starts the server at the first call. A server with no kept tools, or with the switch on, starts at once. The Probe starts every server.
18. Once started, the launcher lists the tools itself and sends `tools/list_changed` when they differ. A start that does not answer within 30 s fails its waiting calls and is retried once in the background. A server that exits between calls starts again on the next one.
19. The Manage panel has a Start with every Session switch. Servers that always start (http, bridges, the console's helpers) refuse it. Remove drops the name from the start list.

### Review guide

20. A pull request's Review guide tab asks the text generator that writes pull requests for a guide from the diff, the commits and the threads review resolved: numbered stops, each with a summary, the files it owns, at most one call for the maintainer and up to two questions about intent.
21. Every changed file sits in one stop: files the reply skips join the last stop, and paths outside the pull request drop.
22. The newest guide is kept in memory until the daemon stops, and reads stale once the head moves. With the Default generator, which refuses, the tab says so.

### Clean up transcript

23. Clean up transcript, a composer command listed in the palette and unbound by default, sends the selection (with the draft around it as context) or the whole draft to the generator that writes Session titles. It fixes punctuation, fillers and spoken corrections, and rewords nothing.
24. Transcript cleanup instructions in Settings › Text generation replace the built-in rules. An empty reply keeps the text. The Default generator refuses.

### Rewind

25. A rewind also undoes the rewound turns' writes to Claude's auto-memory notes. A note changed since by another Session is left alone.

### Must not regress

26. A sudo that exits before reading the password no longer stops the daemon at start.

## Settled

- **Default model**: Sonnet 5.6; the `sonnet` alias follows the newest Sonnet.
- **Agent skills**: read live, cached five minutes, never kept in SQLite.
- **Reset credits**: in memory with the usage read; claims are idempotent by request id.
- **Kept tool lists**: on disk by argv hash, no argv on disk, 4 hours.
- **Review guide**: in memory, one per pull request, the newest wins.
- **Transcript cleanup scope**: Sessions, not Settings: any Session's operator may tidy their own draft.

## Not required

- **Review guide across restarts**: the tab is empty after the daemon restarts until the operator writes one again.
- **Agent skills offline**: a program that does not answer leaves its group out of the menu until the next read.

## Safety

The agent's reach grows by the text read out of an attached document and the files attached to an answer, both inside the Session's attachments folder. The launcher keeps MCP argv in the Keychain, never on disk. A claim of a reset credit is the operator's, and asks first. Stored secrets stay masked.

## Database

```sql
-- An Agent account can be a text generator.
CREATE TABLE text_generators (
  id text PRIMARY KEY NOT NULL,
  kind text NOT NULL CHECK (kind IN ('openai_compatible', 'anthropic', 'agent_account')),
  label text,
  base_url text NOT NULL, -- empty for agent_account
  account_id text,        -- the Agent account an agent_account generator writes with
  model text,
  enabled integer DEFAULT true NOT NULL,
  has_key integer DEFAULT false NOT NULL,
  created_at text NOT NULL
);
```

Existing generators copy across with a null `account_id`. Session defaults on `claude-sonnet-5-5` move to `claude-sonnet-5-6`. Text generation settings gain `transcript_instructions`, empty by default.

## API

| Status | Error code | When |
| ------ | ---------- | ---- |
| 400 | `validation_failed` | A body that breaks its schema; an Agent account generator given a base URL or key; an unknown account. |
| 409 | `invalid_state` | An Access mode Claude's settings turn off; a generator that refuses. |
| 502 | `upstream_failed` | The text generator or Claude's reset endpoint failed. |

### `POST /agent-accounts/:id/reset-credits`

Body `{ "credit_id": "five_hour" }`. Returns `{ "outcome": "reset" | "nothing_to_reset" | "already_used" | "no_credit" }`. The account's `reset_credits` lists the options: `credit_id`, `label`, `description`, `available`, `expires_at`.

### `GET /sessions/:id/access-limits`

Returns `[{ "mode": "full", "reason": "…" }]`, empty when nothing is turned off. `PATCH /sessions/:id` to a listed mode returns 409.

### `PATCH /mcp-servers/:name`

Takes `start_with_session` for a server with `on_demand`. Server views gain `on_demand` and `start_with_session`.

### `GET` and `POST /repos/:repo/pull-requests/:number/review-guide`

GET returns the newest guide or null; POST writes a new one. A guide: `head_sha`, `generated_at`, `stale`, `stops[]` of `title`, `summary`, `attention` (`kind` one of `tradeoff`, `contract`, `product`, `risk`, `accessibility`, and a `note`, or null), `files[]` of `path` and `note`, and `questions[]`.

### `POST /text-generation/transcript-cleanup`

Body `{ "transcript", "before", "after" }`, each at most 20,000 characters; `before` and `after` are context only. Returns `{ "text" }`. Needs the Sessions scope.

### Text generators

`POST /text-generation/generators` and `POST /text-generation/models` take `account_id` in place of `base_url` and `api_key` for kind `agent_account`.

### Questions

`POST /sessions/:id/questions/:request_id` takes `attachments`, a map from question id to attachments.

## UI

- **Model pill**: Opus 5.6, Sonnet 5.6, Opus 5.5, Sonnet 5.5, Haiku, Fable; Access modes greyed out with the reason.
- **`$` menu**: an Agent skills group per program.
- **Account card and sidebar usage**: Codex, Cursor (Monthly) and Antigravity bars; Claude reset credits with a Claim button that asks first.
- **Settings › Text generation**: an Agent account preset in Add generator; Transcript cleanup instructions.
- **Question panel**: an attach control and a drop target per non-secret question.
- **Composer chips**: "text read" on a document whose text was read out.
- **MCP Server Manage panel**: the Start with every Session switch.
- **Pull request view**: a Review guide tab, empty, loading, error, stale and written.

## Glossary

- **Agent skill**, **Review guide**, **Clean up transcript**, **Start with every Session**: added. The Accounts usage entry now names Codex, Cursor and Antigravity.

## Seams

- **Unit**: skill search ranking (3); partial JSON (10); document text (12); Claude mode limits (14); review guide stop assignment (21); auto-memory rewind (25).
- **Backend + SQLite**: model options and migration (1, 2); agent skills (4); usage readers (5); reset credits (6, 7); Agent account generators (8); tool call streaming (10, 11); question attachments (13); access limits (14, 15); mcp-exec on demand (16 to 19); review guide (20 to 22); transcript cleanup (23, 24); rewind (25); admin access (26).
- **Browser**: workspace model pill (1, 15); skill-kinds (4); reset-credits (6, 7); text-generation (8, 9, 24); question-panel (13); integrations-groups (19); pr-review-guide (20, 22); composer-keys (23).

## Out of scope

- Voice and dictation capture: the operator ruled them out. Clean up transcript works on text already in the composer.
- New agent programs or account integrations.
