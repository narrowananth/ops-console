import { tool } from '@anthropic-ai/claude-agent-sdk';
import { ErrorCode, isSnoozed } from '@ops-console/shared';
import { desc, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { repos, sessions } from '../db/schema';
import type { Store } from '../db/store';
import { CONSOLE_TOOLS_SERVER } from './console-tools-bridge';
import type { SessionGroups } from './session-groups';
import { type ToolResult, text } from './session-tools';

const named = (name: string) => `mcp__${CONSOLE_TOOLS_SERVER}__${name}`;

export const LIST_SESSION_GROUPS_TOOL = named('list_session_groups');
export const GROUP_SESSIONS_TOOL = named('group_sessions');
export const UNGROUP_SESSIONS_TOOL = named('ungroup_sessions');
export const EDIT_SESSION_GROUP_TOOL = named('edit_session_group');

/** The calls that change groups: each writes an Action Log row before it runs. */
export const SESSION_GROUP_WRITE_TOOLS: ReadonlySet<string> = new Set([
  GROUP_SESSIONS_TOOL,
  UNGROUP_SESSIONS_TOOL,
  EDIT_SESSION_GROUP_TOOL,
]);

const sessionIds = z.array(z.string().min(1)).min(1).max(100);
const icon = z.string().trim().min(1).max(16);

export const groupSessionsInputSchema = z.object({
  session_ids: sessionIds,
  /** A group to join or move into. */
  group_id: z.string().min(1).optional(),
  /** Or a group's name: the listed group of that name, else a new one. */
  name: z.string().trim().min(1).max(80).optional(),
  icon: icon.optional(),
});
export const ungroupSessionsInputSchema = z.object({ session_ids: sessionIds });
export const editSessionGroupInputSchema = z.object({
  group_id: z.string().min(1),
  name: z.string().trim().min(1).max(80).optional(),
  icon: icon.nullable().optional(),
});

/** How many ungrouped open Sessions `list_session_groups` names, newest first. */
const UNGROUPED_LISTED = 50;

/** What a run's group tools reach. */
export type SessionGroupToolsDeps = { groups: SessionGroups; store: Store };

/**
 * The console tools that let an agent read and change Session groups (t3code: "Agents can read each thread's group and
 * add or remove threads ... and choose an icon"). Offered only while groups are on.
 */
export function sessionGroupTools(deps: SessionGroupToolsDeps, sessionId: string) {
  const { groups, store } = deps;
  const answer = async (work: () => unknown, failure: string): Promise<ToolResult> => {
    try {
      return text(work());
    } catch (error) {
      const why = error instanceof ApiError ? error.message : failure;
      return { content: [{ type: 'text', text: why }], isError: true };
    }
  };
  return [
    tool(
      'list_session_groups',
      "Lists the Session groups in the operator's inbox, each with its Sessions (id, title, Repo, state, and whether settled or snoozed), then up to 50 open Sessions in no group, and this Session's own id and group. Groups keep Sessions with a shared goal together, across Repos.",
      {},
      () =>
        answer(() => {
          const now = Date.now();
          const repoNames = new Map(
            store.db
              .select({ id: repos.id, name: repos.name })
              .from(repos)
              .all()
              .map((row) => [row.id, row.name]),
          );
          const rows = store.db
            .select()
            .from(sessions)
            .where(isNull(sessions.archivedAt))
            .orderBy(desc(sessions.lastActiveAt))
            .all();
          const brief = (row: (typeof rows)[number]) => ({
            id: row.id,
            title: row.title,
            repo: row.repoId === null ? null : (repoNames.get(row.repoId) ?? null),
            state: row.state,
            settled: row.settledAt !== null,
            snoozed: isSnoozed({ snoozed_until: row.snoozedUntil }, now),
          });
          const own = rows.find((row) => row.id === sessionId);
          return {
            this_session: { id: sessionId, group_id: own?.groupId ?? null },
            groups: groups.list().map((group) => ({
              id: group.id,
              name: group.name,
              icon: group.icon,
              sessions: rows
                .filter((row) => row.groupId === group.id)
                .sort((a, b) => (a.groupOrder ?? 0) - (b.groupOrder ?? 0))
                .map(brief),
            })),
            ungrouped: rows
              .filter((row) => row.groupId === null && row.settledAt === null)
              .slice(0, UNGROUPED_LISTED)
              .map(brief),
          };
        }, 'the groups could not be read'),
    ),
    tool(
      'group_sessions',
      'Adds Sessions to a Session group, or moves them from the group they are in. Give the Session ids, and either the group_id of a listed group or a name: a name joins the open group of that name, else makes a new group (with icon, an emoji, if you give one). They go last in the group.',
      groupSessionsInputSchema.shape,
      (args) =>
        answer(() => {
          if ((args.group_id === undefined) === (args.name === undefined)) {
            throw new ApiError(400, ErrorCode.ValidationFailed, 'Give either group_id or name, not both.');
          }
          const group =
            args.group_id !== undefined
              ? groups.join(args.session_ids, { groupId: args.group_id })
              : groups.join(args.session_ids, { name: args.name ?? '', icon: args.icon ?? null });
          return { group: { id: group.id, name: group.name, icon: group.icon, sessions: group.sessions } };
        }, 'the Sessions did not join the group'),
    ),
    tool(
      'ungroup_sessions',
      'Takes Sessions out of their Session group. A group left with no Session goes.',
      ungroupSessionsInputSchema.shape,
      (args) =>
        answer(() => {
          groups.leave(args.session_ids);
          return { ungrouped: args.session_ids };
        }, 'the Sessions did not leave their group'),
    ),
    tool(
      'edit_session_group',
      'Renames a Session group, or sets its icon (an emoji or a short mark; null removes it).',
      editSessionGroupInputSchema.shape,
      (args) =>
        answer(() => {
          const group = groups.update(args.group_id, {
            ...(args.name !== undefined ? { name: args.name } : {}),
            ...(args.icon !== undefined ? { icon: args.icon } : {}),
          });
          return { group: { id: group.id, name: group.name, icon: group.icon } };
        }, 'the group did not change'),
    ),
  ];
}
