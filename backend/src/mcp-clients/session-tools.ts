import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  MESSAGE_MAX_CHARS,
  MILESTONE_PAGE_MAX,
  Scope,
  type Session,
  SessionKind,
} from '@ops-console/shared';
import { and, eq, isNull, or } from 'drizzle-orm';
import { z } from 'zod';
import { readSessionInputSchema } from '../agent/read-session-tool';
import { AgentRuntime } from '../agent/runtime';
import { SessionKinds } from '../agent/session-kinds';
import { SessionsService } from '../agent/sessions.service';
import { ApiError } from '../common/errors';
import { repos } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { Milestones } from './milestones';

/** One tool an MCP client calls on `/mcp` (docs/specs/mcp-policy.md). */
export type SessionTool = {
  name: string;
  description: string;
  input: z.ZodObject;
  /** What a Device token needs on the Remote port. */
  scope: Scope;
  call(input: never): Promise<unknown> | unknown;
};

const text = z
  .string()
  .trim()
  .min(1)
  .max(MESSAGE_MAX_CHARS)
  .describe('The message, as the operator would type it; a slash command such as /compact runs as one.');

const listInput = z.strictObject({
  q: z.string().min(1).optional().describe('Words in the title to look for.'),
  archived: z.boolean().optional().describe('True lists archived Sessions instead, newest archived first.'),
  cursor: z.string().min(1).optional().describe('The next_cursor of the page before.'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('How many Sessions a page lists, 1 to 100; 20 by default.'),
});

const readInput = readSessionInputSchema.extend({
  session_id: z.string().min(1).describe('The Session to read, by the id list_sessions gives.'),
});

const startInput = z.strictObject({
  text,
  repo: z
    .string()
    .min(1)
    .optional()
    .describe('The Repo to work in, by name or id; leave out for a Session with a folder of its own.'),
  branch: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("The branch to work on; the Repo's default branch when left out."),
  title: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe('A title; the console names it from the message otherwise.'),
});

const sendInput = z.strictObject({ session_id: z.string().min(1).describe('The Session, by its id.'), text });

const milestonesInput = z.strictObject({
  after: z
    .string()
    .min(1)
    .optional()
    .describe('The next_cursor get_milestones gave last; leave out to start at the oldest kept.'),
  limit: z.number().int().min(1).max(MILESTONE_PAGE_MAX).optional().describe('How many to return; 50 by default.'),
});

const searchInput = z.strictObject({
  query: z.string().min(1).describe('Words naming what the tool should do, such as "start a session".'),
});

/** The short form `list_sessions` gives: enough to pick one and read it. */
function summary(session: Session) {
  return {
    id: session.id,
    title: session.title,
    kind: session.kind,
    state: session.state,
    repo_id: session.repo_id,
    branch: session.branch,
    last_message_preview: session.last_message_preview,
    last_error: session.last_error,
    last_active_at: session.last_active_at,
    archived_at: session.archived_at,
  };
}

/**
 * The six tools an MCP client reaches the console's Sessions with. They run as the operator would: a message goes
 * through the same commands and runs, under the Session's Access mode and the Access ceiling.
 */
@Injectable()
export class SessionTools {
  readonly tools: SessionTool[];

  constructor(
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
    @Inject(SessionKinds) private readonly kinds: SessionKinds,
    @Inject(Milestones) private readonly milestones: Milestones,
    @Inject(STORE) private readonly store: Store,
  ) {
    this.tools = [
      tool(
        'list_sessions',
        "Lists the console's Sessions, last active first, with each one's id, title, state, Repo and branch. Give archived: true for archived ones, q to search titles, cursor for the next page.",
        listInput,
        Scope.Read,
        (input) => {
          const page = this.sessions.list({
            limit: input.limit ?? 20,
            ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
            ...(input.q === undefined ? {} : { q: input.q }),
            ...(input.archived ? { archived: 'true' as const } : {}),
          });
          return { sessions: page.data.map(summary), next_cursor: page.meta.next_cursor };
        },
      ),
      tool(
        'read_session',
        "Reads a Session's conversation, every agent's turns in time order, as its page shows them: a page of items from the oldest, or one item by item_id. Give after to page on and text_offset to continue a long item. Secrets come back masked.",
        readInput,
        Scope.Read,
        async ({ session_id, ...input }) => this.runtime.readSession(session_id, input),
      ),
      tool(
        'start_session',
        "Starts a Session and sends its first message. Give repo (a name or id) to work in that Repo, on its default branch unless branch names another; leave repo out for a Session with a folder of its own. Returns the new Session's id; poll get_milestones or read_session to follow it.",
        startInput,
        Scope.Sessions,
        async (input) => {
          const session = await this.start(input.repo, input.branch, input.title);
          const sent = await this.runtime.sendOperator(session.id, input.text);
          return { session_id: session.id, message_id: sent.message_id };
        },
      ),
      tool(
        'send_message',
        'Sends a message to a Session as the operator would, a slash command included. A Session that is working queues it after the current run.',
        sendInput,
        Scope.Sessions,
        async (input) => {
          const sent = await this.runtime.sendOperator(input.session_id, input.text);
          return { session_id: input.session_id, message_id: sent.message_id };
        },
      ),
      tool(
        'get_milestones',
        'Catches up on what happened while away: each Session run that ended (done, failed, stopped, rate_limited) and each Session that waits for the operator (approval, question, secret), oldest first. Pass the next_cursor from the call before as after. reset: true means the cursor was too old or from before a restart; read the Sessions again.',
        milestonesInput,
        Scope.Read,
        (input) => {
          const page = this.milestones.after(input.after, input.limit ?? 50);
          return { milestones: page.data, next_cursor: page.meta.next_cursor, reset: page.meta.reset };
        },
      ),
      tool(
        'tool_search',
        "Finds the console's tools by words and returns each match's name, description and input schema. Call a tool it finds by its name.",
        searchInput,
        Scope.Read,
        (input) => ({ tools: this.search(input.query) }),
      ),
    ];
  }

  find(name: string): SessionTool | undefined {
    return this.tools.find((one) => one.name === name);
  }

  /** Tools whose name or description holds any of the words, best match first; every tool for a query of none. */
  search(query: string): { name: string; description: string; input_schema: unknown }[] {
    const words = query
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length > 1);
    const scored = this.tools
      .map((one) => {
        const haystack = `${one.name.replaceAll('_', ' ')} ${one.description}`.toLowerCase();
        return { one, score: words.filter((word) => haystack.includes(word)).length };
      })
      .filter(({ score }) => words.length === 0 || score > 0)
      .sort((a, b) => b.score - a.score);
    return scored.map(({ one }) => ({ name: one.name, description: one.description, input_schema: inputSchema(one) }));
  }

  private async start(
    repo: string | undefined,
    branch: string | undefined,
    title: string | undefined,
  ): Promise<Session> {
    if (repo === undefined) {
      const create = this.kinds.get(SessionKind.Anonymous)?.create;
      if (!create)
        throw new ApiError(409, ErrorCode.InvalidState, 'This console cannot start a Session without a Repo.');
      return create({ kind: SessionKind.Anonymous, ...(title === undefined ? {} : { title }) });
    }
    const found = this.store.db
      .select({ id: repos.id, defaultBranch: repos.defaultBranch })
      .from(repos)
      .where(and(isNull(repos.removedAt), or(eq(repos.id, repo), eq(repos.name, repo))))
      .get();
    if (!found) throw new ApiError(404, ErrorCode.NotFound, `No Repo named ${repo} in the console.`);
    const create = this.kinds.get(SessionKind.Repo)?.create;
    if (!create) throw new ApiError(409, ErrorCode.InvalidState, 'This console cannot start a Session in a Repo.');
    const made = await create({ repo_id: found.id, branch: branch ?? found.defaultBranch });
    return title === undefined ? made : this.sessions.view(this.sessions.update(made.id, { title }));
  }
}

function tool<S extends z.ZodObject>(
  name: string,
  description: string,
  input: S,
  scope: Scope,
  call: (input: z.infer<S>) => Promise<unknown> | unknown,
): SessionTool {
  return { name, description, input, scope, call: call as (input: never) => unknown };
}

/** A tool's input as JSON Schema, as `tools/list` and `tool_search` give it. */
export function inputSchema(one: SessionTool): Record<string, unknown> {
  const { $schema: _schema, ...schema } = z.toJSONSchema(one.input, { io: 'input' }) as Record<string, unknown>;
  return schema;
}
