import { tool } from '@anthropic-ai/claude-agent-sdk';
import { and, desc, inArray, isNotNull, isNull, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';
import { repos, sessions } from '../db/schema';
import type { Store } from '../db/store';
import { unreadOf } from './sessions.service';

export const LIST_SESSIONS_TOOL = 'list_sessions';

export const listSessionsInputSchema = z.object({
  archived: z
    .boolean()
    .optional()
    .describe('True lists only archived Sessions; left out or false lists the ones in the inbox.'),
  repo: z.string().min(1).optional().describe("Only the Sessions of this Repo, by the Repo's name."),
  query: z.string().min(1).optional().describe('Only the Sessions whose title or branch holds this text.'),
  limit: z.number().int().min(1).max(100).optional().describe('How many to list, 1 to 100; 30 by default.'),
});

export type ListSessionsInput = z.infer<typeof listSessionsInputSchema>;

/** One Session as `list_sessions` gives it. */
export type ListedSession = {
  id: string;
  title: string;
  repo: string | null;
  branch: string | null;
  state: string;
  unread: boolean;
  settled: boolean;
  archived_at: string | null;
  last_active_at: string;
};

/** The Sessions newest first, as the inbox or Settings › Archive holds them. */
export function listSessions(store: Store, input: ListSessionsInput): ListedSession[] {
  const names = new Map(
    store.db
      .select({ id: repos.id, name: repos.name })
      .from(repos)
      .all()
      .map((row) => [row.id, row.name]),
  );
  const where: SQL[] = [input.archived ? isNotNull(sessions.archivedAt) : isNull(sessions.archivedAt)];
  // Side chats list with the Session they ask beside, never alone.
  where.push(isNull(sessions.sideChatOf));
  if (input.query !== undefined) {
    const needle = input.query.toLowerCase();
    where.push(
      sql`(instr(lower(${sessions.title}), ${needle}) > 0 OR instr(lower(coalesce(${sessions.branch}, '')), ${needle}) > 0)`,
    );
  }
  if (input.repo !== undefined) {
    const wanted = input.repo.trim().toLowerCase();
    const ids = [...names].filter(([, name]) => name.toLowerCase() === wanted).map(([id]) => id);
    if (ids.length === 0) return [];
    where.push(inArray(sessions.repoId, ids));
  }
  return store.db
    .select()
    .from(sessions)
    .where(and(...where))
    .orderBy(desc(sessions.lastActiveAt))
    .limit(input.limit ?? 30)
    .all()
    .map((row) => ({
      id: row.id,
      title: row.title,
      repo: row.repoId === null ? null : (names.get(row.repoId) ?? null),
      branch: row.branch,
      state: row.state,
      unread: unreadOf(row),
      settled: row.settledAt !== null,
      archived_at: row.archivedAt,
      last_active_at: row.lastActiveAt,
    }));
}

/**
 * `list_sessions`: the operator's Sessions, archived ones on asking, so an agent can find one and read it with
 * `read_session` (t3code: agents list archived threads).
 */
export function listSessionsTool(store: Store) {
  return tool(
    LIST_SESSIONS_TOOL,
    "Lists the operator's Sessions, newest first, each with its id, title, Repo, branch, state, unread and settled marks. Give archived: true to list the archived ones instead, repo to keep one Repo's, query to match a title or branch, limit for how many (30 by default). Read one with read_session and its id.",
    listSessionsInputSchema.shape,
    async (input) => {
      const listed = listSessions(store, input);
      return { content: [{ type: 'text' as const, text: JSON.stringify({ sessions: listed }) }] };
    },
  );
}
