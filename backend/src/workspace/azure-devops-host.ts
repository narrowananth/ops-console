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
import { DEFAULT_ACCESS, type HostAccess, headMoved, Kept } from './host-access';
import { hostRequest } from './host-http';
import { lineDiff } from './line-diff';

const API = 'api-version=7.1';
/** Azure DevOps' own application id: `az` hands out a token for it. */
const AZURE_DEVOPS_RESOURCE = '499b84ac-1321-427f-aa17-267ca6975798';
/** An `az` token lasts an hour; it is asked for again well before. */
const AZ_TOKEN_TTL_MS = 40 * 60_000;
const REPO_SETTINGS_TTL_MS = 10 * 60_000;
/** Files of a pull request whose two versions are read for the diff; the rest show by name. */
const MAX_DIFF_FILES = 150;
/** The policy type "Require a merge strategy". */
const MERGE_STRATEGY_POLICY = 'fa4e907d-c16b-4a4c-9dfa-4916e5d171ab';
const NOBODY = '00000000-0000-0000-0000-000000000000';

const identitySchema = z.object({
  id: z.string().nullish(),
  uniqueName: z.string().nullish(),
  displayName: z.string().nullish(),
});

const reviewerSchema = identitySchema.extend({ vote: z.number().nullish(), isRequired: z.boolean().nullish() });

const pullSchema = z.object({
  pullRequestId: z.number().int(),
  title: z.string(),
  description: z.string().nullish(),
  status: z.string(),
  isDraft: z.boolean().nullish(),
  createdBy: identitySchema.nullish(),
  creationDate: z.string(),
  closedDate: z.string().nullish(),
  sourceRefName: z.string(),
  targetRefName: z.string(),
  lastMergeSourceCommit: z.object({ commitId: z.string() }).nullish(),
  lastMergeTargetCommit: z.object({ commitId: z.string() }).nullish(),
  lastMergeCommit: z.object({ commitId: z.string() }).nullish(),
  mergeStatus: z.string().nullish(),
  reviewers: z.array(reviewerSchema).nullish(),
  labels: z.array(z.object({ name: z.string(), active: z.boolean().nullish() })).nullish(),
  autoCompleteSetBy: identitySchema.nullish(),
  completionOptions: z.object({ mergeStrategy: z.string().nullish() }).nullish(),
  repository: z.object({ name: z.string(), project: z.object({ name: z.string() }) }).nullish(),
});

type Pull = z.infer<typeof pullSchema>;

const threadSchema = z.object({
  id: z.number(),
  status: z.string().nullish(),
  isDeleted: z.boolean().nullish(),
  threadContext: z
    .object({
      filePath: z.string().nullish(),
      rightFileStart: z.object({ line: z.number() }).nullish(),
      leftFileStart: z.object({ line: z.number() }).nullish(),
    })
    .nullish(),
  comments: z.array(
    z.object({
      id: z.number(),
      parentCommentId: z.number().nullish(),
      author: identitySchema.nullish(),
      content: z.string().nullish(),
      publishedDate: z.string().nullish(),
      commentType: z.string().nullish(),
      isDeleted: z.boolean().nullish(),
    }),
  ),
});

const STRATEGY: Record<PrMergeMethod, string> = {
  [PrMergeMethod.Merge]: 'noFastForward',
  [PrMergeMethod.Squash]: 'squash',
  [PrMergeMethod.Rebase]: 'rebase',
};

const VOTE: Record<PrReviewEvent, number> = {
  [PrReviewEvent.Approve]: 10,
  [PrReviewEvent.RequestChanges]: -10,
  [PrReviewEvent.Comment]: 0,
};

const STATUS_STATE: Record<string, PrCheckState> = {
  succeeded: PrCheckState.Passed,
  failed: PrCheckState.Failed,
  error: PrCheckState.Failed,
  pending: PrCheckState.Running,
  notApplicable: PrCheckState.Skipped,
  notSet: PrCheckState.Queued,
};

const RESOLVED = new Set(['fixed', 'closed', 'wontFix', 'byDesign']);

const STATE_QUERY: Record<PrState, string> = {
  [PrState.Open]: 'active',
  [PrState.Merged]: 'completed',
  [PrState.Closed]: 'abandoned',
};

/** `organization/project/repository`. */
function splitSlug(slug: string): { org: string; project: string; repo: string } {
  const [org, project, repo] = slug.split('/');
  if (!org || !project || !repo) {
    throw new ApiError(400, ErrorCode.ValidationFailed, 'an Azure DevOps repository is organization/project/name');
  }
  return { org, project, repo };
}

const branchOf = (ref: string) => ref.replace(/^refs\/heads\//, '');
const who = (identity: z.infer<typeof identitySchema> | null | undefined) =>
  identity?.uniqueName ?? identity?.displayName ?? 'unknown';

/**
 * Azure DevOps Repos over its REST API, with the account's token: a personal access token, or one `az` hands out for
 * the operator's own sign-in (ADR 0005). Errors name the call only.
 */
export class AzureDevopsHost implements GitHostAdapter {
  readonly capabilities = [
    PrCapability.Edit,
    PrCapability.Close,
    PrCapability.Draft,
    PrCapability.Labels,
    PrCapability.DeleteBranch,
    PrCapability.AutoMerge,
    PrCapability.EditComment,
    PrCapability.Checks,
  ] as const;

  private readonly methods = new Kept<PrMergeMethod[]>(REPO_SETTINGS_TTL_MS);
  private azToken: { at: number; value: Promise<string> } | null = null;
  private readonly me = new Map<string, Promise<{ id: string; name: string }>>();

  constructor(
    private readonly access: HostAccess = DEFAULT_ACCESS,
    private readonly az = 'az',
  ) {}

  private get site(): string {
    return `https://${this.access.server ?? 'dev.azure.com'}`;
  }

  /** A personal access token goes as Basic; `az`'s, a JWT, as Bearer. */
  private async authorization(): Promise<string> {
    const token = (await this.access.token()) ?? (await this.cliToken());
    return token.startsWith('eyJ') ? `Bearer ${token}` : `Basic ${Buffer.from(`:${token}`).toString('base64')}`;
  }

  private cliToken(): Promise<string> {
    if (this.azToken && Date.now() - this.azToken.at < AZ_TOKEN_TTL_MS) return this.azToken.value;
    const value = hostCliPool
      .run(() =>
        execProgram(
          this.az,
          ['account', 'get-access-token', '--resource', AZURE_DEVOPS_RESOURCE, '--query', 'accessToken', '-o', 'tsv'],
          { timeout: 60_000 },
        ),
      )
      .then(({ stdout }) => stdout.trim())
      .catch(() => {
        this.azToken = null;
        throw new ApiError(502, ErrorCode.UpstreamFailed, '`az` is not signed in to Azure DevOps: run `az login`');
      });
    this.azToken = { at: Date.now(), value };
    return value;
  }

  private async call(path: string, what: string, call: Parameters<typeof hostRequest>[4] = {}): Promise<unknown> {
    const join = path.includes('?') ? '&' : '?';
    return hostRequest(this.site, `${path}${join}${API}`, await this.authorization(), what, call);
  }

  private repoPath(slug: string): string {
    const { org, project, repo } = splitSlug(slug);
    return `${encodeURIComponent(org)}/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repo)}`;
  }

  private pullUrl(slug: string, number: number): string {
    const { org, project, repo } = splitSlug(slug);
    return `${this.site}/${encodeURIComponent(org)}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repo)}/pullrequest/${number}`;
  }

  private toPullRequest(slug: string, pull: Pull): HostPullRequest {
    const reviewers = pull.reviewers ?? [];
    const votes = reviewers.map((one) => one.vote ?? 0);
    return {
      number: pull.pullRequestId,
      url: this.pullUrl(slug, pull.pullRequestId),
      title: pull.title,
      author: who(pull.createdBy),
      branch: branchOf(pull.sourceRefName),
      base_branch: branchOf(pull.targetRefName),
      head_sha: pull.lastMergeSourceCommit?.commitId ?? '',
      state: pull.status === 'completed' ? PrState.Merged : pull.status === 'abandoned' ? PrState.Closed : PrState.Open,
      review_state: votes.some((vote) => vote < 0)
        ? PrReviewState.ChangesRequested
        : votes.some((vote) => vote >= 5)
          ? PrReviewState.Approved
          : PrReviewState.None,
      approved_by: reviewers.filter((one) => (one.vote ?? 0) >= 5).map(who),
      checks: PrChecks.None,
      additions: 0,
      deletions: 0,
      body: pull.description ?? '',
      opened_at: pull.creationDate,
      merged_at: pull.status === 'completed' ? (pull.closedDate ?? null) : null,
      closed_at: pull.status === 'active' ? null : (pull.closedDate ?? null),
      comment_count: 0,
      resolved_count: 0,
      draft: pull.isDraft ?? false,
      labels: (pull.labels ?? []).filter((label) => label.active !== false).map((label) => label.name),
      reviewers: reviewers.filter((one) => (one.vote ?? 0) === 0).map(who),
      auto_merge:
        pull.autoCompleteSetBy?.id && pull.autoCompleteSetBy.id !== NOBODY
          ? ((Object.entries(STRATEGY).find(([, value]) => value === pull.completionOptions?.mergeStrategy)?.[0] as
              | PrMergeMethod
              | undefined) ?? PrMergeMethod.Merge)
          : null,
      merge_commit_sha: pull.status === 'completed' ? (pull.lastMergeCommit?.commitId ?? null) : null,
    };
  }

  async list(slug: string, state: PrState): Promise<HostPullRequest[]> {
    const read = z
      .object({ value: z.array(pullSchema) })
      .parse(
        await this.call(
          `${this.repoPath(slug)}/pullrequests?searchCriteria.status=${STATE_QUERY[state]}&$top=${state === PrState.Open ? 200 : 50}`,
          'pullrequests',
        ),
      );
    return read.value.map((pull) => this.toPullRequest(slug, pull));
  }

  /** Organizations are not listed: one reads its Repos' own lists, by their imported Repos. */
  async owners(): Promise<string[]> {
    return [];
  }

  async listOwner(owner: string, state: PrState): Promise<OwnedPullRequest[]> {
    const projects = z
      .object({ value: z.array(z.object({ name: z.string() })) })
      .parse(await this.call(`${encodeURIComponent(owner)}/_apis/projects?$top=100`, 'projects'));
    const out: OwnedPullRequest[] = [];
    for (const project of projects.value) {
      const read = z
        .object({ value: z.array(pullSchema) })
        .parse(
          await this.call(
            `${encodeURIComponent(owner)}/${encodeURIComponent(project.name)}/_apis/git/pullrequests?searchCriteria.status=${STATE_QUERY[state]}&$top=100`,
            'pullrequests',
          ),
        );
      for (const pull of read.value) {
        const slug = `${owner}/${pull.repository?.project.name ?? project.name}/${pull.repository?.name ?? ''}`;
        out.push({ ...this.toPullRequest(slug, pull), slug });
      }
    }
    return out;
  }

  private async pull(slug: string, number: number): Promise<Pull> {
    return pullSchema.parse(await this.call(`${this.repoPath(slug)}/pullrequests/${number}`, 'pullrequest'));
  }

  private async statuses(slug: string, number: number): Promise<PrCheck[]> {
    const read = z
      .object({
        value: z.array(
          z.object({
            state: z.string().nullish(),
            description: z.string().nullish(),
            targetUrl: z.string().nullish(),
            context: z.object({ name: z.string(), genre: z.string().nullish() }),
          }),
        ),
      })
      .parse(await this.call(`${this.repoPath(slug)}/pullrequests/${number}/statuses`, 'statuses'));
    // The newest status of each context stands.
    const latest = new Map<string, PrCheck>();
    for (const status of read.value) {
      const name = status.context.genre ? `${status.context.genre}/${status.context.name}` : status.context.name;
      latest.set(name, {
        name,
        state: STATUS_STATE[status.state ?? 'notSet'] ?? PrCheckState.Queued,
        url: status.targetUrl ?? null,
        required: false,
        description: status.description ?? null,
        run_id: null,
      });
    }
    return [...latest.values()];
  }

  private rollup(checks: PrCheck[]): PrChecks {
    if (checks.length === 0) return PrChecks.None;
    if (checks.some((check) => check.state === PrCheckState.Failed)) return PrChecks.Failed;
    if (checks.some((check) => check.state === PrCheckState.Running || check.state === PrCheckState.Queued)) {
      return PrChecks.Running;
    }
    return PrChecks.Passed;
  }

  async find(slug: string, number: number): Promise<HostPullRequest | null> {
    try {
      const pull = await this.pull(slug, number);
      const checks = await this.statuses(slug, number).catch(() => []);
      return { ...this.toPullRequest(slug, pull), checks: this.rollup(checks) };
    } catch (error) {
      if (error instanceof ApiError && error.code === ErrorCode.NotFound) return null;
      throw error;
    }
  }

  async get(slug: string, number: number) {
    const pull = await this.pull(slug, number);
    const base = `${this.repoPath(slug)}/pullrequests/${number}`;
    const [threads, history, iterations, checks] = await Promise.all([
      this.call(`${base}/threads`, 'threads'),
      this.call(`${base}/commits?$top=250`, 'commits'),
      this.call(`${base}/iterations`, 'iterations'),
      this.statuses(slug, number).catch(() => []),
    ]);
    const comments: HostComment[] = [];
    for (const thread of z.object({ value: z.array(threadSchema) }).parse(threads).value) {
      if (thread.isDeleted) continue;
      const text = thread.comments.filter((comment) => comment.commentType !== 'system' && !comment.isDeleted);
      const first = text[0];
      if (!first) continue;
      const path = thread.threadContext?.filePath?.replace(/^\//, '') ?? null;
      const line = thread.threadContext?.rightFileStart?.line ?? thread.threadContext?.leftFileStart?.line ?? null;
      for (const comment of text) {
        comments.push({
          id: `${thread.id}:${comment.id}`,
          parent_id: comment === first ? null : `${thread.id}:${first.id}`,
          author: who(comment.author),
          body: comment.content ?? '',
          file_path: comment === first ? path : null,
          line: comment === first ? line : null,
          resolved: RESOLVED.has(thread.status ?? ''),
          outdated: null,
          hunk: null,
          created_at: comment.publishedDate ?? pull.creationDate,
        });
      }
    }
    comments.sort((a, b) => a.created_at.localeCompare(b.created_at));
    const commits = z
      .object({
        value: z.array(
          z.object({
            commitId: z.string(),
            comment: z.string().nullish(),
            author: z.object({ name: z.string().nullish(), date: z.string().nullish() }).nullish(),
            remoteUrl: z.string().nullish(),
          }),
        ),
      })
      .parse(history)
      .value.map(
        (commit): PrCommit => ({
          sha: commit.commitId,
          message: (commit.comment ?? '').split('\n')[0] ?? '',
          author: commit.author?.name ?? 'unknown',
          created_at: commit.author?.date ?? '',
          url: commit.remoteUrl ?? null,
        }),
      )
      .reverse();
    const files = await this.files(slug, number, pull, iterations);
    const pr = this.toPullRequest(slug, pull);
    return {
      pr: {
        ...pr,
        checks: this.rollup(checks),
        additions: files.reduce((sum, file) => sum + file.additions, 0),
        deletions: files.reduce((sum, file) => sum + file.deletions, 0),
        comment_count: comments.length,
        resolved_count: comments.filter((comment) => comment.parent_id === null && comment.resolved).length,
      },
      files,
      comments,
      commits,
    };
  }

  /** The last iteration's changes against the base, each file's two versions read and compared here. */
  private async files(slug: string, number: number, pull: Pull, iterations: unknown): Promise<PrFile[]> {
    const last = z
      .object({ value: z.array(z.object({ id: z.number() })) })
      .parse(iterations)
      .value.at(-1);
    if (!last) return [];
    const changes = z
      .object({
        changeEntries: z.array(
          z.object({
            changeType: z.string(),
            item: z.object({ path: z.string().nullish(), isFolder: z.boolean().nullish() }).nullish(),
            originalPath: z.string().nullish(),
          }),
        ),
      })
      .parse(
        await this.call(
          `${this.repoPath(slug)}/pullrequests/${number}/iterations/${last.id}/changes?$compareTo=0&$top=2000`,
          'changes',
        ),
      )
      .changeEntries.filter((change) => change.item?.path && !change.item.isFolder);
    const head = pull.lastMergeSourceCommit?.commitId ?? '';
    const base = pull.lastMergeTargetCommit?.commitId ?? '';
    return Promise.all(
      changes.map(async (change, at) => {
        const name = (change.item?.path ?? '').replace(/^\//, '');
        if (at >= MAX_DIFF_FILES) return { name, additions: 0, deletions: 0, lines: [] };
        const added = change.changeType.includes('add');
        const deleted = change.changeType.includes('delete');
        const from = (change.originalPath ?? '').replace(/^\//, '') || name;
        const [before, after] = await Promise.all([
          added || !base ? null : this.fileAt(slug, base, from).catch(() => null),
          deleted ? null : this.fileAt(slug, head, name).catch(() => null),
        ]);
        return lineDiff(name, before, after);
      }),
    );
  }

  /** Azure DevOps keeps no head ref per pull request; the source branch holds its commits. */
  headRef(_number: number, branch: string): string {
    return `refs/heads/${branch}`;
  }

  private splitId(commentId: string): { thread: string; comment: string } {
    const [thread, comment] = commentId.split(':');
    if (!thread || !comment) throw new ApiError(404, ErrorCode.NotFound, 'no such comment');
    return { thread, comment };
  }

  async postComment(slug: string, number: number, comment: NewHostComment): Promise<HostComment> {
    const base = `${this.repoPath(slug)}/pullrequests/${number}/threads`;
    const now = new Date().toISOString();
    const author = (await this.whoAmI(slug)).name;
    if (comment.parent_id) {
      const { thread, comment: parent } = this.splitId(comment.parent_id);
      const made = z.object({ id: z.number() }).parse(
        await this.call(`${base}/${thread}/comments`, 'reply', {
          method: 'POST',
          body: { content: comment.body, parentCommentId: Number(parent), commentType: 1 },
        }),
      );
      return {
        id: `${thread}:${made.id}`,
        parent_id: comment.parent_id,
        author,
        body: comment.body,
        file_path: null,
        line: null,
        resolved: false,
        outdated: null,
        hunk: null,
        created_at: now,
      };
    }
    const inline = comment.file_path && comment.line;
    const made = threadSchema.parse(
      await this.call(base, 'thread', {
        method: 'POST',
        body: {
          comments: [{ parentCommentId: 0, content: comment.body, commentType: 1 }],
          status: 'active',
          ...(inline
            ? {
                threadContext: {
                  filePath: `/${comment.file_path}`,
                  rightFileStart: { line: comment.line, offset: 1 },
                  rightFileEnd: { line: comment.line, offset: 1 },
                },
              }
            : {}),
        },
      }),
    );
    return {
      id: `${made.id}:${made.comments[0]?.id ?? 1}`,
      parent_id: null,
      author,
      body: comment.body,
      file_path: inline ? (comment.file_path ?? null) : null,
      line: inline ? (comment.line ?? null) : null,
      resolved: false,
      outdated: null,
      hunk: null,
      created_at: now,
    };
  }

  async setResolved(slug: string, number: number, commentId: string, resolved: boolean): Promise<void> {
    const { thread } = this.splitId(commentId);
    await this.call(`${this.repoPath(slug)}/pullrequests/${number}/threads/${thread}`, 'resolve', {
      method: 'PATCH',
      body: { status: resolved ? 'fixed' : 'active' },
    });
  }

  async deleteComment(slug: string, number: number, commentId: string): Promise<void> {
    const { thread, comment } = this.splitId(commentId);
    await this.call(`${this.repoPath(slug)}/pullrequests/${number}/threads/${thread}/comments/${comment}`, 'delete', {
      method: 'DELETE',
    });
  }

  async editComment(slug: string, number: number, commentId: string, body: string): Promise<void> {
    const { thread, comment } = this.splitId(commentId);
    await this.call(`${this.repoPath(slug)}/pullrequests/${number}/threads/${thread}/comments/${comment}`, 'edit', {
      method: 'PATCH',
      body: { content: body },
    });
  }

  /** The signed-in identity in the repository's organization. */
  private whoAmI(slug: string): Promise<{ id: string; name: string }> {
    const { org } = splitSlug(slug);
    let found = this.me.get(org);
    if (!found) {
      found = this.call(`${encodeURIComponent(org)}/_apis/connectionData`, 'connectionData').then((data) => {
        const user = z
          .object({
            authenticatedUser: z.object({
              id: z.string(),
              providerDisplayName: z.string().nullish(),
              properties: z.object({ Account: z.object({ $value: z.string() }).nullish() }).nullish(),
            }),
          })
          .parse(data).authenticatedUser;
        return { id: user.id, name: user.properties?.Account?.$value ?? user.providerDisplayName ?? 'me' };
      });
      found.catch(() => this.me.delete(org));
      this.me.set(org, found);
    }
    return found;
  }

  /** A vote, then the body and line comments as threads: Azure DevOps has no review that holds them. */
  async review(
    slug: string,
    number: number,
    event: PrReviewEvent,
    body: string,
    extra: { comments?: PendingComment[]; head_sha?: string } = {},
  ): Promise<void> {
    if (extra.head_sha) {
      const pull = await this.pull(slug, number);
      if (pull.lastMergeSourceCommit?.commitId !== extra.head_sha) throw headMoved();
    }
    for (const comment of extra.comments ?? []) {
      await this.postComment(slug, number, { ...comment, head_sha: extra.head_sha ?? '' });
    }
    if (body.trim()) await this.postComment(slug, number, { body, head_sha: '' });
    if (event === PrReviewEvent.Comment) return;
    const me = await this.whoAmI(slug);
    await this.call(`${this.repoPath(slug)}/pullrequests/${number}/reviewers/${me.id}`, 'vote', {
      method: 'PUT',
      body: { vote: VOTE[event] },
    });
  }

  async mergeMethods(slug: string): Promise<PrMergeMethod[]> {
    return this.methods.get(slug, async () => {
      const { org, project } = splitSlug(slug);
      const all = [PrMergeMethod.Merge, PrMergeMethod.Squash, PrMergeMethod.Rebase];
      const read = await this.call(
        `${encodeURIComponent(org)}/${encodeURIComponent(project)}/_apis/policy/configurations`,
        'policies',
      ).catch(() => null);
      const policies = z
        .object({
          value: z.array(
            z.object({
              isEnabled: z.boolean().nullish(),
              type: z.object({ id: z.string() }),
              settings: z
                .object({
                  allowNoFastForward: z.boolean().nullish(),
                  allowSquash: z.boolean().nullish(),
                  allowRebase: z.boolean().nullish(),
                  allowRebaseMerge: z.boolean().nullish(),
                })
                .passthrough(),
            }),
          ),
        })
        .safeParse(read);
      const policy = policies.success
        ? policies.data.value.find((one) => one.isEnabled !== false && one.type.id === MERGE_STRATEGY_POLICY)
        : undefined;
      if (!policy) return all;
      // Branch policy forbids the strategies it leaves unticked.
      const allowed = [
        policy.settings.allowNoFastForward ? PrMergeMethod.Merge : null,
        policy.settings.allowSquash ? PrMergeMethod.Squash : null,
        policy.settings.allowRebase || policy.settings.allowRebaseMerge ? PrMergeMethod.Rebase : null,
      ].filter((method) => method !== null);
      return allowed.length > 0 ? allowed : all;
    });
  }

  /** Completes it at the commit the operator read: Azure DevOps refuses when the source moved past it. */
  async merge(slug: string, number: number, options?: MergeOptions): Promise<void> {
    const pull = await this.pull(slug, number);
    const head = options?.expected_head_sha ?? pull.lastMergeSourceCommit?.commitId;
    if (options && pull.lastMergeSourceCommit?.commitId !== options.expected_head_sha) throw headMoved();
    try {
      await this.call(`${this.repoPath(slug)}/pullrequests/${number}`, 'complete', {
        method: 'PATCH',
        body: {
          status: 'completed',
          lastMergeSourceCommit: { commitId: head },
          completionOptions: {
            mergeStrategy: STRATEGY[options?.method ?? PrMergeMethod.Merge],
            ...(options?.message ? { mergeCommitMessage: options.message } : {}),
          },
        },
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) throw headMoved();
      throw error;
    }
  }

  async edit(slug: string, number: number, edit: PullRequestEdit): Promise<void> {
    await this.call(`${this.repoPath(slug)}/pullrequests/${number}`, 'edit', {
      method: 'PATCH',
      body: {
        ...(edit.title !== undefined ? { title: edit.title } : {}),
        ...(edit.body !== undefined ? { description: edit.body } : {}),
        ...(edit.draft !== undefined ? { isDraft: edit.draft } : {}),
        ...(edit.state !== undefined ? { status: edit.state === 'closed' ? 'abandoned' : 'active' } : {}),
      },
    });
  }

  async setLabels(slug: string, number: number, labels: string[]): Promise<void> {
    const base = `${this.repoPath(slug)}/pullrequests/${number}/labels`;
    const now = (this.toPullRequest(slug, await this.pull(slug, number)).labels ?? []) as string[];
    for (const name of labels.filter((one) => !now.includes(one))) {
      await this.call(base, 'add label', { method: 'POST', body: { name } });
    }
    for (const name of now.filter((one) => !labels.includes(one))) {
      await this.call(`${base}/${encodeURIComponent(name)}`, 'remove label', { method: 'DELETE' });
    }
  }

  async deleteBranch(slug: string, branch: string): Promise<void> {
    const refs = z
      .object({ value: z.array(z.object({ name: z.string(), objectId: z.string() })) })
      .parse(await this.call(`${this.repoPath(slug)}/refs?filter=heads/${encodeURIComponent(branch)}`, 'refs'));
    const ref = refs.value.find((one) => one.name === `refs/heads/${branch}`);
    if (!ref) return;
    await this.call(`${this.repoPath(slug)}/refs`, 'delete branch', {
      method: 'POST',
      body: [{ name: ref.name, oldObjectId: ref.objectId, newObjectId: '0'.repeat(40) }],
    });
  }

  async setAutoMerge(slug: string, number: number, method: PrMergeMethod | null): Promise<void> {
    const me = method === null ? { id: NOBODY } : { id: (await this.whoAmI(slug)).id };
    await this.call(`${this.repoPath(slug)}/pullrequests/${number}`, 'auto-complete', {
      method: 'PATCH',
      body: {
        autoCompleteSetBy: me,
        ...(method !== null ? { completionOptions: { mergeStrategy: STRATEGY[method] } } : {}),
      },
    });
  }

  async checks(slug: string, number: number): Promise<PrCheck[]> {
    return this.statuses(slug, number);
  }

  async open(slug: string, pull: NewPullRequest): Promise<{ number: number; url: string }> {
    const made = pullSchema.parse(
      await this.call(`${this.repoPath(slug)}/pullrequests`, 'open', {
        method: 'POST',
        body: {
          sourceRefName: `refs/heads/${pull.head}`,
          targetRefName: `refs/heads/${pull.base}`,
          title: pull.title,
          description: pull.body,
          isDraft: pull.draft ?? false,
          ...(pull.labels?.length ? { labels: pull.labels.map((name) => ({ name })) } : {}),
        },
      }),
    );
    return { number: made.pullRequestId, url: this.pullUrl(slug, made.pullRequestId) };
  }

  async fileAt(slug: string, ref: string, path: string): Promise<string | null> {
    try {
      const item = z
        .object({ content: z.string().nullish() })
        .parse(
          await this.call(
            `${this.repoPath(slug)}/items?path=${encodeURIComponent(`/${path}`)}&versionDescriptor.versionType=commit&versionDescriptor.version=${ref}&includeContent=true`,
            'items',
          ),
        );
      return item.content ?? null;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }
}
