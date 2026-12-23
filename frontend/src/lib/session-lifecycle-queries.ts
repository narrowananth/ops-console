import {
  SESSION_LIFECYCLE_DEFAULTS,
  type Session,
  type SessionLifecycleSetting,
  type SessionPatch,
  sessionLifecycleSettingSchema,
  sessionSchema,
} from '@ops-console/shared';
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiSend } from './api';
import { queryKeys } from './queries';

/** Under `sessions`, so a `session.updated` event reads it again. */
const ARCHIVED = [...queryKeys.sessions, 'archived'] as const;
const LIFECYCLE_SETTING = [...queryKeys.settings, 'session-lifecycle'] as const;

/** One lifecycle route and its body (docs/specs/session-lifecycle.md). */
export type LifecycleCall =
  | { action: 'pin'; order?: number | null }
  | { action: 'unpin' | 'settle' | 'unsettle' | 'archive' | 'unarchive' }
  | { action: 'read' | 'unread' }
  | { action: 'order'; after_id: string | null }
  | { action: 'order'; order: number }
  | { action: 'auto_settle'; on: boolean };

const sessionBody = z.object({ data: sessionSchema });

/** Sends one lifecycle call and answers the Session as it now stands. */
export function sendLifecycle(id: string, call: LifecycleCall): Promise<Session> {
  const { action, ...rest } = call;
  if (action === 'auto_settle') {
    const patch: SessionPatch = { auto_settle: (call as { on: boolean }).on };
    return apiSend('PATCH', `/sessions/${id}`, patch, sessionBody).then((body) => body.data);
  }
  const body = action === 'pin' || action === 'order' ? rest : undefined;
  return apiSend('POST', `/sessions/${id}/${action}`, body, sessionBody).then((answer) => answer.data);
}

/**
 * Puts the Session as the daemon answered it into the inbox's list: an archived one leaves it, an unarchived one joins
 * it. The `session.updated` event reads the list again after.
 */
export function useApplySession() {
  const client = useQueryClient();
  return (session: Session) => {
    client.setQueryData<Session[]>(queryKeys.sessions, (list) => {
      if (list === undefined) return list;
      const others = list.filter((one) => one.id !== session.id);
      return session.archived_at === null ? [session, ...others] : others;
    });
    void client.invalidateQueries({ queryKey: queryKeys.sessions });
  };
}

/** A lifecycle call on one Session, its answer written into the list. */
export function useLifecycle() {
  const apply = useApplySession();
  return useMutation({
    mutationFn: ({ id, call }: { id: string; call: LifecycleCall }) => sendLifecycle(id, call),
    onSuccess: apply,
  });
}

/** How many archived Sessions one read of the Archive brings. */
export const ARCHIVE_PAGE = 100;

/**
 * Settings › Archive: every archived Session of every kind, newest archived first, a page at a time. `q` searches the
 * title, the branch and the Repo's name on the daemon, so a match past the first page is found too.
 */
export function useArchivedSessions(q: string) {
  return useInfiniteQuery({
    queryKey: [...ARCHIVED, q],
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams({ archived: 'true', limit: String(ARCHIVE_PAGE) });
      if (q) query.set('q', q);
      if (pageParam !== null) query.set('cursor', pageParam);
      return apiGet(
        `/sessions?${query}`,
        z.object({ data: z.array(sessionSchema), meta: z.object({ next_cursor: z.string().nullable() }) }),
      );
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.meta.next_cursor,
    placeholderData: keepPreviousData,
  });
}

/** The auto-settle rules; the defaults until the daemon answers, or when it sends none. */
export function useSessionLifecycleSetting() {
  return useQuery({
    queryKey: LIFECYCLE_SETTING,
    queryFn: () =>
      apiGet(
        '/settings',
        z.object({ data: z.object({ session_lifecycle: sessionLifecycleSettingSchema.optional() }) }),
      ).then((body) => body.data.session_lifecycle ?? SESSION_LIFECYCLE_DEFAULTS),
  });
}

/** Saves the whole setting; the page shows the change at once and the answer settles it. */
export function usePatchSessionLifecycle() {
  const client = useQueryClient();
  return useMutation({
    mutationKey: ['patch-session-lifecycle'],
    scope: { id: 'patch-session-lifecycle' },
    mutationFn: (setting: SessionLifecycleSetting) =>
      apiSend('PATCH', '/settings', { session_lifecycle: setting }, z.unknown()),
    onMutate: async (setting) => {
      await client.cancelQueries({ queryKey: LIFECYCLE_SETTING });
      const previous = client.getQueryData<SessionLifecycleSetting>(LIFECYCLE_SETTING);
      client.setQueryData(LIFECYCLE_SETTING, setting);
      return { previous };
    },
    onError: (_error, _setting, context) => {
      if (context?.previous) client.setQueryData(LIFECYCLE_SETTING, context.previous);
    },
    onSettled: () => void client.invalidateQueries({ queryKey: LIFECYCLE_SETTING }),
  });
}
