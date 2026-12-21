import { SessionState } from '@ops-console/shared';
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { desktopBridge } from '../lib/desktop';
import { useRepoSessions, useRepos } from '../lib/queries';
import { STATUS_TEXT } from './live-region';
import { useScreenReaderWindowTitle } from './settings';

export const APP_NAME = import.meta.env.DEV ? 'Ops Console (dev)' : 'Ops Console';

/**
 * The window title, as t3code's: the Repo and Session when one is open, else the app. With the screen reader title on
 * it leads with the Session's status, then the Session, then the Repo, since a screen reader reads from the start. A
 * browser tab adds the app's name; the desktop app's window needs none.
 */
export function resolveWindowTitle(input: {
  repoTitle: string | null;
  sessionTitle: string | null;
  screenReader?: { status: string | null };
  desktop: boolean;
}): string {
  const session = input.sessionTitle?.trim() ?? '';
  const status = input.screenReader?.status;
  if (session === '') return status ? `${status}: ${APP_NAME}` : APP_NAME;
  const repo = input.repoTitle?.trim() ?? '';
  const context = repo === '' ? session : input.screenReader ? `${session} - ${repo}` : `${repo} / ${session}`;
  const title = status ? `${status}: ${context}` : context;
  return input.desktop ? title : `${title} - ${APP_NAME}`;
}

/** What the title says of a Session: it needs approval or input, or works; nothing at rest. */
function statusOf(state: SessionState): string | null {
  switch (state) {
    case SessionState.WaitingApproval:
      return STATUS_TEXT.approval;
    case SessionState.WaitingInput:
      return STATUS_TEXT.input;
    case SessionState.Working:
      return STATUS_TEXT.working;
    default:
      return null;
  }
}

/** Keeps the window title on the open Session: the one on the Sessions page, or `sessionId` in a Session's window. */
export function useWindowTitle(sessionId?: string): void {
  const location = useLocation();
  const open =
    sessionId ??
    (location.pathname === '/sessions' ? new URLSearchParams(location.search).get('session') : null) ??
    null;
  const [screenReader] = useScreenReaderWindowTitle();
  const session = useRepoSessions().data?.find((one) => one.id === open);
  const repos = useRepos().data?.data;
  const repo = session?.repo_id ? repos?.find((one) => one.id === session.repo_id) : undefined;
  const title = resolveWindowTitle({
    // A Session outside a Repo has no Repo name to show.
    repoTitle: session ? (session.repo_id ? (repo?.name ?? null) : 'No Repo') : null,
    sessionTitle: session?.title ?? null,
    ...(screenReader && { screenReader: { status: session ? statusOf(session.state) : null } }),
    desktop: desktopBridge() !== null,
  });
  useEffect(() => {
    if (document.title !== title) document.title = title;
  }, [title]);
}
