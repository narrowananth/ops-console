import {
  type Issue,
  type IssueChange,
  type IssueComment,
  IssueState,
  IssueTrackerKind,
  issueRef,
  type NewIssue,
} from '@ops-console/shared';
import { z } from 'zod';
import { type IssueRead, type IssueSearch, type IssueTrackerClient, stateOf } from './issue-tracker';

/** A JSON API call: `gh api`, or Forgejo's REST API over HTTP. */
export type Caller = {
  call<S extends z.ZodType>(method: string, path: string, schema: S, body?: unknown): Promise<z.infer<S>>;
};

const PER_PAGE = 50;

const login = z.object({ login: z.string() }).nullish();

const issueSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  body: z.string().nullish(),
  state: z.string(),
  html_url: z.string(),
  user: login,
  assignees: z.array(z.object({ login: z.string() })).nullish(),
  labels: z.array(z.union([z.string(), z.object({ name: z.string() })])).nullish(),
  comments: z.number().int().nullish(),
  created_at: z.string(),
  updated_at: z.string(),
  pull_request: z.unknown().optional(),
});

type HostIssue = z.infer<typeof issueSchema>;

const commentSchema = z.object({
  id: z.number().int(),
  body: z.string().nullish(),
  user: login,
  created_at: z.string(),
});

const labelSchema = z.object({ id: z.number().int(), name: z.string() });

function toIssue(kind: IssueTrackerKind, row: HostIssue): Issue {
  const key = String(row.number);
  return {
    key,
    ref: issueRef(kind, key),
    url: row.html_url,
    title: row.title,
    state: stateOf(row.state === 'closed'),
    status: null,
    author: row.user?.login ?? null,
    assignees: (row.assignees ?? []).map((one) => one.login),
    labels: (row.labels ?? []).map((one) => (typeof one === 'string' ? one : one.name)),
    created_at: row.created_at,
    updated_at: row.updated_at,
    comment_count: row.comments ?? null,
  };
}

const toComment = (row: z.infer<typeof commentSchema>): IssueComment => ({
  id: String(row.id),
  author: row.user?.login ?? null,
  body: row.body ?? '',
  created_at: row.created_at,
});

/**
 * GitHub Issues through `gh api`, or Forgejo and Gitea Issues through their REST API, which follows GitHub's. `slug` is
 * `owner/name`. Forgejo sets labels by id and finds the signed-in user's issues by name.
 */
export class HostIssues implements IssueTrackerClient {
  private me: string | null = null;

  constructor(
    private readonly api: Caller,
    private readonly kind: IssueTrackerKind.Github | IssueTrackerKind.Forgejo,
    private readonly slug: string,
  ) {}

  private get repo(): string {
    return `repos/${this.slug.split('/').map(encodeURIComponent).join('/')}`;
  }

  private get forgejo(): boolean {
    return this.kind === IssueTrackerKind.Forgejo;
  }

  async list(search: IssueSearch): Promise<{ issues: Issue[]; next: string | null }> {
    const page = Number(search.cursor ?? '1');
    if (!this.forgejo && (search.text !== '' || search.mine)) {
      const words = [`repo:${this.slug}`, 'is:issue'];
      if (search.state !== 'all') words.push(`state:${search.state}`);
      if (search.mine) words.push('assignee:@me');
      if (search.label) words.push(`label:"${search.label.replaceAll('"', '')}"`);
      if (search.text) words.push(search.text);
      const found = await this.api.call(
        'GET',
        `search/issues?${new URLSearchParams({ q: words.join(' '), per_page: String(PER_PAGE), page: String(page), sort: 'updated' })}`,
        z.object({ items: z.array(issueSchema), total_count: z.number().int() }),
      );
      const issues = found.items.map((row) => toIssue(this.kind, row));
      return { issues, next: page * PER_PAGE < found.total_count ? String(page + 1) : null };
    }
    const query = new URLSearchParams({ state: search.state, page: String(page) });
    if (this.forgejo) {
      query.set('type', 'issues');
      query.set('limit', String(PER_PAGE));
      if (search.text) query.set('q', search.text);
      if (search.mine) query.set('assigned_by', await this.whoAmI());
    } else {
      query.set('per_page', String(PER_PAGE));
      query.set('sort', 'updated');
    }
    if (search.label) query.set('labels', search.label);
    const rows = await this.api.call('GET', `${this.repo}/issues?${query}`, z.array(issueSchema));
    // GitHub lists pull requests among issues.
    const issues = rows.filter((row) => row.pull_request === undefined).map((row) => toIssue(this.kind, row));
    return { issues, next: rows.length === PER_PAGE ? String(page + 1) : null };
  }

  async get(key: string): Promise<IssueRead> {
    const row = await this.api.call('GET', `${this.repo}/issues/${encodeURIComponent(key)}`, issueSchema);
    const comments = await this.api.call(
      'GET',
      `${this.repo}/issues/${encodeURIComponent(key)}/comments?${this.forgejo ? 'limit' : 'per_page'}=100`,
      z.array(commentSchema),
    );
    return { issue: toIssue(this.kind, row), body: row.body ?? '', comments: comments.map(toComment) };
  }

  async create(input: NewIssue): Promise<Issue> {
    const labels = this.forgejo ? await this.labelIds(input.labels) : input.labels;
    const row = await this.api.call('POST', `${this.repo}/issues`, issueSchema, {
      title: input.title,
      body: input.body,
      labels,
      assignees: input.assignees,
    });
    return toIssue(this.kind, row);
  }

  async update(key: string, change: IssueChange): Promise<Issue> {
    const path = `${this.repo}/issues/${encodeURIComponent(key)}`;
    const patch: Record<string, unknown> = {};
    if (change.title !== undefined) patch.title = change.title;
    if (change.body !== undefined) patch.body = change.body;
    if (change.state !== undefined) patch.state = change.state === IssueState.Closed ? 'closed' : 'open';
    if (change.assignees !== undefined) patch.assignees = change.assignees;
    if (change.labels !== undefined && !this.forgejo) patch.labels = change.labels;
    if (change.labels !== undefined && this.forgejo) {
      await this.api.call('PUT', `${path}/labels`, z.unknown(), { labels: await this.labelIds(change.labels) });
    }
    const row =
      Object.keys(patch).length > 0
        ? await this.api.call('PATCH', path, issueSchema, patch)
        : await this.api.call('GET', path, issueSchema);
    return toIssue(this.kind, row);
  }

  async comment(key: string, body: string): Promise<IssueComment> {
    const row = await this.api.call('POST', `${this.repo}/issues/${encodeURIComponent(key)}/comments`, commentSchema, {
      body,
    });
    return toComment(row);
  }

  async labels(): Promise<string[]> {
    return (await this.allLabels()).map((label) => label.name);
  }

  private allLabels() {
    return this.api.call('GET', `${this.repo}/labels?${this.forgejo ? 'limit' : 'per_page'}=100`, z.array(labelSchema));
  }

  /** Forgejo takes labels by id: each name the Repo has, by its id; others are left out. */
  private async labelIds(names: string[]): Promise<number[]> {
    if (names.length === 0) return [];
    const all = await this.allLabels();
    return names.flatMap((name) => all.filter((label) => label.name === name).map((label) => label.id));
  }

  private async whoAmI(): Promise<string> {
    this.me ??= (await this.api.call('GET', 'user', z.object({ login: z.string() }))).login;
    return this.me;
  }
}
