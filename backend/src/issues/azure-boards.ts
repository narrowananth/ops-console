import {
  ErrorCode,
  type Issue,
  type IssueChange,
  type IssueComment,
  IssueState,
  IssueTrackerKind,
  issueRef,
  type NewIssue,
} from '@ops-console/shared';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { type IssueRead, type IssueSearch, type IssueTrackerClient, stateOf } from './issue-tracker';
import type { TrackerHttp } from './tracker-http';

const PER_PAGE = 50;
const VERSION = 'api-version=7.1';
const COMMENTS_VERSION = 'api-version=7.1-preview.4';
const PATCH = 'application/json-patch+json';

/** State names that mean done, across the Basic, Agile, Scrum and CMMI processes. */
const DONE_STATES = ['Done', 'Closed', 'Removed', 'Resolved'];
/** The states tried, in order, to close and to reopen: each process names them differently. */
const CLOSE_TO = ['Done', 'Closed'];
const REOPEN_TO = ['To Do', 'New', 'Active'];
/** Work item types tried for a new issue: Basic's Issue, else a Task. */
const NEW_TYPES = ['Issue', 'Task'];

const person = z.object({ displayName: z.string() }).nullish();

const itemSchema = z.object({
  id: z.number().int(),
  fields: z.looseObject({
    'System.Title': z.string(),
    'System.State': z.string(),
    'System.CreatedBy': person,
    'System.AssignedTo': person,
    'System.Tags': z.string().nullish(),
    'System.CreatedDate': z.string(),
    'System.ChangedDate': z.string(),
    'System.CommentCount': z.number().int().nullish(),
    'System.Description': z.string().nullish(),
  }),
});

const commentSchema = z.object({
  id: z.number().int(),
  text: z.string().nullish(),
  createdBy: person,
  createdDate: z.string(),
});

/** Azure DevOps keeps rich text as HTML; the Issues page shows it as text. */
export function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const textToHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');

const tagsOf = (value: string | null | undefined) =>
  (value ?? '')
    .split(';')
    .map((tag) => tag.trim())
    .filter(Boolean);

const quoted = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** Azure Boards work items of one project, over its REST API with a personal access token. */
export class AzureBoards implements IssueTrackerClient {
  constructor(
    private readonly http: TrackerHttp,
    /** `https://dev.azure.com/org/project`, where a work item's page is. */
    private readonly web: string,
  ) {}

  private toIssue(row: z.infer<typeof itemSchema>): Issue {
    const key = String(row.id);
    const fields = row.fields;
    return {
      key,
      ref: issueRef(IssueTrackerKind.AzureBoards, key),
      url: `${this.web}/_workitems/edit/${key}`,
      title: fields['System.Title'],
      state: stateOf(DONE_STATES.includes(fields['System.State'])),
      status: fields['System.State'],
      author: fields['System.CreatedBy']?.displayName ?? null,
      assignees: fields['System.AssignedTo'] ? [fields['System.AssignedTo'].displayName] : [],
      labels: tagsOf(fields['System.Tags']),
      created_at: fields['System.CreatedDate'],
      updated_at: fields['System.ChangedDate'],
      comment_count: fields['System.CommentCount'] ?? null,
    };
  }

  async list(search: IssueSearch): Promise<{ issues: Issue[]; next: string | null }> {
    const where = ['[System.TeamProject] = @project'];
    const done = `(${DONE_STATES.map(quoted).join(', ')})`;
    if (search.state === 'open') where.push(`[System.State] NOT IN ${done}`);
    if (search.state === 'closed') where.push(`[System.State] IN ${done}`);
    if (search.mine) where.push('[System.AssignedTo] = @me');
    if (search.text) where.push(`[System.Title] CONTAINS ${quoted(search.text)}`);
    if (search.label) where.push(`[System.Tags] CONTAINS ${quoted(search.label)}`);
    const query = `SELECT [System.Id] FROM WorkItems WHERE ${where.join(' AND ')} ORDER BY [System.ChangedDate] DESC`;
    const found = await this.http.call(
      'POST',
      `wit/wiql?${VERSION}&$top=1000`,
      z.object({ workItems: z.array(z.object({ id: z.number().int() })) }),
      { query },
    );
    const at = Number(search.cursor ?? '0');
    const ids = found.workItems.slice(at, at + PER_PAGE).map((item) => item.id);
    if (ids.length === 0) return { issues: [], next: null };
    const items = await this.http.call(
      'GET',
      `wit/workitems?ids=${ids.join(',')}&${VERSION}`,
      z.object({ value: z.array(itemSchema) }),
    );
    const byId = new Map(items.value.map((item) => [item.id, item]));
    const issues = ids.flatMap((id) => {
      const item = byId.get(id);
      return item ? [this.toIssue(item)] : [];
    });
    return { issues, next: at + PER_PAGE < found.workItems.length ? String(at + PER_PAGE) : null };
  }

  async get(key: string): Promise<IssueRead> {
    const row = await this.http.call('GET', `wit/workitems/${encodeURIComponent(key)}?${VERSION}`, itemSchema);
    const comments = await this.http.call(
      'GET',
      `wit/workItems/${encodeURIComponent(key)}/comments?order=asc&${COMMENTS_VERSION}`,
      z.object({ comments: z.array(commentSchema) }),
    );
    return {
      issue: this.toIssue(row),
      body: htmlToText(row.fields['System.Description'] ?? ''),
      comments: comments.comments.map((comment) => this.toComment(comment)),
    };
  }

  async create(input: NewIssue): Promise<Issue> {
    const ops = [
      { op: 'add', path: '/fields/System.Title', value: input.title },
      { op: 'add', path: '/fields/System.Description', value: textToHtml(input.body) },
      ...(input.labels.length > 0 ? [{ op: 'add', path: '/fields/System.Tags', value: input.labels.join('; ') }] : []),
      ...(input.assignees[0] ? [{ op: 'add', path: '/fields/System.AssignedTo', value: input.assignees[0] }] : []),
    ];
    return this.firstThat(NEW_TYPES, (type) =>
      this.http.call('POST', `wit/workitems/$${encodeURIComponent(type)}?${VERSION}`, itemSchema, ops, PATCH),
    );
  }

  async update(key: string, change: IssueChange): Promise<Issue> {
    const ops: { op: string; path: string; value: string }[] = [];
    if (change.title !== undefined) ops.push({ op: 'add', path: '/fields/System.Title', value: change.title });
    if (change.body !== undefined)
      ops.push({ op: 'add', path: '/fields/System.Description', value: textToHtml(change.body) });
    if (change.labels !== undefined)
      ops.push({ op: 'add', path: '/fields/System.Tags', value: change.labels.join('; ') });
    if (change.assignees !== undefined)
      ops.push({ op: 'add', path: '/fields/System.AssignedTo', value: change.assignees[0] ?? '' });
    const path = `wit/workitems/${encodeURIComponent(key)}?${VERSION}`;
    if (change.state === undefined) return this.toIssue(await this.http.call('PATCH', path, itemSchema, ops, PATCH));
    const states = change.state === IssueState.Closed ? CLOSE_TO : REOPEN_TO;
    return this.firstThat(states, (state) =>
      this.http.call(
        'PATCH',
        path,
        itemSchema,
        [...ops, { op: 'add', path: '/fields/System.State', value: state }],
        PATCH,
      ),
    );
  }

  async comment(key: string, body: string): Promise<IssueComment> {
    const row = await this.http.call(
      'POST',
      `wit/workItems/${encodeURIComponent(key)}/comments?${COMMENTS_VERSION}`,
      commentSchema,
      { text: textToHtml(body) },
    );
    return this.toComment(row);
  }

  async labels(): Promise<string[]> {
    return [];
  }

  private toComment(row: z.infer<typeof commentSchema>): IssueComment {
    return {
      id: String(row.id),
      author: row.createdBy?.displayName ?? null,
      body: htmlToText(row.text ?? ''),
      created_at: row.createdDate,
    };
  }

  /** The first of `names` the process takes: Azure refuses a state or type the project's process lacks. */
  private async firstThat(
    names: string[],
    attempt: (name: string) => Promise<z.infer<typeof itemSchema>>,
  ): Promise<Issue> {
    let last: unknown = null;
    for (const name of names) {
      try {
        return this.toIssue(await attempt(name));
      } catch (error) {
        if (!(error instanceof ApiError) || ![ErrorCode.NotFound, ErrorCode.UpstreamFailed].includes(error.code)) {
          throw error;
        }
        last = error;
      }
    }
    throw last;
  }
}
