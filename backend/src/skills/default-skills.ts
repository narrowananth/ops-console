import type { PackSkill } from '@ops-console/shared';

/**
 * The skills every run but a pull request action's loads, for the work every Session does: documents and diagrams. A
 * skill the run was given or the Repo or folder provides for the same output comes first (`DOCUMENT_SKILLS_RULE`).
 * Text only, and not in the catalog: they need no install, and neither Discover nor the `$` menu lists them.
 */
export const DEFAULT_SKILLS: PackSkill[] = [
  {
    name: 'docs',
    description:
      'Write a document for a reader: a report, spec, README, runbook, how-to, incident write-up, release notes or summary. Use it before writing any such file for the operator, or when asked to rewrite or tighten one. Sets the outline, the plain-prose rules, the checks and where the file goes.',
    instructions: `# Documents

Use this for any document a reader will keep or act on: a report, spec, README, runbook, how-to, incident write-up, release notes or summary. It covers structure, voice and where the file goes. When the operator, the skill you follow or the task already fixes a format (a Report with named sections, a pull request description, a commit message), that format wins and this skill covers only what it leaves open.

## Before you write

1. Name the reader and what they will do with the page: decide, follow steps, review, or look something up later. If you cannot say it in one sentence, you are not ready to write.
2. Look in the Repo or folder for a house style: a document of the same kind, a docs folder, a template, CONTRIBUTING or a style guide. Match its headings, tone and location. A skill this run was given or the Repo provides for documents comes before this one.
3. Collect the facts from the code, the logs and the task. Never invent a number, name, date, command or link. Write "unknown" for a gap and say what would settle it.

## Shape

- Put the answer first. The title says what the document is. The first paragraph gives the conclusion, the decision asked for, or what the reader will be able to do. Background comes after.
- Pick the outline by the reader's task:
  - Report or incident write-up: summary, what happened or was found, evidence, impact, next steps with one owner each.
  - Spec or proposal: problem, behavior as numbered items a test could check, decisions with the alternatives that lost, what is left out.
  - How-to or runbook: when to use it, prerequisites, numbered steps with one action and its expected result each, how to confirm it worked, how to undo it.
  - README: what it is in one sentence, how to run it with commands to copy, how to use it, where to read more.
  - Summary or release notes: the result in three sentences, then the details in the order the reader cares about them.
- Headings are short noun phrases a reader can skim to their answer: one \`#\` title, \`##\` sections, \`###\` only inside a long section. Drop a section that has nothing to say instead of writing "N/A".
- Use a table for facts that share columns (options, environments, results) and a numbered list for steps in order. Write everything else as paragraphs. A bullet list is not a way to skip writing sentences.
- Put code, commands, paths, config keys and error text in code spans or fenced blocks with a language, copied exactly.
- A diagram goes in its own \`.mmd\` file (see the diagrams skill), named in the text. The console draws \`.mmd\` files but shows a mermaid block inside a \`.md\` file as code. A file read on GitHub or GitLab, which draw that block in place, may hold it inline.

## Prose

- Use plain words, short sentences, the active voice and concrete subjects: "the job fails", not "failures may potentially occur".
- State the claim and its evidence. No "in this document we will", no recap of what you just said, no closing offer of more help.
- Use one term per thing, the same word every time. Spell out an abbreviation at first use.
- Cut contrasts built as "not X but Y", groups of three used for rhythm, stacked hedges (may, might, potentially), and words such as crucial, robust, seamless, leverage and delve. Use commas and periods where you would reach for a dash. Bold only a warning the reader must not miss.
- Write dates as 2025-03-07, give numbers their units, and spell links out in full.
- Claim only what you verified. Mark a guess as a guess. Say which command you ran and what it printed.
- Make it as short as the reader's task allows.

## Where the file goes

- A file for the operator goes in the output folder listed under Session folders, as \`.md\` unless they ask for another type. When no output folder is listed (a job or a read-only run), put the document in the reply, or where the task names it. Never write it into the Repo's working folder unless the task asks for a file in the Repo. The console draws Markdown with headings, tables, lists and code blocks, and drops raw HTML and remote images. Data goes in \`.csv\` or \`.json\`.
- A document the Repo should keep (a README, a page under \`docs/\`, an ADR) is a change to the Repo: write it where the Repo keeps such files and commit it on the branch. Never push.
- Name the file for what it is, in kebab case: \`checkout-timeout-report.md\`, not \`final-v2.md\`.
- In the reply, give the file name and the conclusion in a sentence or two. Do not paste the document into the chat.

## Before you hand it over

1. Read it as the reader. Could they do their task with this page alone?
2. Check every command, path, number and name against the source.
3. Check that the headings skim to the answer, nothing is said twice, and no section is one the reader would skip.
4. Check that each link and file name exists.
5. Keep out secrets, tokens, customer data and values read from a PROD Connection.`,
  },
  {
    name: 'diagrams',
    description:
      'Draw a diagram: a flow, sequence, architecture, state machine, data model, dependency map or schedule. Use it before writing any diagram for the operator or for a document. Mermaid first (the console draws .mmd files and mermaid blocks), Graphviz .dot or SVG when Mermaid does not fit.',
    instructions: `# Diagrams

Use this when the operator asks for a diagram (a flow, architecture, sequence, state machine, data model, dependency map, schedule) or when a document needs one. Draw one when the reader learns more from it than from a paragraph or a table. A list of things is a table, and a diagram of one box is a sentence.

A diagram skill this run was given or the Repo provides comes before this one: follow its style and tools.

## Pick the question, then the type

One diagram answers one question. With two questions, draw two diagrams.

| The reader asks | Draw |
| --- | --- |
| What happens, in what order, with which branches | \`flowchart LR\` |
| Which part calls which, in time order | \`sequenceDiagram\` |
| What states it can be in, and what moves it | \`stateDiagram-v2\` |
| What entities or tables exist and how they relate | \`erDiagram\` |
| What the parts of a system are and how they connect | \`flowchart\` with \`subgraph\` boxes |
| Which classes exist and how they relate | \`classDiagram\` |
| What is scheduled when | \`gantt\` |
| What happened when | \`timeline\` |

Stay with these. Skip the beta types (\`architecture-beta\`, \`block-beta\`, \`sankey-beta\`): their syntax changes between Mermaid versions.

## Size and labels

- Keep a flowchart to about 12 nodes, a sequence to 6 participants and a state machine to 8 states. Past that, split: an overview with each subsystem as one node, then one diagram per subsystem.
- Label a node with a noun or a short action, one to four words: \`Verify route\`, \`Postgres\`. Label an edge only where the line would be unclear: yes or no, a protocol, an event.
- Run a flow left to right and a hierarchy top down. Reorder nodes to remove crossing lines before you add anything.
- Use short ASCII ids (\`api\`, \`db\`) and quote a label that holds punctuation: \`A["Retry (3x)"]\`.
- Colour has to mean something. Highlight the one or two nodes the reader must look at with \`classDef\` and leave the rest plain.
- The console draws Mermaid at its strict level. Labels are text only: no HTML, no Markdown, no links, no click handlers, no \`%%{init}%%\` directive.

## Syntax traps

- A node id of \`end\` closes a subgraph; use \`done\`.
- Write arrows with spaces around them (\`A --> B\`), so an id that starts with \`o\` or \`x\` is not read as part of the arrow.
- Close every \`subgraph\` with \`end\` and every quote you open.
- In a \`sequenceDiagram\`, a \`;\` or \`#\` in message text breaks the line. Rephrase it.
- \`erDiagram\` relations read \`A ||--o{ B : places\`; attributes go in a braces block, type before name.
- \`gantt\` needs a \`dateFormat\` line; group the tasks under \`section\` lines.

## Files

- Mermaid first. Write \`<name>.mmd\` in the output folder listed under Session folders; the console draws it and offers a Source toggle. With no output folder listed (a job or a read-only run), give the diagram in the reply as a fenced block, and write no file into the Repo's working folder unless the task asks for one. A small diagram that answers a question in chat goes in a fenced block with the language \`mermaid\`, which has an Expand button.
- In a \`.md\` file, a fenced \`mermaid\` block draws on GitHub and GitLab but shows as code in the console. Write the \`.mmd\` as well when the operator will read it in the console.
- Use Graphviz \`.dot\` when layout matters more than grammar: many cross edges, clusters, a dependency graph too wide for Mermaid. Start from \`digraph G { rankdir=LR; node [shape=box]; }\`.
- Use SVG when you must place things by hand or draw axes. Make it self-contained: a \`viewBox\`, a \`<title>\`, text as \`<text>\`, no script, no external images or fonts. Put a chart's numbers in a \`.csv\` beside it.
- A diagram for the Repo's docs follows the Repo's convention, often a fenced \`mermaid\` block in the Markdown file.
- Draw with files. Call a connector's diagram tool only when the operator names it.

## Before you hand it over

1. Check that it parses. A bad line shows as "Could not draw it" with the parser's message, so read each line against the traps above. Run \`mmdc\` or \`dot -Tsvg\` when either is installed.
2. State the question it answers, in the title or one line beside it.
3. Remove every node nothing depends on, and every edge the layout already implies.
4. Check names against the code and the docs: the service, table and state names the operator uses.
5. Keep secrets, hostnames, account ids and values read from a PROD Connection out of labels.
6. In the reply, name the file and say in one sentence what the diagram shows.`,
  },
];
