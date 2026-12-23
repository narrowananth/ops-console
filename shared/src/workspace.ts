import { z } from 'zod';
import { AccessMode, Effort, modelIdSchema, PrAction, SessionKind, sessionSchema } from './agents';
import { editorIdSchema } from './editors';
import { WorkspaceMode } from './git-actions';
import {
  PrCapability,
  PrMergeMethod,
  pendingCommentSchema,
  prReactionCountSchema,
  prStackEntrySchema,
} from './pull-request-actions';
import { GitHost } from './repos';
import { Trigger } from './triggers';

/** The Trigger each kind of Round runs. */
export const PR_ACTION_TRIGGER: Record<PrAction, Trigger> = {
  [PrAction.AddressComments]: Trigger.AddressComments,
  [PrAction.CheckReplies]: Trigger.CheckReply,
  [PrAction.Review]: Trigger.ReviewPr,
};

/** How much a review finding matters, worst first. */
export enum FindingSeverity {
  Critical = 'critical',
  High = 'high',
  Medium = 'medium',
  Low = 'low',
  Info = 'info',
}

/** An Agent Review's overall answer. */
export enum ReviewVerdict {
  Approve = 'approve',
  RequestChanges = 'request_changes',
  Comment = 'comment',
}

export enum PrState {
  Open = 'open',
  Merged = 'merged',
  Closed = 'closed',
}

export enum PrReviewState {
  None = 'none',
  Approved = 'approved',
  ChangesRequested = 'changes_requested',
}

export enum PrChecks {
  None = 'none',
  Running = 'running',
  Passed = 'passed',
  Failed = 'failed',
}

export enum PrReviewEvent {
  Approve = 'approve',
  RequestChanges = 'request_changes',
  Comment = 'comment',
}

const findingSchema = z.object({
  severity: z.enum(FindingSeverity),
  file: z.string().nullable(),
  line: z.number().int().nullable(),
  text: z.string(),
  /** The host's id of the comment this finding became. */
  comment_id: z.string().nullable(),
  post_error: z.string().nullable(),
});

export type Finding = z.infer<typeof findingSchema>;

/** The agent's submitted review of a pull request, tied to the commit it read. */
const prAgentReviewSchema = z.object({
  id: z.string(),
  repo_id: z.string(),
  pr_number: z.number().int(),
  head_sha: z.string(),
  /** The PR Session that submitted it; null once that Session is deleted. */
  session_id: z.string().nullable(),
  decision: z.enum(ReviewVerdict).nullable(),
  /** The verdict in one sentence. */
  verdict: z.string().nullable(),
  /** The production branch the change was compared with, and the commit it was at. Null when it could not be read. */
  base_branch: z.string().nullable(),
  base_sha: z.string().nullable(),
  /** The full review as Markdown; also posted on the pull request. */
  report: z.string().nullable(),
  findings: z.array(findingSchema),
  created_at: z.string(),
  /** The pull request moved on to another commit. */
  stale: z.boolean(),
  /** What the operator told the agent when starting: where to look, a related pull request. Null when left empty. */
  note: z.string().nullable(),
});

/** `POST .../action-sessions`: which button, the threads Address comments covers, the Review note. */
export const startPrActionSchema = z
  .object({
    action: z.enum(PrAction),
    comment_ids: z.array(z.string().min(1)).optional(),
    note: z.string().trim().optional(),
  })
  .strict();

export type StartPrAction = z.infer<typeof startPrActionSchema>;

/** Where a PR Session's current Round stands: the turn runs (also after a submit), it is idle with nothing posted, or its tool call posted everything. */
export enum PrActionState {
  Working = 'working',
  NotSubmitted = 'not_submitted',
  Submitted = 'submitted',
}

const prActionSessionSchema = z.object({
  session_id: z.string(),
  action: z.enum(PrAction),
  state: z.enum(PrActionState),
  /** The commit an Address comments Session pushed; null before, and when nothing was committed. */
  commit_sha: z.string().nullable(),
  /** The pull request's head moved past the commit the Session started at, or the one it pushed. */
  stale: z.boolean(),
  created_at: z.string(),
});

export type PrActionSession = z.infer<typeof prActionSessionSchema>;

export type PrAgentReview = z.infer<typeof prAgentReviewSchema>;

export const prCommentSchema = z.object({
  id: z.string(),
  parent_id: z.string().nullable(),
  author: z.string(),
  by_agent: z.boolean(),
  /** Written by the operator or the agent, both signed in as the operator: the ones the operator can delete. */
  is_mine: z.boolean(),
  body: z.string(),
  file_path: z.string().nullable(),
  line: z.number().int().nullable(),
  /** Thread roots only; replies read `false`. */
  resolved: z.boolean(),
  /** Thread roots only. The host's own flag that a later commit moved or removed the line; null when it does not say. */
  outdated: z.boolean().nullable(),
  /** Thread roots only. The diff hunk the comment is on, ending at its line; null when the host gives none. */
  hunk: z.string().nullable(),
  created_at: z.string(),
  reply_count: z.number().int(),
  /** Reactions under it, as the host counts them; empty on a host without reactions. */
  reactions: z.array(prReactionCountSchema).default([]),
});

export type PrComment = z.infer<typeof prCommentSchema>;

const prFileSchema = z.object({
  name: z.string(),
  additions: z.number().int(),
  deletions: z.number().int(),
  lines: z.array(z.object({ sign: z.enum(['+', '-', ' ']), text: z.string() })),
});

export type PrFile = z.infer<typeof prFileSchema>;

/** One commit on a pull request's branch that its base lacks, as the Git host lists it. */
const prCommitSchema = z.object({
  sha: z.string(),
  /** The first line of the message. */
  message: z.string(),
  author: z.string(),
  created_at: z.string(),
  /** The commit's page on the host. */
  url: z.string().nullable(),
});

export type PrCommit = z.infer<typeof prCommitSchema>;

export enum PrMergeState {
  /** The console is reading it now; the page reads again when it knows. */
  Checking = 'checking',
  Clean = 'clean',
  Conflict = 'conflict',
  /** git could not tell: a fetch failed, or the branch's commit is not on origin. */
  Unknown = 'unknown',
}

/** Whether the branch merges into its base as they stand on origin now, and the files that conflict when not. */
const prConflictsSchema = z.object({
  state: z.enum(PrMergeState),
  files: z.array(z.string()),
  checked_at: z.string().nullable(),
  /** Commits on the base the branch does not have yet; null when not known. */
  behind_by: z.number().int().nullable().default(null),
});

export type PrConflicts = z.infer<typeof prConflictsSchema>;

const pullRequestSchema = z.object({
  /** The imported Repo it belongs to; null for a repository on the host that is not imported. */
  repo_id: z.string().nullable(),
  host: z.enum(GitHost),
  /** The repository on the host, `owner/name` (GitLab: `group/subgroup/name`). */
  slug: z.string(),
  number: z.number().int(),
  url: z.string(),
  title: z.string(),
  author: z.string(),
  branch: z.string(),
  base_branch: z.string(),
  head_sha: z.string(),
  state: z.enum(PrState),
  review_state: z.enum(PrReviewState),
  /** Who approved it, as the Git host names them. */
  approved_by: z.array(z.string()),
  checks: z.enum(PrChecks),
  additions: z.number().int(),
  deletions: z.number().int(),
  body: z.string(),
  opened_at: z.string(),
  merged_at: z.string().nullable(),
  is_mine: z.boolean(),
  by_agent: z.boolean(),
  comment_count: z.number().int(),
  resolved_count: z.number().int(),
  /** The `pr_review` Session, or null before the agent first speaks on this pull request. */
  agent_session_id: z.string().nullable(),
  latest_agent_review: prAgentReviewSchema.nullable(),
  /** Opened as a draft, not ready for review yet. */
  draft: z.boolean().default(false),
  labels: z.array(z.string()).default([]),
  /** People asked to review it who have not yet. */
  reviewers: z.array(z.string()).default([]),
  /** Set to merge on its own, by this method, once it may; null when not. */
  auto_merge: z.enum(PrMergeMethod).nullable().default(null),
});

export type PullRequest = z.infer<typeof pullRequestSchema>;

/** The latest Agent Review as the list shows it: what it decided and whether the head moved on. */
const prAgentReviewBriefSchema = prAgentReviewSchema.pick({ decision: true, stale: true });

/** A pull request in a list: no description and only the brief of its latest Agent Review. */
const pullRequestSummarySchema = pullRequestSchema
  .omit({ body: true, latest_agent_review: true })
  .extend({ latest_agent_review: prAgentReviewBriefSchema.nullable() });

export type PullRequestSummary = z.infer<typeof pullRequestSummarySchema>;

export enum ReplyVerdict {
  Fixed = 'fixed',
  PartlyFixed = 'partly_fixed',
  NotFixed = 'not_fixed',
}

export enum ThreadOutcome {
  Pending = 'pending',
  /** Address comments. */
  Done = 'done',
  /** Address comments: no change needed, the code already settles it. */
  AlreadyAddressed = 'already_addressed',
  Declined = 'declined',
  /** Check replies: the reply's claim holds, holds in part, or does not. */
  Fixed = 'fixed',
  PartlyFixed = 'partly_fixed',
  NotFixed = 'not_fixed',
}

export const pullRequestDetailSchema = pullRequestSchema.extend({
  repo_id: z.string(),
  files: z.array(prFileSchema),
  comments: z.array(prCommentSchema),
  /** The PR Session on this pull request first, with older Sessions from button presses after it. */
  action_sessions: z.array(prActionSessionSchema),
  /** Oldest first. */
  commits: z.array(prCommitSchema),
  /** Null for a pull request that is not open. */
  conflicts: prConflictsSchema.nullable(),
  /** What the host lets the console do to it. */
  capabilities: z.array(z.enum(PrCapability)).default([]),
  /** The merge methods the repository allows, the host's default first. */
  merge_methods: z.array(z.enum(PrMergeMethod)).default([]),
  /** Files the operator ticked Viewed, on the host or kept by the console. */
  viewed_files: z.array(z.string()).default([]),
  /** Its stack, bottom first, itself included; empty when no other open pull request stacks with it. */
  stack: z.array(prStackEntrySchema).default([]),
});

export type PullRequestDetail = z.infer<typeof pullRequestDetailSchema>;

export const pullRequestListSchema = z.object({
  data: z.array(pullRequestSummarySchema),
  meta: z.object({ synced_at: z.string().nullable(), stale: z.boolean(), next_cursor: z.null() }),
});

/** `pr_review` Sessions are made by the backend, never by a request. */
export const createRepoSessionSchema = z.strictObject({
  kind: z.literal(SessionKind.Repo).optional(),
  repo_id: z.string().min(1),
  branch: z.string().trim().min(1),
  /** A branch only origin has, as a pull request's, is fetched and made a local branch tracking it. */
  from_origin: z.boolean().optional(),
  /** A branch no one has: it is made at the newest commit of the Repo's default branch. */
  new_branch: z.boolean().optional(),
  model: modelIdSchema.optional(),
  effort: z.enum(Effort).optional(),
  access_mode: z.enum(AccessMode).optional(),
  /** Its Session worktree or the Repo folder; the Repo's default when omitted. */
  workspace_mode: z.enum(WorkspaceMode).optional(),
});

export type CreateRepoSession = z.infer<typeof createRepoSessionSchema>;

/** A Session with no imported Repo: the agent works in a folder of its own, and may clone into it. */
export const createAnonymousSessionSchema = z.strictObject({
  kind: z.literal(SessionKind.Anonymous),
  title: z.string().trim().min(1).max(200).optional(),
  model: modelIdSchema.optional(),
  effort: z.enum(Effort).optional(),
  access_mode: z.enum(AccessMode).optional(),
});

export type CreateAnonymousSession = z.input<typeof createAnonymousSessionSchema>;

/** What the Session's header needs to offer opening a pull request. */
export const sessionPullRequestSchema = z.object({
  /** True when the branch has commits its base lacks and no pull request is open for it. */
  can_open: z.boolean(),
  /** The pull request already open for the Session's branch. */
  pull_request: z.object({ number: z.number().int(), url: z.string() }).nullable(),
  /** The branch the pull request merges into by default: the Repo's default branch. */
  base_branch: z.string().nullable(),
  /** Files with changes not committed yet. The pull request leaves them out. */
  uncommitted_files: z.number().int(),
  /** The branch the checkout is on; null before it has one. */
  branch: z.string().nullable().default(null),
  /** Commits the checkout has that its branch on origin lacks, and the other way, as last fetched. */
  ahead: z.number().int().default(0),
  behind: z.number().int().default(0),
  /** Origin has the branch, as last fetched. */
  has_upstream: z.boolean().default(false),
  on_default_branch: z.boolean().default(false),
  /** The checkout's Repo is on a Git host the console pushes to and opens pull requests on. */
  host_supported: z.boolean().default(false),
});

export type SessionPullRequest = z.infer<typeof sessionPullRequestSchema>;

export const pullRequestDraftRequestSchema = z.strictObject({ base_branch: z.string().trim().min(1).optional() });

/** The agent's title and description for a pull request; null where the agent gave none. */
export const pullRequestDraftSchema = z.object({ title: z.string().nullable(), description: z.string().nullable() });

export type PullRequestDraft = z.infer<typeof pullRequestDraftSchema>;

export const openPullRequestSchema = z.strictObject({
  title: z.string().trim().min(1),
  description: z.string(),
  base_branch: z.string().trim().min(1),
  /** Opens it as a draft. */
  draft: z.boolean().optional(),
  labels: z.array(z.string().trim().min(1)).max(100).optional(),
});

export type OpenPullRequest = z.infer<typeof openPullRequestSchema>;

export const openedPullRequestSchema = z.object({ number: z.number().int(), url: z.string() });

/** `POST /sessions/:id/commit`: commits every change in the Session's worktree. A blank message is written from the files. */
export const commitSessionSchema = z.strictObject({
  message: z.string().trim().max(2000).optional(),
  /** Commit on a new branch made from the current one; the Session follows it. */
  new_branch: z.boolean().default(false),
});

export type CommitSession = z.infer<typeof commitSessionSchema>;

export const committedSessionSchema = z.object({
  sha: z.string(),
  branch: z.string(),
  message: z.string(),
  files: z.number().int(),
});

export type CommittedSession = z.infer<typeof committedSessionSchema>;

/** `POST /sessions/:id/push`: what the branch is on origin after the push. */
export const pushedSessionSchema = z.object({ branch: z.string() });

/** `POST /sessions/:id/open-folder`: where the daemon opens the Session's worktree on this machine. */
export enum FolderTarget {
  Editor = 'editor',
  Folder = 'folder',
}

/**
 * `path`, a file inside the folder, opens that file in the editor instead (the Diff panel's file links). `repo_id`
 * names an Opened Repo whose folder holds it; left out, the Session's own folder.
 */
export const openFolderSchema = z.strictObject({
  target: z.enum(FolderTarget),
  path: z.string().trim().min(1).max(4096).optional(),
  repo_id: z.string().optional(),
  /** The editor to open it in (`GET /editors`); left out, the first one found. Ignored for the file manager. */
  editor: editorIdSchema.optional(),
  /** Where the editor puts the cursor in `path`, 1-based. */
  line: z.number().int().min(1).optional(),
  column: z.number().int().min(1).optional(),
});

export const checkoutSchema = z.object({ branch: z.string().trim().min(1), create: z.boolean().default(false) });

export const checkoutResultSchema = z.object({ session: sessionSchema, stashed: z.boolean() });

/** Where the Diff panel's changes come from (T3 Code's diff sources). */
export enum DiffSource {
  /** The branch against its base: commits and the working tree. */
  Branch = 'branch',
  /** The working tree against HEAD, untracked files included. */
  Uncommitted = 'uncommitted',
  /** One commit against its first parent. */
  Commit = 'commit',
  /** One turn: its Turn checkpoint against the one before. */
  Turn = 'turn',
}

export enum SessionDiffStatus {
  Added = 'added',
  Modified = 'modified',
  Deleted = 'deleted',
  Renamed = 'renamed',
}

const sessionDiffFileSchema = z.object({
  name: z.string(),
  /** The path before a rename; null otherwise. */
  old_name: z.string().nullable(),
  status: z.enum(SessionDiffStatus),
  additions: z.number().int(),
  deletions: z.number().int(),
  binary: z.boolean(),
  /** Hunk headers and lines; cut at a few thousand, with `truncated` set. */
  lines: z.array(z.object({ sign: z.enum(['+', '-', ' ']), text: z.string() })),
  truncated: z.boolean(),
});

export type SessionDiffFile = z.infer<typeof sessionDiffFileSchema>;

/**
 * What a repo Session's branch changes: committed, staged, unstaged and untracked, against where it forked from the
 * Repo's default branch.
 */
export const sessionDiffSchema = z.object({
  /** The branch checked out in the Session's own worktree; the Session's branch while that is detached. */
  branch: z.string().nullable(),
  /** What the changes are compared with, such as `origin/main`; null when the Repo has no commit to compare with. */
  base: z.string().nullable(),
  files: z.array(sessionDiffFileSchema),
  additions: z.number().int(),
  deletions: z.number().int(),
  /** Which changes these are: the Diff panel's source picker. */
  source: z.enum(DiffSource).default(DiffSource.Branch),
  /** The commit shown, for the Commits source. */
  commit: z.object({ sha: z.string(), subject: z.string() }).nullable().default(null),
  /** The turn shown, for the Turn changes source; the last of a range. */
  turn: z.number().int().nullable().default(null),
  /** The first turn of a range of turns; null for one turn. */
  from_turn: z.number().int().nullable().default(null),
  /** Files the patch was cut before; the totals count only the files shown. */
  truncated: z.boolean().default(false),
});

export type SessionDiff = z.infer<typeof sessionDiffSchema>;

/**
 * `GET /sessions/:id/diff`: which changes. `repo_id` picks an Opened Repo's folder (the repository picker); left out,
 * the Session's own folder. `base` is the ref Changes compares with, `automatic` when left out. Turn changes read
 * `from_turn` to `turn` (one turn when `from_turn` is left out), from the checkpoint before `from_turn`.
 */
export const sessionDiffQuerySchema = z.object({
  source: z.enum(DiffSource).default(DiffSource.Branch),
  repo_id: z.string().optional(),
  base: z.string().trim().min(1).max(255).optional(),
  commit: z
    .string()
    .regex(/^[0-9a-f]{7,64}$/i)
    .optional(),
  turn: z.coerce.number().int().min(1).optional(),
  from_turn: z.coerce.number().int().min(1).optional(),
  ignore_whitespace: z.enum(['true', 'false']).optional(),
});
export type SessionDiffQuery = z.infer<typeof sessionDiffQuerySchema>;

/** Commits the Commits source lists, newest first: this many at most, as T3 Code. */
export const DIFF_COMMIT_LIMIT = 100;

/** `GET /sessions/:id/diff/commits`: the branch's own commits since it forked from `base`, newest first. */
export const diffCommitsSchema = z.object({
  base: z.string().nullable(),
  commits: z.array(z.object({ sha: z.string(), subject: z.string(), committed_at: z.string() })),
  /** More commits than `DIFF_COMMIT_LIMIT`: only the newest show. */
  truncated: z.boolean(),
});
export type DiffCommits = z.infer<typeof diffCommitsSchema>;

/**
 * `GET /sessions/:id/diff/refs`: what Changes can compare with. `automatic` is the ref Changes picks itself; each choice
 * is a branch name with its local and its `origin` version, either null when the repository lacks it.
 */
export const diffRefsSchema = z.object({
  automatic: z.string().nullable(),
  head: z.string().nullable(),
  choices: z.array(z.object({ label: z.string(), local: z.string().nullable(), remote: z.string().nullable() })),
});
export type DiffRefs = z.infer<typeof diffRefsSchema>;

export const pullRequestQuerySchema = z.object({
  repo_id: z.string().optional(),
  state: z.enum(PrState).default(PrState.Open),
  mine: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  q: z.string().optional(),
});

export const refreshPullRequestsSchema = z.object({ repo_id: z.string().optional() });

/** `GET /repos/:repo/pull-requests/:number/file`: one file of the pull request at a commit. */
export const prFileQuerySchema = z.object({
  path: z.string().min(1),
  /** A commit id; the pull request's `head_sha`. */
  ref: z.string().regex(/^[0-9a-f]{7,40}$/i),
});

export const prFileContentSchema = z.object({
  path: z.string(),
  ref: z.string(),
  /** Null when the file is not there at `ref`, as for a deleted file. */
  text: z.string().nullable(),
});

export type PrFileContent = z.infer<typeof prFileContentSchema>;

export const postCommentSchema = z.object({
  body: z.string().trim().min(1),
  file_path: z.string().min(1).optional(),
  line: z.number().int().min(1).optional(),
  parent_id: z.string().min(1).optional(),
});

export const resolveCommentSchema = z.object({ resolved: z.boolean() });

export const reviewPullRequestSchema = z.object({
  event: z.enum(PrReviewEvent),
  body: z.string().trim().optional(),
  /** Line comments posted with the review, as one batch. */
  comments: z.array(pendingCommentSchema).max(100).optional(),
  /** The commit the operator reviewed: the review is refused with `head_moved` when the head moved since. */
  expected_head_sha: z.string().trim().min(7).max(64).optional(),
});

/**
 * Settings › Diffs & pull requests › Default merge method: the method Merge starts with when the repository allows it.
 * Null starts with the repository's own default, the one its host lists first.
 */
export const MERGE_METHOD_SETTING = 'merge_method';
export const mergeMethodSettingSchema = z.enum(PrMergeMethod).nullable();
export const MERGE_METHOD_DEFAULT: PrMergeMethod | null = null;

export const prRefreshStatus = z.enum(['ok', 'rate_limited', 'failed']);

/** Hosts that serve pull requests; `local` has none. */
export const PR_HOSTS: GitHost[] = [
  GitHost.Github,
  GitHost.Gitlab,
  GitHost.Bitbucket,
  GitHost.AzureDevops,
  GitHost.Forgejo,
];

/** The `@` menu above a Session's composer: files whose path matches the text after the `@`. */
export const fileMenuQuerySchema = z.object({
  session_id: z.string().min(1),
  q: z.string().optional(),
  /** The Files tab's list: only the Session's own folder, even for an Anonymous Session. */
  own: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
});

/** A row of the `@` menu. */
const fileMenuItemSchema = z.object({
  /** What `@` inserts: relative to the Session's folder in a Repo Session, absolute in an Anonymous one. */
  path: z.string(),
  name: z.string(),
  /** The folder the file is in, relative to its Repo; empty at the top. */
  dir: z.string(),
  /** The imported Repo the file is in; set only for an Anonymous Session, which searches every Repo. */
  repo: z.string().nullable(),
});

export type FileMenuItem = z.infer<typeof fileMenuItemSchema>;

export const fileMenuSchema = z.object({ items: z.array(fileMenuItemSchema) });

export type FileMenu = z.infer<typeof fileMenuSchema>;

/** `GET /project-search`: the lines of a Repo Session's files that hold `q`, any case. */
const searchFlag = z
  .enum(['true', 'false'])
  .optional()
  .transform((value) => value === 'true');

export const projectSearchQuerySchema = z.object({
  session_id: z.string().min(1),
  q: z.string().trim().min(2).max(200),
  /** Match case: off matches any case. */
  case_sensitive: searchFlag,
  /** Match whole word: `q` only where no letter, digit or `_` touches it. */
  whole_word: searchFlag,
  /** Use regular expression: `q` is a POSIX extended expression, else the text as written. */
  regex: searchFlag,
});

export type ProjectSearchQuery = z.infer<typeof projectSearchQuerySchema>;

const projectSearchMatchSchema = z.object({
  /** Relative to the Session's folder. */
  path: z.string(),
  line: z.number().int(),
  column: z.number().int(),
  /** The line, cut to 300 characters. */
  text: z.string(),
});

export type ProjectSearchMatch = z.infer<typeof projectSearchMatchSchema>;

export const projectSearchSchema = z.object({
  matches: z.array(projectSearchMatchSchema),
  /** More lines matched than the search returns. */
  truncated: z.boolean(),
});

export type ProjectSearch = z.infer<typeof projectSearchSchema>;

/** `GET /message-search`: Sessions whose messages hold `q`, any case. */
export const messageSearchQuerySchema = z.object({ q: z.string().trim().min(3).max(200) });

const messageMatchSchema = z.object({
  session_id: z.string(),
  message_id: z.string(),
  /** Who wrote the message that matched. */
  source: z.enum(['user', 'agent']),
  /** The text around the match, on one line. */
  snippet: z.string(),
});

export type MessageMatch = z.infer<typeof messageMatchSchema>;

export const messageSearchSchema = z.object({ matches: z.array(messageMatchSchema) });

export type MessageSearch = z.infer<typeof messageSearchSchema>;

/**
 * `GET /sessions/:id/file`: one file of the Session's folder, or of an Opened Repo's, for the File tab and the Diff
 * panel's hidden lines. The diff source fields name the version: the working tree by default, a commit's, or a turn's.
 */
export const sessionFileQuerySchema = z.object({
  path: z.string().trim().min(1).max(4096),
  repo_id: z.string().optional(),
  source: z.enum(DiffSource).default(DiffSource.Uncommitted),
  commit: z
    .string()
    .regex(/^[0-9a-f]{7,64}$/i)
    .optional(),
  turn: z.coerce.number().int().min(1).optional(),
});
export type SessionFileQuery = z.infer<typeof sessionFileQuerySchema>;

/** A file read past this many bytes is cut, and says so. */
export const SESSION_FILE_LIMIT = 1024 * 1024;

export const sessionFileSchema = z.object({
  /** Relative to the folder. */
  path: z.string(),
  /** Null for a file that is not there at that version, or one that is binary. */
  text: z.string().nullable(),
  binary: z.boolean(),
  /** Longer than `SESSION_FILE_LIMIT`: `text` holds its start. */
  truncated: z.boolean(),
  /**
   * The working tree's file as read, by its bytes' hash, for a save to name the version it edited; null for a commit's
   * or a turn's version and for a file that is not there.
   */
  version: z.string().nullable().default(null),
});
export type SessionFile = z.infer<typeof sessionFileSchema>;

/**
 * `PUT /sessions/:id/file`: the operator's edit of a file of the Session's folder, or an Opened Repo's. `base_version`
 * is the version the edit started from, null for a new file; a file changed on disk since is refused unless `force`.
 */
export const saveSessionFileBodySchema = z.object({
  path: z.string().trim().min(1).max(4096),
  repo_id: z.string().optional(),
  text: z.string().max(SESSION_FILE_LIMIT),
  base_version: z.string().nullable(),
  force: z.boolean().default(false),
});
export type SaveSessionFileBody = z.infer<typeof saveSessionFileBodySchema>;
