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
import type { HostedOpen } from '../connectors/hosted-mcp';
import { type IssueRead, type IssueSearch, type IssueTrackerClient, stateOf } from './issue-tracker';
import type { TrackerHttp } from './tracker-http';

const PER_PAGE = 25;

const id = z.union([z.string(), z.number()]).transform(String);

const rawComment = z.looseObject({
  id,
  text: z.string().nullish(),
  author_id: z.string().nullish(),
  created_at: z.string(),
  deleted: z.boolean().optional(),
});

const rawStory = z.looseObject({
  id,
  name: z.string(),
  description: z.string().nullish(),
  app_url: z.string(),
  completed: z.boolean().nullish(),
  archived: z.boolean().nullish(),
  workflow_id: id.nullish(),
  workflow_state_id: id.nullish(),
  owner_ids: z.array(z.string()).nullish(),
  requested_by_id: z.string().nullish(),
  labels: z.array(z.looseObject({ name: z.string() })).nullish(),
  created_at: z.string(),
  updated_at: z.string(),
  comments: z.array(rawComment).nullish(),
});

type RawStory = z.infer<typeof rawStory>;
type RawComment = z.infer<typeof rawComment>;

const member = z.looseObject({
  id: z.string(),
  profile: z.looseObject({ name: z.string().nullish(), mention_name: z.string().nullish() }).nullish(),
});

const workflow = z.looseObject({
  id,
  states: z.array(z.looseObject({ id, name: z.string(), type: z.string() })),
});

const label = z.looseObject({ id, name: z.string() });

/** What the console asks of Shortcut, over its REST API or its hosted MCP server. */
export interface ShortcutCalls {
  search(query: string, cursor: string | null): Promise<{ stories: RawStory[]; next: string | null }>;
  story(key: string): Promise<RawStory>;
  create(body: Record<string, unknown>): Promise<RawStory>;
  update(key: string, body: Record<string, unknown>): Promise<RawStory>;
  comment(key: string, text: string): Promise<RawComment>;
  members(): Promise<z.infer<typeof member>[]>;
  /** The signed-in member's mention name. */
  me(): Promise<string>;
  workflows(): Promise<z.infer<typeof workflow>[]>;
  labels(): Promise<z.infer<typeof label>[]>;
}

const quoted = (value: string) => `"${value.replaceAll('"', '')}"`;

/** Shortcut stories of one workspace, as issues: `sc-123`. */
export class ShortcutIssues implements IssueTrackerClient {
  private people: Promise<Map<string, { name: string; mention: string }>> | null = null;
  private flows: Promise<z.infer<typeof workflow>[]> | null = null;

  constructor(private readonly calls: ShortcutCalls) {}

  private members() {
    this.people ??= this.calls
      .members()
      .then(
        (all) =>
          new Map(
            all.map((one) => [
              one.id,
              {
                name: one.profile?.name ?? one.profile?.mention_name ?? one.id,
                mention: one.profile?.mention_name ?? '',
              },
            ]),
          ),
      );
    return this.people;
  }

  private workflows() {
    this.flows ??= this.calls.workflows();
    return this.flows;
  }

  private async toIssue(story: RawStory): Promise<Issue> {
    const people = await this.members();
    const states = (await this.workflows()).flatMap((flow) => flow.states);
    const key = story.id;
    return {
      key,
      ref: issueRef(IssueTrackerKind.Shortcut, key),
      url: story.app_url,
      title: story.name,
      state: stateOf(story.completed === true || story.archived === true),
      status: states.find((state) => state.id === story.workflow_state_id)?.name ?? null,
      author: story.requested_by_id ? (people.get(story.requested_by_id)?.name ?? null) : null,
      assignees: (story.owner_ids ?? []).map((owner) => people.get(owner)?.name ?? owner),
      labels: (story.labels ?? []).map((one) => one.name),
      created_at: story.created_at,
      updated_at: story.updated_at,
      comment_count: story.comments ? story.comments.filter((one) => !one.deleted).length : null,
    };
  }

  private async toComment(comment: RawComment): Promise<IssueComment> {
    const people = await this.members();
    return {
      id: comment.id,
      author: comment.author_id ? (people.get(comment.author_id)?.name ?? null) : null,
      body: comment.text ?? '',
      created_at: comment.created_at,
    };
  }

  async list(search: IssueSearch): Promise<{ issues: Issue[]; next: string | null }> {
    const words = ['!is:archived'];
    if (search.state === 'open') words.push('!is:done');
    if (search.state === 'closed') words.push('is:done');
    if (search.mine) words.push(`owner:${await this.calls.me()}`);
    if (search.label) words.push(`label:${quoted(search.label)}`);
    if (search.text) words.push(search.text);
    const found = await this.calls.search(words.join(' '), search.cursor);
    return { issues: await Promise.all(found.stories.map((story) => this.toIssue(story))), next: found.next };
  }

  async get(key: string): Promise<IssueRead> {
    const story = await this.calls.story(key);
    const comments = (story.comments ?? []).filter((one) => !one.deleted);
    return {
      issue: await this.toIssue(story),
      body: story.description ?? '',
      comments: await Promise.all(comments.map((one) => this.toComment(one))),
    };
  }

  async create(input: NewIssue): Promise<Issue> {
    const story = await this.calls.create({
      name: input.title,
      description: input.body,
      ...(input.labels.length > 0 ? { label_ids: await this.labelIds(input.labels) } : {}),
      ...(input.assignees.length > 0 ? { owner_ids: await this.ownerIds(input.assignees) } : {}),
    });
    return this.toIssue(story);
  }

  async update(key: string, change: IssueChange): Promise<Issue> {
    const body: Record<string, unknown> = {};
    if (change.title !== undefined) body.name = change.title;
    if (change.body !== undefined) body.description = change.body;
    if (change.labels !== undefined) body.label_ids = await this.labelIds(change.labels);
    if (change.assignees !== undefined) body.owner_ids = await this.ownerIds(change.assignees);
    if (change.state !== undefined) {
      const story = await this.calls.story(key);
      const flows = await this.workflows();
      const flow =
        flows.find((one) => one.id === story.workflow_id) ??
        flows.find((one) => one.states.some((state) => state.id === story.workflow_state_id));
      const type = change.state === IssueState.Closed ? 'done' : 'unstarted';
      const state = flow?.states.find((one) => one.type === type);
      if (!state) throw new ApiError(409, ErrorCode.InvalidState, `Shortcut's workflow has no ${type} state`);
      body.workflow_state_id = Number(state.id);
    }
    return this.toIssue(await this.calls.update(key, body));
  }

  async comment(key: string, body: string): Promise<IssueComment> {
    return this.toComment(await this.calls.comment(key, body));
  }

  async labels(): Promise<string[]> {
    return (await this.calls.labels()).map((one) => one.name);
  }

  private async labelIds(names: string[]): Promise<number[]> {
    if (names.length === 0) return [];
    const all = await this.calls.labels();
    return names.flatMap((name) => all.filter((one) => one.name === name).map((one) => Number(one.id)));
  }

  /** Owners by name or mention name; a name Shortcut does not know is refused. */
  private async ownerIds(names: string[]): Promise<string[]> {
    const people = [...(await this.members()).entries()];
    return names.map((name) => {
      const wanted = name.replace(/^@/, '').toLowerCase();
      const found = people.find(([, one]) => one.mention.toLowerCase() === wanted || one.name.toLowerCase() === wanted);
      if (!found) throw new ApiError(400, ErrorCode.ValidationFailed, `Shortcut knows no member ${name}`);
      return found[0];
    });
  }
}

/** Shortcut's REST API v3 with an API token. */
export class ShortcutRest implements ShortcutCalls {
  constructor(private readonly http: TrackerHttp) {}

  async search(query: string, cursor: string | null) {
    const params = new URLSearchParams({ query, page_size: String(PER_PAGE), detail: 'full' });
    if (cursor) params.set('next', cursor);
    const page = await this.http.call(
      'GET',
      `/search/stories?${params}`,
      z.object({ data: z.array(rawStory), next: z.string().nullish() }),
    );
    // `next` is the next page's whole path; its `next` parameter is the cursor.
    const next = page.next ? new URLSearchParams(page.next.split('?')[1] ?? '').get('next') : null;
    return { stories: page.data, next };
  }

  story(key: string) {
    return this.http.call('GET', `/stories/${encodeURIComponent(key)}`, rawStory);
  }

  create(body: Record<string, unknown>) {
    return this.http.call('POST', '/stories', rawStory, body);
  }

  update(key: string, body: Record<string, unknown>) {
    return this.http.call('PUT', `/stories/${encodeURIComponent(key)}`, rawStory, body);
  }

  comment(key: string, text: string) {
    return this.http.call('POST', `/stories/${encodeURIComponent(key)}/comments`, rawComment, { text });
  }

  members() {
    return this.http.call('GET', '/members', z.array(member));
  }

  async me() {
    return (await this.http.call('GET', '/member', z.looseObject({ mention_name: z.string() }))).mention_name;
  }

  workflows() {
    return this.http.call('GET', '/workflows', z.array(workflow));
  }

  labels() {
    return this.http.call('GET', '/labels?slim=true', z.array(label));
  }
}

/** A list in an MCP answer: the answer itself, or the first of `keys` that holds one. */
const listOf = <S extends z.ZodType>(item: S, ...keys: string[]) =>
  z.preprocess((value) => {
    if (Array.isArray(value)) return value;
    const record = value as Record<string, unknown> | null;
    for (const key of keys) if (Array.isArray(record?.[key])) return record?.[key];
    return [];
  }, z.array(item));

/** Shortcut through its hosted MCP server, signed in through the Shortcut Connector. */
export class ShortcutMcp implements ShortcutCalls {
  constructor(
    private readonly open: HostedOpen,
    private readonly mapError: (error: unknown) => ApiError,
  ) {}

  private async tool(name: string, args: Record<string, unknown>): Promise<unknown> {
    let text: string;
    try {
      text = await this.open((tools) => tools.call(name, args));
    } catch (error) {
      throw this.mapError(error);
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new ApiError(502, ErrorCode.UpstreamFailed, 'The Shortcut server gave an answer the console cannot read');
    }
  }

  private one<S extends z.ZodType>(schema: S, answer: unknown, ...keys: string[]): z.infer<S> {
    const record = answer as Record<string, unknown> | null;
    const candidate = keys.map((key) => record?.[key]).find((value) => value && typeof value === 'object') ?? answer;
    const parsed = schema.safeParse(candidate);
    if (!parsed.success) {
      throw new ApiError(502, ErrorCode.UpstreamFailed, 'The Shortcut server gave an answer the console cannot read');
    }
    return parsed.data;
  }

  async search(query: string, cursor: string | null) {
    const answer = await this.tool('search_stories', cursor ? { cursor } : { query, limit: PER_PAGE });
    const stories = listOf(rawStory, 'data', 'stories', 'results').parse(answer);
    const record = answer as Record<string, unknown> | null;
    const next = record?.next_page_cursor ?? record?.cursor ?? record?.next;
    return { stories, next: typeof next === 'string' && next !== '' ? next : null };
  }

  async story(key: string) {
    return this.one(rawStory, await this.tool('get_story', { story_public_id: Number(key) }), 'story', 'data');
  }

  async create(body: Record<string, unknown>) {
    return this.one(rawStory, await this.tool('create_story', body), 'story', 'data');
  }

  async update(key: string, body: Record<string, unknown>) {
    return this.one(
      rawStory,
      await this.tool('update_story', { story_public_id: Number(key), ...body }),
      'story',
      'data',
    );
  }

  async comment(key: string, text: string) {
    return this.one(
      rawComment,
      await this.tool('create_story_comment', { story_public_id: Number(key), text }),
      'comment',
      'data',
    );
  }

  async members() {
    return listOf(member, 'data', 'members').parse(await this.tool('list_members', {}));
  }

  async me() {
    const answer = (await this.tool('get_whoami', {})) as Record<string, unknown>;
    const profile = (answer?.profile ?? answer) as Record<string, unknown>;
    const mention = profile?.mention_name ?? answer?.mention_name;
    if (typeof mention !== 'string')
      throw new ApiError(502, ErrorCode.UpstreamFailed, 'Shortcut did not say who you are');
    return mention;
  }

  async workflows() {
    return listOf(workflow, 'data', 'workflows').parse(await this.tool('list_workflows', {}));
  }

  async labels() {
    return listOf(label, 'data', 'labels').parse(await this.tool('list_labels', {}));
  }
}
