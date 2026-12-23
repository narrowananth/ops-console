import {
  ErrorCode,
  type PendingComment,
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
import { parseDiff } from '../repos/git';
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
import { DEFAULT_ACCESS, type HostAccess, headMoved, Kept, unsupportedByHost } from './host-access';
import { hostRequest } from './host-http';

const PER_PAGE = 50;
const MAX_PAGES = 40;
/** Repositories of an owner read for pull requests, most recently updated first. */
const REPOS_PER_OWNER = 50;
const REPO_SETTINGS_TTL_MS = 10 * 60_000;
/** Forgejo marks a draft with a title prefix. */
const DRAFT_PREFIX = /^\s*(?:wip:|\[wip\])\s*/i;
/** Review comments' ids, kept apart from issue comments'. */
const REVIEW = 'r';

const userSchema = z.object({ login: z.string() }).nullish();

const pullSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  html_url: z.string(),
  body: z.string().nullish(),
  state: z.string(),
  draft: z.boolean().nullish(),
  merged: z.boolean().nullish(),
  user: userSchema,
  head: z.object({ ref: z.string(), sha: z.string() }),
  base: z.object({ ref: z.string(), repo: z.object({ full_name: z.string() }).nullish() }),
  created_at: z.string(),
  merged_at: z.string().nullish(),
  closed_at: z.string().nullish(),
  comments: z.number().int().nullish(),
  additions: z.number().int().nullish(),
  deletions: z.number().int().nullish(),
  labels: z.array(z.object({ name: z.string() })).nullish(),
  requested_reviewers: z.array(z.object({ login: z.string() })).nullish(),
  merge_commit_sha: z.string().nullish(),
});

type Pull = z.infer<typeof pullSchema>;

const reviewSchema = z.object({
  id: z.number(),
  state: z.string(),
  user: userSchema,
  stale: z.boolean().nullish(),
  commit_id: z.string().nullish(),
});

const issueCommentSchema = z.object({
  id: z.number(),
  body: z.string(),
  user: userSchema,
  created_at: z.string(),
});

const reviewCommentSchema = z.object({
  id: z.number(),
  body: z.string(),
  user: userSchema,
  created_at: z.string(),
  path: z.string().nullish(),
  position: z.number().nullish(),
  original_position: z.number().nullish(),
  diff_hunk: z.string().nullish(),
  resolver: userSchema,
});

const STATUS: Record<string, PrCheckState> = {
  success: PrCheckState.Passed,
  failure: PrCheckState.Failed,
  error: PrCheckState.Failed,
  warning: PrCheckState.Passed,
  pending: PrCheckState.Running,
};

const ROLLUP: Record<string, PrChecks> = {
  success: PrChecks.Passed,
  failure: PrChecks.Failed,
  error: PrChecks.Failed,
  pending: PrChecks.Running,
};

const EVENT: Record<PrReviewEvent, string> = {
  [PrReviewEvent.Approve]: 'APPROVED',
  [PrReviewEvent.RequestChanges]: 'REQUEST_CHANGES',
  [PrReviewEvent.Comment]: 'COMMENT',
};

export function toPullRequest(pull: Pull): HostPullRequest {
  return {
    number: pull.number,
    url: pull.html_url,
    title: pull.title,
    author: pull.user?.login ?? 'ghost',
    branch: pull.head.ref,
    base_branch: pull.base.ref,
    head_sha: pull.head.sha,
    state: pull.merged ? PrState.Merged : pull.state === 'open' ? PrState.Open : PrState.Closed,
    review_state: PrReviewState.None,
    approved_by: [],
    checks: PrChecks.None,
    additions: pull.additions ?? 0,
    deletions: pull.deletions ?? 0,
    body: pull.body ?? '',
    opened_at: pull.created_at,
    merged_at: pull.merged_at ?? null,
    closed_at: pull.state === 'open' ? null : (pull.closed_at ?? pull.merged_at ?? null),
    comment_count: pull.comments ?? 0,
    resolved_count: 0,
    draft: pull.draft ?? DRAFT_PREFIX.test(pull.title),
    labels: (pull.labels ?? []).map((label) => label.name),
    reviewers: (pull.requested_reviewers ?? []).map((user) => user.login),
    merge_commit_sha: pull.merge_commit_sha ?? null,
  };
}

/** Forgejo, Gitea and Codeberg over their REST API (`/api/v1`), with the account's token. */
export class ForgejoHost implements GitHostAdapter {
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
    PrCapability.BatchReview,
  ] as const;

  private readonly methods = new Kept<PrMergeMethod[]>(REPO_SETTINGS_TTL_MS);

  constructor(private readonly access: HostAccess = { ...DEFAULT_ACCESS, server: 'codeberg.org' }) {}

  private get base(): string {
    return `https://${this.access.server ?? 'codeberg.org'}/api/v1/`;
  }

  private async call(path: string, what: string, call: Parameters<typeof hostRequest>[4] = {}): Promise<unknown> {
    const token = await this.access.token();
    return hostRequest(this.base, path, token ? `token ${token}` : null, what, call);
  }

  private async pages(path: string, what: string, max = MAX_PAGES): Promise<unknown[]> {
    const rows: unknown[] = [];
    const join = path.includes('?') ? '&' : '?';
    for (let at = 1; at <= max; at++) {
      const read = z.array(z.unknown()).parse(await this.call(`${path}${join}limit=${PER_PAGE}&page=${at}`, what));
      rows.push(...read);
      if (read.length < PER_PAGE) break;
    }
    return rows;
  }

  async list(slug: string, state: PrState): Promise<HostPullRequest[]> {
    const pulls = z
      .array(pullSchema)
      .parse(
        await this.pages(
          `repos/${slug}/pulls?state=${state === PrState.Open ? 'open' : 'closed'}&sort=recentupdate`,
          'pulls',
          state === PrState.Open ? MAX_PAGES : 1,
        ),
      )
      .map(toPullRequest);
    return pulls.filter((pr) => pr.state === state);
  }

  private loginRead: Promise<string | null> | null = null;

  private login(): Promise<string | null> {
    this.loginRead ??= this.call('user', 'user')
      .then((user) => z.object({ login: z.string() }).parse(user).login)
      .catch(() => {
        this.loginRead = null;
        return null;
      });
    return this.loginRead;
  }

  async owners(): Promise<string[]> {
    const login = await this.login();
    if (login === null) return [];
    const orgs = z.array(z.object({ username: z.string() })).parse(await this.call('user/orgs?limit=50', 'orgs'));
    return [login, ...orgs.map((org) => org.username)];
  }

  async listOwner(owner: string, state: PrState): Promise<OwnedPullRequest[]> {
    const login = await this.login();
    const where = owner === login ? 'user/repos' : `orgs/${encodeURIComponent(owner)}/repos`;
    const repos = z
      .array(z.object({ full_name: z.string(), open_pr_counter: z.number().nullish() }))
      .parse(await this.call(`${where}?limit=${REPOS_PER_OWNER}`, 'repos'))
      .filter((repo) => repo.full_name.toLowerCase().startsWith(`${owner.toLowerCase()}/`))
      // A repository the host says has no open pull request is not asked for its open ones.
      .filter((repo) => state !== PrState.Open || repo.open_pr_counter !== 0);
    const out: OwnedPullRequest[] = [];
    for (const repo of repos) {
      out.push(...(await this.list(repo.full_name, state)).map((pr) => ({ ...pr, slug: repo.full_name })));
    }
    return out;
  }

  private async pull(slug: string, number: number): Promise<Pull> {
    return pullSchema.parse(await this.call(`repos/${slug}/pulls/${number}`, 'pull'));
  }

  /** The pull request with its reviews' verdict and its commit's checks. */
  private async summary(slug: string, pull: Pull): Promise<HostPullRequest> {
    const [reviews, status] = await Promise.all([
      this.call(`repos/${slug}/pulls/${pull.number}/reviews?limit=50`, 'reviews'),
      this.call(`repos/${slug}/commits/${pull.head.sha}/status`, 'status').catch(() => null),
    ]);
    const latest = new Map<string, string>();
    for (const review of z.array(reviewSchema).parse(reviews)) {
      if (review.state === 'APPROVED' || review.state === 'REQUEST_CHANGES') {
        latest.set(review.user?.login ?? 'ghost', review.state);
      }
    }
    const states = [...latest.values()];
    const rollup = z.object({ state: z.string(), total_count: z.number().nullish() }).nullable().parse(status);
    return {
      ...toPullRequest(pull),
      approved_by: [...latest].filter(([, state]) => state === 'APPROVED').map(([login]) => login),
      review_state: states.includes('REQUEST_CHANGES')
        ? PrReviewState.ChangesRequested
        : states.includes('APPROVED')
          ? PrReviewState.Approved
          : PrReviewState.None,
      checks: rollup === null || rollup.total_count === 0 ? PrChecks.None : (ROLLUP[rollup.state] ?? PrChecks.Running),
    };
  }

  async find(slug: string, number: number): Promise<HostPullRequest | null> {
    try {
      return await this.summary(slug, await this.pull(slug, number));
    } catch (error) {
      if (error instanceof ApiError && error.code === ErrorCode.NotFound) return null;
      throw error;
    }
  }

  async get(slug: string, number: number) {
    const pull = await this.pull(slug, number);
    const [pr, diff, issue, reviews, history] = await Promise.all([
      this.summary(slug, pull),
      this.call(`repos/${slug}/pulls/${number}.diff`, 'diff', { text: true }),
      this.pages(`repos/${slug}/issues/${number}/comments`, 'comments'),
      this.call(`repos/${slug}/pulls/${number}/reviews?limit=50`, 'reviews'),
      this.pages(`repos/${slug}/pulls/${number}/commits`, 'commits'),
    ]);
    const files: PrFile[] = parseDiff(String(diff)).map((file) => ({
      name: file.name,
      additions: file.additions,
      deletions: file.deletions,
      lines: file.lines,
    }));
    const login = await this.login();
    const issueComments = await Promise.all(
      z
        .array(issueCommentSchema)
        .parse(issue)
        .map(
          async (comment): Promise<HostComment> => ({
            id: String(comment.id),
            parent_id: null,
            author: comment.user?.login ?? 'ghost',
            body: comment.body,
            file_path: null,
            line: null,
            resolved: false,
            outdated: null,
            hunk: null,
            created_at: comment.created_at,
            reactions: await this.reactionsOf(slug, String(comment.id), login),
          }),
        ),
    );
    const reviewComments: HostComment[] = [];
    for (const review of z.array(reviewSchema).parse(reviews)) {
      const found = z
        .array(reviewCommentSchema)
        .parse(await this.call(`repos/${slug}/pulls/${number}/reviews/${review.id}/comments`, 'review comments'));
      for (const comment of found) {
        reviewComments.push({
          id: `${REVIEW}${comment.id}`,
          parent_id: null,
          author: comment.user?.login ?? 'ghost',
          body: comment.body,
          file_path: comment.path ?? null,
          line: comment.position ?? comment.original_position ?? null,
          resolved: comment.resolver != null,
          outdated: review.stale ?? null,
          hunk: comment.diff_hunk ?? null,
          created_at: comment.created_at,
        });
      }
    }
    const comments = [...issueComments, ...reviewComments].sort((a, b) => a.created_at.localeCompare(b.created_at));
    const commits = z
      .array(
        z.object({
          sha: z.string(),
          html_url: z.string().nullish(),
          created: z.string().nullish(),
          commit: z.object({ message: z.string(), author: z.object({ name: z.string(), date: z.string() }).nullish() }),
          author: userSchema,
        }),
      )
      .parse(history)
      .map(
        (commit): PrCommit => ({
          sha: commit.sha,
          message: commit.commit.message.split('\n')[0] ?? '',
          author: commit.author?.login ?? commit.commit.author?.name ?? 'unknown',
          created_at: commit.commit.author?.date ?? commit.created ?? '',
          url: commit.html_url ?? null,
        }),
      );
    return {
      pr: {
        ...pr,
        additions: files.reduce((sum, file) => sum + file.additions, 0),
        deletions: files.reduce((sum, file) => sum + file.deletions, 0),
        comment_count: comments.length,
        resolved_count: comments.filter((comment) => comment.resolved).length,
      },
      files,
      comments,
      commits,
    };
  }

  private async reactionsOf(slug: string, commentId: string, login: string | null): Promise<PrReactionCount[]> {
    const given = z
      .array(z.object({ content: z.string(), user: userSchema }))
      .nullable()
      .parse(await this.call(`repos/${slug}/issues/comments/${commentId}/reactions`, 'reactions').catch(() => []));
    const counts = new Map<string, PrReactionCount>();
    for (const one of given ?? []) {
      if (!Object.values(PrReaction).includes(one.content as PrReaction)) continue;
      const kept = counts.get(one.content) ?? { reaction: one.content as PrReaction, count: 0, mine: false };
      kept.count++;
      kept.mine ||= one.user?.login === login;
      counts.set(one.content, kept);
    }
    return [...counts.values()];
  }

  headRef(number: number): string {
    return `refs/pull/${number}/head`;
  }

  async postComment(slug: string, number: number, comment: NewHostComment): Promise<HostComment> {
    if (comment.file_path && comment.line && !comment.parent_id) {
      await this.review(slug, number, PrReviewEvent.Comment, '', {
        comments: [{ body: comment.body, file_path: comment.file_path, line: comment.line }],
        head_sha: comment.head_sha,
      });
      return {
        id: `${REVIEW}${Date.now()}`,
        parent_id: null,
        author: (await this.login()) ?? 'ghost',
        body: comment.body,
        file_path: comment.file_path,
        line: comment.line,
        resolved: false,
        outdated: null,
        hunk: null,
        created_at: new Date().toISOString(),
      };
    }
    // Forgejo has no threads: a reply is a comment on the pull request.
    const made = issueCommentSchema.parse(
      await this.call(`repos/${slug}/issues/${number}/comments`, 'comment', {
        method: 'POST',
        body: { body: comment.body },
      }),
    );
    return {
      id: String(made.id),
      parent_id: null,
      author: made.user?.login ?? 'ghost',
      body: made.body,
      file_path: null,
      line: null,
      resolved: false,
      outdated: null,
      hunk: null,
      created_at: made.created_at,
    };
  }

  async setResolved(): Promise<void> {
    throw unsupportedByHost('resolve threads through its API');
  }

  async deleteComment(slug: string, _number: number, commentId: string): Promise<void> {
    if (commentId.startsWith(REVIEW)) throw unsupportedByHost('delete a review comment through its API');
    await this.call(`repos/${slug}/issues/comments/${commentId}`, 'delete comment', { method: 'DELETE' });
  }

  async editComment(slug: string, _number: number, commentId: string, body: string): Promise<void> {
    if (commentId.startsWith(REVIEW)) throw unsupportedByHost('edit a review comment through its API');
    await this.call(`repos/${slug}/issues/comments/${commentId}`, 'edit comment', { method: 'PATCH', body: { body } });
  }

  async react(slug: string, _number: number, commentId: string, reaction: PrReaction, on: boolean): Promise<void> {
    if (commentId.startsWith(REVIEW)) throw unsupportedByHost('react to a review comment');
    await this.call(`repos/${slug}/issues/comments/${commentId}/reactions`, 'reaction', {
      method: on ? 'POST' : 'DELETE',
      body: { content: reaction },
    });
  }

  async review(
    slug: string,
    number: number,
    event: PrReviewEvent,
    body: string,
    extra: { comments?: PendingComment[]; head_sha?: string } = {},
  ): Promise<void> {
    try {
      await this.call(`repos/${slug}/pulls/${number}/reviews`, 'review', {
        method: 'POST',
        body: {
          event: EVENT[event],
          body,
          ...(extra.head_sha ? { commit_id: extra.head_sha } : {}),
          comments: (extra.comments ?? []).map((comment) => ({
            path: comment.file_path,
            body: comment.body,
            new_position: comment.line,
          })),
        },
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) throw headMoved();
      throw error;
    }
  }

  async mergeMethods(slug: string): Promise<PrMergeMethod[]> {
    return this.methods.get(slug, async () => {
      const repo = z
        .object({
          allow_merge_commits: z.boolean().nullish(),
          allow_squash_merge: z.boolean().nullish(),
          allow_rebase: z.boolean().nullish(),
          default_merge_style: z.string().nullish(),
        })
        .parse(await this.call(`repos/${slug}`, 'repo'));
      const allowed = [
        repo.allow_merge_commits !== false ? PrMergeMethod.Merge : null,
        repo.allow_squash_merge !== false ? PrMergeMethod.Squash : null,
        repo.allow_rebase !== false ? PrMergeMethod.Rebase : null,
      ].filter((method) => method !== null);
      const preferred = allowed.find((method) => method === repo.default_merge_style);
      const ordered = preferred ? [preferred, ...allowed.filter((method) => method !== preferred)] : allowed;
      return ordered.length > 0 ? ordered : [PrMergeMethod.Merge];
    });
  }

  async merge(slug: string, number: number, options?: MergeOptions): Promise<void> {
    try {
      await this.call(`repos/${slug}/pulls/${number}/merge`, 'merge', {
        method: 'POST',
        body: {
          Do: options?.method ?? PrMergeMethod.Merge,
          ...(options ? { head_commit_id: options.expected_head_sha } : {}),
          ...(options?.message ? { MergeMessageField: options.message } : {}),
        },
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) throw headMoved();
      throw error;
    }
  }

  async edit(slug: string, number: number, edit: PullRequestEdit): Promise<void> {
    const body: Record<string, unknown> = {};
    if (edit.body !== undefined) body.body = edit.body;
    if (edit.state !== undefined) body.state = edit.state;
    if (edit.title !== undefined || edit.draft !== undefined) {
      const current = edit.title ?? (await this.pull(slug, number)).title;
      const draft = edit.draft ?? DRAFT_PREFIX.test(current);
      const bare = current.replace(DRAFT_PREFIX, '');
      body.title = draft ? `WIP: ${bare}` : bare;
    }
    await this.call(`repos/${slug}/pulls/${number}`, 'edit', { method: 'PATCH', body });
  }

  async setReviewers(slug: string, number: number, reviewers: string[]): Promise<void> {
    const now = toPullRequest(await this.pull(slug, number)).reviewers ?? [];
    const add = reviewers.filter((login) => !now.includes(login));
    const remove = now.filter((login) => !reviewers.includes(login));
    const path = `repos/${slug}/pulls/${number}/requested_reviewers`;
    if (add.length > 0) await this.call(path, 'reviewers', { method: 'POST', body: { reviewers: add } });
    if (remove.length > 0) await this.call(path, 'reviewers', { method: 'DELETE', body: { reviewers: remove } });
  }

  private async labelIds(slug: string, names: string[]): Promise<number[]> {
    const all = z
      .array(z.object({ id: z.number(), name: z.string() }))
      .parse(await this.pages(`repos/${slug}/labels`, 'labels'));
    return names.map((name) => {
      const found = all.find((label) => label.name === name);
      if (!found) throw new ApiError(404, ErrorCode.NotFound, `The repository has no label ${name}`);
      return found.id;
    });
  }

  async setLabels(slug: string, number: number, labels: string[]): Promise<void> {
    await this.call(`repos/${slug}/issues/${number}/labels`, 'labels', {
      method: 'PUT',
      body: { labels: await this.labelIds(slug, labels) },
    });
  }

  async labels(slug: string): Promise<{ name: string; color: string | null }[]> {
    return z
      .array(z.object({ name: z.string(), color: z.string().nullish() }))
      .parse(await this.pages(`repos/${slug}/labels`, 'labels'))
      .map((label) => ({
        name: label.name,
        color: label.color ? (label.color.startsWith('#') ? label.color : `#${label.color}`) : null,
      }));
  }

  async people(slug: string): Promise<string[]> {
    return z
      .array(z.object({ login: z.string() }))
      .parse(await this.call(`repos/${slug}/assignees`, 'assignees'))
      .map((user) => user.login);
  }

  async deleteBranch(slug: string, branch: string): Promise<void> {
    await this.call(`repos/${slug}/branches/${encodePath(branch)}`, 'delete branch', { method: 'DELETE' });
  }

  async updateBranch(slug: string, number: number): Promise<void> {
    await this.call(`repos/${slug}/pulls/${number}/update?style=merge`, 'update branch', { method: 'POST' });
  }

  async setAutoMerge(slug: string, number: number, method: PrMergeMethod | null): Promise<void> {
    const path = `repos/${slug}/pulls/${number}/merge`;
    if (method === null) {
      await this.call(path, 'cancel auto-merge', { method: 'DELETE' });
      return;
    }
    await this.call(path, 'auto-merge', { method: 'POST', body: { Do: method, merge_when_checks_succeed: true } });
  }

  async checks(slug: string, _number: number, headSha: string): Promise<PrCheck[]> {
    const out = z
      .object({
        statuses: z
          .array(
            z.object({
              context: z.string(),
              status: z.string(),
              target_url: z.string().nullish(),
              description: z.string().nullish(),
            }),
          )
          .nullish(),
      })
      .parse(await this.call(`repos/${slug}/commits/${headSha}/status`, 'status'));
    return (out.statuses ?? []).map((status) => ({
      name: status.context,
      state: STATUS[status.status] ?? PrCheckState.Running,
      url: status.target_url || null,
      required: false,
      description: status.description || null,
      run_id: null,
    }));
  }

  async starred(slug: string): Promise<boolean> {
    try {
      await this.call(`user/starred/${slug}`, 'starred');
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return false;
      throw error;
    }
  }

  async star(slug: string, on: boolean): Promise<void> {
    await this.call(`user/starred/${slug}`, 'star', { method: on ? 'PUT' : 'DELETE' });
  }

  async open(slug: string, pull: NewPullRequest): Promise<{ number: number; url: string }> {
    const labels = pull.labels?.length ? await this.labelIds(slug, pull.labels) : [];
    const made = pullSchema.parse(
      await this.call(`repos/${slug}/pulls`, 'open', {
        method: 'POST',
        body: {
          title: pull.draft ? `WIP: ${pull.title}` : pull.title,
          body: pull.body,
          head: pull.head,
          base: pull.base,
          ...(labels.length > 0 ? { labels } : {}),
        },
      }),
    );
    return { number: made.number, url: made.html_url };
  }

  async fileAt(slug: string, ref: string, path: string): Promise<string | null> {
    try {
      return String(await this.call(`repos/${slug}/raw/${encodePath(path)}?ref=${ref}`, 'raw', { text: true }));
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }
}
