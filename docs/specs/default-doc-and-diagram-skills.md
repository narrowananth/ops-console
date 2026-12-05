# Default skills for documents and diagrams

**Status:** shipped
**Design:** none. No new screen; the Skills page and the `$` menu do not list these skills.

## Problem

The operator asks the agent for a report, a README or a flow diagram and gets the model's habit: uneven headings, padded
prose, a diagram too big to read, a Mermaid block inside a `.md` file that the Viewer shows as code. The console ships no
skill for either kind of output, and the system prompt never says to use one. A skill a Repo keeps for docs or diagrams
loads only when project settings are on, and never in a Playbook run that holds Skills. The operator wants a skill used
for both by default: the project's own when it has one, the console's when it has not.

## Behavior

1. The console ships two Default skills, text only: `docs` and `diagrams`. `docs` covers reports, specs, READMEs,
   runbooks, how-tos and summaries: the outline by the reader's task, plain prose, checks before hand-over, and where the
   file goes (the Session's output folder, `.md` unless asked otherwise; a run with no output folder gives the document in
   its reply and writes none into the Repo unless the task asks). `diagrams` covers Mermaid first (a `.mmd` file or
   a fenced block, which the Viewer draws), which diagram type answers which question, size and label limits, when `.dot`
   or SVG fits better, and checks before hand-over. Each has a name and a description that says when to use it.
2. Every run loads them except a run of a pull request action Session (Review PR, Check reply, Address comments): chats
   in a Repo or an Anonymous Session, skill messages, Playbook runs and jobs. The agent sees their names and descriptions
   and loads the text through the `Skill` tool.
3. A run that holds Playbook Skills is still limited to them, with the Default skills added to its list. A Playbook run
   that holds none has no limit, as before.
4. Every run's system prompt says: use a skill for documents and diagrams; a skill this run's Playbook holds, or one this
   Repo or folder provides, for that kind of output comes first; otherwise the Ops Console `docs` skill for a document and the `diagrams` skill for a
   diagram, when they are in the skill list. The line sits after the output-file rule and before the operator's rules and
   the safety lines, and a run with no output folder gets it too.
5. A Repo's own skill is therefore used when it loads: project settings on, no Playbook Skills held. In a Playbook run that
   holds Skills the Repo's skills stay out (`skill-kinds-in-session` 23), so there the Playbook's skill comes first and the
   Default skills are the fallback.
6. The Default skills are not on Discover or Yours, not in the `$` menu, not attachable to a Playbook, and not counted in a
   Playbook's limit of 8. There is nothing to install or uninstall. A Custom Skill may take the name `docs` or `diagrams`:
   a Default skill's name carries its plugin, `ops-console-defaults:docs`.
7. When the agent loads one, the Action Log records an action of kind `skill` with its name (`playbook-skills` 14).
8. Each run gets its own copy of the skills, written when the run starts and removed when it ends. A spare process
   started ahead of the message gets its copy when it starts, and the copy is written again when the message arrives. What
   an earlier run or the idle time between runs changed never reaches a run, and a console update shows from the next run.
9. A Default skill adds method and never relaxes a rule. PROD values stay out of files, the Run sandbox applies, and a run
   never pushes or merges.
10. Must not regress: Playbook Skills and their allowlist, a skill message's own skill, and a pull request action run,
    which has no Skill plugin and no allowlist.

## Settled

- **Where**: a plugin folder per Session, `defaults-<session id>`, in the temp folder beside the per-run folders of
  Playbook Skills. The Session names it so a spare process and the run it serves load the same path.
- **Name**: the plugin is `ops-console-defaults`; the skills are `ops-console-defaults:docs` and
  `ops-console-defaults:diagrams`.
- **Source**: text in backend code, beside the Ops Console pack's. They are not in the catalog, so no pack lists them.
- **Precedence is an instruction**: the console cannot tell whether a Repo has a docs skill, since Claude Code reads the
  Repo's. The agent picks by description, and the prompt line says which wins.
- **Pull request action runs**: they read text the operator did not write and load no Default skill. The prompt line says
  "when they are in your skill list", so it does not send such a run looking for them.

## Not required

- **Proof the skill was used**: the Action Log shows which skill loaded, not whether the agent followed it.
- **A check of the output by the console**: the skills tell the agent to check a diagram parses and a document reads well;
  the console runs neither check.
- **New text mid-run**: a run in progress keeps what it loaded, and a console update shows from the next run.
- **Protection from the run itself**: a run's commands can write its own copy and change what it reads. Only the next run is
  protected.
- **Turning them off or editing them**: they are the console's text, as the Built-in skills are.
- **The skills in this repo's `.agents/skills/`**: they stay for this repo's developers.

## Safety

No change to the agent's reach. A Default skill is text read through the same channel as a Playbook Skill and adds no
tool, Connection, command or file access. It sends a document to the output folder, or to a branch commit for a Repo
document, and never to a push. A run's commands can write anywhere (ADR 0006 guards the Keychain only), so a run steered by
log or pull request text could rewrite its own copy. Each run starts from a fresh copy, so the change reaches no later
run.

## Database

None.

## API

None. The Default skills appear in no endpoint.

## UI

None. No screen shows them; an agent response that loads one shows the usual skill row in the transcript.

## Rejected

- **One shared folder written at daemon start**: a run's commands can write it, so one steered run would change the text
  every later run reads until the next start.
- **A random folder per run**: a spare process starts before the message and has to load the same path as the run it
  serves, or the spare is wasted.
- **Install them as a Skill pack**: the ask was a default. An uninstalled pack gives nothing by default.
- **Ship `diagram-design` from `.agents/skills/`**: 30 KB with scripts and reference files. Skills here are text only and
  have to load cheaply.
- **Figma's `generate_diagram`**: a write tool that asks for an Approval and draws in Figma, outside the Viewer.
- **The prompt line without the skills**: it would say to use a skill when none exists.
- **The console picks the Repo's skill**: Claude Code reads Repo skills at run time; the console reads them only for the
  menu.

## Glossary

- **Default skill**: A skill the console gives every run except a pull request action's, for documents (`docs`) and
  diagrams (`diagrams`). No install; the Skills page and the `$` menu do not list it, and a Playbook cannot attach or drop
  it. A skill the Repo or folder provides for the same output comes first.

## ADR

None. Reversible, and it follows ADR 0005: Claude Code's own skill loading stays the integration point.

## Seams

- **Run options** (backend over the fake Agent SDK): 2, 3, 10. Chat in a Repo, Anonymous chat, Playbook run, job and pull
  request action run, each with its `plugins` and `skills`.
- **System prompt** (backend over the fake Agent SDK): 4, 5. The line is in every run's prompt, ahead of the safety
  lines.
- **Plugin folder** (backend over the fake Agent SDK): 1, 8. Both `SKILL.md` files with a name and a description while the
  run goes, the copy gone after it, and a copy changed before the message rewritten, with the spare process used.
- **Skills service and menu** (backend + SQLite): 6.
- **Action Log** (backend over the fake Agent SDK): 7, as `playbook-skills` 14 pins for any skill name.
- **Safety rules**: 9 has no seam of its own; `skill-kinds-in-session` 19 pins it for every skill.

## Out of scope

- Checking the output in a live run: whether Claude Code picks the skill by its description.
- Skills for other kinds of output (spreadsheets, slide decks, PDFs).
