# Skill Kinds in Session

**Status:** shipped
**Design:** the Skills page and the Session composer in the Workspace tab of `design/ops-console.html`: Discover / Yours
on the Skills page, the `$` menu above the composer, and the skill chip on a message. Flow diagrams:
`docs/diagrams/skill-message-routing.html` and `docs/diagrams/skill-menu-sources.html`.

## Problem

When the work needs a method the console does not spell out (how to debug a failing route, how to review a diff against
the team's standards, how to grill an assumption), the operator retypes it in every Session. They cannot get a ready-made
Skill without writing it, cannot call a Skill from a Session on purpose, and cannot reach the skills a Repo already ships
in its own code. The operator wants a place to keep such methods once, Skills sorted by where they come from, a menu in
the composer that shows them, and a clear rule: a message that names a skill runs that skill.

## Behavior

### Skills page

1. The sidebar lists Skills under Claude. The page has two tabs, Discover first and Yours second, and opens on Discover.
   New Skill shows on Yours only. Yours lists only the operator's own Custom Skills, A to Z, each with its name and
   description, and the open Skill beside the list. A pack's skills never show in Yours. With none, it keeps its tabs
   and says "No Skills yet."; the header's New Skill starts the first.
2. A Custom Skill has a name, a description and instructions. The name is lowercase letters, digits and hyphens, at most
   64 characters, and unique among Custom Skills ignoring case; it cannot be the name of any Built-in skill, installed
   or not, or of a Trigger skill. The description says when the agent should use the Skill, at most 1024 characters.
   The instructions are Markdown, at most 20000 characters. All three are required. A name already taken, or a field
   over its limit, refuses the save and says why.
3. A Built-in skill is read in its pack under Discover. It has no edit and no delete of its own; Uninstall on its pack is
   the only way out. An address that names one, `?skill=builtin:<pack>/<name>`, opens its pack with that skill open.
4. Discover lists Skill packs: name, number of skills, and Install or Installed. Opening a pack lists its skills, each
   opening to its read-only text. Two packs ship: Ops Console and Caveman. The Ops Console pack also lists the five
   Trigger skills (`trigger-runs-its-own-skill`).
5. Install makes every skill of the pack available at once in the `$` menu. Installing an installed pack changes
   nothing.
6. Uninstall asks first; confirming takes the pack's skills out of the menu. A Session's `$` menu loses them on its next
   open.
7. New Skill saves at once a Skill named `new-skill` (or `new-skill-2` and on, the first free one) with placeholder text,
   and opens it. Edits show a save bar with Discard and Save. Unsaved edits stay in the browser until Save or Discard,
   and the Skill's row shows a dot while they exist. Delete asks first. The open Skill warns not to put secrets,
   connection strings or customer data in a Skill: the agent can read its text.

### The `$` menu

8. Typing `$` in the composer of a `repo` or `anonymous` Session opens a menu above it. It lists Custom Skills,
   installed Built-in skills and, in a Session that has a Repo, the Project skills in that Repo's working folder. An
   Anonymous Session shows no Project skills; one that joins a Repo shows them from then on. A dev-tools Session and a
   pull request's reply Session have no menu. Trigger skills and Default skills are never listed.
9. Text after `$` narrows the list. Names that start with it come first, then names that hold it, then descriptions
   that hold it, each A to Z, ignoring case, so `$pr` puts the skill named `pr` first and `$code` finds `code-review`.
   Entries with the same name all show, each with its badge: a Project `pr` and a Built-in `pr` both appear.
10. Each row shows `$name`, the description cut to one line, and a badge: the pack's name for a Built-in skill (Ops
    Console, Caveman), Custom or Project. Arrows move, Enter or Tab picks, Escape closes. A pick puts `$name` in the
    place of the word typed.
11. The menu reads the skills each time it opens: one installed, created or added to the Repo shows at the next open. It
    reads only each skill's name and description. With no skills at all it says so and points to Discover. With no
    match it says "No skills match".
12. A Project skill is a folder in the Repo's working folder with a `SKILL.md` whose header gives a name and a
    description. A folder without a valid header is skipped, not listed.

### Running a message

13. A message that names no skill runs with the console's Session message lines, and the agent sees every skill in
    reach (`button-run-skill-allowlist`).
14. A skill message is a skill picked from the menu with a free note, or a message that starts with `$name` (or
    `/name`) and a note, such as `$code-review the auth changes only`. The skill is what the agent works from, and the
    note is the task it is given. That message's run gets no Session message lines; the next plain message gets them
    again.
15. Custom: the agent gets that one skill. Built-in: the agent gets that skill with the rest of its installed pack, so
    the skills of a pack can call one another (`ship` runs `spec`, `code-review`, `commit-message` and `pr`). Project:
    the agent is told to use the Repo's own skill, which Claude Code reads from the Repo. Other skills stay available
    as in any Session message.
16. Picking from the menu fixes the exact skill. A typed name that matches several resolves as Project first, then
    Custom, then Built-in. A typed name that matches none is a plain message, except `/ship` and `/steward`
    (`button-run-skill-allowlist` 6).
17. A skill message shows the skill's name with its kind badge above the message text, during the run and after a
    reload.
18. A picked skill that is gone when the operator sends (uninstalled, deleted, or its folder removed after the menu
    opened) refuses the send with "skill not found": no run starts and the text stays in the composer.
19. A skill adds method; the console's rules and safety lines still close the system prompt.
20. A Session whose run is still going refuses the send. Two Sessions that use the same skill each get their own copy; a
    stopped or finished run leaves nothing behind. A run whose skills cannot be handed to it fails with "could not hand
    the Skills to the run:" and the reason, and does not run without them.
21. Editing a message resolves its skill again. A retry, Play or the carry-on after a restart keeps the skill the run
    began with.
22. When the agent loads a skill, the Action Log records an action of kind `skill` with its name, and the transcript
    shows the step as `Skill <name>`.

### Message routing

Drawn in `docs/diagrams/skill-message-routing.html`; what the menu lists, by Session kind, in
`docs/diagrams/skill-menu-sources.html`.

```mermaid
flowchart TD
  A[Operator sends a message] --> B{Skill picked, or typed $name that matches?}
  B -- no --> P[Run with the Session message lines; every skill in reach]
  B -- yes --> C{Skill still exists?}
  C -- no --> X[Refused: skill not found, text kept]
  C -- yes --> D{Kind}
  D -- Built-in or Custom --> E[Run with that skill, and its pack for Built-in, no Session message lines]
  D -- Project --> F[Run with the Repo's skill, no Session message lines]
  E --> G[Chip with the kind badge]
  F --> G
  P --> H[Reply in the transcript]
  G --> H
```

## Settled

- **Skill**: console-kept text, one instruction document, no scripts or attached files. Stored in SQLite, not read from
  `~/.claude/skills` or a Repo. Not the vendored skills in `.agents/skills/`, which are for the developers of this repo.
- **Badge**: a Built-in skill's badge names its pack (Caveman, Ops Console), beside Custom and Project. The kind stays
  `builtin` in code and the API.
- **Kinds**: Built-in (shipped by the console in a pack, installed by the operator, read-only), Custom (written by the
  operator, global to every Session), Project (a skill in the Repo's own folder, read-only, never on the Skills page).
- **Pack**: Built-in skills come in packs. Install and uninstall act on the whole pack; each skill of an installed pack
  is its own menu entry.
- **Caveman pack**: `caveman`, `caveman-commit`, `caveman-review`, `investigate-first`, `lean-build`, `migration`,
  `safe-refactor`, `surgical-patch`, `verify-and-stop`. Text only, copied into the console from the Caveman plugin
  (Apache-2.0) with its notice. Left out: skills that need scripts, subagents or Caveman Cloud.
- **Ops Console pack**: `code-review`, `commit-message`, `grilling`, `humanizer`, `pr`, `refactor`, `retro`, `ship`,
  `spec`. Text only, written for any Repo, adapted from mattpocock/skills (MIT), blader/humanizer (MIT) and Dex Horthy's
  `show-me` (Apache-2.0), with their notices; `refactor` is original. They follow the console's rules
  (`shipped-skills-console-rules`).
- **Built-in text is live**: Built-in skills read from the console, so an update to the console changes them.
- **Default skills**: `docs` and `diagrams` ship outside every pack, with no install, and are not on Discover, Yours or the
  menu (`default-doc-and-diagram-skills`).
- **Where the tag lives**: the message. A Session has no skill mode; a skill message is the exception, for that message
  only.
- **Hand-off**: the daemon writes a run's skills to a throwaway folder in the temp folder, outside the data folder, and
  loads it as a local plugin. It removes the folder when the run ends; a folder a crash leaves is the operating system's
  to clear.
- **Anonymous Session**: Built-in and Custom only.
- **Order**: lists sort A to Z, ignoring case.
- **Queued message**: it names its skill by its typed `$name` when it sends, since the queue keeps text only.

## Not required

- **Personal skills**: skills in `~/.claude`, including Caveman installed as a Claude plugin, never show. A Mac with the
  plugin sees the console's own Built-in copy only.
- **Proof the skill was followed**: the console shows which skill ran, not whether the agent used the note well.
- **A fresh menu while open**: the menu is read when it opens; a skill added while it is open shows at the next open.
- **Per-skill uninstall**: a pack goes whole.

## Safety

A skill is text the agent reads. It adds no tool, Connection, command or file access. A Project skill is read from the
Repo's working folder by Claude Code's own loading.

## Database

```sql
CREATE TABLE skills (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  instructions TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX skills_name_idx ON skills (name COLLATE NOCASE);

CREATE TABLE installed_skill_packs (
  pack_id TEXT PRIMARY KEY NOT NULL, -- id of a pack in the console's catalog
  installed_at TEXT NOT NULL
);

CREATE TABLE message_skills (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  prompt TEXT NOT NULL, -- what the agent got; the transcript holds only this, so it finds the message again
  typed TEXT NOT NULL, -- what the operator typed, shown in place of the prompt
  kind TEXT NOT NULL CHECK (kind IN ('builtin', 'custom', 'project')),
  name TEXT NOT NULL,
  created_at TEXT NOT NULL -- the run's start, so a retry finds the skill of the run it repeats
);
CREATE INDEX message_skills_session_idx ON message_skills (session_id, created_at);
```

## API

### Common

`Skill`:

```json
{ "id": "…", "kind": "custom", "name": "systematic-debugging", "description": "…", "instructions": "…", "pack": null }
```

A Built-in skill's `id` is `builtin:<pack_id>/<name>`, its `kind` `builtin` and its `pack` the pack's id.

`SkillRef`:

```json
{ "kind": "builtin | custom | project", "name": "code-review" }
```

| Status | Error code | When |
| ------ | ---------- | ---- |
| 400 | `validation_failed` | A field is empty, over its limit, or the name has other characters |
| 404 | `skill_not_found` | The skill in a `SkillRef` no longer exists |
| 404 | `not_found` | No Skill, pack, Session or Repo with that id |
| 409 | `duplicate` | Another Skill has the name, ignoring case, or a Built-in or Trigger skill has it |
| 409 | `read_only` | An edit or delete of a Built-in skill |

### `GET /api/skills`

`{ "data": { "items": Skill[] } }`: Custom Skills and the skills of installed packs, A to Z.

### `POST /api/skills`, `PATCH /api/skills/:id`, `DELETE /api/skills/:id`

Create takes `{ "name", "description", "instructions" }`; edit takes any of the three. Both answer `{ "data": Skill }`.
Delete answers 204.

### `GET /api/skill-packs`

```json
{ "data": { "items": [{ "id": "caveman", "name": "Caveman", "description": "…", "installed": true,
  "skills": [{ "name": "caveman-commit", "description": "…", "instructions": "…" }], "trigger_skills": [] }] } }
```

### `POST /api/skill-packs/:id/install`, `DELETE /api/skill-packs/:id/install`

Install returns the pack; installing an installed pack changes nothing. Uninstall returns 204.

### `GET /api/skill-menu`

Query: `session_id?`, `repo_id?`, `q?`. A Session id decides the kinds by the Session's Repo; a Repo id serves a Session
not yet created; neither gives the Anonymous list. Returns:

```json
{ "data": { "items": [{ "kind": "project", "name": "pr", "description": "…", "pack": null }] } }
```

Items sort as in Behavior 9.

### `POST /sessions/:id/messages`, `POST /sessions/:id/messages/:message_id/edit`

Body takes `skill?: SkillRef`. `text` holds what the operator typed. `Message` has `skill: SkillRef | null`.

### WebSocket `skills.changed`

Server to client, `{}`. Fires after a Skill is created, edited or deleted, and after a pack is installed or uninstalled.

## UI

- **Skills page**: sidebar item under Claude, route `/skills`, tabs Discover and Yours, opening on Discover; New Skill in
  the header on Yours only. Yours: the Custom Skills and their editor. Discover: the packs and the open pack, each of its
  skills opening to read-only text, with Install or Uninstall. States: loading, empty, error with Retry, unsaved edits
  (save bar).
- **Session composer**: the `$` menu above the composer, rows as in Behavior 10, states reading, none installed, no
  match, error.
- **Message**: the skill's name and kind badge, as in Behavior 17.

## Rejected

- **Personal skills from `~/.claude`**: ties a run to one Mac's files.
- **Install copies the text into Yours**: an edited copy drifts from the console's version and a console update never
  reaches it.
- **Skill mode toggle on the Session**: one more state to forget; the tag on the message says what runs.
- **Catalog fetched from GitHub**: reaches outside the machine and needs trust the console cannot check.
- **Menu shows only the name**: the operator picks by what a skill does, so the description stays.
- **Skills with scripts or reference files**: a script runs code the console cannot review; text only until that is
  needed.

## Glossary

- **Skill**, **Built-in skill**, **Skill pack**, **Custom Skill**, **Project skill**, **Skill message**: as in
  `GLOSSARY.md`.

## ADR

None. Reversible, and it follows ADR 0005: Claude Code's own skill loading is the integration point.

## Seams

- **Skills service** (backend + SQLite, `backend/test/skills.test.ts`, `backend/test/skill-kinds.test.ts`): 1 to 6, 8,
  9, 11, 12, 16, 18, 21. Packs, catalog, name rules, menu by Session kind, resolution and refusal.
- **Run options** (unit, over the Agent SDK fake): 13, 14, 15, 19, 20, 22. Asserts the options each kind passes.
- **Session composer and Skills page** (browser, Playwright, `frontend/e2e/skills.spec.ts`, `skill-kinds.spec.ts`): 1,
  4 to 8, 10, 11, 17, 18.

## Out of scope

- Personal skills, per-skill uninstall, a GitHub catalog.
- Project skills in pull request reply and dev-tools Sessions.
- Skills with scripts or files.
