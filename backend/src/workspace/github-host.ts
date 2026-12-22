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
  type PrReviewEvent,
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

const run = execProgram;

const PR_FIELDS = `
  number title url body state isDraft author { login } headRefName baseRefName headRefOid additions deletions createdAt
  mergedAt closedAt reviewDecision comments { totalCount } mergeCommit { oid }
  labels(first: 30) { nodes { name } }
  reviewRequests(first: 30) { nodes { requestedReviewer { ... on User { login } ... on Team { slug } } } }
  autoMergeRequest { mergeMethod }
  latestReviews(first: 30) { nodes { state author { login } } }
  reviewThreads(first: 100) { nodes { id isResolved isOutdated comments(first: 1) { totalCount nodes { databaseId } } } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }`;

const MERGE_METHOD_OF: Record<string, PrMergeMethod> = {
  MERGE: PrMergeMethod.Merge,
  SQUASH: PrMergeMethod.Squash,
  REBASE: PrMergeMethod.Rebase,
};

const nodeSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  url: z.string(),
  body: z.string().nullable(),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  isDraft: z.boolean().nullish(),
  author: z.object({ login: z.string() }).nullable(),
  headRefName: z.string(),
  baseRefName: z.string(),
  headRefOid: z.string(),
  additions: z.number().int(),
  deletions: z.number().int(),
  createdAt: z.string(),
  mergedAt: z.string().nullable(),
  closedAt: z.string().nullish(),
  reviewDecision: z.string().nullable(),
  mergeCommit: z.object({ oid: z.string() }).nullish(),
  labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }).nullish(),
  reviewRequests: z
    .object({
      nodes: z.array(
        z.object({
          requestedReviewer: z.object({ login: z.string().optional(), slug: z.string().optional() }).nullable(),
        }),
      ),
    })
    .nullish(),
  autoMergeRequest: z.object({ mergeMethod: z.string() }).nullish(),
  latestReviews: z
    .object({ nodes: z.array(z.object({ state: z.string(), author: z.object({ login: z.string() }).nullable() })) })
    .nullish(),
  comments: z.object({ totalCount: z.number().int() }),
  reviewThreads: z.object({
    nodes: z.array(
      z.object({
        id: z.string(),
        isResolved: z.boolean(),
        isOutdated: z.boolean(),
        comments: z.object({
          totalCount: z.number().int(),
          nodes: z.array(z.object({ databaseId: z.number().int().nullable() })),
        }),
      }),
    ),
  }),
  commits: z.object({
    nodes: z.array(z.object({ commit: z.object({ statusCheckRollup: z.object({ state: z.string() }).nullable() }) })),
  }),
});

type Node = z.infer<typeof nodeSchema>;

const pageSchema = z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() });

const REACTION_GROUPS = 'reactionGroups { content viewerHasReacted reactors { totalCount } }';

/**
 * The detail read adds the branch's commits, under their own name (`commits` is the newest one's checks), and each
 * comment's reactions with whether the operator gave one.
 */
const HISTORY_FIELDS = `history: commits(first: 100) { nodes { commit {
  oid messageHeadline authoredDate url author { name user { login } } } } }
  issueReactions: comments(first: 100) { nodes { databaseId ${REACTION_GROUPS} } }
  threadReactions: reviewThreads(first: 100) { nodes { comments(first: 50) { nodes { databaseId ${REACTION_GROUPS} } } } }`;

const reactionGroupsSchema = z
  .array(
    z.object({ content: z.string(), viewerHasReacted: z.boolean(), reactors: z.object({ totalCount: z.number() }) }),
  )
  .nullish();

const reactedSchema = z.object({ databaseId: z.number().int().nullable(), reactionGroups: reactionGroupsSchema });

const historySchema = z.object({
  history: z.object({
    nodes: z.array(
      z.object({
        commit: z.object({
          oid: z.string(),
          messageHeadline: z.string(),
          authoredDate: z.string(),
          url: z.string(),
          author: z
            .object({ name: z.string().nullable(), user: z.object({ login: z.string() }).nullable() })
            .nullable(),
        }),
      }),
    ),
  }),
  issueReactions: z.object({ nodes: z.array(reactedSchema) }).nullish(),
  threadReactions: z
    .object({ nodes: z.array(z.object({ comments: z.object({ nodes: z.array(reactedSchema) }) })) })
    .nullish(),
});

const restFileSchema = z.object({
  filename: z.string(),
  additions: z.number().int(),
  deletions: z.number().int(),
  patch: z.string().optional(),
});

const restCommentSchema = z.object({
  id: z.number().int(),
  user: z.object({ login: z.string() }).nullable(),
  body: z.string(),
  created_at: z.string(),
  path: z.string().optional(),
  line: z.number().int().nullish(),
  original_line: z.number().int().nullish(),
  diff_hunk: z.string().nullish(),
  in_reply_to_id: z.number().int().nullish(),
});

/** GitHub's GraphQL reaction names. */
const GRAPHQL_REACTION: Record<string, PrReaction> = {
  THUMBS_UP: PrReaction.ThumbsUp,
  THUMBS_DOWN: PrReaction.ThumbsDown,
  LAUGH: PrReaction.Laugh,
  HOORAY: PrReaction.Hooray,
  CONFUSED: PrReaction.Confused,
  HEART: PrReaction.Heart,
  ROCKET: PrReaction.Rocket,
  EYES: PrReaction.Eyes,
};

function toReactions(groups: z.infer<typeof reactionGroupsSchema>): PrReactionCount[] {
  return (groups ?? []).flatMap((group) => {
    const reaction = GRAPHQL_REACTION[group.content];
    return reaction && group.reactors.totalCount > 0
      ? [{ reaction, count: group.reactors.totalCount, mine: group.viewerHasReacted }]
      : [];
  });
}

/** A review comment as the console reads it; `thread` is its GraphQL review thread, known for a root read with the pull request. */
export function toReviewComment(
  comment: z.infer<typeof restCommentSchema>,
  thread?: { resolved: boolean; outdated: boolean },
): HostComment {
  const reply = comment.in_reply_to_id != null;
  return {
    id: String(comment.id),
    parent_id: reply ? String(comment.in_reply_to_id) : null,
    author: comment.user?.login ?? 'ghost',
    body: comment.body,
    file_path: comment.path ?? null,
    line: comment.line ?? comment.original_line ?? null,
    resolved: thread?.resolved ?? false,
    outdated: reply ? null : (thread?.outdated ?? null),
    hunk: reply ? null : (comment.diff_hunk ?? null),
    created_at: comment.created_at,
  };
}

const STATES: Record<PrState, string> = {
  [PrState.Open]: 'OPEN',
  [PrState.Merged]: 'MERGED',
  [PrState.Closed]: 'CLOSED',
};

/** Issue comments and review comments count ids separately; issue comments carry this prefix. */
const ISSUE = 'i';

/** Search terms for each state; a closed pull request was not merged. */
const SEARCH_STATES: Record<PrState, string> = {
  [PrState.Open]: 'is:open',
  [PrState.Merged]: 'is:merged',
  [PrState.Closed]: 'is:closed is:unmerged',
};

const EVENTS: Record<PrReviewEvent, string> = {
  approve: 'APPROVE',
  request_changes: 'REQUEST_CHANGES',
  comment: 'COMMENT',
};

/** Pages one read follows: a bound on a runaway cursor, far above any pull request or comment count. */
const MAX_PAGES = 40;
/** Rows a REST list asks for per page, the most GitHub gives. */
const PER_PAGE = 100;
/** Merge methods and labels a repository allows are read again after this. */
const REPO_SETTINGS_TTL_MS = 10 * 60_000;
/** CI runs read for a commit's artifacts. */
const RUNS_READ = 20;

const CHECK_STATE: Record<string, PrCheckState> = {
  SUCCESS: PrCheckState.Passed,
  NEUTRAL: PrCheckState.Passed,
  FAILURE: PrCheckState.Failed,
  ERROR: PrCheckState.Failed,
  TIMED_OUT: PrCheckState.Failed,
  STARTUP_FAILURE: PrCheckState.Failed,
  CANCELLED: PrCheckState.Cancelled,
  SKIPPED: PrCheckState.Skipped,
  STALE: PrCheckState.Skipped,
  ACTION_REQUIRED: PrCheckState.WaitingApproval,
  PENDING: PrCheckState.Running,
  EXPECTED: PrCheckState.Queued,
};

const contextSchema = z.object({
  __typename: z.string(),
  name: z.string().optional(),
  status: z.string().optional(),
  conclusion: z.string().nullish(),
  detailsUrl: z.string().nullish(),
  summary: z.string().nullish(),
  isRequired: z.boolean().nullish(),
  checkSuite: z.object({ workflowRun: z.object({ databaseId: z.number() }).nullish() }).nullish(),
  context: z.string().optional(),
  state: z.string().optional(),
  targetUrl: z.string().nullish(),
  description: z.string().nullish(),
});

export function toCheck(context: z.infer<typeof contextSchema>): PrCheck {
  if (context.__typename === 'StatusContext') {
    return {
      name: context.context ?? 'status',
      state: CHECK_STATE[context.state ?? ''] ?? PrCheckState.Running,
      url: context.targetUrl ?? null,
      required: context.isRequired ?? false,
      description: context.description ?? null,
      run_id: null,
    };
  }
  const done = context.status === 'COMPLETED';
  return {
    name: context.name ?? 'check',
    state: done
      ? (CHECK_STATE[context.conclusion ?? ''] ?? PrCheckState.Passed)
      : context.status === 'QUEUED' || context.status === 'WAITING' || context.status === 'PENDING'
        ? PrCheckState.Queued
        : PrCheckState.Running,
    url: context.detailsUrl ?? null,
    required: context.isRequired ?? false,
    description: context.summary ?? null,
    run_id: context.checkSuite?.workflowRun ? String(context.checkSuite.workflowRun.databaseId) : null,
  };
}

/** GitHub and GitHub Enterprise through `gh api`. Errors name the call only: output may hold tokens. */
export class GithubHost implements GitHostAdapter {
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
    PrCapability.ViewedOnHost,
    PrCapability.Checks,
    PrCapability.Artifacts,
    PrCapability.ApproveWorkflows,
    PrCapability.BatchReview,
  ] as const;

  private readonly methods = new Kept<PrMergeMethod[]>(REPO_SETTINGS_TTL_MS);

  constructor(
    private readonly bin = 'gh',
    private readonly access: HostAccess = DEFAULT_ACCESS,
  ) {}

  /** The server's website, for pages the API does not link. */
  private get site(): string {
    return `https://${this.access.server ?? 'github.com'}`;
  }

  async list(slug: string, state: PrState): Promise<HostPullRequest[]> {
    const [owner, name] = splitSlug(slug);
    const query = `query($owner: String!, $name: String!, $after: String) { repository(owner: $owner, name: $name) {
      pullRequests(first: 50, after: $after, states: [${STATES[state]}], orderBy: { field: UPDATED_AT, direction: DESC }) {
        pageInfo { hasNextPage endCursor } nodes { ${PR_FIELDS} } } } }`;
    const nodes: Node[] = [];
    let after: string | null = null;
    // Merged and closed lists are recent history: one page of them is read.
    for (let at = 0; at < (state === PrState.Open ? MAX_PAGES : 1); at++) {
      const out = await this.graphql(query, after === null ? { owner, name } : { owner, name, after });
      const { pageInfo, nodes: read } = z
        .object({
          repository: z.object({ pullRequests: z.object({ nodes: z.array(nodeSchema), pageInfo: pageSchema }) }),
        })
        .parse(out).repository.pullRequests;
      nodes.push(...read);
      if (!pageInfo.hasNextPage || pageInfo.endCursor === null) break;
      after = pageInfo.endCursor;
    }
    return nodes.map(toPullRequest);
  }

  async owners(): Promise<string[]> {
    const login = await this.login();
    const orgs = z.array(z.object({ login: z.string() })).parse(await this.rest('user/orgs?per_page=100'));
    return [...(login ? [login] : []), ...orgs.map((org) => org.login)];
  }

  async listOwner(owner: string, state: PrState): Promise<OwnedPullRequest[]> {
    const scope = owner === (await this.login()) ? `user:${owner}` : `org:${owner}`;
    const query = `query($q: String!, $after: String) { search(query: $q, type: ISSUE, first: 100, after: $after) {
      pageInfo { hasNextPage endCursor } nodes { ... on PullRequest { ${PR_FIELDS} repository { nameWithOwner } } } } }`;
    const found: (Node & { repository: { nameWithOwner: string } })[] = [];
    let after: string | null = null;
    // GitHub's search returns at most 1000 results however many pages are read.
    for (let at = 0; at < (state === PrState.Open ? 10 : 1); at++) {
      const q = `is:pr ${SEARCH_STATES[state]} archived:false ${scope}`;
      const out = await this.graphql(query, after === null ? { q } : { q, after });
      const { pageInfo, nodes } = z
        .object({ search: z.object({ nodes: z.array(z.unknown()), pageInfo: pageSchema }) })
        .parse(out).search;
      for (const node of nodes) {
        const parsed = nodeSchema.extend({ repository: z.object({ nameWithOwner: z.string() }) }).safeParse(node);
        if (parsed.success) found.push(parsed.data);
      }
      if (!pageInfo.hasNextPage || pageInfo.endCursor === null) break;
      after = pageInfo.endCursor;
    }
    return found.map((node) => ({ ...toPullRequest(node), slug: node.repository.nameWithOwner }));
  }

  private loginRead: Promise<string | null> | null = null;

  /** The signed-in login, read once. */
  private login(): Promise<string | null> {
    this.loginRead ??= this.rest('user')
      .then((user) => z.object({ login: z.string() }).parse(user).login)
      .catch(() => {
        this.loginRead = null;
        return null;
      });
    return this.loginRead;
  }

  async find(slug: string, number: number): Promise<HostPullRequest | null> {
    const [owner, name] = splitSlug(slug);
    const query = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
      pullRequest(number: $number) { ${PR_FIELDS} } } }`;
    try {
      const out = await this.graphql(query, { owner, name }, { number });
      return toPullRequest(
        z.object({ repository: z.object({ pullRequest: nodeSchema }) }).parse(out).repository.pullRequest,
      );
    } catch (error) {
      // GraphQL answers a missing pull request with an error, not a 404.
      if (error instanceof ApiError && error.code === ErrorCode.RateLimited) throw error;
      return null;
    }
  }

  async get(slug: string, number: number) {
    const [owner, name] = splitSlug(slug);
    const query = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
      pullRequest(number: $number) { ${PR_FIELDS} ${HISTORY_FIELDS} } } }`;
    const [graph, files, review, issue] = await Promise.all([
      this.graphql(query, { owner, name }, { number }),
      this.restPages(`repos/${slug}/pulls/${number}/files`),
      this.restPages(`repos/${slug}/pulls/${number}/comments`),
      this.restPages(`repos/${slug}/issues/${number}/comments`),
    ]);
    const node = z.object({ repository: z.object({ pullRequest: nodeSchema.and(historySchema) }) }).parse(graph)
      .repository.pullRequest;
    const threads = new Map(
      node.reviewThreads.nodes.map((thread) => [
        String(thread.comments.nodes[0]?.databaseId),
        { resolved: thread.isResolved, outdated: thread.isOutdated },
      ]),
    );
    const reactions = new Map<string, PrReactionCount[]>();
    for (const one of node.issueReactions?.nodes ?? []) {
      reactions.set(`${ISSUE}${one.databaseId}`, toReactions(one.reactionGroups));
    }
    for (const thread of node.threadReactions?.nodes ?? []) {
      for (const one of thread.comments.nodes) reactions.set(String(one.databaseId), toReactions(one.reactionGroups));
    }
    const reviewComments = z
      .array(restCommentSchema)
      .parse(review)
      .map((comment) => toReviewComment(comment, threads.get(String(comment.id))));
    const issueComments = z.array(restCommentSchema).parse(issue).map(toIssueComment);
    const comments = [...reviewComments, ...issueComments]
      .map((comment) => ({ ...comment, reactions: reactions.get(comment.id) ?? [] }))
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
    return {
      pr: toPullRequest(node),
      files: z.array(restFileSchema).parse(files).map(toFile),
      comments,
      commits: node.history.nodes.map(
        ({ commit }): PrCommit => ({
          sha: commit.oid,
          message: commit.messageHeadline,
          author: commit.author?.user?.login ?? commit.author?.name ?? 'unknown',
          created_at: commit.authoredDate,
          url: commit.url,
        }),
      ),
    };
  }

  headRef(number: number): string {
    return `refs/pull/${number}/head`;
  }

  async postComment(slug: string, number: number, comment: NewHostComment): Promise<HostComment> {
    const { parent_id: parent, file_path: file, line } = comment;
    let out: unknown;
    if (parent && !parent.startsWith(ISSUE)) {
      out = await this.rest(`repos/${slug}/pulls/${number}/comments/${parent}/replies`, 'POST', { body: comment.body });
    } else if (!parent && file && line) {
      out = await this.rest(`repos/${slug}/pulls/${number}/comments`, 'POST', {
        body: comment.body,
        commit_id: comment.head_sha,
        path: file,
        line,
        side: 'RIGHT',
      });
    } else {
      const issue = await this.rest(`repos/${slug}/issues/${number}/comments`, 'POST', { body: comment.body });
      return toIssueComment(restCommentSchema.parse(issue));
    }
    return toReviewComment(restCommentSchema.parse(out));
  }

  async setResolved(slug: string, number: number, commentId: string, resolved: boolean): Promise<void> {
    const [owner, name] = splitSlug(slug);
    const query = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
      pullRequest(number: $number) { reviewThreads(first: 100) { nodes { id comments(first: 1) { nodes { databaseId } } } } } } }`;
    const out = await this.graphql(query, { owner, name }, { number });
    const threads = z
      .object({
        repository: z.object({
          pullRequest: z.object({
            reviewThreads: z.object({
              nodes: z.array(
                z.object({
                  id: z.string(),
                  comments: z.object({ nodes: z.array(z.object({ databaseId: z.number().int().nullable() })) }),
                }),
              ),
            }),
          }),
        }),
      })
      .parse(out).repository.pullRequest.reviewThreads.nodes;
    const thread = threads.find((candidate) => String(candidate.comments.nodes[0]?.databaseId) === commentId);
    if (!thread) throw new ApiError(404, ErrorCode.NotFound, 'no such thread');
    const mutation = resolved ? 'resolveReviewThread' : 'unresolveReviewThread';
    await this.graphql(`mutation($id: ID!) { ${mutation}(input: { threadId: $id }) { thread { id } } }`, {
      id: thread.id,
    });
  }

  async deleteComment(slug: string, _number: number, commentId: string): Promise<void> {
    await this.rest(commentPath(slug, commentId), 'DELETE');
  }

  async editComment(slug: string, _number: number, commentId: string, body: string): Promise<void> {
    await this.rest(commentPath(slug, commentId), 'PATCH', { body });
  }

  async react(slug: string, _number: number, commentId: string, reaction: PrReaction, on: boolean): Promise<void> {
    const base = `${commentPath(slug, commentId)}/reactions`;
    if (on) {
      await this.rest(base, 'POST', { content: reaction });
      return;
    }
    const login = await this.login();
    const given = z
      .array(z.object({ id: z.number(), user: z.object({ login: z.string() }).nullable() }))
      .parse(await this.rest(`${base}?content=${encodeURIComponent(reaction)}&per_page=100`));
    const mine = given.find((one) => one.user?.login === login);
    if (mine) await this.rest(`${base}/${mine.id}`, 'DELETE');
  }

  async review(
    slug: string,
    number: number,
    event: PrReviewEvent,
    body: string,
    extra: { comments?: PendingComment[]; head_sha?: string } = {},
  ): Promise<void> {
    await this.rest(`repos/${slug}/pulls/${number}/reviews`, 'POST', {
      event: EVENTS[event],
      body,
      ...(extra.head_sha ? { commit_id: extra.head_sha } : {}),
      ...(extra.comments?.length
        ? {
            comments: extra.comments.map((comment) => ({
              path: comment.file_path,
              line: comment.line,
              side: 'RIGHT',
              body: comment.body,
            })),
          }
        : {}),
    });
  }

  async mergeMethods(slug: string): Promise<PrMergeMethod[]> {
    return this.methods.get(slug, async () => {
      const repo = z
        .object({
          allow_merge_commit: z.boolean().nullish(),
          allow_squash_merge: z.boolean().nullish(),
          allow_rebase_merge: z.boolean().nullish(),
        })
        .parse(await this.rest(`repos/${slug}`));
      const allowed = [
        repo.allow_merge_commit !== false ? PrMergeMethod.Merge : null,
        repo.allow_squash_merge !== false ? PrMergeMethod.Squash : null,
        repo.allow_rebase_merge !== false ? PrMergeMethod.Rebase : null,
      ].filter((method) => method !== null);
      return allowed.length > 0 ? allowed : [PrMergeMethod.Merge];
    });
  }

  async merge(slug: string, number: number, options?: MergeOptions): Promise<void> {
    try {
      await this.rest(`repos/${slug}/pulls/${number}/merge`, 'PUT', {
        ...(options ? { sha: options.expected_head_sha } : {}),
        ...(options?.method ? { merge_method: options.method } : {}),
        ...(options?.message !== null && options?.message !== undefined ? { commit_message: options.message } : {}),
      });
    } catch (error) {
      // 409: the head is no longer the `sha` given.
      if (error instanceof ApiError && error.status === 409) throw headMoved();
      throw error;
    }
  }

  async edit(slug: string, number: number, edit: PullRequestEdit): Promise<void> {
    const patch = {
      ...(edit.title !== undefined ? { title: edit.title } : {}),
      ...(edit.body !== undefined ? { body: edit.body } : {}),
      ...(edit.state !== undefined ? { state: edit.state } : {}),
    };
    if (Object.keys(patch).length > 0) await this.rest(`repos/${slug}/pulls/${number}`, 'PATCH', patch);
    if (edit.draft !== undefined) {
      const id = await this.nodeId(slug, number);
      const mutation = edit.draft ? 'convertPullRequestToDraft' : 'markPullRequestReadyForReview';
      await this.graphql(`mutation($id: ID!) { ${mutation}(input: { pullRequestId: $id }) { clientMutationId } }`, {
        id,
      });
    }
  }

  async setReviewers(slug: string, number: number, reviewers: string[]): Promise<void> {
    const path = `repos/${slug}/pulls/${number}/requested_reviewers`;
    const now = z
      .object({ users: z.array(z.object({ login: z.string() })) })
      .parse(await this.rest(path))
      .users.map((user) => user.login);
    const add = reviewers.filter((login) => !now.includes(login));
    const remove = now.filter((login) => !reviewers.includes(login));
    if (add.length > 0) await this.rest(path, 'POST', { reviewers: add });
    if (remove.length > 0) await this.rest(path, 'DELETE', { reviewers: remove });
  }

  async setLabels(slug: string, number: number, labels: string[]): Promise<void> {
    await this.rest(`repos/${slug}/issues/${number}/labels`, 'PUT', { labels });
  }

  async labels(slug: string): Promise<{ name: string; color: string | null }[]> {
    return z
      .array(z.object({ name: z.string(), color: z.string().nullish() }))
      .parse(await this.restPages(`repos/${slug}/labels`))
      .map((label) => ({ name: label.name, color: label.color ? `#${label.color}` : null }));
  }

  async people(slug: string): Promise<string[]> {
    return z
      .array(z.object({ login: z.string() }))
      .parse(await this.restPages(`repos/${slug}/assignees`))
      .map((user) => user.login);
  }

  async deleteBranch(slug: string, branch: string): Promise<void> {
    await this.rest(`repos/${slug}/git/refs/heads/${encodePath(branch)}`, 'DELETE');
  }

  async updateBranch(slug: string, number: number, expectedHead: string): Promise<void> {
    try {
      await this.rest(`repos/${slug}/pulls/${number}/update-branch`, 'PUT', { expected_head_sha: expectedHead });
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) throw headMoved();
      throw error;
    }
  }

  async setAutoMerge(slug: string, number: number, method: PrMergeMethod | null): Promise<void> {
    const id = await this.nodeId(slug, number);
    if (method === null) {
      await this.graphql(
        'mutation($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { clientMutationId } }',
        { id },
      );
      return;
    }
    await this.graphql(
      `mutation($id: ID!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: ${method.toUpperCase()} }) { clientMutationId } }`,
      { id },
    );
  }

  async viewedFiles(slug: string, number: number): Promise<string[]> {
    const [owner, name] = splitSlug(slug);
    const out = await this.graphql(
      `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
        pullRequest(number: $number) { files(first: 100) { nodes { path viewerViewedState } } } } }`,
      { owner, name },
      { number },
    );
    return z
      .object({
        repository: z.object({
          pullRequest: z.object({
            files: z.object({ nodes: z.array(z.object({ path: z.string(), viewerViewedState: z.string() })) }),
          }),
        }),
      })
      .parse(out)
      .repository.pullRequest.files.nodes.filter((file) => file.viewerViewedState === 'VIEWED')
      .map((file) => file.path);
  }

  async setViewed(slug: string, number: number, path: string, viewed: boolean): Promise<void> {
    const id = await this.nodeId(slug, number);
    const mutation = viewed ? 'markFileAsViewed' : 'unmarkFileAsViewed';
    await this.graphql(
      `mutation($id: ID!, $path: String!) { ${mutation}(input: { pullRequestId: $id, path: $path }) { clientMutationId } }`,
      { id, path },
    );
  }

  async checks(slug: string, number: number, headSha: string): Promise<PrCheck[]> {
    const [owner, name] = splitSlug(slug);
    const out = await this.graphql(
      `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
        pullRequest(number: $number) { commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
          __typename
          ... on CheckRun { name status conclusion detailsUrl summary isRequired(pullRequestNumber: $number)
            checkSuite { workflowRun { databaseId } } }
          ... on StatusContext { context state targetUrl description isRequired(pullRequestNumber: $number) }
        } } } } } } } } }`,
      { owner, name },
      { number },
    );
    const contexts = z
      .object({
        repository: z.object({
          pullRequest: z.object({
            commits: z.object({
              nodes: z.array(
                z.object({
                  commit: z.object({
                    statusCheckRollup: z.object({ contexts: z.object({ nodes: z.array(contextSchema) }) }).nullable(),
                  }),
                }),
              ),
            }),
          }),
        }),
      })
      .parse(out).repository.pullRequest.commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes;
    const checks = (contexts ?? []).map(toCheck);
    // A run from a fork waiting for approval has no check yet; it shows as its workflow.
    const waiting = z
      .object({
        workflow_runs: z.array(z.object({ id: z.number(), name: z.string().nullish(), html_url: z.string() })),
      })
      .parse(await this.rest(`repos/${slug}/actions/runs?head_sha=${headSha}&status=action_required&per_page=50`));
    for (const run of waiting.workflow_runs) {
      checks.push({
        name: run.name ?? 'Workflow',
        state: PrCheckState.WaitingApproval,
        url: run.html_url,
        required: false,
        description: 'Waiting for a maintainer to approve the run',
        run_id: String(run.id),
      });
    }
    return checks;
  }

  async approveRuns(slug: string, runIds: string[]): Promise<void> {
    for (const id of runIds) await this.rest(`repos/${slug}/actions/runs/${id}/approve`, 'POST');
  }

  async artifacts(slug: string, _number: number, headSha: string): Promise<PrArtifact[]> {
    const runs = z
      .object({ workflow_runs: z.array(z.object({ id: z.number() })) })
      .parse(await this.rest(`repos/${slug}/actions/runs?head_sha=${headSha}&per_page=${RUNS_READ}`)).workflow_runs;
    const lists = await Promise.all(
      runs.map(async (one) => {
        const found = z
          .object({
            artifacts: z.array(
              z.object({
                id: z.number(),
                name: z.string(),
                size_in_bytes: z.number().nullish(),
                expired: z.boolean(),
                created_at: z.string().nullish(),
              }),
            ),
          })
          .parse(await this.rest(`repos/${slug}/actions/runs/${one.id}/artifacts?per_page=100`));
        return found.artifacts.map(
          (artifact): PrArtifact => ({
            id: String(artifact.id),
            name: artifact.name,
            size_bytes: artifact.size_in_bytes ?? null,
            url: `${this.site}/${slug}/actions/runs/${one.id}/artifacts/${artifact.id}`,
            expired: artifact.expired,
            created_at: artifact.created_at ?? null,
          }),
        );
      }),
    );
    return lists.flat();
  }

  async starred(slug: string): Promise<boolean> {
    try {
      await this.rest(`user/starred/${slug}`);
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return false;
      throw error;
    }
  }

  async star(slug: string, on: boolean): Promise<void> {
    await this.rest(`user/starred/${slug}`, on ? 'PUT' : 'DELETE');
  }

  async open(slug: string, pull: NewPullRequest): Promise<{ number: number; url: string }> {
    const made = z.object({ number: z.number().int(), html_url: z.string() }).parse(
      await this.rest(`repos/${slug}/pulls`, 'POST', {
        title: pull.title,
        body: pull.body,
        head: pull.head,
        base: pull.base,
        ...(pull.draft ? { draft: true } : {}),
      }),
    );
    if (pull.labels?.length) await this.setLabels(slug, made.number, pull.labels);
    return { number: made.number, url: made.html_url };
  }

  async fileAt(slug: string, ref: string, path: string): Promise<string | null> {
    const at = `repos/${slug}/contents/${encodePath(path)}?ref=${ref}`;
    try {
      return await this.exec(['api', '-H', 'Accept: application/vnd.github.raw', at], 'gh api contents');
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }

  private async nodeId(slug: string, number: number): Promise<string> {
    const [owner, name] = splitSlug(slug);
    const out = await this.graphql(
      `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
        pullRequest(number: $number) { id } } }`,
      { owner, name },
      { number },
    );
    return z.object({ repository: z.object({ pullRequest: z.object({ id: z.string() }) }) }).parse(out).repository
      .pullRequest.id;
  }

  private async graphql(
    query: string,
    strings: Record<string, string>,
    ints: Record<string, number> = {},
  ): Promise<unknown> {
    const args = ['api', 'graphql', '-f', `query=${query}`];
    for (const [key, value] of Object.entries(strings)) args.push('-f', `${key}=${value}`);
    for (const [key, value] of Object.entries(ints)) args.push('-F', `${key}=${value}`);
    const out = z.object({ data: z.unknown() }).parse(JSON.parse(await this.exec(args, 'gh api graphql')));
    return out.data;
  }

  /** Every row of a REST list, read a page at a time until one comes back short. */
  private async restPages(path: string): Promise<unknown[]> {
    const rows: unknown[] = [];
    for (let at = 1; at <= MAX_PAGES; at++) {
      const read = z.array(z.unknown()).parse(await this.rest(`${path}?per_page=${PER_PAGE}&page=${at}`));
      rows.push(...read);
      if (read.length < PER_PAGE) break;
    }
    return rows;
  }

  private async rest(path: string, method = 'GET', body?: object): Promise<unknown> {
    const args = ['api', '-X', method, path];
    if (body) args.push('--input', '-');
    const out = await this.exec(args, `gh api ${method}`, body ? JSON.stringify(body) : undefined);
    return out.trim() ? JSON.parse(out) : null;
  }

  private async exec(args: string[], what: string, input?: string): Promise<string> {
    // `gh api --hostname` reaches a GitHub Enterprise server; the subcommand's flags follow `api`.
    const full = this.access.server ? [args[0] as string, '--hostname', this.access.server, ...args.slice(1)] : args;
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
      if (typeof stderr === 'string' && /rate limit/i.test(stderr)) {
        throw new ApiError(429, ErrorCode.RateLimited, 'GitHub is rate limiting the console');
      }
      const status = typeof stderr === 'string' ? /\bHTTP (\d{3})\b/.exec(stderr)?.[1] : undefined;
      if (status === '404') throw new ApiError(404, ErrorCode.NotFound, `\`${what}\` found nothing`);
      if (status === '409' || status === '422') {
        throw new ApiError(409, ErrorCode.InvalidState, `\`${what}\` was refused by GitHub`);
      }
      throw new ApiError(502, ErrorCode.UpstreamFailed, `\`${what}\` failed`);
    }
  }
}

/** Each segment of a repository path escaped for a URL; the slashes stay. */
export const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

/** An issue comment's or a review comment's REST path. */
const commentPath = (slug: string, commentId: string) =>
  commentId.startsWith(ISSUE)
    ? `repos/${slug}/issues/comments/${commentId.slice(ISSUE.length)}`
    : `repos/${slug}/pulls/comments/${commentId}`;

function toIssueComment(comment: z.infer<typeof restCommentSchema>): HostComment {
  return {
    id: `${ISSUE}${comment.id}`,
    parent_id: null,
    author: comment.user?.login ?? 'ghost',
    body: comment.body,
    file_path: null,
    line: null,
    resolved: false,
    outdated: null,
    hunk: null,
    created_at: comment.created_at,
  };
}

function splitSlug(slug: string): [string, string] {
  const [owner = '', name = ''] = slug.split('/');
  return [owner, name];
}

function toPullRequest(node: Node): HostPullRequest {
  const rollup = node.commits.nodes[0]?.commit.statusCheckRollup?.state;
  return {
    number: node.number,
    url: node.url,
    title: node.title,
    author: node.author?.login ?? 'ghost',
    branch: node.headRefName,
    base_branch: node.baseRefName,
    head_sha: node.headRefOid,
    state: node.state === 'MERGED' ? PrState.Merged : node.state === 'CLOSED' ? PrState.Closed : PrState.Open,
    review_state:
      node.reviewDecision === 'APPROVED'
        ? PrReviewState.Approved
        : node.reviewDecision === 'CHANGES_REQUESTED'
          ? PrReviewState.ChangesRequested
          : PrReviewState.None,
    approved_by: (node.latestReviews?.nodes ?? [])
      .filter((review) => review.state === 'APPROVED')
      .map((review) => review.author?.login ?? 'ghost'),
    checks:
      rollup === undefined
        ? PrChecks.None
        : rollup === 'SUCCESS'
          ? PrChecks.Passed
          : rollup === 'FAILURE' || rollup === 'ERROR'
            ? PrChecks.Failed
            : PrChecks.Running,
    additions: node.additions,
    deletions: node.deletions,
    body: node.body ?? '',
    opened_at: node.createdAt,
    merged_at: node.mergedAt,
    closed_at: node.closedAt ?? null,
    comment_count:
      node.comments.totalCount + node.reviewThreads.nodes.reduce((sum, thread) => sum + thread.comments.totalCount, 0),
    resolved_count: node.reviewThreads.nodes.filter((thread) => thread.isResolved).length,
    draft: node.isDraft ?? false,
    labels: (node.labels?.nodes ?? []).map((label) => label.name),
    reviewers: (node.reviewRequests?.nodes ?? []).flatMap((request) => {
      const who = request.requestedReviewer?.login ?? request.requestedReviewer?.slug;
      return who ? [who] : [];
    }),
    auto_merge: node.autoMergeRequest ? (MERGE_METHOD_OF[node.autoMergeRequest.mergeMethod] ?? null) : null,
    merge_commit_sha: node.mergeCommit?.oid ?? null,
  };
}

function toFile(file: z.infer<typeof restFileSchema>): PrFile {
  const lines = (file.patch ?? '')
    .split('\n')
    .filter((line) => line !== '' && !line.startsWith('\\'))
    .map((line) => {
      const sign = line.startsWith('+') ? '+' : line.startsWith('-') ? '-' : ' ';
      return { sign: sign as '+' | '-' | ' ', text: line.startsWith('@@') ? line : line.slice(1) };
    });
  return { name: file.filename, additions: file.additions, deletions: file.deletions, lines };
}
