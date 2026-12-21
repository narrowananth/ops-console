import { useEffect, useState } from 'react';
import { Empty } from '../components/ui/empty';
import { useKeybindingDispatch } from '../keybindings/commands';
import { useLiveEvents } from '../lib/live';
import { useRepoSessions } from '../lib/queries';
import { SessionView } from './session-view';

/**
 * One Session in a window of its own, at `/session-window/:sessionId`: the Session's page without the sidebar or the
 * Sessions list. The window is one more client of the daemon, kept live by its own socket, so both windows always show
 * the same Session; the page that opened it steps aside until it closes.
 */
export function SessionWindow({ sessionId }: { sessionId: string }) {
  useLiveEvents();
  useKeybindingDispatch();
  const sessions = useRepoSessions();
  const title = sessions.data?.find((one) => one.id === sessionId)?.title;
  const [gone, setGone] = useState(false);

  useEffect(() => {
    document.title = title || 'Ops Console Session';
  }, [title]);

  if (gone) return <Empty>This Session was deleted.</Empty>;
  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col">
      <SessionView id={sessionId} onGone={() => setGone(true)} />
    </main>
  );
}
