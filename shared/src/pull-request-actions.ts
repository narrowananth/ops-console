import { z } from 'zod';
import { GitHost } from './repos';

/** How a merge lands on the base branch. */
export enum PrMergeMethod {
  Merge = 'merge',
  Squash = 'squash',
  Rebase = 'rebase',
}

/** What a Git host lets the console do to a pull request beyond reading, commenting and merging it. */
export enum PrCapability {
  /** Edit the title and description. */
  Edit = 'edit',
  /** Close and reopen. */
  Close = 'close',
  /** Mark ready for review, or back to draft. */
  Draft = 'draft',
  Reviewers = 'reviewers',
  Labels = 'labels',
  /** Delete the head branch once merged or closed. */
  DeleteBranch = 'delete_branch',
  /** Bring the base's new commits into the head branch on the host. */
  UpdateBranch = 'update_branch',
  /** Merge on its own once checks and reviews pass. */
  AutoMerge = 'auto_merge',
  EditComment = 'edit_comment',
  Reactions = 'reactions',
  /** Viewed ticks are kept on the host; without it they are kept by the console. */
  ViewedOnHost = 'viewed_on_host',
  /** Each check with its link and whether the base requires it. */
  Checks = 'checks',
  /** Files a CI run kept. */
  Artifacts = 'artifacts',
  /** CI runs from a fork wait for a maintainer to approve them. */
  ApproveWorkflows = 'approve_workflows',
  /** Line comments go out together with the review, as one. */
  BatchReview = 'batch_review',
}

/** One reaction a host shows under a comment. */
export enum PrReaction {
  ThumbsUp = '+1',
  ThumbsDown = '-1',
  Laugh = 'laugh',
  Hooray = 'hooray',
  Confused = 'confused',
  Heart = 'heart',
  Rocket = 'rocket',
  Eyes = 'eyes',
}

export const PR_REACTION_EMOJI: Record<PrReaction, string> = {
  [PrReaction.ThumbsUp]: '👍',
  [PrReaction.ThumbsDown]: '👎',
  [PrReaction.Laugh]: '😄',
  [PrReaction.Hooray]: '🎉',
  [PrReaction.Confused]: '😕',
  [PrReaction.Heart]: '❤️',
  [PrReaction.Rocket]: '🚀',
  [PrReaction.Eyes]: '👀',
};

export const prReactionCountSchema = z.object({
  reaction: z.enum(PrReaction),
  count: z.number().int(),
  /** The operator's own account reacted so. */
  mine: z.boolean(),
});

export type PrReactionCount = z.infer<typeof prReactionCountSchema>;

export enum PrCheckState {
  Queued = 'queued',
  Running = 'running',
  Passed = 'passed',
  Failed = 'failed',
  Skipped = 'skipped',
  Cancelled = 'cancelled',
  /** A run from a fork waiting for a maintainer to approve it. */
  WaitingApproval = 'waiting_approval',
}

export const prCheckSchema = z.object({
  name: z.string(),
  state: z.enum(PrCheckState),
  /** Its page on the host or the CI; null when there is none. */
  url: z.string().nullable(),
  /** Branch protection requires it before a merge. */
  required: z.boolean(),
  /** The CI's one-line summary; null when it gave none. */
  description: z.string().nullable(),
  /** The run the check belongs to, for Approve and Artifacts; null when the host has no runs. */
  run_id: z.string().nullable(),
});

export type PrCheck = z.infer<typeof prCheckSchema>;

export const prArtifactSchema = z.object({
  id: z.string(),
  name: z.string(),
  size_bytes: z.number().int().nullable(),
  /** Where the operator downloads it, signed in on the host. */
  url: z.string(),
  expired: z.boolean(),
  created_at: z.string().nullable(),
});

export type PrArtifact = z.infer<typeof prArtifactSchema>;

/** A pull request of the same Repo in a stack: each one's base is the branch of the one below it. */
export const prStackEntrySchema = z.object({
  number: z.number().int(),
  title: z.string(),
  branch: z.string(),
  base_branch: z.string(),
});

export type PrStackEntry = z.infer<typeof prStackEntrySchema>;

/** `PATCH /repos/:repo/pull-requests/:number`: the operator's edits; at least one field. */
export const editPullRequestSchema = z
  .strictObject({
    title: z.string().trim().min(1).max(1024).optional(),
    body: z.string().max(65_536).optional(),
    draft: z.boolean().optional(),
    /** `closed` closes it without merging; `open` reopens a closed one. */
    state: z.enum(['open', 'closed']).optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), 'at least one field');

export type EditPullRequest = z.infer<typeof editPullRequestSchema>;

export const setReviewersSchema = z.strictObject({ reviewers: z.array(z.string().trim().min(1)).max(50) });
export const setLabelsSchema = z.strictObject({ labels: z.array(z.string().trim().min(1)).max(100) });

/** `GET /repos/:repo/pull-request-options`: what the Repo's pickers offer. */
export const prOptionsSchema = z.object({
  labels: z.array(z.object({ name: z.string(), color: z.string().nullable() })),
  /** People who can review, as the host names them. */
  people: z.array(z.string()),
  /** The merge methods the repository allows; the host's default first. */
  merge_methods: z.array(z.enum(PrMergeMethod)),
});

export type PrOptions = z.infer<typeof prOptionsSchema>;

/**
 * `POST .../merge`. `expected_head_sha` is the commit the operator read: the merge is refused with `head_moved` when the
 * pull request is at another one now.
 */
export const mergePullRequestSchema = z.strictObject({
  expected_head_sha: z.string().trim().min(7).max(64),
  method: z.enum(PrMergeMethod).optional(),
  delete_branch: z.boolean().default(false),
  /** A squash leaves out `Co-Authored-By` lines that credit an agent. */
  remove_agent_credit: z.boolean().default(false),
});

export type MergePullRequest = z.input<typeof mergePullRequestSchema>;

export const autoMergeSchema = z.strictObject({
  method: z.enum(PrMergeMethod),
  expected_head_sha: z.string().trim().min(7).max(64),
});

export const updateBranchSchema = z.strictObject({ expected_head_sha: z.string().trim().min(7).max(64) });

export const editCommentSchema = z.strictObject({ body: z.string().trim().min(1).max(65_536) });

export const setViewedSchema = z.strictObject({ path: z.string().min(1).max(4096), viewed: z.boolean() });

/** Line comments a review posts with it. */
export const pendingCommentSchema = z.strictObject({
  body: z.string().trim().min(1),
  file_path: z.string().min(1),
  line: z.number().int().min(1),
});

export type PendingComment = z.infer<typeof pendingCommentSchema>;

/** `GET .../commits/:sha/diff`: what one commit of the pull request changed. */
export const prCommitDiffSchema = z.object({
  sha: z.string(),
  files: z.array(
    z.object({
      name: z.string(),
      additions: z.number().int(),
      deletions: z.number().int(),
      lines: z.array(z.object({ sign: z.enum(['+', '-', ' ']), text: z.string() })),
    }),
  ),
});

export type PrCommitDiff = z.infer<typeof prCommitDiffSchema>;

/** The Text generator's reading order for a pull request: files in the order to read them, each with why. */
export const prReviewGuideSchema = z.object({
  summary: z.string(),
  steps: z.array(z.object({ file: z.string(), note: z.string() })),
  head_sha: z.string(),
});

export type PrReviewGuide = z.infer<typeof prReviewGuideSchema>;

/** `POST /repos/:repo/pull-requests/:number/fix-sessions`: a Repo Session on the branch that fixes one thing. */
export enum PrFixKind {
  FailingChecks = 'failing_checks',
  Conflicts = 'conflicts',
  Finding = 'finding',
}

export const startPrFixSchema = z.strictObject({
  kind: z.enum(PrFixKind),
  /** Failing checks: the checks to fix; all failing ones when left out. */
  checks: z.array(z.string().min(1)).max(50).optional(),
  /** Finding: its text and place. */
  finding: z
    .object({ text: z.string().min(1).max(10_000), file: z.string().nullable(), line: z.number().int().nullable() })
    .optional(),
});

export type StartPrFix = z.infer<typeof startPrFixSchema>;

/** `POST /sessions/:id/linked-pull-requests`: a pull request of the Session's Repo, by its address. */
export const linkPullRequestSchema = z.strictObject({ url: z.string().trim().url().max(2000) });

/** `GET /pull-request-preview?url=`: a pull request a chat link names, for its hover card. */
export const pullRequestPreviewSchema = z.object({
  repo_id: z.string(),
  host: z.enum(GitHost),
  slug: z.string(),
  number: z.number().int(),
  title: z.string(),
  author: z.string(),
  state: z.string(),
  draft: z.boolean(),
  checks: z.string(),
  review_state: z.string(),
  branch: z.string(),
  base_branch: z.string(),
});

export type PullRequestPreview = z.infer<typeof pullRequestPreviewSchema>;

export const pullRequestPreviewQuerySchema = z.object({ url: z.string().trim().min(1).max(2000) });

/** How the Pull requests list groups its rows. */
export enum PrListGroup {
  /** By what the operator does next: the default. */
  Next = 'next',
  Repo = 'repo',
  None = 'none',
}

/** Whose pull requests the list shows: the operator's, other people's to review, or every one. */
export enum PrWhose {
  Mine = 'mine',
  Others = 'others',
  All = 'all',
}

/** The Pull requests list's filters; null and empty leave a filter off. */
export const prListFiltersSchema = z.object({
  whose: z.enum(PrWhose).default(PrWhose.Mine),
  q: z.string().max(200).default(''),
  /** The repository, as `<host>:<owner/name>`. */
  repo: z.string().nullable().default(null),
  author: z.string().nullable().default(null),
  label: z.string().nullable().default(null),
  review: z.enum(['none', 'approved', 'changes_requested']).nullable().default(null),
  checks: z.enum(['none', 'running', 'passed', 'failed']).nullable().default(null),
  draft: z.boolean().nullable().default(null),
  base_branch: z.string().nullable().default(null),
  group: z.enum(PrListGroup).default(PrListGroup.Next),
});

export type PrListFilters = z.infer<typeof prListFiltersSchema>;

export const pullRequestViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  filters: prListFiltersSchema,
  created_at: z.string(),
});

export type PullRequestView = z.infer<typeof pullRequestViewSchema>;

export const createPullRequestViewSchema = z.strictObject({
  name: z.string().trim().min(1).max(60),
  filters: prListFiltersSchema,
});

/** Agents' `Co-Authored-By` trailers: a squash with Remove agent credit leaves these lines out. */
const AGENT_CREDIT = /^co-authored-by:.*\b(claude|anthropic|codex|openai|chatgpt|cursor|copilot|gemini|devin)\b.*$/i;

/** `text` without the lines that credit an agent as a co-author. */
export function withoutAgentCredit(text: string): string {
  return text
    .split('\n')
    .filter((line) => !AGENT_CREDIT.test(line.trim()))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** `POST .../comments/:id/reactions`: the operator's own reaction on or off. */
export const reactSchema = z.strictObject({ reaction: z.enum(PrReaction), on: z.boolean() });

/** `POST .../approve-runs`: CI runs from a fork a maintainer lets run. */
export const approveRunsSchema = z.strictObject({ run_ids: z.array(z.string().min(1)).min(1).max(50) });

/** `PUT /repos/:repo/star`. */
export const setStarSchema = z.strictObject({ starred: z.boolean() });

/** A pull request the console opened for the operator: a revert's. */
export const openedRevertSchema = z.object({ number: z.number().int(), url: z.string(), branch: z.string() });

export type OpenedRevert = z.infer<typeof openedRevertSchema>;
