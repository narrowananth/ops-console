import { WritingStyle } from '@ops-console/shared';

/** What a writing style adds to the prompts; `custom` is the operator's own words. */
export type WritingPolicy = {
  style: WritingStyle;
  commitInstructions?: string;
  pullRequestInstructions?: string;
};

export const CONVENTIONAL_COMMITS: WritingPolicy = {
  style: WritingStyle.ConventionalCommits,
  commitInstructions:
    'Use Conventional Commits when generating commit subjects. Prefer the narrowest accurate type and include a scope only when it is obvious from the diff. Start the description after the colon with a lowercase word, never a proper noun or acronym, because commitlint rejects a capitalized description.',
  pullRequestInstructions:
    "Keep the pull request title concise. When the listed commits use Conventional Commits, write the title as a Conventional Commit subject too, for example 'feat(web): add a recorder', with the narrowest accurate type, a scope only when obvious, and a lowercase description. Otherwise do not force Conventional Commit syntax into the title.",
};

export const REPO_CONVENTIONS: WritingPolicy = {
  style: WritingStyle.RepoConventions,
  commitInstructions: "Follow the repository's established commit message style when examples are available.",
  pullRequestInstructions:
    "Follow the repository's established pull request title and body style when examples are available.",
};

/** The text cut at `max` characters, never through half an emoji, with a marker that it was cut. */
export function limitSection(value: string, max: number): string {
  if (value.length <= max) return value;
  const last = value.charCodeAt(max - 1);
  const cut = value.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
  return `${cut}\n\n[truncated]`;
}

function instruction(text: string | undefined, heading = 'Additional instructions:'): string[] {
  const trimmed = text?.trim();
  return trimmed ? ['', heading, limitSection(trimmed, 20_000)] : [];
}

export function commitMessagePrompt(input: {
  branch: string | null;
  stagedSummary: string;
  stagedPatch: string;
  includeBranch: boolean;
  policy: WritingPolicy;
}): string {
  return [
    'You write concise git commit messages.',
    input.includeBranch
      ? 'Return a JSON object with keys: subject, body, branch.'
      : 'Return a JSON object with keys: subject, body.',
    'Rules:',
    '- subject must be imperative, <= 72 chars, and no trailing period',
    '- body can be empty string or short bullet points',
    ...(input.includeBranch ? ['- branch must be a short semantic git branch fragment for this change'] : []),
    '- capture the primary user-visible or developer-visible change',
    ...instruction(input.policy.commitInstructions),
    '',
    `Branch: ${input.branch ?? '(detached)'}`,
    '',
    'Staged files:',
    limitSection(input.stagedSummary, 6_000),
    '',
    'Staged patch:',
    limitSection(input.stagedPatch, 40_000),
  ].join('\n');
}

export function pullRequestPrompt(input: {
  baseBranch: string;
  headBranch: string;
  commitSummary: string;
  diffSummary: string;
  diffPatch: string;
  policy: WritingPolicy;
}): string {
  // Presets carry instructions too, but only the operator's own may replace the default body format.
  const ownWords = input.policy.style === WritingStyle.Custom && Boolean(input.policy.pullRequestInstructions?.trim());
  const bodyRules = ownWords
    ? [
        "- by default, the body is markdown with headings '## Summary' (short bullet points) and '## Testing' (bullet points with concrete checks or 'Not run' where appropriate)",
        '- follow the additional instructions below; where they conflict with this default body format, including asking for an empty body, they win',
      ]
    : [
        "- body must be markdown and include headings '## Summary' and '## Testing'",
        '- under Summary, provide short bullet points',
        "- under Testing, include bullet points with concrete checks or 'Not run' where appropriate",
      ];
  return [
    'You write source control pull request content.',
    'Return a JSON object with keys: title, body.',
    'Rules:',
    '- title should be concise and specific',
    ...bodyRules,
    ...instruction(input.policy.pullRequestInstructions),
    '',
    `Base branch: ${input.baseBranch}`,
    `Head branch: ${input.headBranch}`,
    '',
    'Commits:',
    limitSection(input.commitSummary, 12_000),
    '',
    'Diff stat:',
    limitSection(input.diffSummary, 12_000),
    '',
    'Diff patch:',
    limitSection(input.diffPatch, 40_000),
    '',
    'Now write the title and body for these code changes.',
  ].join('\n');
}

export function branchNamePrompt(message: string): string {
  return [
    'You generate concise git branch names.',
    'Return a JSON object with key: branch.',
    'Rules:',
    '- Branch should describe the requested work from the user message.',
    '- Return a valid Git branch name without spaces.',
    '- Keep it short and specific (2-6 words), in lowercase with hyphen-separated words.',
    '- Return only the descriptive branch fragment, without a prefix or namespace. The application adds the configured prefix.',
    '',
    'User message:',
    limitSection(message, 8_000),
  ].join('\n');
}

export function sessionTitlePrompt(message: string): string {
  return `Generate a title that will help the user recognize this Ops Console Session weeks later.
Return JSON with keys title and needsRefinement.
Set needsRefinement to true only if the subject is still unknown, such as an unresolved link, "fix this", or an unexplained attachment. Otherwise set it to false.

Before answering, silently reduce the request to:
- Subject: What system, feature, or problem is this really about?
- Outcome: What does the user ultimately want to understand or change?
- Incidental instructions: What only describes how the agent should do the work?

Title the subject and outcome. Discard incidental instructions.

Editorial rules:
- Write a natural, specific sidebar label in the user's language, in sentence case. Aim for 24 characters and 2-4 words.
- Before shortening, identify what would make a similar title wrong. Keep that distinction: the affected platform rather than the working one, an exact code name, or both sides of a comparison. Use “vs” for a true comparison.
- Cut generic verbs, process words, and redundant modifiers first. Go longer to keep meaning. Never clip a word or use ellipses.
- Capture the umbrella goal when the request lists several symptoms or steps.
- Name the product change, not the mock, plan, report, branch, or PR used to produce it.
- Models, subagents, tools, output formats, and monitoring instructions do not belong in the title unless they are themselves the topic.
- For reviews, name what is being reviewed and the relevant concern. Avoid generic titles such as "Review PR 123".
- For research, name the question domain rather than the requested research process.
- Do not claim the work is complete.
- Do not copy and truncate the user's message.
- Avoid project names already visible in the UI, quotes, labels, filler, and trailing punctuation.
- If a linked PR or issue is the only source of the subject, use the user's stated action plus its number, such as "PR 8588 takeover". This is the one case where a PR or issue number belongs in the title.

User message:
${limitSection(message, 8_000)}`;
}

/**
 * The first balanced JSON object in a model's reply, which may wrap it in prose or a code fence; the reply itself when
 * it holds none.
 */
export function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  let firstObject: string | undefined;
  for (let start = trimmed.indexOf('{'); start >= 0; start = trimmed.indexOf('{', start + 1)) {
    const end = balancedEnd(trimmed, start);
    if (end < 0) continue;
    const candidate = trimmed.slice(start, end + 1);
    try {
      const value: unknown = JSON.parse(candidate);
      if (value !== null && typeof value === 'object' && Object.keys(value).length > 0) return candidate;
    } catch {
      // Not JSON: a brace in prose; try the next one.
    }
    firstObject ??= candidate;
  }
  return firstObject ?? trimmed;
}

function balancedEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth++;
    else if (char === '}') {
      depth--;
      if (depth === 0) return index;
    }
  }
  return -1;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function sliceWholeGraphemes(value: string, maxUnits: number): string {
  let result = '';
  for (const { segment } of segmenter.segment(value)) {
    if (result.length + segment.length > maxUnits) break;
    result += segment;
  }
  return result;
}

/** A backstop for models that ignore the preset's lowercase rule; acronyms and names such as GitHub stay. */
const CONVENTIONAL_CAPITALIZED = /^([a-z]+(?:\([^)\n]*\))?!?: )([A-Z][a-z]*)(?![A-Za-z0-9])/;

/** One line, no trailing period, at most 72 characters; `Update project files` when nothing is left. */
export function commitSubject(raw: string, conventional: boolean): string {
  const line = (raw.trim().split(/\r?\n/)[0] ?? '').trim().replace(/[.]+$/, '').trim();
  const subject = conventional
    ? line.replace(CONVENTIONAL_CAPITALIZED, (_, prefix: string, word: string) => prefix + word.toLowerCase())
    : line;
  return sliceWholeGraphemes(subject, 72).trimEnd() || 'Update project files';
}

export function pullRequestTitle(raw: string): string {
  return (raw.trim().split(/\r?\n/)[0] ?? '').trim() || 'Update project changes';
}

/** The model's title on one line, unquoted; null when it gave none or echoed the key `title`. */
export function sessionTitleText(raw: string): string | null {
  const title = (raw.trim().split(/\r?\n/)[0] ?? '')
    .trim()
    .replace(/^(['"`])((?:(?!\1).)*)\1$/, '$2')
    .trim()
    .replace(/\s+/g, ' ');
  return title && title.toLowerCase() !== 'title' ? title : null;
}

/** Lowercase, hyphens, at most 64 characters; `update` when nothing is left. */
export function branchFragment(raw: string): string {
  const normalized = raw
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase()
    .replace(/['"`]/g, '')
    .replace(/^[./\s_-]+|[./\s_-]+$/g, '');
  const fragment = normalized
    .replace(/[^a-z0-9/_-]+/g, '-')
    .replace(/\/+/g, '/')
    .replace(/-+/g, '-')
    .replace(/^[./_-]+|[./_-]+$/g, '')
    .slice(0, 64)
    .replace(/[./_-]+$/g, '');
  return fragment || 'update';
}
