import {
  ErrorCode,
  type Issue,
  type IssueChange,
  type IssueComment,
  IssueState,
  IssueTrackerKind,
  type NewIssue,
} from '@ops-console/shared';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { type IssueRead, type IssueSearch, type IssueTrackerClient, notSignedIn, stateOf } from './issue-tracker';
import type { TrackerHttp } from './tracker-http';

const PER_PAGE = 50;

const FIELDS = `identifier url title description state { name type } creator { name } assignee { name }
  labels { nodes { name } } createdAt updatedAt`;

const issueNode = z.object({
  identifier: z.string(),
  url: z.string(),
  title: z.string(),
  description: z.string().nullish(),
  state: z.object({ name: z.string(), type: z.string() }).nullish(),
  creator: z.object({ name: z.string() }).nullish(),
  assignee: z.object({ name: z.string() }).nullish(),
  labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }).nullish(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const commentNode = z.object({
  id: z.string(),
  body: z.string(),
  createdAt: z.string(),
  user: z.object({ name: z.string() }).nullish(),
});

const DONE_TYPES = ['completed', 'canceled'];

function toIssue(node: z.infer<typeof issueNode>, comments: number | null = null): Issue {
  return {
    key: node.identifier,
    ref: node.identifier,
    url: node.url,
    title: node.title,
    state: stateOf(DONE_TYPES.includes(node.state?.type ?? '')),
    status: node.state?.name ?? null,
    author: node.creator?.name ?? null,
    assignees: node.assignee ? [node.assignee.name] : [],
    labels: (node.labels?.nodes ?? []).map((label) => label.name),
    created_at: node.createdAt,
    updated_at: node.updatedAt,
    comment_count: comments,
  };
}

const toComment = (node: z.infer<typeof commentNode>): IssueComment => ({
  id: node.id,
  author: node.user?.name ?? null,
  body: node.body,
  created_at: node.createdAt,
});

/** Linear issues of one team, or of the whole workspace, over its GraphQL API with a personal API key. */
export class LinearIssues implements IssueTrackerClient {
  constructor(
    private readonly http: TrackerHttp,
    private readonly workspace: string,
    /** The team key; empty for every team. */
    private readonly team: string,
  ) {}

  private async gql<S extends z.ZodType>(
    query: string,
    variables: Record<string, unknown>,
    data: S,
  ): Promise<z.infer<S>> {
    const answer = await this.http.call(
      'POST',
      '',
      z.object({
        data: z.unknown().nullish(),
        errors: z
          .array(
            z.object({ message: z.string(), extensions: z.looseObject({ code: z.string().optional() }).optional() }),
          )
          .optional(),
      }),
      { query, variables },
    );
    const failure = answer.errors?.[0];
    if (failure) {
      if (/AUTHENTICATION|FORBIDDEN/i.test(failure.extensions?.code ?? '')) {
        throw notSignedIn(IssueTrackerKind.Linear, this.workspace, 'refused the API key');
      }
      if (/not found|entity not found/i.test(failure.message)) {
        throw new ApiError(404, ErrorCode.NotFound, 'Linear found no such issue or team');
      }
      throw new ApiError(502, ErrorCode.UpstreamFailed, `Linear answered: ${failure.message.slice(0, 300)}`);
    }
    const parsed = data.safeParse(answer.data);
    if (!parsed.success)
      throw new ApiError(502, ErrorCode.UpstreamFailed, 'Linear gave an answer the console cannot read');
    return parsed.data;
  }

  async list(search: IssueSearch): Promise<{ issues: Issue[]; next: string | null }> {
    const filter: Record<string, unknown> = {};
    if (this.team) filter.team = { key: { eq: this.team } };
    if (search.state === 'open') filter.state = { type: { nin: DONE_TYPES } };
    if (search.state === 'closed') filter.state = { type: { in: DONE_TYPES } };
    if (search.mine) filter.assignee = { isMe: { eq: true } };
    if (search.label) filter.labels = { some: { name: { eqIgnoreCase: search.label } } };
    if (search.text) filter.title = { containsIgnoreCase: search.text };
    const found = await this.gql(
      `query($filter: IssueFilter, $after: String) { issues(filter: $filter, first: ${PER_PAGE}, after: $after, orderBy: updatedAt) {
        nodes { ${FIELDS} } pageInfo { hasNextPage endCursor } } }`,
      { filter, after: search.cursor },
      z.object({
        issues: z.object({
          nodes: z.array(issueNode),
          pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullish() }),
        }),
      }),
    );
    const { nodes, pageInfo } = found.issues;
    return {
      issues: nodes.map((node) => toIssue(node)),
      next: pageInfo.hasNextPage ? (pageInfo.endCursor ?? null) : null,
    };
  }

  async get(key: string): Promise<IssueRead> {
    const found = await this.gql(
      `query($id: String!) { issue(id: $id) { ${FIELDS} comments(first: 100) { nodes { id body createdAt user { name } } } } }`,
      { id: key },
      z.object({ issue: issueNode.extend({ comments: z.object({ nodes: z.array(commentNode) }) }) }),
    );
    const comments = [...found.issue.comments.nodes].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return {
      issue: toIssue(found.issue, comments.length),
      body: found.issue.description ?? '',
      comments: comments.map(toComment),
    };
  }

  async create(input: NewIssue): Promise<Issue> {
    if (!this.team) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        'The Issue tracker address names no Linear team: set it to the team, such as https://linear.app/acme/team/ENG',
      );
    }
    const teams = await this.gql(
      'query($key: String!) { teams(filter: { key: { eq: $key } }) { nodes { id } } }',
      { key: this.team },
      z.object({ teams: z.object({ nodes: z.array(z.object({ id: z.string() })) }) }),
    );
    const teamId = teams.teams.nodes[0]?.id;
    if (!teamId) throw new ApiError(404, ErrorCode.NotFound, `Linear has no team ${this.team}`);
    const made = await this.gql(
      `mutation($input: IssueCreateInput!) { issueCreate(input: $input) { issue { ${FIELDS} } } }`,
      {
        input: {
          teamId,
          title: input.title,
          description: input.body,
          labelIds: await this.labelIds(input.labels),
          ...(input.assignees[0] ? { assigneeId: await this.userId(input.assignees[0]) } : {}),
        },
      },
      z.object({ issueCreate: z.object({ issue: issueNode }) }),
    );
    return toIssue(made.issueCreate.issue, 0);
  }

  async update(key: string, change: IssueChange): Promise<Issue> {
    const input: Record<string, unknown> = {};
    if (change.title !== undefined) input.title = change.title;
    if (change.body !== undefined) input.description = change.body;
    if (change.labels !== undefined) input.labelIds = await this.labelIds(change.labels);
    if (change.assignees !== undefined) {
      input.assigneeId = change.assignees[0] ? await this.userId(change.assignees[0]) : null;
    }
    if (change.state !== undefined) {
      const found = await this.gql(
        'query($id: String!) { issue(id: $id) { team { states { nodes { id type position } } } } }',
        { id: key },
        z.object({
          issue: z.object({
            team: z.object({
              states: z.object({
                nodes: z.array(z.object({ id: z.string(), type: z.string(), position: z.number() })),
              }),
            }),
          }),
        }),
      );
      const wanted = change.state === IssueState.Closed ? ['completed'] : ['unstarted', 'backlog'];
      const states = [...found.issue.team.states.nodes].sort((a, b) => a.position - b.position);
      const pick = wanted.map((type) => states.find((state) => state.type === type)).find(Boolean);
      if (!pick) throw new ApiError(409, ErrorCode.InvalidState, `Linear's team has no ${wanted[0]} state`);
      input.stateId = pick.id;
    }
    const made = await this.gql(
      `mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { issue { ${FIELDS} } } }`,
      { id: key, input },
      z.object({ issueUpdate: z.object({ issue: issueNode }) }),
    );
    return toIssue(made.issueUpdate.issue);
  }

  async comment(key: string, body: string): Promise<IssueComment> {
    const issue = await this.gql(
      'query($id: String!) { issue(id: $id) { id } }',
      { id: key },
      z.object({ issue: z.object({ id: z.string() }) }),
    );
    const made = await this.gql(
      'mutation($input: CommentCreateInput!) { commentCreate(input: $input) { comment { id body createdAt user { name } } } }',
      { input: { issueId: issue.issue.id, body } },
      z.object({ commentCreate: z.object({ comment: commentNode }) }),
    );
    return toComment(made.commentCreate.comment);
  }

  async labels(): Promise<string[]> {
    const found = await this.gql(
      'query { issueLabels(first: 250) { nodes { name } } }',
      {},
      z.object({ issueLabels: z.object({ nodes: z.array(z.object({ name: z.string() })) }) }),
    );
    return [...new Set(found.issueLabels.nodes.map((label) => label.name))];
  }

  private async labelIds(names: string[]): Promise<string[]> {
    if (names.length === 0) return [];
    const found = await this.gql(
      'query($names: [String!]) { issueLabels(filter: { name: { in: $names } }) { nodes { id } } }',
      { names },
      z.object({ issueLabels: z.object({ nodes: z.array(z.object({ id: z.string() })) }) }),
    );
    return found.issueLabels.nodes.map((label) => label.id);
  }

  private async userId(name: string): Promise<string> {
    const found = await this.gql(
      `query($name: String!) { users(filter: { or: [{ name: { eqIgnoreCase: $name } }, { displayName: { eqIgnoreCase: $name } }, { email: { eqIgnoreCase: $name } }] }) { nodes { id } } }`,
      { name },
      z.object({ users: z.object({ nodes: z.array(z.object({ id: z.string() })) }) }),
    );
    const id = found.users.nodes[0]?.id;
    if (!id) throw new ApiError(400, ErrorCode.ValidationFailed, `Linear knows no user ${name}`);
    return id;
  }
}
