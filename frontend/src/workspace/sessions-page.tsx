import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { usePopOuts } from '../browser/use-pop-outs';
import { Button } from '../components/ui/button';
import { Empty } from '../components/ui/empty';
import { queryKeys, useNeedsYouCount } from '../lib/queries';
import { useAddress } from '../lib/remember';
import { OpenSessionAnnouncer } from '../notifications/open-session-announcer';
import { usePromptLinks } from '../palette/prompt-links';
import { sessionWindowPath } from './links';
import { ListPage, SessionsIcon } from './list-page';
import { useVisitSession } from './session-navigation';
import { SessionView } from './session-view';
import { SessionsPane } from './sessions-pane';

/** The Sessions inbox on the left, the picked Session on the right. The pick lives in the address. */
export function SessionsPage() {
  const [address, setAddress] = useAddress('session', 'message');
  const sessionId = address.session;
  useVisitSession(sessionId);
  const promptLinkDialog = usePromptLinks();
  const waiting = useNeedsYouCount();
  // Sessions shown in a window of their own: one window per Session, and this page steps aside until it closes.
  const windows = usePopOuts('ops-console-session-');
  const [refused, setRefused] = useState(false);
  // A window can delete its Session, which no event reports: the list is read again when one comes back.
  const client = useQueryClient();
  const before = useRef(windows.out);
  useEffect(() => {
    const returned = [...before.current].some((id) => !windows.out.has(id));
    before.current = windows.out;
    if (returned) void client.invalidateQueries({ queryKey: queryKeys.sessions });
  }, [windows.out, client]);
  const popOut = (id: string) => {
    setRefused(!windows.open(id, sessionWindowPath(id)));
  };
  let body: React.ReactNode;
  if (!sessionId) body = <Empty>Pick a Session, or start one on a branch.</Empty>;
  else if (windows.out.has(sessionId)) {
    body = <InWindow onShow={() => windows.show(sessionId)} onBringBack={() => windows.bringBack(sessionId)} />;
  } else {
    body = (
      <>
        {refused && (
          <p role="alert" className="m-0 px-6 py-1.5 text-xs text-accent-700">
            The browser blocked the window. Allow pop-ups for this page.
          </p>
        )}
        <SessionView
          key={sessionId}
          id={sessionId}
          onGone={() => setAddress({ session: null }, { replace: true })}
          onPopOut={() => popOut(sessionId)}
        />
        {/* Its own key: two siblings sharing one key make React keep stale copies of the Session view. */}
        <OpenSessionAnnouncer key={`announce:${sessionId}`} sessionId={sessionId} />
      </>
    );
  }
  return (
    <ListPage
      page="sessions"
      title="Sessions"
      tip="Your conversations with the agent, grouped by Repo"
      icon={<SessionsIcon />}
      badge={waiting}
      list={
        <SessionsPane
          selected={sessionId}
          onSelect={(id) => setAddress({ session: id, message: null })}
          onPopOut={(id) => {
            setAddress({ session: id, message: null });
            popOut(id);
          }}
        />
      }
    >
      {body}
      {promptLinkDialog}
    </ListPage>
  );
}

/** What the page shows for a Session that sits in a window: one place to type into it. */
function InWindow({ onShow, onBringBack }: { onShow: () => void; onBringBack: () => void }) {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center gap-2.5 bg-card px-8 text-center">
      <h4 className="m-0 text-base font-semibold">This Session is open in its own window.</h4>
      <p className="m-0 max-w-sm text-[13px] text-neutral-700">Closing the window brings it back here.</p>
      <div className="flex gap-2">
        <Button variant="primary" onClick={onShow}>
          Show the window
        </Button>
        <Button onClick={onBringBack}>Bring it back</Button>
      </div>
    </div>
  );
}
