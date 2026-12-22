import {
  ErrorCode,
  type Issue,
  type IssueChange,
  type IssueComment,
  IssueState,
  type NewIssue,
} from '@ops-console/shared';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import type { HostedOpen } from '../connectors/hosted-mcp';
import { type IssueRead, type IssueSearch, type IssueTrackerClient, stateOf } from './issue-tracker';
import type { TrackerHttp } from './tracker-http';

const PER_PAGE = 50;
const FIELDS = ['summary', 'status', 'reporter', 'assignee', 'labels', 'created', 'updated', 'description', 'comment'];
/** Issue types tried for a new issue, the first the project has. */
const NEW_TYPES = ['Task', 'Story', 'Bug'];

const person = z.looseObject({ displayName: z.string().optional(), name: z.string().optional() }).nullish();
const nameOf = (one: z.infer<typeof person>) => one?.displayName ?? one?.name ?? null;

const rawComment = z.looseObject({
  id: z.union([z.string(), z.number()]),
  author: person,
  body: z.string().nullish(),
  created: z.string(),
});

const rawFields = z.looseObject({
  summary: z.string(),
  status: z
    .union([
      z.string(),
      z.looseObject({ name: z.string(), statusCategory: z.looseObject({ key: z.string() }).nullish() }),
    ])
    .nullish(),
  reporter: person,
  assignee: person,
  labels: z.array(z.string()).nullish(),
  created: z.string(),
  updated: z.string(),
  description: z.string().nullish(),
  comment: z.looseObject({ total: z.number().int().nullish(), comments: z.array(rawComment).nullish() }).nullish(),
});

/** An issue as Jira's REST API gives it, or as the Atlassian MCP server's full view does: the fields may sit flat. */
const rawIssue = z.preprocess(
  (value) =>
    value && typeof value === 'object' && !('fields' in value)
      ? { key: (value as { key?: unknown }).key, fields: value }
      : value,
  z.object({ key: z.string(), fields: rawFields }),
);

type RawIssue = z.infer<typeof rawIssue>;
type RawComment = z.infer<typeof rawComment>;

const transitionSchema = z.looseObject({
  id: z.union([z.string(), z.number()]),
  name: z.string(),
  to: z.looseObject({ statusCategory: z.looseObject({ key: z.string() }).nullish() }).nullish(),
});

/** What the console asks of Jira, over its REST API or the Atlassian MCP server. */
export interface JiraCalls {
  search(jql: string, cursor: string | null): Promise<{ issues: RawIssue[]; next: string | null }>;
  issue(key: string): Promise<RawIssue>;
  comments(key: string): Promise<RawComment[]>;
  /** The new issue's key. */
  create(project: string, type: string, input: NewIssue): Promise<string>;
  edit(
    key: string,
    fields: { summary?: string; description?: string; labels?: string[]; assignee?: string | null },
  ): Promise<void>;
  transitions(key: string): Promise<z.infer<typeof transitionSchema>[]>;
  transition(key: string, id: string): Promise<void>;
  comment(key: string, body: string): Promise<RawComment | null>;
}

const quoted = (value: string) => `"${value.replace(/["\\]/g, '\\$&')}"`;

/** Jira issues of one project, or of the whole site when the address names none. */
export class JiraIssues implements IssueTrackerClient {
  constructor(
    private readonly calls: JiraCalls,
    /** `https://example.atlassian.net`. */
    private readonly site: string,
    /** The project key; empty for every project. */
    private readonly project: string,
  ) {}

  private toIssue(raw: RawIssue): Issue {
    const { fields } = raw;
    const status = typeof fields.status === 'string' ? { name: fields.status, statusCategory: null } : fields.status;
    const category = status?.statusCategory?.key ?? null;
    return {
      key: raw.key,
      ref: raw.key,
      url: `${this.site}/browse/${raw.key}`,
      title: fields.summary,
      state: stateOf(
        category === 'done' || (category === null && /^(done|closed|resolved)$/i.test(status?.name ?? '')),
      ),
      status: status?.name ?? null,
      author: nameOf(fields.reporter),
      assignees: nameOf(fields.assignee) ? [nameOf(fields.assignee) as string] : [],
      labels: fields.labels ?? [],
      created_at: fields.created,
      updated_at: fields.updated,
      comment_count: fields.comment?.total ?? fields.comment?.comments?.length ?? null,
    };
  }

  async list(search: IssueSearch): Promise<{ issues: Issue[]; next: string | null }> {
    const where: string[] = [];
    if (this.project) where.push(`project = ${quoted(this.project)}`);
    if (search.state === 'open') where.push('statusCategory != Done');
    if (search.state === 'closed') where.push('statusCategory = Done');
    if (search.mine) where.push('assignee = currentUser()');
    if (search.label) where.push(`labels = ${quoted(search.label)}`);
    if (search.text) where.push(`text ~ ${quoted(search.text)}`);
    // Jira Cloud refuses a search with no condition at all.
    if (where.length === 0) where.push('created >= -3650d');
    const found = await this.calls.search(`${where.join(' AND ')} ORDER BY updated DESC`, search.cursor);
    return { issues: found.issues.map((raw) => this.toIssue(raw)), next: found.next };
  }

  async get(key: string): Promise<IssueRead> {
    const raw = await this.calls.issue(key);
    const comments = await this.calls.comments(key);
    return {
      issue: this.toIssue(raw),
      body: raw.fields.description ?? '',
      comments: comments.map(toComment),
    };
  }

  async create(input: NewIssue): Promise<Issue> {
    if (!this.project) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        'The Issue tracker address names no Jira project: set it to the project, such as …/projects/OPS',
      );
    }
    let last: unknown = null;
    for (const type of NEW_TYPES) {
      try {
        const key = await this.calls.create(this.project, type, input);
        if (input.assignees[0]) await this.calls.edit(key, { assignee: input.assignees[0] });
        return this.toIssue(await this.calls.issue(key));
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== ErrorCode.UpstreamFailed) throw error;
        last = error;
      }
    }
    throw last;
  }

  async update(key: string, change: IssueChange): Promise<Issue> {
    const fields: Parameters<JiraCalls['edit']>[1] = {};
    if (change.title !== undefined) fields.summary = change.title;
    if (change.body !== undefined) fields.description = change.body;
    if (change.labels !== undefined) fields.labels = change.labels;
    if (change.assignees !== undefined) fields.assignee = change.assignees[0] ?? null;
    if (Object.keys(fields).length > 0) await this.calls.edit(key, fields);
    if (change.state !== undefined) {
      const wanted = change.state === IssueState.Closed ? ['done'] : ['new', 'indeterminate'];
      const offered = await this.calls.transitions(key);
      const pick =
        offered.find((one) => wanted[0] === one.to?.statusCategory?.key) ??
        offered.find((one) => wanted.includes(one.to?.statusCategory?.key ?? ''));
      if (!pick) {
        throw new ApiError(
          409,
          ErrorCode.InvalidState,
          `Jira offers no way to ${change.state === IssueState.Closed ? 'close' : 'reopen'} ${key} from its status`,
        );
      }
      await this.calls.transition(key, String(pick.id));
    }
    return this.toIssue(await this.calls.issue(key));
  }

  async comment(key: string, body: string): Promise<IssueComment> {
    const made = await this.calls.comment(key, body);
    return made
      ? toComment(made)
      : { id: `${key}-${Date.now()}`, author: null, body, created_at: new Date().toISOString() };
  }

  async labels(): Promise<string[]> {
    return [];
  }
}

const toComment = (raw: RawComment): IssueComment => ({
  id: String(raw.id),
  author: nameOf(raw.author),
  body: raw.body ?? '',
  created_at: raw.created,
});

/** Jira's REST API v2: Cloud with an email and API token, Data Center with a personal access token. */
export class JiraRest implements JiraCalls {
  constructor(
    private readonly http: TrackerHttp,
    /** Cloud pages a search by token, Data Center by offset; Cloud assigns by account id, Data Center by name. */
    private readonly cloud: boolean,
  ) {}

  async search(jql: string, cursor: string | null): Promise<{ issues: RawIssue[]; next: string | null }> {
    const query = new URLSearchParams({ jql, maxResults: String(PER_PAGE), fields: FIELDS.join(',') });
    if (this.cloud) {
      if (cursor) query.set('nextPageToken', cursor);
      const page = await this.http.call(
        'GET',
        `/rest/api/2/search/jql?${query}`,
        z.object({ issues: z.array(rawIssue), nextPageToken: z.string().nullish() }),
      );
      return { issues: page.issues, next: page.nextPageToken ?? null };
    }
    const at = Number(cursor ?? '0');
    query.set('startAt', String(at));
    const page = await this.http.call(
      'GET',
      `/rest/api/2/search?${query}`,
      z.object({ issues: z.array(rawIssue), total: z.number().int() }),
    );
    return { issues: page.issues, next: at + PER_PAGE < page.total ? String(at + PER_PAGE) : null };
  }

  issue(key: string): Promise<RawIssue> {
    return this.http.call('GET', `/rest/api/2/issue/${encodeURIComponent(key)}?fields=${FIELDS.join(',')}`, rawIssue);
  }

  async comments(key: string): Promise<RawComment[]> {
    const page = await this.http.call(
      'GET',
      `/rest/api/2/issue/${encodeURIComponent(key)}/comment?maxResults=100&orderBy=created`,
      z.object({ comments: z.array(rawComment) }),
    );
    return page.comments;
  }

  async create(project: string, type: string, input: NewIssue): Promise<string> {
    const made = await this.http.call('POST', '/rest/api/2/issue', z.object({ key: z.string() }), {
      fields: {
        project: { key: project },
        issuetype: { name: type },
        summary: input.title,
        description: input.body,
        labels: input.labels,
      },
    });
    return made.key;
  }

  async edit(key: string, fields: Parameters<JiraCalls['edit']>[1]): Promise<void> {
    const body: Record<string, unknown> = {};
    if (fields.summary !== undefined) body.summary = fields.summary;
    if (fields.description !== undefined) body.description = fields.description;
    if (fields.labels !== undefined) body.labels = fields.labels;
    if (fields.assignee !== undefined) body.assignee = await this.user(fields.assignee);
    await this.http.call('PUT', `/rest/api/2/issue/${encodeURIComponent(key)}`, z.unknown(), { fields: body });
  }

  async transitions(key: string) {
    const page = await this.http.call(
      'GET',
      `/rest/api/2/issue/${encodeURIComponent(key)}/transitions`,
      z.object({ transitions: z.array(transitionSchema) }),
    );
    return page.transitions;
  }

  async transition(key: string, id: string): Promise<void> {
    await this.http.call('POST', `/rest/api/2/issue/${encodeURIComponent(key)}/transitions`, z.unknown(), {
      transition: { id },
    });
  }

  comment(key: string, body: string): Promise<RawComment> {
    return this.http.call('POST', `/rest/api/2/issue/${encodeURIComponent(key)}/comment`, rawComment, { body });
  }

  /** The assignee field for a name or email: Cloud's account id, Data Center's user name; null unassigns. */
  private async user(name: string | null): Promise<Record<string, string> | null> {
    if (name === null) return null;
    const found = await this.http.call(
      'GET',
      `/rest/api/2/user/search?${new URLSearchParams(this.cloud ? { query: name } : { username: name })}`,
      z.array(z.looseObject({ accountId: z.string().optional(), name: z.string().optional() })),
    );
    const first = found[0];
    if (!first) throw new ApiError(400, ErrorCode.ValidationFailed, `Jira knows no user ${name}`);
    return this.cloud ? { accountId: first.accountId ?? '' } : { name: first.name ?? name };
  }
}

/** The answer of an Atlassian MCP tool as JSON; the server gives JSON text. */
function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(502, ErrorCode.UpstreamFailed, 'The Atlassian server gave an answer the console cannot read');
  }
}

const listOf = <S extends z.ZodType>(item: S, ...keys: string[]) =>
  z.preprocess((value) => {
    if (Array.isArray(value)) return value;
    const record = value as Record<string, unknown> | null;
    for (const key of keys) if (Array.isArray(record?.[key])) return record?.[key];
    return [];
  }, z.array(item));

/** Jira through the Atlassian MCP server, signed in through the Jira Connector. `site` is the cloud id it takes. */
export class JiraMcp implements JiraCalls {
  constructor(
    private readonly open: HostedOpen,
    private readonly site: string,
    private readonly mapError: (error: unknown) => ApiError,
  ) {}

  private async tool(name: string, args: Record<string, unknown>): Promise<unknown> {
    try {
      return json(await this.open((tools) => tools.call(name, { cloudId: this.site, ...args })));
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw this.mapError(error);
    }
  }

  async search(jql: string, cursor: string | null) {
    const answer = await this.tool('searchJiraIssuesUsingJql', {
      jql,
      maxResults: PER_PAGE,
      fields: FIELDS.filter((field) => field !== 'comment' && field !== 'description'),
      view: 'full',
      ...(cursor ? { nextPageToken: cursor } : {}),
    });
    const issues = listOf(rawIssue, 'issues', 'results').parse(answer);
    const token = (answer as { nextPageToken?: unknown; isLast?: unknown }).nextPageToken;
    return { issues, next: typeof token === 'string' && token !== '' ? token : null };
  }

  async issue(key: string): Promise<RawIssue> {
    const answer = await this.tool('getJiraIssue', {
      issueIdOrKey: key,
      view: 'full',
      responseContentFormat: 'markdown',
    });
    const record = answer as Record<string, unknown>;
    return rawIssue.parse(record.issue ?? answer);
  }

  async comments(key: string): Promise<RawComment[]> {
    const answer = await this.tool('listJiraIssueComments', { issueIdOrKey: key, maxResults: 100, orderBy: 'created' });
    return listOf(rawComment, 'comments', 'values').parse(answer);
  }

  async create(project: string, type: string, input: NewIssue): Promise<string> {
    const answer = await this.tool('createJiraIssue', {
      projectKey: project,
      issueType: type,
      summary: input.title,
      description: input.body,
      ...(input.labels.length > 0 ? { labels: input.labels } : {}),
    });
    const key = /"key"\s*:\s*"([A-Z][A-Z0-9_]*-\d+)"/.exec(JSON.stringify(answer))?.[1];
    if (!key) throw new ApiError(502, ErrorCode.UpstreamFailed, 'The Atlassian server did not name the new issue');
    return key;
  }

  async edit(key: string, fields: Parameters<JiraCalls['edit']>[1]): Promise<void> {
    const entries: { key?: string; name?: string; value: unknown }[] = [];
    if (fields.summary !== undefined) entries.push({ key: 'summary', value: fields.summary });
    if (fields.description !== undefined) entries.push({ key: 'description', value: fields.description });
    if (fields.labels !== undefined) entries.push({ key: 'labels', value: fields.labels });
    if (fields.assignee === null) entries.push({ name: 'Assignee', value: null });
    await this.tool('editJiraIssue', {
      issueIdOrKey: key,
      ...(entries.length > 0 ? { fields: entries } : {}),
      ...(typeof fields.assignee === 'string' ? { assignee: { name: fields.assignee } } : {}),
    });
  }

  async transitions(key: string) {
    return listOf(transitionSchema, 'transitions').parse(
      await this.tool('listJiraIssueTransitions', { issueIdOrKey: key }),
    );
  }

  async transition(key: string, id: string): Promise<void> {
    await this.tool('transitionJiraIssue', { issueIdOrKey: key, transition: { id } });
  }

  async comment(key: string, body: string): Promise<RawComment | null> {
    const answer = (await this.tool('addOrEditJiraIssueComment', { issueIdOrKey: key, commentBody: body })) as {
      commentId?: unknown;
    };
    const id = answer?.commentId;
    return typeof id === 'string' || typeof id === 'number'
      ? { id, author: null, body, created: new Date().toISOString() }
      : null;
  }
}
