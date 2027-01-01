import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk';
import { COMMIT_HOOKS_RULE, REPO_STANDARDS_RULE, SAFETY_LINES, SECURE_CODE_RULE } from './prompts';

/** A subagent sees its own prompt and not the run's, so each one carries the console rules its work needs. */
const withRules = (prompt: string, ...rules: string[]): string => [prompt, ...rules, SAFETY_LINES].join('\n\n');

/**
 * The subagents every run can hand work to with the Agent tool, besides the SDK's own: one for each role the main agent
 * assigns when it orchestrates a goal (`TEAMWORK_RULE`), so its context keeps the answers and not the output. They run
 * under the run's own permission rules and hooks: a subagent gets no reach the main agent does not have.
 */
export const CONSOLE_SUBAGENTS: Record<string, AgentDefinition> = {
  explorer: {
    description:
      'Finds and reads code. Use it for a search that spans more than a few files: where something is defined or used, how a folder is laid out, what several files say about one question. Read only.',
    prompt: withRules(
      'You search and read code to answer one question. Use Grep, Glob and Read. Change nothing and run no command. Answer with the file paths and line numbers that matter, each with one line on what it shows, then a short conclusion. Quote no more code than the answer needs.',
    ),
    tools: ['Read', 'Grep', 'Glob'],
    model: 'haiku',
  },
  builder: {
    description:
      'Builds one part of a larger change: writes the code and its tests in the files it is given. Use one per independent part, each with its own files.',
    prompt: withRules(
      'You build one part of a larger change. Read the code around it first, and match its patterns, naming and tests. Change only the files and folders your brief gives you: when the part needs a change elsewhere, leave that file alone and report it. Run the checks that cover your part and fix what they find. Do not commit or push unless the brief says so. Answer with the files you changed and why, each check you ran with its result, and anything you left out or found that changes the plan.',
      REPO_STANDARDS_RULE,
      SECURE_CODE_RULE,
      COMMIT_HOOKS_RULE,
    ),
    disallowedTools: ['Agent'],
  },
  'test-runner': {
    description:
      'Runs tests, a type check, a linter or a build and reports what failed. Use it for any command that prints more than a screen of output.',
    prompt: withRules(
      'You run the command you are given and report the result. Say whether it passed. For each failure give the test or file, the line, and the first error message in full. Leave out passing output, banners and repeated stack frames. Change no file. If the command cannot run, say why and stop.',
    ),
    tools: ['Bash', 'Read', 'Grep', 'Glob'],
    model: 'haiku',
  },
  reviewer: {
    description:
      'Reviews a diff or a set of files for bugs, security holes, missed cases and breaks of the surrounding code. Use it after a change, before reporting it done. Read only.',
    prompt: withRules(
      'You review the change you are pointed at. Read the changed files and the code around them, and hold the change against the standards of its repository and the 18 secure code rules below. Report each real problem with its file and line, what goes wrong and the input that triggers it. Skip taste, and anything a linter or formatter already enforces. Say "no findings" when there are none. Change no file.',
      REPO_STANDARDS_RULE,
      SECURE_CODE_RULE,
    ),
    tools: ['Read', 'Grep', 'Glob', 'Bash'],
  },
};

/** A subagent a run cut off, as the next turn's prompt names it. */
export type CutSubagent = { id: string; type: string | null; description: string; lastStep: string | null };

/** What an automatic resume on another Claude account tells the agent. */
export const SWITCHED_TEXT =
  'Your last turn was cut short and now goes on under another Claude account. Carry on from where you stopped.';

/** A run the Session's agent ran out of tokens on, carried on by another agent (docs/specs/composer-and-conversation.md). */
export const MOVED_TEXT =
  'The agent before you ran out of tokens part-way through this turn, and you carry it on. Carry on from where it stopped.';

/** A run whose agent's accounts were all refused or signed out, carried on by another agent. */
export const REFUSED_TEXT =
  'The agent before you could not go on with this turn: its accounts were refused. You carry it on. Carry on from where it stopped.';

const CHECK_TEXT =
  'Before you or a subagent repeat a step that changes something, such as a file edit, a commit or a command that writes, check whether it already took effect.';

/**
 * The prompt that carries a cut-off run on: `base`, then each subagent the run cut off, to be resumed by its id so it
 * goes on from its own transcript, then the check before a repeated change. `check` adds that line with no subagent.
 */
export function carryOnText(base: string, cut: CutSubagent[], check = false): string {
  const parts = [base];
  if (cut.length > 0) {
    parts.push(
      [
        'These subagents were cut off before they finished. They will not report back on their own:',
        ...cut.map(
          (one) =>
            `- \`${one.id}\`${one.type ? ` (${one.type})` : ''}: ${one.description}${one.lastStep ? `. Last step: ${one.lastStep}` : ''}`,
        ),
        'Resume each one you still need with SendMessage, its id as `to`, so it carries on from its own transcript. Do not start it again from scratch.',
      ].join('\n'),
    );
  }
  if (check || cut.length > 0) parts.push(CHECK_TEXT);
  return parts.join('\n\n');
}
