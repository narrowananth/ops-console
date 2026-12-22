import {
  ErrorCode,
  type MergeMethod,
  PrChecks,
  type PrCommit,
  type PrFile,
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
  NewHostComment,
  NewPullRequest,
  OwnedPullRequest,
} from './git-host';

const run = execProgram;

const PR_FIELDS = `
  number title url body state author { login } headRefName baseRefName headRefOid additions deletions createdAt
  mergedAt closedAt reviewDecision comments { totalCount }
  latestReviews(first: 30) { nodes { state author { login } } }
  reviewThreads(first: 100) { nodes { id isResolved isOutdated comments(first: 1) { totalCount nodes { databaseId } } } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }`;

const nodeSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  url: z.string(),
  body: z.string().nullable(),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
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

/** The detail read adds the branch's commits, under their own name: `commits` is the newest one's checks. */
const HISTORY_FIELDS = `history: commits(first: 100) { nodes { commit {
  oid messageHeadline authoredDate url author { name user { login } } } } }`;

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

/** GitHub through `gh api`. Errors name the call only: output may hold tokens. */
export class GithubHost implements GitHostAdapter {
  constructor(private readonly bin = 'gh') {}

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
    const reviewComments = z
      .array(restCommentSchema)
      .parse(review)
      .map((comment) => toReviewComment(comment, threads.get(String(comment.id))));
    const issueComments = z
      .array(restCommentSchema)
      .parse(issue)
      .map(
        (comment): HostComment => ({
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
        }),
      );
    const comments = [...reviewComments, ...issueComments].sort((a, b) => a.created_at.localeCompare(b.created_at));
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
      const parsed = restCommentSchema.parse(issue);
      return {
        id: `${ISSUE}${parsed.id}`,
        parent_id: null,
        author: parsed.user?.login ?? 'ghost',
        body: parsed.body,
        file_path: null,
        line: null,
        resolved: false,
        outdated: null,
        hunk: null,
        created_at: parsed.created_at,
      };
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
    await this.rest(
      commentId.startsWith(ISSUE)
        ? `repos/${slug}/issues/comments/${commentId.slice(ISSUE.length)}`
        : `repos/${slug}/pulls/comments/${commentId}`,
      'DELETE',
    );
  }

  async review(slug: string, number: number, event: PrReviewEvent, body: string): Promise<void> {
    await this.rest(`repos/${slug}/pulls/${number}/reviews`, 'POST', { event: EVENTS[event], body });
  }

  async merge(slug: string, number: number, method: MergeMethod): Promise<void> {
    await this.rest(`repos/${slug}/pulls/${number}/merge`, 'PUT', { merge_method: method });
  }

  async open(slug: string, pull: NewPullRequest): Promise<{ number: number; url: string }> {
    const made = z
      .object({ number: z.number().int(), html_url: z.string() })
      .parse(await this.rest(`repos/${slug}/pulls`, 'POST', pull));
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
    try {
      return await hostCliPool.run(async () => {
        const pending = run(this.bin, args, { maxBuffer: 20 * 1024 * 1024, timeout: 60_000 });
        pending.child.stdin?.end(input);
        return (await pending).stdout;
      });
    } catch (error) {
      const { stderr } = error as { stderr?: unknown };
      if (typeof stderr === 'string' && /rate limit/i.test(stderr)) {
        throw new ApiError(429, ErrorCode.RateLimited, 'GitHub is rate limiting the console');
      }
      if (typeof stderr === 'string' && /\bHTTP 404\b/.test(stderr)) {
        throw new ApiError(404, ErrorCode.NotFound, `\`${what}\` found nothing`);
      }
      throw new ApiError(502, ErrorCode.UpstreamFailed, `\`${what}\` failed`);
    }
  }
}

/** Each segment of a repository path escaped for a URL; the slashes stay. */
export const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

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
