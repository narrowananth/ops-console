# Trigger skill picker

**Status:** ready
**Design:** none drawn yet. The Skill section belongs on the Trigger page that `trigger-skills-replace-playbooks` makes
from today's Playbooks page in `design/ops-console-sidebar.html`; the Folders tab belongs on the Skills page there. Both
depart from the design, which has neither.

## Problem

A Trigger's run follows the console's own Trigger skill even when the Repo, the operator's team or the operator already
wrote a better one for that job. Many Repos ship skills in their own folder, a team often keeps common skills in one
parent folder that holds all its projects, and the operator keeps personal skills in `~/.claude/skills`. Today a run
either ignores them all or, with no Playbook Skill held, sees every skill at once and follows whichever looks close, which
costs tokens and wanders off the Trigger's job. The operator wants each Trigger to use the right skill for each Repo, in
an order they can read, with nothing picked behind their back.

## Behavior

### The order

1. For each Repo and each Trigger that has a Trigger skill (Verify, Fix, Review PR, Check reply, Address comments), the
   Skill picker chooses exactly one skill, in this order, and the first that has one wins:
   1. the Skill pin for that Repo and Trigger;
   2. a skill named exactly as the Trigger skill (`monitor-log-verify`, `monitor-log-fix`, `pr-review`, `pr-reply-check`,
      `pr-comments-address`) in the Repo;
   3. the same name in each Shared skill folder, nearest to the Repo first;
   4. the same name among the User skills;
   5. a look-alike the operator confirmed, which is a Skill pin by then (item 1);
   6. the Trigger's own pick on the Triggers page (the Ops Console built-in unless the operator picked one of their Custom Skills, `trigger-skills-replace-playbooks`).
2. A Repo with no skills of its own, no Shared skill folder and no User skills uses each Trigger's own pick for every
   Trigger, with no question asked.
3. Two Shared skill folders that both hold the Trigger skill's name: the one nearest the Repo wins. Inside one folder a
   name is unique, since the name is the folder's name.
4. Reply in thread and Session message have no Trigger skill and never reach the Skill picker. A Session message is
   unchanged: it sees every skill, and `$name` runs the skill it names.

### Where each layer reads

5. Repo skills are read from the Repo's own git at the production branch commit the console fetched for the run, never
   from the operator's working folder, another branch, a Session worktree or a scratch copy. A skill only in the
   operator's folder, or only on a feature branch, does not count until it reaches the production branch on origin.
6. A Review PR, Check reply or Address comments run reads Repo skills from the production branch too, never from the pull
   request's head commit. A pull request that adds or edits `pr-review` changes nothing for its own review.
7. A Verification or Fix of a Service with no local Repo, which runs in an Anonymous Session holding a clone, has no Repo
   layer, no nearest Shared skill folders and no Skill pin: it uses the Shared skill folders the operator added, then
   the User skills, by exact name, then the Trigger's own pick. It never asks about a look-alike.
8. Shared skill folders are, in this order: each `.claude/skills` folder in the folders above the Repo's own folder,
   nearest first, stopping below the home folder; then the folders the operator added, in the order added. A Repo
   outside the home folder has no folders above it to read, only the ones added. The walk starts at the Repo's own
   folder on this Mac, never at a Session worktree or a scratch copy, which sit in the console's data folder.
9. User skills are the skills in `~/.claude/skills` of the Mac user the console runs as, one folder per skill, as Claude
   Code reads personal skills. The `synced` folder Claude Code keeps for claude.ai skills is not read.
10. A skill is a folder holding a `SKILL.md` whose header gives a valid name and a description, read as Project skills
    are read today. A folder with a missing or bad header is skipped, never listed and never picked. A skill folder that
    is a link is read where it points.
11. The Skill picker reads only each skill's header to choose; it reads the whole skill folder only for the skill it
    picked, when the run starts.

### Look-alikes and Skill pins

12. When no layer holds the exact name and no Skill pin exists, a skill in the Repo, a Shared skill folder or the User
    skills is a look-alike when its name holds one of the Trigger's words or its description holds one of its phrases
    (Settled). Custom Skills and pack skills are never look-alikes; they reach a Trigger only by a Skill pin.
13. The console never runs a look-alike without the operator's yes. It asks once per Repo and Trigger: the question lists
    every look-alike found, each with its name, where it is and its description, and offers each one and "None of
    these".
14. Yes to one makes it the Skill pin for that Repo and Trigger. "None of these" remembers each listed look-alike as
    declined, so none of them is asked about again. A new look-alike found later asks again, listing only the new ones.
15. A run that starts while a question waits does not wait for it: it uses the next layer (the Trigger's own pick) and
    its first line says a question waits on the Trigger page. The question stays until answered.
16. The operator may also pin any skill the picker can read for a Repo and Trigger: a Repo skill, a Skill in a Shared
    skill folder, a User skill, a Custom Skill, or the Ops Console built-in itself, which keeps the built-in even when
    the Repo has its own. Clear removes the pin, and the order of item 1 applies again.
17. A pinned skill that is gone (deleted, renamed, its folder removed or unreadable) keeps its Skill pin. The run uses the
    next layer and says "Pinned skill `name` is gone: used `other` from Source". The Trigger page shows the pin as
    missing with Clear. A Custom Skill renamed on the Skills page renames its pins with it.

### Runs

18. When a Trigger's run starts, the console reads the layers again (headers only), chooses, and copies the chosen skill
    into the run as `trigger-skills-replace-playbooks` delivers a Trigger skill. The run's skills allowlist
    (`button-run-skill-allowlist`) holds that one Trigger skill and no other.
19. Every Trigger run shows which skill it used and where from: a label "Skill: `name` · Source" on the Report, the Fix,
    the PR Session's Round and the Session's transcript, where Source is Ops Console, Repo, Shared, User or Yours. A
    Shared label names its folder on hover. The label stays after a reload and on the Agent runs page.
20. Two runs at once on one Repo each choose at their own start and each get their own copy. A pin or answer made while
    a run is going applies from the next run; a running job keeps the skill it started with, and so does its Retry.
21. A layer that cannot be read (a Shared skill folder gone or refused, the Repo's git unable to read the production
    branch) is skipped for that run, and the Trigger page shows the reason on that layer. The run still starts.

### Shared skill folders the operator adds

22. Add folder on the Skills page's Folders tab opens the folder dialog. A folder that does not exist is refused with
    `folder_not_found`; a path that is not a folder is refused with `validation_failed`; one already in the list is
    refused with `duplicate`. Remove takes it out; Skill pins that named a skill in it stay and read as missing (17).
23. A folder in the list that later disappears or cannot be read stays in the list, marked "not found" or "cannot read"
    with the reason, and is skipped (21). It comes back by itself when it is readable again.
24. The Folders tab also lists, read-only, the Shared skill folders found above each Repo, with the Repos that reach
    each one.

### Repos

25. A Repo removed with its Sessions kept keeps its Skill pins and declined look-alikes, and has them again when the
    folder is imported again. A Repo removed with its Sessions deleted loses them; importing that folder again starts
    with none.

### Must not regress

26. PROD Connections: no change. The Skill picker changes which text a run follows, never what it reaches; PROD writes
    still ask for an Approval in every Access mode.
27. Session messages see every skill and `$name` still runs any skill, as in `skill-kinds-in-session`. The Default
    skills load in every run but a pull request action's, as in `default-doc-and-diagram-skills`.
28. A Trigger run never sees a Repo, Shared or User skill the Skill picker did not choose.

## Settled

- **Order**: Skill pin, then the Repo, then Shared skill folders nearest first, then User skills, then the Trigger's own
  pick, which is the Ops Console built-in unless the operator picked a Custom Skill. A confirmed look-alike is a Skill pin.
- **Match**: by the Trigger skill's exact name only; no alias list. A Repo opts in by naming its skill `pr-review` and so
  on.
- **Look-alike words**: matched as whole words, ignoring case, in the name split at hyphens; phrases matched in the
  description.
  - Verify: words `verify`, `investigate`, `triage`, `diagnose`, `debug`, `incident`; phrases "root cause", "production
    failure", "investigate a failure".
  - Fix: words `fix`, `patch`, `bugfix`, `hotfix`; phrases "fix a bug", "fix the root cause".
  - Review PR: words `review`, `reviewer`; phrases "review a pull request", "code review", "review the diff".
  - Check reply: words `reply`, `replies`, `recheck`; phrases "check a reply", "reviewer's concern".
  - Address comments: words `address`, `comments`, `feedback`; phrases "address review comments", "review feedback".
- **Production branch**: the branch the Trigger's run treats as production (its Branch setting, else the Repo's default
  branch), at the commit the console fetched for that run.
- **No Repo**: no Skill pin, no Repo layer, no folders walked above a Repo, no look-alike question.
- **Copy**: the chosen skill's whole folder is copied into the run's own skill folder at the run's start, from the
  production branch commit for a Repo skill and from disk for the others. The run never reads a Shared skill folder or
  `~/.claude/skills` itself.
- **Labels**: Ops Console for the built-in, Repo, Shared, User, and Yours for a Custom Skill.
- **Pins follow the Repo**: kept while a removed Repo keeps its Sessions, deleted with the Repo.
- **Declines**: kept per Repo, Trigger, source, folder and name. Clearing a Skill pin does not clear declines; Rescan on
  the Trigger page asks again about every look-alike.
- **Concurrency**: each run chooses at its start; nothing locks.

## Not required

- **Live rescan**: a skill added to a folder shows at the next run start, the next open of the Trigger page or Rescan;
  nothing watches the folders.
- **Skill pins without a Repo**: a clone's run uses the fixed order with no pin (7).
- **claude.ai synced skills**: not read as User skills.
- **Proof the skill was followed**: the label says which skill ran, not how well the agent followed it.
- **Repo skills from the working folder**: a skill being written is tried by pinning a Shared or User copy until it is
  on the production branch.

## Safety

The Skill picker reads skill files only: headers to choose, then the chosen folder to copy. It runs nothing from a
skill, no script and no `!` command, at pick time. Shared skill folders and User skills belong to the operator on this
Mac. Repo skills come only from the production branch at origin, never from a pull request's head or a Git URL clone, so
the code under review cannot choose its own reviewer. The run's reach is unchanged: the chosen skill is text in the
run's own skill folder, read under the same Run sandbox, and the run cannot read Shared skill folders or
`~/.claude/skills`. A skill that tells the agent to push, merge or read a secret changes nothing (ADR 0002, ADR 0006).

## Database

```sql
CREATE TABLE skill_pins (
  repo_id TEXT NOT NULL REFERENCES repos (id) ON DELETE CASCADE,
  trigger TEXT NOT NULL CHECK (trigger IN ('verify', 'fix', 'review_pr', 'check_reply', 'address_comments')),
  source TEXT NOT NULL CHECK (source IN ('repo', 'shared', 'user', 'custom', 'builtin')),
  skill_name TEXT NOT NULL,
  folder TEXT, -- the Shared skill folder of a `shared` pin; null for every other source
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (repo_id, trigger),
  CHECK ((source = 'shared') = (folder IS NOT NULL))
);

CREATE TABLE skill_look_alike_declines (
  repo_id TEXT NOT NULL REFERENCES repos (id) ON DELETE CASCADE,
  trigger TEXT NOT NULL CHECK (trigger IN ('verify', 'fix', 'review_pr', 'check_reply', 'address_comments')),
  source TEXT NOT NULL CHECK (source IN ('repo', 'shared', 'user')),
  folder TEXT NOT NULL DEFAULT '', -- the Shared skill folder; '' for the Repo and User sources
  skill_name TEXT NOT NULL,
  declined_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (repo_id, trigger, source, folder, skill_name)
);

CREATE TABLE run_trigger_skills (
  session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  run_started_at TEXT NOT NULL, -- with session_id, names the run as run_outcomes does
  trigger TEXT NOT NULL CHECK (trigger IN ('verify', 'fix', 'review_pr', 'check_reply', 'address_comments')),
  source TEXT NOT NULL CHECK (source IN ('repo', 'shared', 'user', 'custom', 'builtin')),
  skill_name TEXT NOT NULL,
  folder TEXT, -- the Shared skill folder it came from; null for every other source
  commit_sha TEXT, -- the production branch commit a Repo skill was read at; null for every other source
  note TEXT, -- why the picker passed over a layer, such as a missing pin or a waiting question; null when nothing was
  PRIMARY KEY (session_id, run_started_at)
);
```

The setting `shared_skill_folders` holds the folders the operator added: a JSON array of absolute paths, default `[]`.

Migration: the three tables start empty and the setting starts at its default. No existing run gets a label; the Agent
runs page shows none for runs before this ships.

## API

### Common

`TriggerSkillSource`: `builtin | repo | shared | user | custom`.

`SkillChoice`:

```json
{ "source": "shared", "name": "pr-review", "folder": "/Users/me/work/.claude/skills" }
```

- `folder`: set for `shared` only.

`TriggerSkillResolution`, one per Trigger:

```json
{
  "trigger": "review_pr",
  "skill_name": "pr-review",
  "pin": { "source": "user", "name": "team-review", "folder": null, "missing": false },
  "layers": [
    { "source": "repo", "folder": null, "state": "none", "reason": null, "skills": [] },
    { "source": "shared", "folder": "/Users/me/work/.claude/skills", "state": "exact", "reason": null,
      "skills": [{ "name": "pr-review", "description": "…" }] },
    { "source": "user", "folder": null, "state": "look_alike", "reason": null,
      "skills": [{ "name": "team-review", "description": "…" }] },
    { "source": "builtin", "folder": null, "state": "exact", "reason": null,
      "skills": [{ "name": "pr-review", "description": "…" }] }
  ],
  "question": null,
  "used": { "source": "user", "name": "team-review", "folder": null }
}
```

- `pin`: null when there is none; `missing` when its skill is gone (Behavior 17).
- `layers`: in the order of Behavior 1, one row per Shared skill folder. `state`: `exact`, `look_alike`, `declined`,
  `none` or `unreadable`, with `reason` for `unreadable`. No Repo: no `repo` row and only the added Shared folders.
- `question`: `{ "candidates": [SkillChoice and "description"] }` when a look-alike question waits, else null.
- `used`: what a run started now would follow.

`SkillFolders`:

```json
{
  "found": [{ "folder": "/Users/me/work/.claude/skills", "repo_ids": ["repo-1"], "state": "ok", "reason": null }],
  "added": [{ "folder": "/Volumes/team/skills", "state": "not_found", "reason": null }]
}
```

| Status | Error code | When |
| ------ | ---------- | ---- |
| 404 | `not_found` | No Repo with that id, or a Trigger with no Trigger skill |
| 404 | `skill_not_found` | A `SkillChoice` names a skill the picker cannot read now |
| 404 | `folder_not_found` | A folder to add does not exist |
| 409 | `duplicate` | A folder already in the list |
| 409 | `invalid_state` | An answer to a question that no longer waits |
| 422 | `validation_failed` | A path that is not absolute or not a folder, or a `folder` on a source that takes none |

### `GET /api/trigger-skills`

Query: `repo_id?`. With a Repo id, returns that Repo's `TriggerSkillResolution` for each Trigger with a Trigger skill;
without one, the order for a run with no Repo (Behavior 7). Reads the layers again, headers only.

```json
{ "data": { "items": ["TriggerSkillResolution"] } }
```

### `PUT /api/trigger-skills/:trigger/pin`

Body: `{ "repo_id": "repo-1", "choice": "SkillChoice" }`. Sets the Skill pin and returns the Trigger's
`TriggerSkillResolution`.

### `DELETE /api/trigger-skills/:trigger/pin`

Query: `repo_id`. Clears the Skill pin. 204.

### `POST /api/trigger-skills/:trigger/answer`

Body: `{ "repo_id": "repo-1", "choice": "SkillChoice | null" }`. A choice among the question's candidates pins it; null
is "None of these" and declines every candidate listed. Returns the `TriggerSkillResolution`.

### `POST /api/trigger-skills/rescan`

Body: `{ "repo_id": "repo-1" }`. Reads the layers again and asks again about every look-alike, declined ones included.
Returns `{ "data": { "items": ["TriggerSkillResolution"] } }`.

### `GET /api/skill-folders`

Returns `SkillFolders`.

### `POST /api/skill-folders`, `DELETE /api/skill-folders`

Body: `{ "folder": "/Volumes/team/skills" }`. Add returns `SkillFolders`; remove returns 204.

### Run label

Every response that returns a Report, a Fix or a PR Session gains `trigger_skill`:

```json
{ "source": "repo", "name": "monitor-log-verify", "folder": null, "commit_sha": "3d2471f…", "note": null }
```

null for a run before this ships.

### WebSocket `trigger_skills.changed`

Server to client: `{ "repo_id": "repo-1 | null", "trigger": "review_pr" }`. Fires when a Skill pin is set or cleared,
a question appears or is answered, or the Shared skill folder list changes (then `trigger` is null).

## UI

- **Trigger page, Skill section** (for each Trigger with a Trigger skill): a Repo picker on top, then the chain of
  layers as rows: Skill pin, Repo, each Shared skill folder, User, Ops Console. Each row shows what it holds for this
  Trigger (the exact name, a look-alike, declined, none, or the reason it could not be read), and the row the next run
  would follow is marked Used. Actions: Pin a skill (a list of every skill the picker can read, with its source badge),
  Clear pin, Rescan. States: loading, error with retry, no Repos imported (the chain for a run with no Repo).
- **Look-alike question**: a card at the top of the Skill section: "`team-review` in User skills looks like it does
  Review PR", its description, a choice per candidate and "None of these". The Alert page beside Verify with agent and
  the pull request page beside Agent Review show a one-line notice linking to it while it waits.
- **Skills page, Folders tab**: the Shared skill folders found above each Repo (read-only, with their Repos) and the
  folders added, each with its state, Add folder and Remove.
- **Run label**: "Skill: `name` · Source" under the title of the Report, the Fix card and the PR Session's Round, and on
  the Session transcript's first run line; a Shared label shows its folder on hover; a note from the picker shows as a
  muted line under it.
- No PROD state: the Skill picker reaches no Connection.

## Rejected

- **Claude Code's own order, personal over project**: a run's method would change with whoever runs the console on this
  Mac, and the Repo's own skill, which the team reviewed and committed, would lose to a personal one. A Skill pin chooses
  a personal skill on purpose instead.
- **Picking a look-alike by itself**: a wrong guess is the wandering this change ends, and the operator could not see why
  a run followed that skill.
- **Walking up from the run's folder**: Session worktrees and scratch copies live in the console's data folder, so a
  walk from there never reaches the team's parent folder.
- **Repo skills from the working folder or the run's worktree**: a pull request or a half-written skill would choose how
  its own code is reviewed or fixed.
- **An alias list per Trigger** (`verify` for Verify, `review` for Review PR): those names are common for other jobs;
  Claude Code's own run skill generator writes a `verify` that builds and drives the app.
- **Letting Claude Code load the layers itself**: it reads project skills only up to the repository root and personal
  skills from the console's own Claude Code folder, and it would show every skill to the run.

## Glossary

- **Trigger skill**: as in `trigger-skills-replace-playbooks`.
- **Skill picker**: The console part that chooses a Trigger's skill for a Repo: Skill pin, then Repo, Shared, User, then
  the Trigger's own pick (the Ops Console built-in unless the operator picked a Custom Skill).
- **Skill pin**: The operator's saved choice of skill for one Trigger in one Repo, made by confirming a look-alike or by
  picking on the Trigger page.
- **Shared skill folder**: A `.claude/skills` folder above a Repo's folder, up to the home folder, or one the operator
  adds on the Skills page.
- **User skill**: A skill in `~/.claude/skills`.
- **Project skill**: add "The Skill picker reads a Repo's skills from its production branch, for Triggers."
- **Look-alike**: A Repo, Shared or User skill that is not named as a Trigger skill but whose name or description matches
  the Trigger's job; the console asks before any run uses it.

## ADR

None. The order lives in code and a change of mind is a code change; Skill pins are per Repo and simple to clear. The
departure from Claude Code's personal over project order is recorded under Rejected.

## Seams

- **Skill picker** (backend + SQLite, vitest, over temporary folders and a git Repo fixture with a production branch and
  a pull request branch): 1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 20, 21, 22, 23, 24, 25.
- **Run options** (unit, over the Agent SDK fake): 4, 15, 18, 26, 27, 28. Asserts the chosen copy, the allowlist with one
  Trigger skill, the waiting-question line, and that a Session message passes every skill as before.
- **Trigger page, Skills page Folders tab and run labels** (browser, Playwright against the built daemon): 13, 14, 15,
  16, 17, 19, 22, 23, 24.

## Out of scope

- How a Trigger skill is delivered into the run and how its steps are recorded: `trigger-skills-replace-playbooks`.
- The skills allowlist on every Trigger run: `button-run-skill-allowlist`.
- Skill pins for a Service with no local Repo, and claude.ai synced skills: a later spec if operators ask.
- Watching skill folders for changes while the console runs.
