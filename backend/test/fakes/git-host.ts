import {
  ErrorCode,
  GitHost,
  type PendingComment,
  type PrArtifact,
  PrCapability,
  type PrCheck,
  PrChecks,
  type PrCommit,
  type PrFile,
  PrMergeMethod,
  type PrReaction,
  type PrReviewEvent,
  PrReviewState,
  PrState,
} from '@ops-console/shared';
import { ApiError } from '../../src/common/errors';
import type {
  GitHostAdapter,
  GitHosts,
  HostComment,
  HostPullRequest,
  HostTarget,
  MergeOptions,
  NewHostComment,
  NewPullRequest,
  OwnedPullRequest,
  PullRequestEdit,
} from '../../src/workspace/git-host';

export function hostPr(number: number, overrides: Partial<HostPullRequest> = {}): HostPullRequest {
  return {
    number,
    url: `https://github.com/acme/orders-api/pull/${number}`,
    title: `Change ${number}`,
    author: 'colleague',
    branch: `feature-${number}`,
    base_branch: 'main',
    head_sha: `sha-${number}-a`,
    state: PrState.Open,
    review_state: PrReviewState.None,
    approved_by: [],
    checks: PrChecks.Passed,
    additions: 10,
    deletions: 2,
    body: 'Adds the thing.',
    opened_at: `2026-10-0${number}T10:00:00.000Z`,
    merged_at: null,
    closed_at: null,
    comment_count: 0,
    resolved_count: 0,
    ...overrides,
  };
}

/** One Git host in memory. Counts what reaches it and fails on cue. */
export class FakeGitHost implements GitHostAdapter, GitHosts {
  /** Pull requests of the imported Repo, `acme/orders-api`. */
  prs: HostPullRequest[] = [];
  /** Pull requests of repositories that are not imported. */
  elsewhere: OwnedPullRequest[] = [];
  /** The owners the host says the operator can read. */
  ownerNames: string[] = [];
  readonly ownerReads: string[] = [];
  /** Owners the host says are not there: reading one answers 404. */
  readonly missingOwners = new Set<string>();
  files: PrFile[] = [{ name: 'src/app.ts', additions: 3, deletions: 1, lines: [{ sign: '+', text: 'const a = 1;' }] }];
  comments = new Map<number, HostComment[]>();
  commits: PrCommit[] = [];
  readonly calls = { list: 0, get: 0 };
  readonly posted: (NewHostComment & { id: string; number: number })[] = [];
  readonly reviews: {
    number: number;
    event: PrReviewEvent;
    body: string;
    comments: PendingComment[];
    head_sha: string | null;
  }[] = [];
  readonly merged: number[] = [];
  /** The options of each merge, in order. */
  readonly mergeOptions: (MergeOptions | undefined)[] = [];
  /** What the host lets the console do; every action unless a test takes some away. */
  capabilities: PrCapability[] = Object.values(PrCapability);
  methods: PrMergeMethod[] = [PrMergeMethod.Squash, PrMergeMethod.Merge, PrMergeMethod.Rebase];
  /** Every Repo target asked for through `forRepo`. */
  readonly targets: HostTarget[] = [];
  readonly edits: { number: number; edit: PullRequestEdit }[] = [];
  readonly deletedBranches: string[] = [];
  readonly updatedBranches: number[] = [];
  readonly approvedRuns: string[][] = [];
  labelNames: { name: string; color: string | null }[] = [{ name: 'bug', color: '#d73a4a' }];
  peopleNames: string[] = ['reviewer', 'colleague'];
  checkList: PrCheck[] = [];
  artifactList: PrArtifact[] = [];
  viewed = new Map<number, Set<string>>();
  starredRepos = new Set<string>();
  /** Every pull request the console opened, in order. */
  readonly opened: NewPullRequest[] = [];
  /** Opening fails like this while set. */
  failOpen: ApiError | null = null;
  /** The number the next opened pull request gets. */
  nextOpenNumber = 41;
  /** Every read fails like this while set. */
  down: 'rate_limited' | 'failed' | null = null;
  failPosts: ((comment: NewHostComment) => boolean) | null = null;
  /** Resolving fails while set. */
  failResolve = false;
  rejectMerge = false;
  /** Runs just before a comment reaches the host. */
  beforePost: (comment: NewHostComment) => void = () => {};
  private nextId = 100;

  /** Hosts that answer like one whose adapter has not landed. */
  readonly unsupported = new Set<GitHost>();

  supports(host: GitHost): boolean {
    return host !== GitHost.Local && !this.unsupported.has(host);
  }

  for(host: GitHost): GitHostAdapter {
    if (host === GitHost.Local) throw new ApiError(409, ErrorCode.InvalidState, 'a local Repo has no pull requests');
    if (this.unsupported.has(host)) {
      throw new ApiError(502, ErrorCode.UpstreamFailed, `${host} pull requests are not supported yet`);
    }
    return this;
  }

  forRepo(target: HostTarget): GitHostAdapter {
    this.targets.push(target);
    return this.for(target.host);
  }

  private check(): void {
    if (this.down === 'rate_limited') throw new ApiError(429, ErrorCode.RateLimited, 'rate limited');
    if (this.down === 'failed') throw new ApiError(502, ErrorCode.UpstreamFailed, 'down');
  }

  private pr(number: number): HostPullRequest {
    const found = this.prs.find((pr) => pr.number === number);
    if (!found) throw new ApiError(404, ErrorCode.NotFound, 'no such pull request');
    return found;
  }

  private counted(pr: HostPullRequest): HostPullRequest {
    const comments = this.comments.get(pr.number) ?? [];
    return {
      ...pr,
      comment_count: comments.length,
      resolved_count: comments.filter((comment) => comment.parent_id === null && comment.resolved).length,
    };
  }

  async list(_slug: string, state: PrState): Promise<HostPullRequest[]> {
    this.calls.list++;
    this.check();
    return this.prs.filter((pr) => pr.state === state).map((pr) => this.counted(pr));
  }

  async owners(): Promise<string[]> {
    this.check();
    return this.ownerNames;
  }

  async listOwner(owner: string, state: PrState): Promise<OwnedPullRequest[]> {
    this.calls.list++;
    this.ownerReads.push(owner);
    this.check();
    if (this.missingOwners.has(owner))
      throw new ApiError(404, ErrorCode.NotFound, `\`GET /repositories/${owner}\` found nothing`);
    const own = owner === 'acme' ? this.prs.map((pr) => ({ ...this.counted(pr), slug: 'acme/orders-api' })) : [];
    return [...own, ...this.elsewhere.filter((pr) => pr.slug.startsWith(`${owner}/`))].filter(
      (pr) => pr.state === state,
    );
  }

  /** Pull requests asked for by number, as `find` is called. */
  readonly found: number[] = [];
  /** Pull requests in any state that `find` can read, besides `prs`. */
  closed: HostPullRequest[] = [];
  async find(_slug: string, number: number): Promise<HostPullRequest | null> {
    this.found.push(number);
    this.check();
    return [...this.prs, ...this.closed].find((pr) => pr.number === number) ?? null;
  }

  async get(_slug: string, number: number) {
    this.calls.get++;
    this.check();
    return {
      pr: this.counted(this.pr(number)),
      files: this.files,
      comments: [...(this.comments.get(number) ?? [])],
      commits: this.commits,
    };
  }

  headRef(number: number): string {
    return `refs/pull/${number}/head`;
  }

  async postComment(_slug: string, number: number, comment: NewHostComment): Promise<HostComment> {
    this.check();
    this.beforePost(comment);
    if (this.failPosts?.(comment)) throw new ApiError(502, ErrorCode.UpstreamFailed, 'the host refused the comment');
    const posted: HostComment = {
      id: String(++this.nextId),
      parent_id: comment.parent_id ?? null,
      author: 'octo-operator',
      body: comment.body,
      file_path: comment.file_path ?? null,
      line: comment.line ?? null,
      resolved: false,
      outdated: null,
      hunk: null,
      created_at: new Date().toISOString(),
    };
    this.comments.set(number, [...(this.comments.get(number) ?? []), posted]);
    this.posted.push({ ...comment, id: posted.id, number });
    return posted;
  }

  async deleteComment(_slug: string, number: number, commentId: string): Promise<void> {
    this.check();
    this.comments.set(
      number,
      (this.comments.get(number) ?? []).filter((comment) => comment.id !== commentId),
    );
  }

  async setResolved(_slug: string, number: number, commentId: string, resolved: boolean): Promise<void> {
    this.check();
    if (this.failResolve) throw new ApiError(502, ErrorCode.UpstreamFailed, 'the host refused to resolve');
    for (const comment of this.comments.get(number) ?? []) if (comment.id === commentId) comment.resolved = resolved;
  }

  async review(
    _slug: string,
    number: number,
    event: PrReviewEvent,
    body: string,
    extra: { comments?: PendingComment[]; head_sha?: string } = {},
  ): Promise<void> {
    this.check();
    this.reviews.push({ number, event, body, comments: extra.comments ?? [], head_sha: extra.head_sha ?? null });
    const pr = this.pr(number);
    if (event === 'approve') {
      pr.review_state = PrReviewState.Approved;
      pr.approved_by = [...new Set([...pr.approved_by, 'me'])];
    }
    if (event === 'request_changes') pr.review_state = PrReviewState.ChangesRequested;
  }

  /** File text by `ref:path`. */
  texts = new Map<string, string>();
  async fileAt(_slug: string, ref: string, path: string): Promise<string | null> {
    this.check();
    return this.texts.get(`${ref}:${path}`) ?? null;
  }

  async open(slug: string, pull: NewPullRequest): Promise<{ number: number; url: string }> {
    this.check();
    if (this.failOpen) throw this.failOpen;
    this.opened.push(pull);
    const number = this.nextOpenNumber++;
    const url = `https://github.com/${slug}/pull/${number}`;
    this.prs.push(
      hostPr(number, { url, title: pull.title, body: pull.body, branch: pull.head, base_branch: pull.base }),
    );
    return { number, url };
  }

  async merge(_slug: string, number: number, options?: MergeOptions): Promise<void> {
    this.check();
    if (this.rejectMerge) throw new ApiError(502, ErrorCode.UpstreamFailed, 'merge refused');
    this.pr(number).state = PrState.Merged;
    this.pr(number).merge_commit_sha = `merge-${number}`;
    this.merged.push(number);
    this.mergeOptions.push(options);
  }

  async mergeMethods(): Promise<PrMergeMethod[]> {
    this.check();
    return this.methods;
  }

  async edit(_slug: string, number: number, edit: PullRequestEdit): Promise<void> {
    this.check();
    const pr = this.pr(number);
    this.edits.push({ number, edit });
    if (edit.title !== undefined) pr.title = edit.title;
    if (edit.body !== undefined) pr.body = edit.body;
    if (edit.draft !== undefined) pr.draft = edit.draft;
    if (edit.state !== undefined) pr.state = edit.state === 'closed' ? PrState.Closed : PrState.Open;
  }

  async setReviewers(_slug: string, number: number, reviewers: string[]): Promise<void> {
    this.check();
    this.pr(number).reviewers = reviewers;
  }

  async setLabels(_slug: string, number: number, labels: string[]): Promise<void> {
    this.check();
    this.pr(number).labels = labels;
  }

  async labels(): Promise<{ name: string; color: string | null }[]> {
    return this.labelNames;
  }

  async people(): Promise<string[]> {
    return this.peopleNames;
  }

  async deleteBranch(_slug: string, branch: string): Promise<void> {
    this.check();
    this.deletedBranches.push(branch);
  }

  async updateBranch(_slug: string, number: number): Promise<void> {
    this.check();
    this.updatedBranches.push(number);
  }

  async setAutoMerge(_slug: string, number: number, method: PrMergeMethod | null): Promise<void> {
    this.check();
    this.pr(number).auto_merge = method;
  }

  async editComment(_slug: string, number: number, commentId: string, body: string): Promise<void> {
    this.check();
    for (const comment of this.comments.get(number) ?? []) if (comment.id === commentId) comment.body = body;
  }

  async react(_slug: string, number: number, commentId: string, reaction: PrReaction, on: boolean): Promise<void> {
    this.check();
    const comment = (this.comments.get(number) ?? []).find((one) => one.id === commentId);
    if (!comment) throw new ApiError(404, ErrorCode.NotFound, 'no such comment');
    const rest = (comment.reactions ?? []).filter((one) => one.reaction !== reaction);
    const had = (comment.reactions ?? []).find((one) => one.reaction === reaction);
    const count = (had?.count ?? 0) - (had?.mine ? 1 : 0) + (on ? 1 : 0);
    comment.reactions = count > 0 ? [...rest, { reaction, count, mine: on }] : rest;
  }

  async viewedFiles(_slug: string, number: number): Promise<string[]> {
    return [...(this.viewed.get(number) ?? [])];
  }

  async setViewed(_slug: string, number: number, path: string, viewed: boolean): Promise<void> {
    this.check();
    const set = this.viewed.get(number) ?? new Set<string>();
    if (viewed) set.add(path);
    else set.delete(path);
    this.viewed.set(number, set);
  }

  async checks(): Promise<PrCheck[]> {
    this.check();
    return this.checkList;
  }

  async approveRuns(_slug: string, runIds: string[]): Promise<void> {
    this.check();
    this.approvedRuns.push(runIds);
  }

  async artifacts(): Promise<PrArtifact[]> {
    this.check();
    return this.artifactList;
  }

  async starred(slug: string): Promise<boolean> {
    return this.starredRepos.has(slug);
  }

  async star(slug: string, on: boolean): Promise<void> {
    if (on) this.starredRepos.add(slug);
    else this.starredRepos.delete(slug);
  }
}
