import {
  ErrorCode,
  type PendingComment,
  type PrArtifact,
  PrCapability,
  type PrCheck,
  PrCheckState,
  PrChecks,
  type PrCommit,
  type PrFile,
  PrMergeMethod,
  PrReaction,
  type PrReactionCount,
  PrReviewEvent,
  PrReviewState,
  PrState,
} from '@ops-console/shared';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { execProgram } from '../common/platform';
import { hostCliPool } from '../common/spawn-pool';
import type {
  GitHostAdapter,
  HostComment,
  HostPullRequest,
  MergeOptions,
  NewHostComment,
  NewPullRequest,
  OwnedPullRequest,
  PullRequestEdit,
} from './git-host';
import { encodePath } from './github-host';
import { DEFAULT_ACCESS, type HostAccess, headMoved, Kept } from './host-access';

const run = execProgram;

const STATES: Record<PrState, string> = {
  [PrState.Open]: 'opened',
  [PrState.Merged]: 'merged',
  [PrState.Closed]: 'closed',
};

/** Merge requests a page asks for, the most GitLab gives. */
const PER_PAGE = 100;
/** Pages one read follows: a bound on a runaway list, far above any merge request count. */
const MAX_PAGES = 40;
/** Notes whose award emoji are read with a merge request; later ones show none. */
const REACTION_NOTES = 40;
const REPO_SETTINGS_TTL_MS = 10 * 60_000;

/** GitLab's draft marker at the start of a title. */
const DRAFT_PREFIX = /^\s*(?:\[draft\]|\(draft\)|draft:|draft\s-|\[wip\]|wip:)\s*/i;

const mrSchema = z.object({
  iid: z.number().int(),
  title: z.string(),
  web_url: z.string(),
  description: z.string().nullish(),
  state: z.string(),
  draft: z.boolean().nullish(),
  author: z.object({ username: z.string() }).nullish(),
  source_branch: z.string(),
  target_branch: z.string(),
  sha: z.string().nullish(),
  created_at: z.string(),
  merged_at: z.string().nullish(),
  closed_at: z.string().nullish(),
  user_notes_count: z.number().int().nullish(),
  labels: z.array(z.string()).nullish(),
  reviewers: z.array(z.object({ username: z.string() })).nullish(),
  merge_when_pipeline_succeeds: z.boolean().nullish(),
  squash: z.boolean().nullish(),
  merge_commit_sha: z.string().nullish(),
  squash_commit_sha: z.string().nullish(),
  detailed_merge_status: z.string().nullish(),
  head_pipeline: z.object({ status: z.string() }).nullish(),
  diff_refs: z.object({ base_sha: z.string(), start_sha: z.string(), head_sha: z.string() }).nullish(),
  references: z.object({ full: z.string() }),
});

type Mr = z.infer<typeof mrSchema>;

const PIPELINE_CHECKS: Record<string, PrChecks> = {
  success: PrChecks.Passed,
  failed: PrChecks.Failed,
  canceled: PrChecks.Failed,
};

function toPullRequest(mr: Mr): OwnedPullRequest {
  const pipeline = mr.head_pipeline?.status;
  return {
    number: mr.iid,
    url: mr.web_url,
    title: mr.title,
    author: mr.author?.username ?? 'unknown',
    branch: mr.source_branch,
    base_branch: mr.target_branch,
    head_sha: mr.sha ?? '',
    state: mr.state === 'merged' ? PrState.Merged : mr.state === 'opened' ? PrState.Open : PrState.Closed,
    review_state:
      mr.detailed_merge_status === 'requested_changes' ? PrReviewState.ChangesRequested : PrReviewState.None,
    approved_by: [],
    checks: pipeline === undefined ? PrChecks.None : (PIPELINE_CHECKS[pipeline] ?? PrChecks.Running),
    additions: 0,
    deletions: 0,
    body: mr.description ?? '',
    opened_at: mr.created_at,
    merged_at: mr.merged_at ?? null,
    closed_at: mr.state === 'merged' ? (mr.merged_at ?? null) : (mr.closed_at ?? null),
    comment_count: mr.user_notes_count ?? 0,
    resolved_count: 0,
    draft: mr.draft ?? DRAFT_PREFIX.test(mr.title),
    labels: mr.labels ?? [],
    reviewers: (mr.reviewers ?? []).map((user) => user.username),
    auto_merge: mr.merge_when_pipeline_succeeds ? (mr.squash ? PrMergeMethod.Squash : PrMergeMethod.Merge) : null,
    merge_commit_sha: mr.squash_commit_sha ?? mr.merge_commit_sha ?? null,
    // `group/sub/project!12`.
    slug: mr.references.full.replace(/!\d+$/, ''),
  };
}

const noteSchema = z.object({
  id: z.number().int(),
  body: z.string(),
  author: z.object({ username: z.string() }).nullish(),
  created_at: z.string(),
  updated_at: z.string().nullish(),
  system: z.boolean().nullish(),
  resolvable: z.boolean().nullish(),
  resolved: z.boolean().nullish(),
  position: z
    .object({ new_path: z.string().nullish(), new_line: z.number().nullish(), old_line: z.number().nullish() })
    .nullish(),
});

const discussionSchema = z.object({ id: z.string(), notes: z.array(noteSchema) });

/** A merge request's discussions as comments: each discussion's first note is its root, the rest reply to it. */
export function toComments(discussions: z.infer<typeof discussionSchema>[]): HostComment[] {
  const out: HostComment[] = [];
  for (const discussion of discussions) {
    const notes = discussion.notes.filter((note) => !note.system);
    const [root, ...replies] = notes;
    if (!root) continue;
    out.push({
      id: String(root.id),
      parent_id: null,
      author: root.author?.username ?? 'unknown',
      body: root.body,
      file_path: root.position?.new_path ?? null,
      line: root.position?.new_line ?? root.position?.old_line ?? null,
      resolved: root.resolvable ? (root.resolved ?? false) : false,
      outdated: null,
      hunk: null,
      created_at: root.created_at,
    });
    for (const reply of replies) {
      out.push({
        id: String(reply.id),
        parent_id: String(root.id),
        author: reply.author?.username ?? 'unknown',
        body: reply.body,
        file_path: null,
        line: null,
        resolved: false,
        outdated: null,
        hunk: null,
        created_at: reply.created_at,
      });
    }
  }
  return out;
}

/** A diff GitLab gives per file, as the console's lines. */
export function toFile(change: { new_path: string; diff: string }): PrFile {
  const lines: PrFile['lines'] = [];
  let additions = 0;
  let deletions = 0;
  for (const line of change.diff.split('\n')) {
    if (line === '' || line.startsWith('\\')) continue;
    if (line.startsWith('@@')) {
      lines.push({ sign: ' ', text: line });
      continue;
    }
    const sign = line.startsWith('+') ? '+' : line.startsWith('-') ? '-' : ' ';
    if (sign === '+') additions++;
    if (sign === '-') deletions++;
    lines.push({ sign, text: line.slice(1) });
  }
  return { name: change.new_path, additions, deletions, lines };
}

/** GitLab's award emoji names for the reactions the console offers. */
const EMOJI: Record<PrReaction, string> = {
  [PrReaction.ThumbsUp]: 'thumbsup',
  [PrReaction.ThumbsDown]: 'thumbsdown',
  [PrReaction.Laugh]: 'laughing',
  [PrReaction.Hooray]: 'tada',
  [PrReaction.Confused]: 'confused',
  [PrReaction.Heart]: 'heart',
  [PrReaction.Rocket]: 'rocket',
  [PrReaction.Eyes]: 'eyes',
};

const REACTION_OF = new Map(Object.entries(EMOJI).map(([reaction, name]) => [name, reaction as PrReaction]));

const awardSchema = z.array(z.object({ id: z.number(), name: z.string(), user: z.object({ username: z.string() }) }));

const JOB_STATE: Record<string, PrCheckState> = {
  success: PrCheckState.Passed,
  failed: PrCheckState.Failed,
  canceled: PrCheckState.Cancelled,
  skipped: PrCheckState.Skipped,
  manual: PrCheckState.Skipped,
  running: PrCheckState.Running,
  pending: PrCheckState.Queued,
  created: PrCheckState.Queued,
  waiting_for_resource: PrCheckState.Queued,
  preparing: PrCheckState.Queued,
  scheduled: PrCheckState.Queued,
};

const jobSchema = z.object({
  id: z.number(),
  name: z.string(),
  status: z.string(),
  web_url: z.string(),
  allow_failure: z.boolean().nullish(),
  created_at: z.string().nullish(),
  artifacts_file: z.object({ filename: z.string(), size: z.number().nullish() }).nullish(),
  artifacts_expire_at: z.string().nullish(),
});

/**
 * GitLab and self-managed GitLab merge requests through `glab api`, signed in as the operator or with the account's
 * token. Errors name the call only.
 */
export class GitlabHost implements GitHostAdapter {
  readonly capabilities = [
    PrCapability.Edit,
    PrCapability.Close,
    PrCapability.Draft,
    PrCapability.Reviewers,
    PrCapability.Labels,
    PrCapability.DeleteBranch,
    PrCapability.UpdateBranch,
    PrCapability.AutoMerge,
    PrCapability.EditComment,
    PrCapability.Reactions,
    PrCapability.Checks,
    PrCapability.Artifacts,
  ] as const;

  private readonly methods = new Kept<PrMergeMethod[]>(REPO_SETTINGS_TTL_MS);

  constructor(
    private readonly bin = 'glab',
    private readonly access: HostAccess = DEFAULT_ACCESS,
  ) {}

  async list(slug: string, state: PrState): Promise<HostPullRequest[]> {
    const found = await this.mergeRequests(`${project(slug)}/merge_requests?state=${STATES[state]}`, state);
    return found.map((mr) => {
      const { slug: _slug, ...pr } = toPullRequest(mr);
      return pr;
    });
  }

  async owners(): Promise<string[]> {
    const [user, groups] = await Promise.all([
      this.username(),
      this.json('groups?min_access_level=10&top_level_only=true&per_page=100'),
    ]);
    return [
      user,
      ...z
        .array(z.object({ full_path: z.string() }))
        .parse(groups)
        .map((group) => group.full_path),
    ];
  }

  async listOwner(owner: string, state: PrState): Promise<OwnedPullRequest[]> {
    const user = await this.username();
    const where =
      owner === user
        ? `merge_requests?scope=all&author_username=${encodeURIComponent(owner)}`
        : `groups/${encodeURIComponent(owner)}/merge_requests?include_subgroups=true`;
    return (await this.mergeRequests(`${where}&state=${STATES[state]}`, state)).map(toPullRequest);
  }

  private userRead: Promise<string> | null = null;

  /** The signed-in username, read once. */
  private username(): Promise<string> {
    this.userRead ??= this.json('user')
      .then((user) => z.object({ username: z.string() }).parse(user).username)
      .catch((error) => {
        this.userRead = null;
        throw error;
      });
    return this.userRead;
  }

  /** Every merge request of a list, a page at a time until one comes back short. */
  private async mergeRequests(path: string, state: PrState): Promise<Mr[]> {
    const rows: Mr[] = [];
    // Merged and closed lists are recent history: one page of them is read.
    for (let at = 1; at <= (state === PrState.Open ? MAX_PAGES : 1); at++) {
      const read = z.array(mrSchema).parse(await this.json(`${path}&per_page=${PER_PAGE}&page=${at}`));
      rows.push(...read);
      if (read.length < PER_PAGE) break;
    }
    return rows;
  }

  /** Every row of a list, page by page. */
  private async pages(path: string): Promise<unknown[]> {
    const rows: unknown[] = [];
    const join = path.includes('?') ? '&' : '?';
    for (let at = 1; at <= MAX_PAGES; at++) {
      const read = z.array(z.unknown()).parse(await this.json(`${path}${join}per_page=${PER_PAGE}&page=${at}`));
      rows.push(...read);
      if (read.length < PER_PAGE) break;
    }
    return rows;
  }

  private async mr(slug: string, number: number): Promise<Mr> {
    return mrSchema.parse(await this.json(`${project(slug)}/merge_requests/${number}`));
  }

  /** The merge request with who approved it. */
  private async withApprovals(slug: string, mr: Mr): Promise<HostPullRequest> {
    const approvals = z
      .object({
        approved: z.boolean().nullish(),
        approved_by: z.array(z.object({ user: z.object({ username: z.string() }) })).nullish(),
      })
      .parse(await this.json(`${project(slug)}/merge_requests/${mr.iid}/approvals`));
    const { slug: _slug, ...pr } = toPullRequest(mr);
    const approvedBy = (approvals.approved_by ?? []).map((one) => one.user.username);
    return {
      ...pr,
      approved_by: approvedBy,
      review_state:
        pr.review_state === PrReviewState.ChangesRequested
          ? pr.review_state
          : approvals.approved || approvedBy.length > 0
            ? PrReviewState.Approved
            : PrReviewState.None,
    };
  }

  async find(slug: string, number: number): Promise<HostPullRequest | null> {
    try {
      return await this.withApprovals(slug, await this.mr(slug, number));
    } catch (error) {
      if (error instanceof ApiError && error.code === ErrorCode.NotFound) return null;
      throw error;
    }
  }

  async get(slug: string, number: number) {
    const base = `${project(slug)}/merge_requests/${number}`;
    const [mr, diffs, discussions, history] = await Promise.all([
      this.mr(slug, number),
      this.pages(`${base}/diffs`),
      this.pages(`${base}/discussions`),
      this.pages(`${base}/commits`),
    ]);
    const pr = await this.withApprovals(slug, mr);
    const files = z
      .array(z.object({ new_path: z.string(), diff: z.string() }))
      .parse(diffs)
      .map(toFile);
    const comments = toComments(z.array(discussionSchema).parse(discussions));
    const login = await this.username().catch(() => null);
    const reactions = await Promise.all(
      comments.slice(0, REACTION_NOTES).map(async (comment) => {
        const awards = awardSchema.parse(await this.json(`${base}/notes/${comment.id}/award_emoji`));
        return [comment.id, toReactions(awards, login)] as const;
      }),
    );
    const byNote = new Map(reactions);
    const commits = z
      .array(
        z.object({
          id: z.string(),
          title: z.string(),
          author_name: z.string().nullish(),
          authored_date: z.string().nullish(),
          created_at: z.string(),
          web_url: z.string().nullish(),
        }),
      )
      .parse(history)
      .map(
        (commit): PrCommit => ({
          sha: commit.id,
          message: commit.title,
          author: commit.author_name ?? 'unknown',
          created_at: commit.authored_date ?? commit.created_at,
          url: commit.web_url ?? null,
        }),
      )
      // GitLab lists the newest first.
      .reverse();
    return {
      pr: {
        ...pr,
        additions: files.reduce((sum, file) => sum + file.additions, 0),
        deletions: files.reduce((sum, file) => sum + file.deletions, 0),
        comment_count: comments.length,
        resolved_count: comments.filter((comment) => comment.parent_id === null && comment.resolved).length,
      },
      files,
      comments: comments
        .map((comment) => ({ ...comment, reactions: byNote.get(comment.id) ?? [] }))
        .sort((a, b) => a.created_at.localeCompare(b.created_at)),
      commits,
    };
  }

  headRef(number: number): string {
    return `refs/merge-requests/${number}/head`;
  }

  /** The discussion a note belongs to. */
  private async discussionOf(slug: string, number: number, noteId: string): Promise<string> {
    const all = z
      .array(discussionSchema)
      .parse(await this.pages(`${project(slug)}/merge_requests/${number}/discussions`));
    const found = all.find((discussion) => discussion.notes.some((note) => String(note.id) === noteId));
    if (!found) throw new ApiError(404, ErrorCode.NotFound, 'no such thread');
    return found.id;
  }

  async postComment(slug: string, number: number, comment: NewHostComment): Promise<HostComment> {
    const base = `${project(slug)}/merge_requests/${number}`;
    let out: unknown;
    if (comment.parent_id) {
      const discussion = await this.discussionOf(slug, number, comment.parent_id);
      out = await this.send(`${base}/discussions/${discussion}/notes`, 'POST', { body: comment.body });
    } else if (comment.file_path && comment.line) {
      const refs = (await this.mr(slug, number)).diff_refs;
      const made = discussionSchema.parse(
        await this.send(`${base}/discussions`, 'POST', {
          body: comment.body,
          position: {
            position_type: 'text',
            base_sha: refs?.base_sha,
            start_sha: refs?.start_sha,
            head_sha: refs?.head_sha ?? comment.head_sha,
            new_path: comment.file_path,
            new_line: comment.line,
          },
        }),
      );
      out = made.notes[0];
    } else {
      out = await this.send(`${base}/notes`, 'POST', { body: comment.body });
    }
    const note = noteSchema.parse(out);
    return {
      id: String(note.id),
      parent_id: comment.parent_id ?? null,
      author: note.author?.username ?? 'unknown',
      body: note.body,
      file_path: comment.parent_id ? null : (comment.file_path ?? null),
      line: comment.parent_id ? null : (comment.line ?? null),
      resolved: false,
      outdated: null,
      hunk: null,
      created_at: note.created_at,
    };
  }

  async setResolved(slug: string, number: number, commentId: string, resolved: boolean): Promise<void> {
    const discussion = await this.discussionOf(slug, number, commentId);
    await this.send(
      `${project(slug)}/merge_requests/${number}/discussions/${discussion}?resolved=${resolved}`,
      'PUT',
      {},
    );
  }

  async deleteComment(slug: string, number: number, commentId: string): Promise<void> {
    await this.send(`${project(slug)}/merge_requests/${number}/notes/${commentId}`, 'DELETE');
  }

  async editComment(slug: string, number: number, commentId: string, body: string): Promise<void> {
    await this.send(`${project(slug)}/merge_requests/${number}/notes/${commentId}`, 'PUT', { body });
  }

  async react(slug: string, number: number, commentId: string, reaction: PrReaction, on: boolean): Promise<void> {
    const base = `${project(slug)}/merge_requests/${number}/notes/${commentId}/award_emoji`;
    if (on) {
      await this.send(base, 'POST', { name: EMOJI[reaction] });
      return;
    }
    const login = await this.username();
    const mine = awardSchema
      .parse(await this.json(base))
      .find((award) => award.name === EMOJI[reaction] && award.user.username === login);
    if (mine) await this.send(`${base}/${mine.id}`, 'DELETE');
  }

  async review(
    slug: string,
    number: number,
    event: PrReviewEvent,
    body: string,
    extra: { comments?: PendingComment[]; head_sha?: string } = {},
  ): Promise<void> {
    const base = `${project(slug)}/merge_requests/${number}`;
    for (const comment of extra.comments ?? []) {
      await this.postComment(slug, number, { ...comment, head_sha: extra.head_sha ?? '' });
    }
    if (event === PrReviewEvent.Approve) {
      try {
        await this.send(`${base}/approve`, 'POST', extra.head_sha ? { sha: extra.head_sha } : {});
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) throw headMoved();
        throw error;
      }
    }
    // GitLab has no request-changes call every version takes: the approval is taken back and the words posted.
    if (event === PrReviewEvent.RequestChanges) await this.send(`${base}/unapprove`, 'POST', {}).catch(() => {});
    if (body.trim() !== '') await this.send(`${base}/notes`, 'POST', { body });
  }

  async mergeMethods(slug: string): Promise<PrMergeMethod[]> {
    return this.methods.get(slug, async () => {
      const settings = z
        .object({ merge_method: z.string().nullish(), squash_option: z.string().nullish() })
        .parse(await this.json(project(slug)));
      const main =
        settings.merge_method === 'merge' || !settings.merge_method ? PrMergeMethod.Merge : PrMergeMethod.Rebase;
      const squash = settings.squash_option === 'never' ? [] : [PrMergeMethod.Squash];
      return settings.squash_option === 'always' ? [PrMergeMethod.Squash] : [main, ...squash];
    });
  }

  async merge(slug: string, number: number, options?: MergeOptions): Promise<void> {
    try {
      await this.send(`${project(slug)}/merge_requests/${number}/merge`, 'PUT', {
        ...(options ? { sha: options.expected_head_sha } : {}),
        ...(options?.method === PrMergeMethod.Squash ? { squash: true } : {}),
        ...(options?.message ? { squash_commit_message: options.message } : {}),
      });
    } catch (error) {
      // 409: the head is no longer `sha`.
      if (error instanceof ApiError && error.status === 409) throw headMoved();
      throw error;
    }
  }

  async edit(slug: string, number: number, edit: PullRequestEdit): Promise<void> {
    const body: Record<string, unknown> = {};
    if (edit.body !== undefined) body.description = edit.body;
    if (edit.state !== undefined) body.state_event = edit.state === 'closed' ? 'close' : 'reopen';
    if (edit.title !== undefined || edit.draft !== undefined) {
      const current = edit.title ?? (await this.mr(slug, number)).title;
      const draft = edit.draft ?? DRAFT_PREFIX.test(current);
      const bare = current.replace(DRAFT_PREFIX, '');
      body.title = draft ? `Draft: ${bare}` : bare;
    }
    await this.send(`${project(slug)}/merge_requests/${number}`, 'PUT', body);
  }

  async setReviewers(slug: string, number: number, reviewers: string[]): Promise<void> {
    const ids = await Promise.all(
      reviewers.map(async (username) => {
        const found = z
          .array(z.object({ id: z.number() }))
          .parse(await this.json(`users?username=${encodeURIComponent(username)}`));
        if (!found[0]) throw new ApiError(404, ErrorCode.NotFound, `GitLab has no user ${username}`);
        return found[0].id;
      }),
    );
    await this.send(`${project(slug)}/merge_requests/${number}`, 'PUT', { reviewer_ids: ids });
  }

  async setLabels(slug: string, number: number, labels: string[]): Promise<void> {
    await this.send(`${project(slug)}/merge_requests/${number}`, 'PUT', { labels: labels.join(',') });
  }

  async labels(slug: string): Promise<{ name: string; color: string | null }[]> {
    return z
      .array(z.object({ name: z.string(), color: z.string().nullish() }))
      .parse(await this.pages(`${project(slug)}/labels`))
      .map((label) => ({ name: label.name, color: label.color ?? null }));
  }

  async people(slug: string): Promise<string[]> {
    return z
      .array(z.object({ username: z.string() }))
      .parse(await this.pages(`${project(slug)}/members/all`))
      .map((user) => user.username);
  }

  async deleteBranch(slug: string, branch: string): Promise<void> {
    await this.send(`${project(slug)}/repository/branches/${encodeURIComponent(branch)}`, 'DELETE');
  }

  async updateBranch(slug: string, number: number): Promise<void> {
    await this.send(`${project(slug)}/merge_requests/${number}/rebase`, 'PUT', {});
  }

  async setAutoMerge(slug: string, number: number, method: PrMergeMethod | null): Promise<void> {
    const base = `${project(slug)}/merge_requests/${number}`;
    if (method === null) {
      await this.send(`${base}/cancel_merge_when_pipeline_succeeds`, 'POST', {});
      return;
    }
    await this.send(`${base}/merge`, 'PUT', {
      merge_when_pipeline_succeeds: true,
      ...(method === PrMergeMethod.Squash ? { squash: true } : {}),
    });
  }

  /** The jobs of the merge request's newest pipeline. */
  private async jobs(slug: string, number: number) {
    const pipelines = z
      .array(z.object({ id: z.number() }))
      .parse(await this.json(`${project(slug)}/merge_requests/${number}/pipelines?per_page=1`));
    const newest = pipelines[0];
    if (!newest) return [];
    return z.array(jobSchema).parse(await this.pages(`${project(slug)}/pipelines/${newest.id}/jobs`));
  }

  async checks(slug: string, number: number): Promise<PrCheck[]> {
    return (await this.jobs(slug, number)).map((job) => ({
      name: job.name,
      state: JOB_STATE[job.status] ?? PrCheckState.Running,
      url: job.web_url,
      required: job.allow_failure !== true,
      description: null,
      run_id: String(job.id),
    }));
  }

  /** Artifacts of the merge request's newest pipeline; `headSha` is its head, which that pipeline ran. */
  async artifacts(slug: string, number: number): Promise<PrArtifact[]> {
    return (await this.jobs(slug, number))
      .filter((job) => job.artifacts_file)
      .map((job) => ({
        id: String(job.id),
        name: `${job.name}: ${job.artifacts_file?.filename ?? 'artifacts'}`,
        size_bytes: job.artifacts_file?.size ?? null,
        url: `${job.web_url}/artifacts/browse`,
        expired: job.artifacts_expire_at ? Date.parse(job.artifacts_expire_at) < Date.now() : false,
        created_at: job.created_at ?? null,
      }));
  }

  async starred(slug: string): Promise<boolean> {
    const name = slug.split('/').at(-1) ?? slug;
    const found = z
      .array(z.object({ path_with_namespace: z.string() }))
      .parse(await this.json(`projects?starred=true&search=${encodeURIComponent(name)}&per_page=100`));
    return found.some((one) => one.path_with_namespace.toLowerCase() === slug.toLowerCase());
  }

  async star(slug: string, on: boolean): Promise<void> {
    try {
      await this.send(`${project(slug)}/${on ? 'star' : 'unstar'}`, 'POST', {});
    } catch (error) {
      // 304: it was already so.
      if (!(error instanceof ApiError && error.status === 304)) throw error;
    }
  }

  async open(slug: string, pull: NewPullRequest): Promise<{ number: number; url: string }> {
    const made = z.object({ iid: z.number().int(), web_url: z.string() }).parse(
      await this.send(`${project(slug)}/merge_requests`, 'POST', {
        title: pull.draft ? `Draft: ${pull.title}` : pull.title,
        description: pull.body,
        source_branch: pull.head,
        target_branch: pull.base,
        ...(pull.labels?.length ? { labels: pull.labels.join(',') } : {}),
      }),
    );
    return { number: made.iid, url: made.web_url };
  }

  async fileAt(slug: string, ref: string, path: string): Promise<string | null> {
    try {
      return await this.exec(
        ['api', `${project(slug)}/repository/files/${encodeURIComponent(path)}/raw?ref=${ref}`],
        'glab api files',
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }

  private async json(path: string): Promise<unknown> {
    return JSON.parse(await this.exec(['api', path], '`glab api`'));
  }

  /** A write with a JSON body. */
  private async send(path: string, method: string, body?: object): Promise<unknown> {
    const args = ['api', path, '-X', method];
    if (body) args.push('-H', 'Content-Type: application/json', '--input', '-');
    const out = await this.exec(args, `glab api ${method}`, body ? JSON.stringify(body) : undefined);
    return out.trim() ? JSON.parse(out) : null;
  }

  private async exec(args: string[], what: string, input?: string): Promise<string> {
    const full = this.access.server ? [...args, '--hostname', this.access.server] : args;
    const env = await this.access.env();
    try {
      return await hostCliPool.run(async () => {
        const pending = run(this.bin, full, {
          maxBuffer: 20 * 1024 * 1024,
          timeout: 60_000,
          ...(Object.keys(env).length > 0 ? { env: { ...process.env, ...env } } : {}),
        });
        pending.child.stdin?.end(input);
        return (await pending).stdout;
      });
    } catch (error) {
      const { stderr } = error as { stderr?: unknown };
      const text = typeof stderr === 'string' ? stderr : '';
      if (/\b429\b|rate limit/i.test(text)) {
        throw new ApiError(429, ErrorCode.RateLimited, 'GitLab is rate limiting the console');
      }
      if (/\b404\b/.test(text)) throw new ApiError(404, ErrorCode.NotFound, `\`${what}\` found nothing`);
      if (/\b304\b/.test(text)) throw new ApiError(304, ErrorCode.InvalidState, `\`${what}\` changed nothing`);
      if (/\b(409|406|422)\b/.test(text)) {
        throw new ApiError(409, ErrorCode.InvalidState, `\`${what}\` was refused by GitLab`);
      }
      throw new ApiError(502, ErrorCode.UpstreamFailed, `\`${what}\` failed`);
    }
  }
}

const project = (slug: string) => `projects/${encodeURIComponent(slug)}`;

function toReactions(awards: z.infer<typeof awardSchema>, login: string | null): PrReactionCount[] {
  const counts = new Map<PrReaction, PrReactionCount>();
  for (const award of awards) {
    const reaction = REACTION_OF.get(award.name);
    if (!reaction) continue;
    const kept = counts.get(reaction) ?? { reaction, count: 0, mine: false };
    kept.count++;
    kept.mine ||= award.user.username === login;
    counts.set(reaction, kept);
  }
  return [...counts.values()];
}
