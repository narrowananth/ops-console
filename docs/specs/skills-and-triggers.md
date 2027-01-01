# Skills and Triggers

**Status:** current
**Screens:** the Skills page (Discover, Yours), the composer's `$` menu, the skill chip on a message, "Followed <skill>" on a Report and a Fix

A Skill is a method the agent reads: a name, a description of when to use it, and Markdown instructions. The console
ships Built-in skills in packs, the operator writes Custom Skills, a Repo brings Project skills, and the agent's own
program finds Agent skills. A Session message may run any of them; each Trigger runs the one Trigger skill the console
ships for it, and sees nothing else. Every run but a pull request Round also gets the two Default skills, for documents
and diagrams.

## Behavior

### Skills page

1. The Skills page is at `/skills` with the tabs Discover (the default) and Yours (`?tab=yours`). New Skill shows on
   Yours only. Yours lists the operator's Custom Skills A to Z with the open one beside the list; with none it says "No
   Skills yet." and keeps its tabs.
2. A Custom Skill's name is lowercase letters, digits and hyphens, at most 64 characters, unique among Custom Skills
   ignoring case, and never the name of a Built-in skill (installed or not) or a Trigger skill (409 `duplicate`). The
   description is at most 1,024 characters and the instructions at most 20,000; all three are required
   (`SKILL_LIMITS`, 400 `validation_failed`).
3. New Skill saves `new-skill` (or the first free `new-skill-N`) at once with placeholder text and opens it. Edits show a
   save bar with Discard and Save, stay in the browser until then, and mark the row with a dot. Delete asks first. The
   editor warns not to put secrets, connection strings or customer data in a Skill.
4. Discover lists the Skill packs with their count and Install or Installed. Two ship: Ops Console (`code-review`,
   `commit-message`, `grilling`, `humanizer`, `pr`, `refactor`, `retro`, `ship`, `spec`) and Caveman (`caveman`,
   `caveman-commit`, `caveman-review`, `investigate-first`, `lean-build`, `migration`, `safe-refactor`,
   `surgical-patch`, `verify-and-stop`). Opening a pack lists its skills by name, each opening to read-only text.
5. Ops Console also lists the five Trigger skills in the same list, each tagged with the button that runs it, and its
   count includes them. They belong to no pack: Install and Uninstall neither add nor remove them.
6. Install makes the pack's skills available at once; installing an installed pack changes nothing. Uninstall asks
   first. A Built-in skill has no edit or delete (409 `read_only`); `?skill=builtin:<pack>/<name>` opens it in its pack.
7. Every change of a Skill or a pack sends `skills.changed`.

### The `$` menu

8. Typing `$` in the composer of a `repo` or `anonymous` Session opens the menu. It lists Custom Skills, installed
   Built-in skills, the Project skills of the Session's Repo (`.claude/skills/<folder>/SKILL.md` with a name and a
   description in its header; a folder without one is skipped) and the Agent skills of the Session's harness under the
   program's name. A dev-tools Session and a pull request reply Session have no menu. Trigger skills and Default skills
   are never listed. An Agent skill that is also one of the console's shows once, as the console's.
9. Agent skills are what the program finds itself: Claude Code's from its account folder, plugins, claude.ai sync and
   the Repo; Codex's own list; Cursor's skill folders. They are read live, kept five minutes and never stored; a program
   that does not answer leaves its group out.
10. With no text the menu sorts A to Z, then Project, Custom, Built-in, Agent on a tie. Typed text ranks by score: an
    exact name, a name prefix, a word inside a name, a name holding it, the same on the description, then names holding
    its letters in order (`cvcm` finds `caveman-commit`).
11. Each row shows `$name`, the description on one line and a badge: the pack's name, Custom, Project or the program.
    Arrows move, Enter or Tab picks, Escape closes. The menu is read each time it opens. With nothing it says so and
    links to Discover; with no match, "No skills match".

### Skill messages

12. A skill message is a skill picked from the menu with a note, or a message starting `$name` (or `/name`) and a note.
    The note is the task. The run gets "Use the "<skill>" skill for this task." with the note, and no Session message
    lines; the next plain message gets them again. The message shows the skill with its badge, during the run and after
    a reload (`message_skills`).
13. Custom: the run gets that skill. Built-in: the skill with the rest of its installed pack, so `ship` can run `spec`,
    `code-review`, `commit-message` and `pr`. Project: the agent is told to use the Repo's own skill, which the program
    reads. On Claude Code, a Project skill whose header sets `disable-model-invocation: true` goes to the run as a copy
    of its text, with the path of its folder, since Claude Code refuses the agent such a skill. Only an operator's
    message gets the copy: text an agent or the console wrote, such as a `spawn_sessions` task, does not. The copy keeps
    the name and description and no other header setting, such as `allowed-tools` or `model`. Agent: the program takes it
    by its own syntax, `$name` on Codex and `/name` on Claude Code and Cursor. Every other skill in reach stays available.
14. A typed name that matches several resolves Project, then Custom, then Built-in; one that matches none is a plain
    message. A picked skill gone by the time of sending refuses with 404 `skill_not_found` ("no skill named <name>"): no
    run starts and the text stays.
15. A message starting `/ship` or `/steward` runs the console's own skill of that name, a Custom Skill first, then the
    Ops Console pack's `ship` when installed. With none the send is refused as not found, saying the console pushes and
    opens pull requests. Claude Code's bundled `ship` and `steward` never run from a message.
16. Editing a message resolves its skill again; Retry, Play and the carry-on after a restart keep the skill the run
    began with. A queued message names its skill by its typed `$name`.

### How a run gets its skills

17. The daemon writes a run's own skills (its Trigger skill or a skill message's) as a local plugin,
    `ops-console-skills`, in a fresh folder under `skill-runs/` in the data folder, which no other user of the computer
    can write to, and removes it when the run ends; a folder a crash leaves is removed by the start-up sweep after a
    day. Two Sessions get their own copies. A run whose skills cannot be written fails with "could not hand the Skills
    to the run:" and the reason, and never runs without them.
18. In a run a skill is `ops-console-skills:<name>`. A Built-in skill's text names its pack siblings in backticks; the
    daemon rewrites those to the plugin names when it writes the run's copy, so a call reaches the pack's copy and never
    a Project, user or Bundled skill of that name. The source text keeps bare names.
19. A Trigger run (a Verification's and a Fix's turns, a Reply in thread, every turn of a PR Session) gets a skill list
    (the SDK's `skills` option): its Trigger skill plus the Default skills, or the Default skills alone for Reply in
    thread, or the Round's Trigger skill alone in a PR Session. The agent sees only those names and descriptions, and
    the `Skill` tool refuses any other; the refused call shows in the transcript and the run goes on.
20. A Trigger run also denies Claude Code's bundled `ship`, `steward`, `verify`, `run` and `code-review`
    (`disallowedTools`), for the run and its subagents, less any name the run holds. A Session message gets no list and
    no deny rule, and sees every skill in reach.
21. When the agent loads a skill the Action Log records kind `skill` with its name, and the transcript shows
    `Skill <name>`.
22. Codex gets the same skills as folders on its skill path for the attempt; it reads every skill on its path, so a
    Trigger run on Codex is not held to its list. Cursor gets none of the console's skills.

### Default skills

23. Two Default skills ship as text: `docs` (reports, specs, READMEs, runbooks, how-tos, incident write-ups, release
    notes, summaries: the outline by the reader's task, plain prose, checks, and where the file goes) and `diagrams`
    (Mermaid first, as a `.mmd` file or a fenced block the Viewer draws; which type answers which question; size and
    label limits; `.dot` or SVG when Mermaid does not fit; checks). They tell the agent to keep secrets and customer
    data out, and to commit a document the Repo keeps on its branch and never push it.
24. Every run loads them except a pull request Round's: Session messages, skill messages, Reply in thread,
    Verifications and Fixes. They come from the plugin `ops-console-defaults` (`ops-console-defaults:docs`,
    `ops-console-defaults:diagrams`), written afresh into `defaults-<session id>` under the same `skill-runs/` when the
    run starts, so a spare process and the run it serves load one path and nothing an earlier run wrote reaches the next.
25. Every run's prompt says to use a skill for documents and diagrams: one the run was given or the Repo or folder
    provides comes first, else the Ops Console `docs` and `diagrams` skills when they are in the skill list.
26. They are not on Discover, Yours or the menu, nothing installs them, and a Trigger can neither add nor drop them. A
    Custom Skill may take the name `docs` or `diagrams`.

### Triggers

27. Verify, Fix, Review PR, Check reply and Address comments each run one Trigger skill the console ships:
    `monitor-log-verify`, `monitor-log-fix`, `pr-review`, `pr-reply-check` and `pr-comments-address`. The operator cannot
    pick another skill, add a helper skill or set anything: there is no Triggers page, and `/triggers` opens the last
    page. A button names what it does, never a skill.
28. A Trigger skill holds the steps of the work in order, as a checklist the agent copies, and says how the run ends.
    The steps of `monitor-log-verify` and `monitor-log-fix` are tagged "reads only" or "may write". Verify step 2 reads
    the commits around when the failures started. Review PR places a finding on its line when it has one, skips what an
    open thread already says, and keeps its severity scale and report sections in `pr-review` alone. Address comments
    ends each ticked thread done, already addressed or declined; the agent may commit to run the repository's checks.
29. A job (Verification or Fix) copies its Trigger skill when it starts (`reports.skill`, `fixes.skill`), and a Fix
    stage's retry runs that copy. The run is told "Follow the ops-console-skills:<name> skill: load it with the Skill
    tool, copy its checklist and work through its steps in order." A Round's opening prompt names its skill the same
    way, and every turn of the PR Session loads the Round's Trigger skill.
30. The console keeps what a skill never repeats: the brief, the closing turn or the submit tool, the branch, the Fix's
    commit turn and the parts its pull request description covers, the push, the pull request and the posts. The
    console records no step: a failed Verification starts over with Verify again, a failed Fix stage with its retry.
31. Every Trigger's run gets the console's shared lines on evidence, data and Connections, and code and git
    (`triggers/trigger-lines.ts`). Reply in thread and Session message run no Trigger skill and get their own lines on
    top; a skill message and a dev-tools Session get none.
32. A Report and a Fix show "Followed <skill>" with its source tag (Ops Console, or Yours on an older job that copied a
    Custom Skill) and no step list. An Alert's Session header shows the skill its last job followed.
33. A Fix makes no Jira issue; Jira stays an Integration for Sessions.

### Shipped skill text

34. No skill the console ships (both packs, the Trigger skills, the Default skills) tells the agent to run `git fetch`,
    `git pull`, `git push`, `git merge`, `git stash`, `gh pr create` or `gh pr merge`. A skill that compares with the
    production branch says "The console fetched origin before this run: compare with `origin/<production branch>`,
    never the local branch of that name." `refactor` undoes a step with `git restore` or a work-in-progress commit.
35. `ship` starts a server with the console's process tool and looks at the page with its browser tools; where those
    are missing it runs the tests and marks its Verified line `unit only`. `code-review` asks where the spec is only in
    a chat, and skips the Spec axis in a job. `grilling` and `spec` say they need the operator and belong in a chat;
    `spec` names `diagrams` as the fallback for `diagram-design` and writes to the output folder with no Repo. The pack
    says operator and production branch.
36. `caveman-commit` and `caveman-review` load only when named; the Caveman text drops what the console does not ship,
    and its NOTICE says the copy was trimmed.

## Settled

- **Text only**: a Skill has no scripts or files. Custom Skills live in SQLite, never read from `~/.claude/skills`.
- **Built-in text is live**: an update to the console changes it; installing copies nothing into Yours.
- **The tag lives on the message**: a Session has no skill mode.
- **A Trigger has no settings**: Verify and Fix read the Repo's default branch from origin (ADR 0010).
- **Skill list plus deny rules**: the list keeps out the Repo's and home's skills; deny rules hold in every permission
  mode and reach subagents, which the list alone does not. A Session message gets no deny rule, since `Skill(ship)`
  would also stop the pack's `ship`; the check before the run stops the bundled one.
- **The block list is five names**; a bundled skill Claude Code adds later is not blocked until a spec names it.
- **Default skills per Session folder**: a spare process must load the same path as the run it serves.
- **Precedence is an instruction**: the console cannot tell whether a Repo has a docs skill; the prompt says which wins.

## Not required

- **Personal skills** from `~/.claude`, per-skill uninstall, a catalog fetched from GitHub.
- **Proof a skill was followed**: the console shows which skill loaded.
- **Step rows, Retry or Skip from a step**.
- **A fresh menu while it is open**.
- **Protection from the run itself**: a run can rewrite its own skill copy; only the next run starts clean.

## Safety

A skill is text: it adds no tool, Connection, command or file access. A Trigger's text is method, not a lock: a run
that ignores it still has only the skills on its list. A pull request's code supplies no skill, setting or CLAUDE.md to
its Round.

## Database

See `backend/src/db/schema.ts`: `skills` (Custom Skills, name unique `COLLATE NOCASE`), `installed_skill_packs`,
`message_skills` (the prompt the agent got, what the operator typed, the skill's kind and name, and the run's start, so
a retry finds its skill), `reports.skill` and `fixes.skill` (`{ name, source, description, instructions }`, null on
older jobs).

## API

All under `/api`.

| Method and path | Body | Returns |
| --- | --- | --- |
| `GET /skills` | | `{ items: Skill[] }`: Custom and installed Built-in, A to Z |
| `POST /skills`, `PATCH /skills/:id`, `DELETE /skills/:id` | `{ name, description, instructions }` | `Skill`, or 204; `duplicate`, `read_only`, `not_found` |
| `GET /skill-packs` | | packs with `installed`, `skills`, `trigger_skills` (each with its `trigger`) |
| `POST`, `DELETE /skill-packs/:id/install` | | the pack, or 204 |
| `GET /skill-menu?session_id=&repo_id=&q=` | | `{ items: [{ kind, name, description, pack }] }` |
| `POST /sessions/:id/messages`, `.../messages/:message_id/edit` | `skill?: { kind: builtin \| custom \| project \| agent, name }` | as in `agent-runs.md`; 404 `skill_not_found` |
| `POST /fixes/:id/retry` | | the Fix |

A Built-in skill's id is `builtin:<pack>/<name>`; a Trigger skill's `builtin:ops-console/<name>`. WebSocket
`skills.changed` `{}`.

## UI

- **Skills page**: Behaviors 1 to 6; loading, empty, error with Retry, the save bar.
- **`$` menu**: reading, nothing installed, no match, error.
- **Message**: the skill's name and badge above its text.
- **Alert page**: "Followed <skill>", Verify again, "Retry from <stage>".

## Tests

- `backend/test/skills.test.ts`: 1 to 7, 17, 21. `skill-kinds.test.ts`: 8 to 16, 34 to 36.
- `skill-allowlist.test.ts`: 19, 20. `default-skills.test.ts`: 17, 23 to 26. `retention.test.ts`: 17.
- `triggers.test.ts`: 27 to 31, the upgrade from Playbooks. `monitor.test.ts`, `pr-actions.test.ts`: 29, 30.
- `frontend/e2e/skills.spec.ts`, `skill-kinds.spec.ts`, `triggers.spec.ts`: UI.

## Rejected

- **Playbooks** (Rules, one turn per step, held Skills): every step resent the rules (ADR 0010).
- **The operator picks each Trigger's skill on a Triggers page**: setup between a button and its skill.
- **Turning off every bundled skill**: takes `dataviz`, `claude-api` and the rest out of Session messages.
- **A prompt sentence instead of the skill list**: leaves the choice to the model.
- **Install as a copy into Yours**: it drifts from the console's text.
- **A Default skills pack**: an uninstalled pack gives nothing by default.
- **Sibling names written as `ops-console-skills:<name>` in the source**: harder to read on the Skills page.
