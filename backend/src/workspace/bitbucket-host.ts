import {
  ErrorCode,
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
import { encodePath } from './github-host';
import { unsupportedByHost } from './host-access';

const run = execProgram;

const STRATEGY: Record<PrMergeMethod, string> = {
  [PrMergeMethod.Merge]: 'merge_commit',
  [PrMergeMethod.Squash]: 'squash',
  [PrMergeMethod.Rebase]: 'fast_forward',
};

const BUILD_STATE: Record<string, PrCheckState> = {
  SUCCESSFUL: PrCheckState.Passed,
  FAILED: PrCheckState.Failed,
  STOPPED: PrCheckState.Cancelled,
  INPROGRESS: PrCheckState.Running,
};

const STATES: Record<PrState, string> = {
  [PrState.Open]: 'OPEN',
  [PrState.Merged]: 'MERGED',
  [PrState.Closed]: 'DECLINED',
};

/** A workspace's repositories read for pull requests, most recently pushed first; older ones are left out. */
const REPOS_PER_WORKSPACE = 300;
/** Repositories read at once; `hostCliPool` caps the `bkt` processes under them. */
const PARALLEL = 10;
/** Pages one read follows: a bound on a runaway `next`, far above any pull request or comment count. */
const MAX_PAGES = 40;
/** What a list of pull requests reads: no description, none of the fields the list does not show. */
const LIST_FIELDS = [
  'next',
  'values.id',
  'values.title',
  'values.state',
  'values.author.display_name',
  'values.author.nickname',
  'values.source.branch.name',
  'values.source.commit.hash',
  'values.destination.branch.name',
  'values.created_on',
  'values.updated_on',
  'values.comment_count',
  'values.participants.approved',
  'values.participants.state',
  'values.participants.user.display_name',
  'values.participants.user.nickname',
  'values.links.html.href',
  'values.draft',
  'values.participants.role',
].join(',');
/**
 * A repository with no open pull request, and nothing pushed since the last read, is not read again for this long.
 * Reading all of a workspace's repositories each minute is what used up Bitbucket's quota.
 */
const QUIET_REPO_MS = 30 * 60_000;

/** What the last read of a repository found: when it was pushed to, when it was read, and whether it had any. */
type Seen = { updated: string | null; at: number; open: number };

const page = <T extends z.ZodType>(item: T) => z.object({ values: z.array(item), next: z.string().nullish() });

const prSchema = z.object({
  id: z.number().int(),
  title: z.string(),
  description: z.string().nullish(),
  summary: z.object({ html: z.string().nullish() }).nullish(),
  state: z.string(),
  author: z.object({ display_name: z.string().nullish(), nickname: z.string().nullish() }).nullish(),
  source: z.object({
    branch: z.object({ name: z.string() }),
    commit: z.object({ hash: z.string() }).nullish(),
  }),
  destination: z.object({ branch: z.object({ name: z.string() }) }),
  created_on: z.string(),
  updated_on: z.string().nullish(),
  comment_count: z.number().int().nullish(),
  participants: z
    .array(
      z.object({
        approved: z.boolean().nullish(),
        state: z.string().nullish(),
        role: z.string().nullish(),
        user: z.object({ display_name: z.string().nullish(), nickname: z.string().nullish() }).nullish(),
      }),
    )
    .nullish(),
  links: z.object({ html: z.object({ href: z.string() }) }),
  draft: z.boolean().nullish(),
  merge_commit: z.object({ hash: z.string() }).nullish(),
});

const commentSchema = z.object({
  id: z.number().int(),
  parent: z.object({ id: z.number().int() }).nullish(),
  user: z.object({ display_name: z.string().nullish(), nickname: z.string().nullish() }).nullish(),
  content: z.object({ raw: z.string(), html: z.string().nullish() }),
  inline: z
    .object({
      path: z.string(),
      to: z.number().int().nullish(),
      from: z.number().int().nullish(),
      outdated: z.boolean().nullish(),
    })
    .nullish(),
  resolution: z.unknown().nullish(),
  deleted: z.boolean().nullish(),
  created_on: z.string(),
});

const diffstatSchema = z.object({
  lines_added: z.number().int(),
  lines_removed: z.number().int(),
  new: z.object({ path: z.string() }).nullish(),
  old: z.object({ path: z.string() }).nullish(),
});

const statusSchema = z.object({ state: z.string() });

const commitSchema = z.object({
  hash: z.string(),
  message: z.string(),
  date: z.string(),
  author: z
    .object({
      raw: z.string().nullish(),
      user: z.object({ display_name: z.string().nullish(), nickname: z.string().nullish() }).nullish(),
    })
    .nullish(),
  links: z.object({ html: z.object({ href: z.string() }).nullish() }).nullish(),
});

/** `Ada Lovelace <ada@example.com>` → `Ada Lovelace`. */
const rawName = (raw: string | null | undefined) => raw?.replace(/\s*<[^>]*>\s*$/, '').trim() || 'unknown';

type BitbucketPr = z.infer<typeof prSchema>;

const MENTION_HTML = /<span\b[^>]*\bdata-atlassian-id="([^"]+)"[^>]*>@?([^<]+)<\/span>/g;
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** `&amp;`, `&#39;` and `&#x27;` as the characters they stand for; an entity it does not know stays as it is. */
const decodeEntities = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (name.startsWith('#')) {
      const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    }
    return ENTITIES[name.toLowerCase()] ?? entity;
  });

/**
 * The raw text with each `@{account-id}` written as `@Name`. Bitbucket keeps a mention as the account id in the raw
 * text and puts the name only in the HTML it draws from it, so the names come from there. An id the HTML does not
 * name stays as it is.
 */
export function withMentionNames(raw: string, html: string | null | undefined): string {
  if (!html || !raw.includes('@{')) return raw;
  const names = new Map<string, string>();
  for (const [, id = '', name = ''] of html.matchAll(MENTION_HTML)) {
    names.set(id, decodeEntities(name).trim());
  }
  return raw.replace(/@\{([^}\s]+)\}/g, (mention, id: string) => {
    const name = names.get(id);
    return name ? `@${name}` : mention;
  });
}

const who = (user: { display_name?: string | null; nickname?: string | null } | null | undefined) =>
  user?.nickname ?? user?.display_name ?? 'unknown';

function toPullRequest(pr: BitbucketPr): HostPullRequest {
  const states = (pr.participants ?? []).map((participant) => participant.state);
  return {
    number: pr.id,
    url: pr.links.html.href,
    title: pr.title,
    author: who(pr.author),
    branch: pr.source.branch.name,
    base_branch: pr.destination.branch.name,
    head_sha: pr.source.commit?.hash ?? '',
    state: pr.state === 'MERGED' ? PrState.Merged : pr.state === 'OPEN' ? PrState.Open : PrState.Closed,
    review_state: states.includes('changes_requested')
      ? PrReviewState.ChangesRequested
      : (pr.participants ?? []).some((participant) => participant.approved)
        ? PrReviewState.Approved
        : PrReviewState.None,
    approved_by: (pr.participants ?? [])
      .filter((participant) => participant.approved)
      .map((participant) => participant.user?.display_name ?? who(participant.user)),
    checks: PrChecks.None,
    additions: 0,
    deletions: 0,
    body: withMentionNames(pr.description ?? '', pr.summary?.html),
    opened_at: pr.created_on,
    merged_at: pr.state === 'MERGED' ? (pr.updated_on ?? null) : null,
    // Bitbucket keeps no close time: the last update of a merged or declined pull request is its close.
    closed_at: pr.state === 'OPEN' ? null : (pr.updated_on ?? null),
    comment_count: pr.comment_count ?? 0,
    resolved_count: 0,
    draft: pr.draft ?? false,
    reviewers: (pr.participants ?? [])
      .filter((participant) => participant.role === 'REVIEWER' && !participant.approved && !participant.state)
      .map((participant) => who(participant.user)),
    merge_commit_sha: pr.merge_commit?.hash ?? null,
  };
}

export function toComment(comment: z.infer<typeof commentSchema>): HostComment {
  return {
    id: String(comment.id),
    parent_id: comment.parent ? String(comment.parent.id) : null,
    author: who(comment.user),
    body: withMentionNames(comment.content.raw, comment.content.html),
    file_path: comment.inline?.path ?? null,
    line: comment.inline?.to ?? comment.inline?.from ?? null,
    resolved: comment.resolution != null,
    outdated: comment.inline ? (comment.inline.outdated ?? null) : null,
    // Bitbucket's comment carries no diff hunk.
    hunk: null,
    created_at: comment.created_on,
  };
}

/** A unified diff split per file, hunk lines only. */
export function diffFiles(diff: string, stats: z.infer<typeof diffstatSchema>[]): PrFile[] {
  const patches = new Map<string, PrFile['lines']>();
  let current: PrFile['lines'] | null = null;
  for (const line of diff.split('\n')) {
    const header = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (header) {
      current = [];
      patches.set(header[2] ?? '', current);
      continue;
    }
    if (current === null) continue;
    if (line.startsWith('@@')) {
      current.push({ sign: ' ', text: line });
      continue;
    }
    // Before the first hunk come `index`, `---` and `+++` headers; they carry no change.
    if (current.length === 0 || line === '' || line.startsWith('\\')) continue;
    const sign = line.startsWith('+') ? '+' : line.startsWith('-') ? '-' : ' ';
    current.push({ sign, text: line.slice(1) });
  }
  return stats.map((stat) => {
    const name = stat.new?.path ?? stat.old?.path ?? '';
    return { name, additions: stat.lines_added, deletions: stat.lines_removed, lines: patches.get(name) ?? [] };
  });
}

/**
 * Bitbucket Cloud through `bkt api`, signed in as the operator (ADR 0005). `slug` is `workspace/repo`. Errors name
 * the call only: output may hold tokens.
 */
export class BitbucketHost implements GitHostAdapter {
  readonly capabilities = [
    PrCapability.Edit,
    PrCapability.Close,
    PrCapability.Draft,
    PrCapability.Reviewers,
    PrCapability.DeleteBranch,
    PrCapability.EditComment,
    PrCapability.Checks,
  ] as const;

  /** Per workspace and state: what the last read of each repository found. */
  private readonly seen = new Map<string, Map<string, Seen>>();

  constructor(private readonly bin = 'bkt') {}

  /** The next read of the workspace reads every repository. */
  forgetOwner(owner: string): void {
    for (const key of [...this.seen.keys()]) if (key.startsWith(`${owner.toLowerCase()}:`)) this.seen.delete(key);
  }

  async list(slug: string, state: PrState): Promise<HostPullRequest[]> {
    const values = await this.pages(
      `/repositories/${slug}/pullrequests`,
      { state: STATES[state], pagelen: '50', fields: LIST_FIELDS },
      prSchema,
      // Merged and closed lists are recent history: one page of them is read.
      state === PrState.Open ? MAX_PAGES : 1,
    );
    return values.map(toPullRequest);
  }

  async owners(): Promise<string[]> {
    const out = await this.json('/user/workspaces', { pagelen: '100' });
    return page(z.object({ workspace: z.object({ slug: z.string() }) }))
      .parse(out)
      .values.map((value) => value.workspace.slug);
  }

  async listOwner(owner: string, state: PrState): Promise<OwnedPullRequest[]> {
    const memory = this.seen.get(`${owner.toLowerCase()}:${state}`) ?? new Map<string, Seen>();
    const names: { name: string; updated: string | null }[] = [];
    for (let at = 1; names.length < REPOS_PER_WORKSPACE; at++) {
      const out = await this.json(`/repositories/${owner}`, {
        pagelen: '100',
        page: String(at),
        sort: '-updated_on',
        fields: 'next,values.slug,values.updated_on',
      });
      const read = page(z.object({ slug: z.string(), updated_on: z.string().nullish() })).parse(out);
      names.push(...read.values.map((value) => ({ name: value.slug, updated: value.updated_on ?? null })));
      if (!read.next) break;
    }
    const out: OwnedPullRequest[] = [];
    const next = new Map<string, Seen>();
    const queue = names.slice(0, REPOS_PER_WORKSPACE);
    // A repository with open pull requests is always read; a quiet one only when it was pushed to or is long unread.
    const skipped = (name: string, updated: string | null) => {
      const before = memory.get(name);
      return (
        before !== undefined &&
        before.open === 0 &&
        before.updated !== null &&
        before.updated === updated &&
        Date.now() - before.at < QUIET_REPO_MS
      );
    };
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        for (let one = queue.shift(); one !== undefined; one = queue.shift()) {
          const slug = `${owner}/${one.name}`;
          const before = memory.get(one.name);
          if (before && skipped(one.name, one.updated)) {
            next.set(one.name, before);
            continue;
          }
          try {
            const found = (await this.list(slug, state)).map((pr) => ({ ...pr, slug }));
            out.push(...found);
            next.set(one.name, { updated: one.updated, at: Date.now(), open: found.length });
          } catch (error) {
            // The read fails as a whole, so the other workers stop asking instead of finishing the queue.
            queue.length = 0;
            throw error;
          }
        }
      }),
    );
    // Kept only when the whole read worked: a failed one leaves the last good memory.
    this.seen.set(`${owner.toLowerCase()}:${state}`, next);
    return out;
  }

  async find(slug: string, number: number): Promise<HostPullRequest | null> {
    try {
      return toPullRequest(prSchema.parse(await this.json(`/repositories/${slug}/pullrequests/${number}`)));
    } catch (error) {
      if (error instanceof ApiError && error.code === ErrorCode.NotFound) return null;
      throw error;
    }
  }

  async get(slug: string, number: number) {
    const base = `/repositories/${slug}/pullrequests/${number}`;
    // Six reads side by side: each `bkt` call is a process and a round trip, so in a row they add up.
    const [pr, stats, diff, comments, checks, history] = await Promise.all([
      this.json(base),
      this.pages(`${base}/diffstat`, { pagelen: '500' }, diffstatSchema),
      this.exec(['api', `${base}/diff`], 'bkt api diff'),
      this.pages(`${base}/comments`, { pagelen: '100' }, commentSchema),
      this.pages(`${base}/statuses`, { pagelen: '100' }, statusSchema),
      this.pages(`${base}/commits`, { pagelen: '100' }, commitSchema),
    ]);
    const parsed = prSchema.parse(pr);
    const files = diffFiles(diff, stats);
    const all = comments.filter((comment) => !comment.deleted).map(toComment);
    const statuses = checks.map((status) => status.state);
    return {
      pr: {
        ...toPullRequest(parsed),
        checks:
          statuses.length === 0
            ? PrChecks.None
            : statuses.some((state) => state === 'FAILED' || state === 'STOPPED')
              ? PrChecks.Failed
              : statuses.every((state) => state === 'SUCCESSFUL')
                ? PrChecks.Passed
                : PrChecks.Running,
        additions: files.reduce((sum, file) => sum + file.additions, 0),
        deletions: files.reduce((sum, file) => sum + file.deletions, 0),
        comment_count: all.length,
        resolved_count: all.filter((comment) => comment.resolved && comment.parent_id === null).length,
      },
      files,
      comments: all.sort((a, b) => a.created_at.localeCompare(b.created_at)),
      // Bitbucket lists the newest first.
      commits: history
        .map(
          (commit): PrCommit => ({
            sha: commit.hash,
            message: commit.message.split('\n')[0] ?? '',
            author: commit.author?.user ? who(commit.author.user) : rawName(commit.author?.raw),
            created_at: commit.date,
            url: commit.links?.html?.href ?? null,
          }),
        )
        .reverse(),
    };
  }

  headRef(_number: number, branch: string): string {
    return `refs/heads/${branch}`;
  }

  async postComment(slug: string, number: number, comment: NewHostComment): Promise<HostComment> {
    const body: Record<string, unknown> = { content: { raw: comment.body } };
    if (comment.parent_id) body.parent = { id: Number(comment.parent_id) };
    else if (comment.file_path && comment.line) body.inline = { path: comment.file_path, to: comment.line };
    const out = await this.json(`/repositories/${slug}/pullrequests/${number}/comments`, {}, 'POST', body);
    return toComment(commentSchema.parse(out));
  }

  async setResolved(slug: string, number: number, commentId: string, resolved: boolean): Promise<void> {
    const path = `/repositories/${slug}/pullrequests/${number}/comments/${commentId}/resolve`;
    await this.exec(['api', path, '-X', resolved ? 'POST' : 'DELETE'], 'bkt api resolve');
  }

  async deleteComment(slug: string, number: number, commentId: string): Promise<void> {
    const path = `/repositories/${slug}/pullrequests/${number}/comments/${commentId}`;
    await this.exec(['api', path, '-X', 'DELETE'], 'bkt api delete comment');
  }

  async review(slug: string, number: number, event: PrReviewEvent, body: string): Promise<void> {
    const base = `/repositories/${slug}/pullrequests/${number}`;
    if (event === PrReviewEvent.Approve) await this.exec(['api', `${base}/approve`, '-X', 'POST'], 'bkt api approve');
    if (event === PrReviewEvent.RequestChanges) {
      await this.exec(['api', `${base}/request-changes`, '-X', 'POST'], 'bkt api request-changes');
    }
    // Bitbucket's approval carries no text; the words go in as a comment.
    if (body.trim() !== '') await this.postComment(slug, number, { body, head_sha: '' });
  }

  async mergeMethods(): Promise<PrMergeMethod[]> {
    return [PrMergeMethod.Merge, PrMergeMethod.Squash, PrMergeMethod.Rebase];
  }

  async merge(slug: string, number: number, options?: MergeOptions): Promise<void> {
    await this.json(`/repositories/${slug}/pullrequests/${number}/merge`, {}, 'POST', {
      ...(options?.method ? { merge_strategy: STRATEGY[options.method] } : {}),
      ...(options?.message ? { message: options.message } : {}),
    });
  }

  async edit(slug: string, number: number, edit: PullRequestEdit): Promise<void> {
    const base = `/repositories/${slug}/pullrequests/${number}`;
    if (edit.state === 'open') throw unsupportedByHost('reopen a declined pull request');
    const patch = {
      ...(edit.title !== undefined ? { title: edit.title } : {}),
      ...(edit.body !== undefined ? { description: edit.body } : {}),
      ...(edit.draft !== undefined ? { draft: edit.draft } : {}),
    };
    if (Object.keys(patch).length > 0) await this.json(base, {}, 'PUT', patch);
    if (edit.state === 'closed') await this.json(`${base}/decline`, {}, 'POST', {});
  }

  async setReviewers(slug: string, number: number, reviewers: string[]): Promise<void> {
    const workspace = slug.split('/')[0] ?? '';
    const members = page(
      z.object({
        user: z.object({ uuid: z.string(), nickname: z.string().nullish(), display_name: z.string().nullish() }),
      }),
    ).parse(await this.json(`/workspaces/${workspace}/members`, { pagelen: '100' }));
    const uuids = reviewers.map((name) => {
      const found = members.values.find((one) => who(one.user) === name || one.user.display_name === name);
      if (!found) throw new ApiError(404, ErrorCode.NotFound, `${name} is not in the workspace`);
      return { uuid: found.user.uuid };
    });
    await this.json(`/repositories/${slug}/pullrequests/${number}`, {}, 'PUT', { reviewers: uuids });
  }

  async people(slug: string): Promise<string[]> {
    const workspace = slug.split('/')[0] ?? '';
    const members = await this.pages(
      `/workspaces/${workspace}/members`,
      { pagelen: '100' },
      z.object({ user: z.object({ nickname: z.string().nullish(), display_name: z.string().nullish() }) }),
      5,
    );
    return members.map((one) => who(one.user));
  }

  async deleteBranch(slug: string, branch: string): Promise<void> {
    await this.exec(
      ['api', `/repositories/${slug}/refs/branches/${encodeURIComponent(branch)}`, '-X', 'DELETE'],
      'bkt api delete branch',
    );
  }

  async editComment(slug: string, number: number, commentId: string, body: string): Promise<void> {
    await this.json(`/repositories/${slug}/pullrequests/${number}/comments/${commentId}`, {}, 'PUT', {
      content: { raw: body },
    });
  }

  async checks(slug: string, number: number): Promise<PrCheck[]> {
    const statuses = await this.pages(
      `/repositories/${slug}/pullrequests/${number}/statuses`,
      { pagelen: '100' },
      z.object({
        key: z.string().nullish(),
        name: z.string().nullish(),
        state: z.string(),
        url: z.string().nullish(),
        description: z.string().nullish(),
      }),
    );
    return statuses.map((status) => ({
      name: status.name ?? status.key ?? 'build',
      state: BUILD_STATE[status.state] ?? PrCheckState.Running,
      url: status.url ?? null,
      required: false,
      description: status.description ?? null,
      run_id: null,
    }));
  }

  async open(slug: string, pull: NewPullRequest): Promise<{ number: number; url: string }> {
    const made = z.object({ id: z.number().int(), links: z.object({ html: z.object({ href: z.string() }) }) }).parse(
      await this.json(`/repositories/${slug}/pullrequests`, {}, 'POST', {
        title: pull.title,
        description: pull.body,
        source: { branch: { name: pull.head } },
        destination: { branch: { name: pull.base } },
        ...(pull.draft ? { draft: true } : {}),
      }),
    );
    return { number: made.id, url: made.links.html.href };
  }

  async fileAt(slug: string, ref: string, path: string): Promise<string | null> {
    try {
      return await this.exec(['api', `/repositories/${slug}/src/${ref}/${encodePath(path)}`], 'bkt api src');
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }

  /** Every value of a paged list, following `next` page by page. */
  private async pages<T extends z.ZodType>(
    path: string,
    params: Record<string, string>,
    item: T,
    maxPages = MAX_PAGES,
  ): Promise<z.infer<T>[]> {
    const values: z.infer<T>[] = [];
    for (let at = 1; at <= maxPages; at++) {
      const read = page(item).parse(await this.json(path, at === 1 ? params : { ...params, page: String(at) }));
      values.push(...read.values);
      if (!read.next) break;
    }
    return values;
  }

  private async json(
    path: string,
    params: Record<string, string> = {},
    method = 'GET',
    body?: object,
  ): Promise<unknown> {
    const args = ['api', path];
    for (const [key, value] of Object.entries(params)) args.push('-P', `${key}=${value}`);
    if (method !== 'GET') args.push('-X', method);
    if (body) args.push('-d', JSON.stringify(body));
    const out = await this.exec(args, `bkt api ${method}`);
    return out.trim() ? JSON.parse(out) : null;
  }

  private async exec(args: string[], what: string): Promise<string> {
    try {
      return await hostCliPool.run(async () => {
        const pending = run(this.bin, args, { maxBuffer: 20 * 1024 * 1024, timeout: 60_000 });
        pending.child.stdin?.end();
        return (await pending).stdout;
      });
    } catch (error) {
      const { stderr } = error as { stderr?: unknown };
      if (typeof stderr === 'string' && /\b429\b|rate limit/i.test(stderr)) {
        throw new ApiError(429, ErrorCode.RateLimited, 'Bitbucket is rate limiting the console');
      }
      if (typeof stderr === 'string' && /\b404\b|not found/i.test(stderr)) {
        throw new ApiError(404, ErrorCode.NotFound, `\`${what}\` found nothing`);
      }
      throw new ApiError(502, ErrorCode.UpstreamFailed, `\`${what}\` failed`);
    }
  }
}
