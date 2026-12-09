# Default skills for documents and diagrams

**Status:** shipped
**Design:** none. No new screen; the Skills page and the `$` menu do not list these skills.

## Problem

The operator asks the agent for a report, a README or a flow diagram and gets the model's habit: uneven headings, padded
prose, a diagram too big to read, a Mermaid block inside a `.md` file that the Viewer shows as code. The console ships no
skill for either kind of output, and the system prompt never says to use one. A skill a Repo keeps for docs or diagrams
loads only when project settings are on, and never in a Verification or a Fix. The operator wants a skill used
for both by default: the project's own when it has one, the console's when it has not.

## Behavior

1. The console ships two Default skills, text only: `docs` and `diagrams`. `docs` covers reports, specs, READMEs,
   runbooks, how-tos and summaries: the outline by the reader's task, plain prose, checks before hand-over, and where the
   file goes (the Session's output folder, `.md` unless asked otherwise; a run with no output folder gives the document in
   its reply and writes none into the Repo unless the task asks). `diagrams` covers Mermaid first (a `.mmd` file or
   a fenced block, which the Viewer draws), which diagram type answers which question, size and label limits, when `.dot`
   or SVG fits better, and checks before hand-over. Each has a name and a description that says when to use it.
2. Every run loads them except a pull request Round's (Review PR, Check reply, Address comments): Session messages in a
   Repo or an Anonymous Session, skill messages, Reply in thread, Verifications and Fixes. The agent sees their names and
   descriptions and loads the text through the `Skill` tool.
3. A Verification or a Fix is limited to its Trigger skill, with the Default skills added to its list. A Session message
   has no limit. A pull request Round's list holds its Trigger skill alone.
4. Every run's system prompt says: use a skill for documents and diagrams; a skill this run was given, or one this Repo or
   folder provides, for that kind of output comes first; otherwise the Ops Console `docs` skill for a document and the
   `diagrams` skill for a diagram, when they are in the skill list. The line sits after the output-file rule and before
   the other Repos rule, the Trigger's lines and the safety lines, and a run with no output folder gets it too.
5. A Repo's own skill is therefore used when it loads: project settings on, in a Session message. A Verification or a Fix
   sees only its Trigger skill and the Default skills, so there the Default skills are the fallback.
6. The Default skills are not on Discover or Yours and not in the `$` menu, and a Trigger can neither add nor drop them.
   There is nothing to install or uninstall. A Custom Skill may take the name `docs` or `diagrams`: a Default skill's
   name carries its plugin, `ops-console-defaults:docs`.
7. When the agent loads one, the Action Log records an action of kind `skill` with its name.
8. Each run gets its own copy of the skills, written when the run starts and removed when it ends. A spare process
   started ahead of the message gets its copy when it starts, and the copy is written again when the message arrives. What
   an earlier run or the idle time between runs changed never reaches a run, and a console update shows from the next run.
9. A Default skill adds method and never relaxes a rule. It tells the agent to keep secrets and customer data out of a
   document and a diagram's labels, and to commit a document the Repo keeps on its branch and never push it.
10. Must not regress: a Trigger run's skill list, a skill message's own skill, and a pull request Round, which holds its
    Trigger skill and no Default skill.

## Settled

- **Where**: a plugin folder per Session, `defaults-<session id>`, in the temp folder beside the per-run folders of a
  run's own skills. The Session names it so a spare process and the run it serves load the same path.
- **Name**: the plugin is `ops-console-defaults`; the skills are `ops-console-defaults:docs` and
  `ops-console-defaults:diagrams`.
- **Source**: text in backend code, beside the Ops Console pack's. They are not in the catalog, so no pack lists them.
- **Precedence is an instruction**: the console cannot tell whether a Repo has a docs skill, since Claude Code reads the
  Repo's. The agent picks by description, and the prompt line says which wins.
- **Pull request Rounds**: they read text the operator did not write and load no Default skill. The prompt line says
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

No change to the agent's reach. A Default skill is text read through the same channel as a Trigger skill and adds no
tool, Connection, command or file access. It sends a document to the output folder, or to a branch commit for a Repo
document, and never to a push. A run's commands run as the operator and can write anywhere
([ADR 0006](../adr/0006-agent-runs-are-not-sandboxed.md)), so a run steered by log or pull request text could rewrite its
own copy. Each run starts from a fresh copy, so the change reaches no later run.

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
- **Figma's `generate_diagram`**: a write tool that draws in Figma, outside the Viewer.
- **The prompt line without the skills**: it would say to use a skill when none exists.
- **The console picks the Repo's skill**: Claude Code reads Repo skills at run time; the console reads them only for the
  menu.

## Glossary

- **Default skill**: A skill the console gives every run except a pull request action's, for documents (`docs`) and
  diagrams (`diagrams`). No install; the Skills page and the `$` menu do not list it, and a Trigger can neither add nor drop
  it. A skill the Repo or folder provides for the same output comes first.

## ADR

None. Reversible, and it follows ADR 0005: Claude Code's own skill loading stays the integration point.

## Seams

- **Run options** (backend over the fake Agent SDK, `backend/test/default-skills.test.ts`): 2, 3, 10. Chat in a Repo,
  Anonymous chat, a job and a pull request Round, each with its `plugins` and `skills`.
- **System prompt** (backend over the fake Agent SDK): 4, 5. The line is in every run's prompt, ahead of the safety
  lines.
- **Plugin folder** (backend over the fake Agent SDK): 1, 8. Both `SKILL.md` files with a name and a description while the
  run goes, the copy gone after it, and a copy changed before the message rewritten, with the spare process used.
- **Skills service and menu** (backend + SQLite): 6.
- **Action Log** (backend over the fake Agent SDK, `backend/test/skills.test.ts`): 7, for any skill name.
- **Safety rules**: 9 has no seam of its own; review reads the skill text.

## Out of scope

- Checking the output in a live run: whether Claude Code picks the skill by its description.
- Skills for other kinds of output (spreadsheets, slide decks, PDFs).
