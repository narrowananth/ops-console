import type {
  GitHost,
  PendingComment,
  PrArtifact,
  PrCapability,
  PrCheck,
  PrChecks,
  PrCommit,
  PrFile,
  PrMergeMethod,
  PrReaction,
  PrReactionCount,
  PrReviewEvent,
  PrReviewState,
  PrState,
} from '@ops-console/shared';

export const GIT_HOSTS = Symbol('GIT_HOSTS');

/** A pull request as the Git host reports it. The console adds `is_mine`, `by_agent` and the Agent Review. */
export type HostPullRequest = {
  number: number;
  url: string;
  title: string;
  author: string;
  branch: string;
  base_branch: string;
  head_sha: string;
  state: PrState;
  review_state: PrReviewState;
  /** Who approved it, as the host names them; empty when nobody has. */
  approved_by: string[];
  checks: PrChecks;
  additions: number;
  deletions: number;
  body: string;
  opened_at: string;
  merged_at: string | null;
  /** When it merged or was closed; null while open, or when the host does not say. */
  closed_at: string | null;
  /** Every comment, replies included. */
  comment_count: number;
  /** Resolved threads. */
  resolved_count: number;
  /** Left out by a host that does not say; read as false and empty. */
  draft?: boolean;
  labels?: string[];
  /** Requested reviewers who have not reviewed yet. */
  reviewers?: string[];
  auto_merge?: PrMergeMethod | null;
  /** The commit a merge made on the base, for Revert; null or left out when unknown. */
  merge_commit_sha?: string | null;
};

/** A pull request read across an owner's repositories. */
export type OwnedPullRequest = HostPullRequest & { slug: string };

export type HostComment = {
  id: string;
  parent_id: string | null;
  author: string;
  body: string;
  file_path: string | null;
  line: number | null;
  resolved: boolean;
  /** The host's own flag that the line moved or went in a later commit; null when the host does not say. */
  outdated: boolean | null;
  /** The diff hunk the comment sits on, ending at its line; null when the host gives none. */
  hunk: string | null;
  created_at: string;
  /** Left out by a host without reactions. */
  reactions?: PrReactionCount[];
};

export type NewHostComment = {
  body: string;
  /** The commit an inline comment attaches to. */
  head_sha: string;
  file_path?: string;
  line?: number;
  parent_id?: string;
};

/**
 * One Git host's pull requests, reached through its CLI (ADR 0005). `slug` is `owner/name`. Every method throws an
 * `ApiError`: `rate_limited` when the host says to slow down, `upstream_failed` for anything else.
 */
export interface GitHostAdapter {
  list(slug: string, state: PrState): Promise<HostPullRequest[]>;
  /** The accounts, organizations, groups or workspaces whose repositories the signed-in user can read. */
  owners(): Promise<string[]>;
  /** Pull requests in every repository of one owner, each with its repository's slug. */
  listOwner(owner: string, state: PrState): Promise<OwnedPullRequest[]>;
  /** Drops what an adapter remembers of an owner's last read, so the next `listOwner` reads everything. */
  forgetOwner?(owner: string): void;
  /** One pull request in any state, read alone; null when the repository has none with that number. */
  find(slug: string, number: number): Promise<HostPullRequest | null>;
  /** The pull request with its diff, comments and commits, oldest commit first. */
  get(
    slug: string,
    number: number,
  ): Promise<{ pr: HostPullRequest; files: PrFile[]; comments: HostComment[]; commits: PrCommit[] }>;
  /** The ref on `origin` that holds the pull request's head commit, for a fetch: GitHub's covers a fork's branch. */
  headRef(number: number, branch: string): string;
  postComment(slug: string, number: number, comment: NewHostComment): Promise<HostComment>;
  setResolved(slug: string, number: number, commentId: string, resolved: boolean): Promise<void>;
  /** Removes a comment from the host; the host refuses one the signed-in user did not write. */
  deleteComment(slug: string, number: number, commentId: string): Promise<void>;
  /**
   * A review. `comments` go out with it as one batch on a host with `BatchReview`; `head_sha` pins it to the commit the
   * operator read where the host takes one.
   */
  review(
    slug: string,
    number: number,
    event: PrReviewEvent,
    body: string,
    extra?: { comments?: PendingComment[]; head_sha?: string },
  ): Promise<void>;
  /** Merges at `expected_head_sha` where the host can pin it; the service checks the head itself first either way. */
  merge(slug: string, number: number, options?: MergeOptions): Promise<void>;
  /** The text of `path` at commit `ref`, or null when the file is not there. */
  fileAt(slug: string, ref: string, path: string): Promise<string | null>;
  /** Opens a pull request from a branch the host already has. */
  open(slug: string, pull: NewPullRequest): Promise<{ number: number; url: string }>;

  /** What else the host lets the console do; each names the optional methods below that it has. */
  readonly capabilities: readonly PrCapability[];
  /** The merge methods the repository allows, the host's default first. */
  mergeMethods(slug: string): Promise<PrMergeMethod[]>;
  /** `Edit`, `Close` and `Draft`. */
  edit?(slug: string, number: number, edit: PullRequestEdit): Promise<void>;
  /** `Reviewers`: asks these people, and stops asking the others it asked before. */
  setReviewers?(slug: string, number: number, reviewers: string[]): Promise<void>;
  /** `Labels`: the pull request's whole set. */
  setLabels?(slug: string, number: number, labels: string[]): Promise<void>;
  labels?(slug: string): Promise<{ name: string; color: string | null }[]>;
  /** People who can review in the repository. */
  people?(slug: string): Promise<string[]>;
  /** `DeleteBranch`. */
  deleteBranch?(slug: string, branch: string): Promise<void>;
  /** `UpdateBranch`: merges the base into the head on the host. */
  updateBranch?(slug: string, number: number, expectedHead: string): Promise<void>;
  /** `AutoMerge`: on with a method, off with null. */
  setAutoMerge?(slug: string, number: number, method: PrMergeMethod | null): Promise<void>;
  /** `EditComment`. */
  editComment?(slug: string, number: number, commentId: string, body: string): Promise<void>;
  /** `Reactions`: the operator's own reaction on or off. */
  react?(slug: string, number: number, commentId: string, reaction: PrReaction, on: boolean): Promise<void>;
  /** `ViewedOnHost`. */
  viewedFiles?(slug: string, number: number): Promise<string[]>;
  setViewed?(slug: string, number: number, path: string, viewed: boolean): Promise<void>;
  /** `Checks`: each check of the commit. */
  checks?(slug: string, number: number, headSha: string): Promise<PrCheck[]>;
  /** `ApproveWorkflows`. */
  approveRuns?(slug: string, runIds: string[]): Promise<void>;
  /** `Artifacts`: what the commit's CI runs kept. */
  artifacts?(slug: string, number: number, headSha: string): Promise<PrArtifact[]>;
  /** Whether the signed-in account starred the repository, and starring it; left out by a host without stars. */
  starred?(slug: string): Promise<boolean>;
  star?(slug: string, on: boolean): Promise<void>;
}

/** A pull request the console opens: `head` is a branch of the repository, `base` the branch it merges into. */
export type NewPullRequest = {
  title: string;
  body: string;
  head: string;
  base: string;
  draft?: boolean;
  labels?: string[];
};

export type PullRequestEdit = { title?: string; body?: string; draft?: boolean; state?: 'open' | 'closed' };

export type MergeOptions = {
  method: PrMergeMethod | null;
  expected_head_sha: string;
  /** The squash commit's message; null takes the host's. */
  message: string | null;
};

/** Where a Repo's pull requests live and who reads them: its host, server and Git host account. */
export type HostTarget = { host: GitHost; hostServer: string | null; hostAccountId: string | null };

export interface GitHosts {
  /** False for a host whose adapter has not landed: lists across Repos leave it out. */
  supports(host: GitHost): boolean;
  /** The host's public server, through the default sign-in. */
  for(host: GitHost): GitHostAdapter;
  /** A Repo's server, through its Git host account when it has one. */
  forRepo(target: HostTarget): GitHostAdapter;
}
