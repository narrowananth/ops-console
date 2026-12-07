# Trigger skills replace Playbooks

**Status:** shipped
**Design:** Playbooks, page `#playbooks` in `design/ops-console-sidebar.html`. The page becomes the Triggers page;
every departure is under UI.

## Problem

An operator who wants to change how the agent verifies, fixes or reviews meets three places that all say how: a
Playbook's Rules, its steps, and the Skills it holds. Several operators could not tell which one the agent follows.
Verify and Fix also run one agent turn per Playbook step, so the Rules and the console's lines go to the agent again on
every step: a Verification is eight turns before the Report. A team that already keeps its own review or test method as
a skill cannot hand it to a Trigger.

After this change each Trigger runs one skill, its Trigger skill, which owns the order of the work. The console keeps
what it owns today: the brief, the locks on the run, the closing turn or submit tool that ends it, and every write
outside the run's folder: the Ticket, the branch, the push, the pull request and the posts on the Git host. Behavior this
spec does not list is as in `agent-playbooks`, `playbook-skills`, `playbooks-redesign`, `pr-actions-open-sessions` and
`skill-kinds-in-session`; the list below names each departure.

## Behavior

### Trigger skills

1. Five Trigger skills ship with the console as Built-in skills: `monitor-log-verify` for Verify, `monitor-log-fix` for
   Fix, `pr-review` for Review PR, `pr-reply-check` for Check reply and `pr-comments-address` for Address comments. Each
   carries the steps of that Trigger's Built-in Playbook as it stands before this change, in the same order and with
   the same meaning, as a checklist the agent copies, one section per step, and a last section naming what the
   console asks for when the run ends. They are read only and the console updates their text. They belong to no Skill
   pack: installing or uninstalling a pack neither adds nor removes them, and a run that holds one gets no pack with it.
2. Verify and Fix name the Alert's logs and the log tool the brief names for the Alert's log source, never Datadog
   alone. Fix says the agent commits its work and the console pushes and opens the pull request. Verify step 2 reads
   the commits to the failing code from around when the failures started, for the Report's Timeline section.
3. Review PR puts a finding on its file and line when it belongs to one, and gives neither for a cross-service or
   architectural finding. It does not repeat what another reviewer's open thread already says, and reports its own
   still-open findings again at the same file and line. The severity scale, the decision rules and the report's
   sections are in `pr-review` only: the Round's opening prompt no longer carries a second copy. A Review note narrows
   the review and never drops the checks `pr-review` lists.
4. Address comments ends each ticked thread as done, already addressed or declined. The skill, the Round's opening
   prompt and the description of `submit_thread_results` say the same about commits: the agent may commit to run the
   repository's checks, and the console keeps those commits, commits the rest and pushes.

### A run

5. Verify with agent starts a Verification as today: the console fetches origin, makes the scratch copy and writes the
   brief. The agent then follows `monitor-log-verify` in one run, not one turn per step. The console then asks for the
   Report in its closing turn and stores it with the same fields and sections as today, Prod parity included.
6. Fix with agent and Fix as <kind> run the Fix stages Ticket, Branch, Skill and PR. In Skill the agent follows
   `monitor-log-fix` in one run on the Fix branch. In PR the console asks the agent to commit and write the pull
   request's description from the Report and the diff, listing the parts the description must cover, then pushes the
   branch and opens the pull request itself. The branch is `<jira key>-<name>` with a Ticket and `fix/<name>` without,
   as today.
7. Review PR, Check reply and Address comments start a Round as today. The Round's opening prompt holds the brief and
   names the Trigger skill to follow, in place of the Playbook's steps. The Round ends in `submit_review`,
   `submit_reply_verdicts` or `submit_thread_results`, and the console posts as soon as the call passes its check, as
   today. The operator may still steer the agent in the PR Session's chat between Rounds.
8. Reply in thread and Session message run no Trigger skill. The console's own lines for them apply as today. A
   Session message sees every skill: Built-in, Custom and Project skills, and `$name` runs one.
9. A Trigger's run may load its Trigger skill, the Trigger's Helper skills and, outside a pull request's Round, the
   Default skills, and no other skill.
10. Until `trigger-skill-picker` ships, a Trigger runs the skill its Trigger page names: the built-in Trigger skill, or
    the one Custom Skill the operator picked for it there (Behavior 25).

### Steps, failures and re-runs

11. The console records no step. A run has no tool to record one, a job keeps no step rows of its own, and the agent
    keeps the skill's checklist in its own notes.
12. When something in a step errors, the skill has the agent find out why and try another way. A step that still
    cannot run is skipped, with why, in the Report or the replies, and the run goes on.
13. A step without which the job cannot go on stops the work. A Verification still hands over what it found when the
    console asks for the Report, which says where it stopped. A Fix makes no commit: at the PR stage the console finds
    no commit on the Fix branch beyond its base, opens no pull request, and fails the Fix with the agent's last message
    as its reason.
14. A failed Verification is run again with Verify again, which starts the Trigger skill from its first step in a new
    version of the Report.
15. A failed Fix stage is retried with "Retry from <stage>". Retrying the Skill stage starts the run over. The retry
    takes no body.
16. There is no "Retry from step N" and no "Skip step N" (Not required).
17. The Alert page shows "Followed <skill name>" with its source tag for a job, and no step list.
18. A closing turn whose answer the console cannot read is asked again in the same Session with the reason, up to
    twice; a third answer it cannot read fails the job with that reason, as today. A Round whose turn ends with no
    submit call that passed is reminded of the call, up to twice; then the Round reads Not submitted, as today.

### Both at once, reloads and edges

19. An Alert has one running Verification at a time, a Fix starts only from a confirmed Report, and a press on a PR
    Session while its turn runs is refused, as today.
20. A reload mid-run shows the run's transcript as today; there is no step list to refresh.
21. In a Repo with no tests, the steps that need them are skipped with why. A Verification still writes its
    Report, and a Fix still opens its pull request with the tests marked not run.
22. A Verification of a Service whose code is a Git URL runs in an Anonymous Session with a clone, as today. The clone's
    own skills, settings and CLAUDE.md never load; its Trigger skill comes from the console.
23. A run reaches the same Connections as before, PROD ones read only, and the console's safety lines close every run's
    system prompt as today.

### The Triggers page

24. The Playbooks page becomes the Triggers page, under the same sidebar item. It lists the seven Triggers grouped under
    Monitor (Verify, Fix) and Workspace (Review PR, Check reply, Address comments, Reply in thread, Session message),
    with Verify selected first; `?trigger=<id>` selects another. The selected Trigger shows one line on what the agent
    does there, its Trigger skill with its source tag (Ops Console or Yours) and a link to the skill's page, its Helper
    skills, and its settings: Branch for Verify and Fix, and the Jira ticket switch for Fix. Reply in thread and Session
    message read "Runs no Trigger skill" with one line on what the console asks there.
25. The Trigger skill's dropdown lists the built-in Trigger skill first, then the operator's Custom Skills A to Z.
    Picking one, adding or removing a Helper skill (up to 8, from installed packs and Custom Skills), or changing a
    setting saves at once and applies from the next job or Round. A run already going keeps what it copied.
26. Deleting a Custom Skill a Trigger runs asks first and names the Trigger, which goes back to its built-in Trigger
    skill.
27. The page has no New Playbook, no flow, no Step blocks and no Rules or token meter. `?playbook=<id>` of a Playbook
    that migrated opens the Custom Skill it became; any other `?playbook=` opens the Triggers page.
28. The pull request page's "Agent Review" button reads "Review PR". "Check replies · N" on the Threads panel and
    "Check reply" on one thread both start the Check reply Trigger. A button whose Trigger runs one of the operator's
    Custom Skills names it, as the buttons name a Playbook today.
29. An Alert's Report and Fix, and the Alert's Session header, show "Followed <skill name>" with its source tag in place
    of the Playbook link. A job from before this change keeps its Playbook name.

### Migration

30. At upgrade each Playbook the operator made becomes a Custom Skill. Its name is the Playbook's name in lowercase with
    every run of other characters as one hyphen, with `-2`, `-3` added when a Skill or a Built-in skill holds it. Its
    description says which Playbook it came from and which Triggers ran it. Its instructions are the Playbook's Rules,
    then each step as a numbered section with its title and instructions, in order.
31. A Trigger that held a Playbook runs the Custom Skill it became (Verify, Fix and the three pull request Triggers),
    keeps its Branch and Jira ticket settings, and gets the Skills that Playbook held as its Helper skills. A Playbook
    on no Trigger becomes a Custom Skill only. A Playbook on Reply in thread or Session message becomes a Custom Skill
    the operator calls with `$name`; its Rules no longer join every turn.
32. After the upgrade the Triggers page shows a notice that names each Playbook and the Custom Skill it became, until the
    operator dismisses it.
33. A job from before the upgrade keeps its Playbook name and step rows to read. A job running at the upgrade fails as
    interrupted, as at any restart. A Fix from before the upgrade retried at its Skill stage runs the Fix Trigger skill
    from its first step, with what its old Playbook finished in the brief.
34. Built-in Playbooks, Step blocks and Playbook steps are gone from the store and the API, and the Skills page no longer
    names Playbooks that hold a Skill.

### Must not regress

35. The Report's fields, sections and their order, its Prod parity lines and its verified, mocked and unverified marks;
    the Ticket and its issue type by the confirmed kind; the branch names; the pull request description's parts; the
    merge denials in every run; one Round at a time per PR Session; and the Recheck before a Verification and a Fix.

## Settled

- **One run, no step mechanism**: a Trigger runs its skill in one run. The console records no step and offers no Retry
  or Skip from a step; Verify again and a Fix stage's retry start over (Behavior 11 to 16). The operator decides on step
  tracking later. The one-turn-per-step design cost too many tokens.
- **Commits in Address comments**: the agent may commit to run the repository's checks;
  the console keeps those commits, commits the rest and pushes (Behavior 4).
- **Timeline**: Verify step 2 reads the commits around when the failures started
  (Behavior 2).
- **Names**: the Trigger names stay. "Agent Review" on the button becomes "Review PR";
  Agent Review stays the name of the review record. "Check replies · N" and "Check reply" are one Trigger.
- **Trigger skill per Trigger**: one at a time. Until `trigger-skill-picker` ships it is the Trigger page's pick; that
  spec puts Skill pins and the Repo, Shared skill folder and User skill layers ahead of it.
- **Where the Trigger skills live**: text in the backend beside the Ops Console pack's skills, in no pack, like the
  Default skills.
- **The console keeps**: the brief, the closing turn and its JSON, the submit tools and their schemas, the Ticket, the
  branch, the commit turn of a Fix, the push, the pull request, the posts and the resolves. A Trigger skill never
  repeats them as rules.
- **Copy at start**: a job copies its Trigger skill's text and Helper skills when it starts, as it copied the Playbook.
  A Fix stage's retry uses that copy; Verify again copies again.
- **A Fix with no commit**: the console checks the Fix branch for a commit beyond its base before it pushes. None:
  no pull request, and the Fix fails with the agent's last message, or "the agent made no commit on <branch>".
- **Description parts**: the console's PR turn lists the parts a Fix's pull request description covers, so a Custom
  Skill on the Fix Trigger cannot drop them.
- **Datadog brief**: a Datadog Alert's brief names pup through the console's integration tool and the datadog-pup MCP
  Server, read only, which the Playbook's rules used to say.
- **Validation errors**: 400 `validation_failed`, as the console's other routes answer.
- **Migration order**: Custom Skills first, then Trigger settings and Helper skills, then the step table and job
  columns, then the Playbook tables go. It runs before start-up recovery, so no job is running during it.
- **Skill length**: a migrated Custom Skill longer than the Custom Skill limit keeps its whole text, and its page asks
  the operator to shorten it before the next Save.

## Not required

- **Step rows and Retry or Skip from a step**: decided later. A job shows what it followed and its transcript; a
  failed job starts over.
- **Rules on every chat turn**: an operator's Playbook on Reply in thread or Session message becomes a Custom Skill to
  call; nothing replaces Rules that joined every turn.
- **Retrying a pre-upgrade job from its failed step**: a Fix starts the Trigger skill from the first step.
- **A live update of the Triggers page in another tab**: it reads the change on its next load.

## Safety

The agent's reach does not change: the same sandbox, folders, Connections, tools and denials as before, PROD
Connections read only, and no push, merge or host write by the agent. No tool is added. A run may load only its
Trigger skill, its Helper skills and the Default skills, which narrows what it could load before. A pull request's code
supplies no skill, setting or CLAUDE.md, as before.

## Database

```sql
-- A Trigger's own choices. No row: the built-in Trigger skill, blank Branch, no Ticket, no Helper skills.
CREATE TABLE trigger_settings (
  trigger TEXT PRIMARY KEY NOT NULL
    CHECK (trigger IN ('verify', 'fix', 'review_pr', 'check_reply', 'address_comments', 'thread_reply', 'session_message')),
  -- The Custom Skill the Trigger runs; null: its built-in Trigger skill. Never set on thread_reply or session_message.
  skill_id TEXT REFERENCES skills(id) ON DELETE SET NULL,
  -- Comma-separated branches Verify and Fix read the code from, the first one origin has; blank: the default branch.
  branches TEXT NOT NULL DEFAULT '',
  -- Fix makes a Jira ticket first, when Jira is connected.
  jira_ticket INTEGER NOT NULL DEFAULT 0 CHECK (jira_ticket IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (skill_id IS NULL OR trigger NOT IN ('thread_reply', 'session_message'))
);

-- The skills a Trigger's run may load besides its Trigger skill: a Custom Skill, or a Built-in skill of an installed pack.
CREATE TABLE trigger_helper_skills (
  id TEXT PRIMARY KEY NOT NULL,
  trigger TEXT NOT NULL,
  skill_id TEXT REFERENCES skills(id) ON DELETE CASCADE,
  pack_id TEXT,
  skill_name TEXT,
  CHECK ((skill_id IS NOT NULL) + (pack_id IS NOT NULL AND skill_name IS NOT NULL) = 1)
);
CREATE UNIQUE INDEX trigger_helper_skills_one_idx
  ON trigger_helper_skills (trigger, coalesce(skill_id, pack_id || '/' || skill_name));

-- Was playbook_steps. The Playbook steps of a Verification or Fix from before this change, kept to read. A job that
-- follows a Trigger skill writes none.
CREATE TABLE job_steps (
  id TEXT PRIMARY KEY NOT NULL,
  report_id TEXT REFERENCES reports(id) ON DELETE CASCADE,
  fix_id TEXT REFERENCES fixes(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  title TEXT NOT NULL,
  instructions TEXT,
  writes INTEGER NOT NULL DEFAULT 0 CHECK (writes IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('pending', 'running', 'done', 'skipped', 'failed')),
  summary TEXT,
  started_at TEXT,
  finished_at TEXT,
  CHECK ((report_id IS NOT NULL) + (fix_id IS NOT NULL) = 1)
);
CREATE UNIQUE INDEX job_steps_report_idx ON job_steps (report_id, position) WHERE report_id IS NOT NULL;
CREATE UNIQUE INDEX job_steps_fix_idx ON job_steps (fix_id, position) WHERE fix_id IS NOT NULL;

-- The Trigger skill a job followed, as copied at start:
-- { "name", "source": "builtin" | "custom", "description", "instructions", "helpers": [{ "name", "source", "description", "instructions" }] }.
-- Null on jobs from before; those keep playbook_name, playbook_rules and playbook_skills to read.
ALTER TABLE reports ADD COLUMN skill TEXT CHECK (skill IS NULL OR json_valid(skill));
ALTER TABLE fixes ADD COLUMN skill TEXT CHECK (skill IS NULL OR json_valid(skill));
ALTER TABLE reports RENAME COLUMN playbook_branches TO branches;
ALTER TABLE fixes RENAME COLUMN playbook_branches TO branches;
ALTER TABLE fixes RENAME COLUMN playbook_jira_ticket TO jira_ticket;
-- reports.playbook_id and fixes.playbook_id go: the tables are rebuilt without them.

DROP TABLE playbook_triggers;
DROP TABLE playbook_builtin_skills;
DROP TABLE playbook_skills;
DROP TABLE playbooks;
```

Migration of existing rows, in this order:

1. Each `playbooks` row becomes a `skills` row as in Behavior 30, with a new id.
2. Each `playbook_triggers` row becomes a `trigger_settings` row: `skill_id` the new Skill's (not on Reply in thread or
   Session message), and `branches` and `jira_ticket` from the Playbook. Each Skill the Playbook held, from
   `playbook_skills` and `playbook_builtin_skills`, becomes a `trigger_helper_skills` row for each Trigger it ran on.
3. `playbook_steps` rows move to `job_steps` with their columns as they are.
4. The Playbook tables are dropped. The new Skills' names and the Triggers they now serve are kept for the notice of
   Behavior 32 in a `settings` row, `triggers.migration_notice`, until the operator dismisses it.

## API

### Common

`TriggerView`, what the Triggers page reads:

```json
{
  "trigger": "verify",
  "skill": { "id": null, "name": "monitor-log-verify", "source": "builtin", "description": "…" },
  "helpers": [{ "id": "builtin:ops-console/code-review", "name": "code-review", "source": "builtin" }],
  "branches": "",
  "jira_ticket": false,
  "updated_at": null
}
```

- `skill`: null on Reply in thread and Session message. `id` is the Custom Skill's id, null for the built-in.
- `helpers`: A to Z. A Built-in skill's id is `builtin:<pack id>/<skill name>`, as on the Skills page.
- `branches`, `jira_ticket`: as on the Playbook before. `updated_at`: null while the Trigger has no row.

`JobSkill`, on a Report and a Fix as `skill`, null on jobs from before:

```json
{
  "name": "monitor-log-verify",
  "source": "builtin",
  "steps": []
}
```

`steps` is always empty: the console records no step. A Report and a Fix keep `playbook`, with its step rows, for jobs
from before this change; it is null on new ones. A Session drops its `playbook` field.

| Status | Error code | When |
| ------ | ---------- | ---- |
| 404 | `not_found` | an unknown Trigger |
| 400 | `validation_failed` | a Trigger skill on Reply in thread or Session message, a Skill that does not exist, more than 8 Helper skills or one twice, a branch name that is not one, Branch on a Trigger other than Verify and Fix, the Jira ticket on a Trigger other than Fix |

### `GET /triggers`

`{ "data": [TriggerView] }` in Trigger order, with `"notice": [{ "playbook": "…", "skill": "…", "triggers": ["verify"] }]`
while the migration notice stands, else `"notice": null`. `triggers` lists the Triggers the old Playbook ran on.

### `PATCH /triggers/:trigger`

Body, every field optional: `{ "skill_id": "…" | null, "helper_ids": ["…"], "branches": "…", "jira_ticket": true }`.
`skill_id` null puts back the built-in Trigger skill; `helper_ids` replaces the list. Answers `{ "data": TriggerView }`.

### `DELETE /triggers/notice`

Dismisses the migration notice. 204.

### `POST /fixes/:id/retry`

No body. Retries the failed Fix stage (Behavior 15) and answers `{ "data": Fix }`.

### Removed

`GET /playbooks`, `POST /playbooks`, `PATCH /playbooks/:id`, `DELETE /playbooks/:id`,
`PUT /playbook-triggers/:trigger`, `POST /reports/:id/retry` and `POST /jobs/:kind/:id/skip-step` answer 404. The
WebSocket event `playbook_step.updated` is gone, with no replacement.

## UI

Follows the Playbooks page of `design/ops-console-sidebar.html`, with these departures:

- **Triggers page** in place of Playbooks: the same sidebar item and Trigger list on the left; on the right, the
  selected Trigger's Trigger skill card (dropdown, source tag, link), Helper skills card (up to 8, with a picker), and
  Settings card (Branch, Jira ticket). No New Playbook, no "Your Playbooks", no flow canvas, palette, Step blocks or
  token meter. States: loading ("Reading Triggers…"), error with Retry, the migration notice, and a Custom Skill that is
  over the length limit.
- **Alert page**: a Report and a Fix show "Followed <skill>" with its source tag in place of the Playbook link and the
  step list. A job from before shows its Playbook name and its step rows, folded and read only. No "Retry from step N"
  or "Skip step N"; "Verify again" after a finished or failed Verification; a failed Fix shows the console's reason and
  "Retry from <stage>" (Ticket, Branch, Skill, PR).
- **Pull request page**: "Review PR" in place of "Agent Review" on the button; the review record and its dialog keep the
  name Agent Review.
- **Session header**: an Alert's Session shows the skill its last job followed; other Sessions show no Playbook link.
- **Skills page**: the five Trigger skills under Ops Console with a "Trigger skill · <Trigger>" tag; no "held by
  Playbooks" list on a Skill.
- **PROD**: no change.

## Rejected

- **Letting a Repo skill replace a whole Trigger**: the console must still check the result and do the push, the post
  and the Ticket; a Repo skill supplies the method inside those, through `trigger-skill-picker`.
- **Auto-picking a look-alike skill**: a wrong guess sends the run the wrong way unseen. `trigger-skill-picker` asks the
  operator once per Repo.
- **Keeping one agent turn per step**: the reason for the change; the steps cost the Rules and the console's lines again
  on every turn.
- **Recording each step with a console tool, for Retry and Skip from a step**: it kept a per-step mechanism in a design
  meant to save tokens, and it needs an agent tool that writes outside the run's folder. Decided later.
- **Migrating a Playbook into steps of the built-in skill**: two texts would claim the same Trigger; a Custom Skill keeps
  the operator's text whole and in their hands.

## Glossary

- **Trigger**: A place in a tab that starts the agent: Verify and Fix in Monitor, Review PR, Check reply, Address
  comments, Reply in thread and Session message on the Sessions and Pull requests pages. Each of the first five runs a
  Trigger skill; Reply in thread and Session message run none.
- **Trigger skill**: the one skill a Trigger's run follows: `monitor-log-verify`, `monitor-log-fix`, `pr-review`,
  `pr-reply-check`, `pr-comments-address`, or a Custom Skill the operator picked for the Trigger. Reply in thread and
  Session message have none. Until `trigger-skill-picker` ships, a Trigger runs its built-in Trigger skill unless the
  operator picked one of theirs.
- **Helper skill**: a skill the operator lets a Trigger's run load besides its Trigger skill, up to 8, set on the
  Triggers page.
- **Job**: a Trigger's run that follows its Trigger skill and then the console's closing turn: a Verification or a Fix.
  Review PR, Check reply and Address comments start a Round in a PR Session instead; Reply in thread and Session
  message are chats.
- **Skill**: a named instruction document the console keeps: a name, a description of when to use it, and Markdown
  instructions; a Built-in skill or a Custom Skill. Session messages load any; a Trigger's run loads its Trigger skill
  and Helper skills.
- **Project skill**: unchanged for Session messages; it is not a Trigger skill until `trigger-skill-picker` ships.
- **Default skill**: unchanged: a skill for documents and diagrams given to every run but a pull request's Round. A
  Helper skill, or a skill the Repo or folder provides, for the same output comes first.
- **Ticket**, **Fix**, **Scratch copy**, **PR Session**, **Agent Review**: "the Fix Playbook" becomes "the Fix Trigger's
  Jira ticket setting", "its Playbook's branch" becomes "the Trigger's Branch", "the Playbook of a Round's Trigger"
  becomes "the Round's Trigger skill".
- **Playbook**, **Built-in Playbook**, **Playbook step**, **Step block**: retired; a Playbook from before this change
  became a Custom Skill.
- **Skill picker**, **Skill pin**, **Shared skill folder**, **User skill**: defined in `trigger-skill-picker`.

## ADR

- **A Trigger runs one skill; the Playbook is retired**: each Trigger runs one Trigger skill, which owns the order of
  the work; the console keeps the brief, the locks, the closing turn or submit tool, and every write outside the run's
  folder. Considered: the Playbook (Rules, ordered steps run one turn each, and held Skills). It lost because one turn
  per step sent the Rules and the console's lines again on every step, three places that each said how confused
  operators, and a team's own method could not be handed to a Trigger. The trade-off: the console no longer knows which
  step a run is on, so a job shows no step rows and a failed job starts over instead of retrying from a step. ADR 0002's "Verify
  Playbook's branch" becomes "the Verify Trigger's Branch", its Address comments commit line gains the agent's own
  commits, and its "Playbook steps, one turn each" Considered option keeps its text.

## Seams

- **Unit** (backend vitest): the five Trigger skill texts: present, steps in the Built-in Playbook's order, no Datadog-only
  step, the Timeline line, the finding rules, the three outcomes, and one commit rule shared by the skill, the opening
  prompt and the tool description: 1 to 4.
- **Backend + SQLite** (vitest with the agent fixture, `backend/test/monitor.test.ts`): a Verification and a Fix in
  one skill run, a Fix with no commit, Verify again, a Fix stage retried, the removed step routes, a closing turn asked
  again, two at once, no tests, a Git URL clone, the Datadog brief, Connections reach: 5, 6, 9, 10, 11 to 23, 35.
- **Backend + SQLite** (`backend/test/pr-actions.test.ts`): a Round naming its Trigger skill, posting on a passing
  call, the reminder before Not submitted, chat Triggers with no Trigger skill: 7, 8, 18, 19, 23.
- **Backend + SQLite** (a migration test from a store holding Playbooks, `backend/test/playbooks.test.ts` becoming
  `triggers.test.ts`): names and clashes, instructions, Trigger settings and Helper skills, chat Playbooks, the notice,
  jobs from before and one running at the upgrade, the removed routes, the Trigger API and its errors: 24 to 27,
  30 to 34.
- **Browser** (Playwright, `frontend/e2e/playbooks.spec.ts` becoming `triggers.spec.ts`, and `pr-thread-actions.spec.ts`):
  the Triggers page, the dropdown and Helper skills, the deleted-skill question, old links, the button labels, "Followed"
  with no step list, an old job's rows read only, Verify again and a Fix stage's retry, the notice: 5, 13 to 17, 24 to
  29, 32.

## Out of scope

- The Skill picker, Skill pins, Shared skill folders and User skills: `trigger-skill-picker`.
- The run's skill allowlist and blocking Claude Code's own `verify`, `run`, `ship` and `steward`:
  `button-run-skill-allowlist`.
- The fixes to the shipped Ops Console pack skills (`git fetch`, `git stash`, sibling names): `shipped-skills-console-rules`.
- A Trigger skill per Repo before the picker ships.
