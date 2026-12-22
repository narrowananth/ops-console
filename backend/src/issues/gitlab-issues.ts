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
import type { Caller } from './github-issues';
import { type IssueRead, type IssueSearch, type IssueTrackerClient, stateOf } from './issue-tracker';

const PER_PAGE = 50;

const user = z.object({ username: z.string() });

const issueSchema = z.object({
  iid: z.number().int(),
  title: z.string(),
  description: z.string().nullish(),
  state: z.string(),
  web_url: z.string(),
  author: user.nullish(),
  assignees: z.array(user).nullish(),
  labels: z.array(z.string()).nullish(),
  user_notes_count: z.number().int().nullish(),
  created_at: z.string(),
  updated_at: z.string(),
});

const noteSchema = z.object({
  id: z.number().int(),
  body: z.string(),
  author: user.nullish(),
  created_at: z.string(),
  system: z.boolean().optional(),
});

function toIssue(row: z.infer<typeof issueSchema>): Issue {
  const key = String(row.iid);
  return {
    key,
    ref: issueRef(IssueTrackerKind.Gitlab, key),
    url: row.web_url,
    title: row.title,
    state: stateOf(row.state === 'closed'),
    status: null,
    author: row.author?.username ?? null,
    assignees: (row.assignees ?? []).map((one) => one.username),
    labels: row.labels ?? [],
    created_at: row.created_at,
    updated_at: row.updated_at,
    comment_count: row.user_notes_count ?? null,
  };
}

const toComment = (row: z.infer<typeof noteSchema>): IssueComment => ({
  id: String(row.id),
  author: row.author?.username ?? null,
  body: row.body,
  created_at: row.created_at,
});

/** GitLab Issues of one project through `glab api`. `project` is its full path, `group/sub/name`. */
export class GitlabIssues implements IssueTrackerClient {
  constructor(
    private readonly api: Caller,
    private readonly project: string,
  ) {}

  private get base(): string {
    return `projects/${encodeURIComponent(this.project)}`;
  }

  async list(search: IssueSearch): Promise<{ issues: Issue[]; next: string | null }> {
    const page = Number(search.cursor ?? '1');
    const query = new URLSearchParams({
      state: search.state === 'open' ? 'opened' : search.state,
      per_page: String(PER_PAGE),
      page: String(page),
      order_by: 'updated_at',
      scope: search.mine ? 'assigned_to_me' : 'all',
    });
    if (search.text) query.set('search', search.text);
    if (search.label) query.set('labels', search.label);
    const rows = await this.api.call('GET', `${this.base}/issues?${query}`, z.array(issueSchema));
    return { issues: rows.map(toIssue), next: rows.length === PER_PAGE ? String(page + 1) : null };
  }

  async get(key: string): Promise<IssueRead> {
    const row = await this.api.call('GET', `${this.base}/issues/${encodeURIComponent(key)}`, issueSchema);
    const notes = await this.api.call(
      'GET',
      `${this.base}/issues/${encodeURIComponent(key)}/notes?sort=asc&per_page=100`,
      z.array(noteSchema),
    );
    return {
      issue: toIssue(row),
      body: row.description ?? '',
      comments: notes.filter((note) => note.system !== true).map(toComment),
    };
  }

  async create(input: NewIssue): Promise<Issue> {
    const row = await this.api.call('POST', `${this.base}/issues`, issueSchema, {
      title: input.title,
      description: input.body,
      labels: input.labels.join(','),
      ...(input.assignees.length > 0 ? { assignee_ids: await this.userIds(input.assignees) } : {}),
    });
    return toIssue(row);
  }

  async update(key: string, change: IssueChange): Promise<Issue> {
    const body: Record<string, unknown> = {};
    if (change.title !== undefined) body.title = change.title;
    if (change.body !== undefined) body.description = change.body;
    if (change.state !== undefined) body.state_event = change.state === IssueState.Closed ? 'close' : 'reopen';
    if (change.labels !== undefined) body.labels = change.labels.join(',');
    if (change.assignees !== undefined) {
      const ids = await this.userIds(change.assignees);
      body.assignee_ids = ids.length > 0 ? ids : [0];
    }
    return toIssue(await this.api.call('PUT', `${this.base}/issues/${encodeURIComponent(key)}`, issueSchema, body));
  }

  async comment(key: string, body: string): Promise<IssueComment> {
    return toComment(
      await this.api.call('POST', `${this.base}/issues/${encodeURIComponent(key)}/notes`, noteSchema, { body }),
    );
  }

  async labels(): Promise<string[]> {
    const rows = await this.api.call(
      'GET',
      `${this.base}/labels?per_page=100`,
      z.array(z.object({ name: z.string() })),
    );
    return rows.map((row) => row.name);
  }

  /** GitLab assigns by user id: each username's, those GitLab does not know left out. */
  private async userIds(usernames: string[]): Promise<number[]> {
    const ids: number[] = [];
    for (const username of usernames) {
      const found = await this.api.call(
        'GET',
        `users?${new URLSearchParams({ username })}`,
        z.array(z.object({ id: z.number().int() })),
      );
      if (found[0]) ids.push(found[0].id);
    }
    return ids;
  }
}
