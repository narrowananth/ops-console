import { isSnoozed, RunOutcome, type Session } from '@ops-console/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import { useLiveEvent } from '../lib/live';
import { queryKeys } from '../lib/queries';
import { openSessionId } from './coordinator';
import { STATUS_TEXT, useLiveRegion } from './live-region';

/** What a run's end sounds like: done, failed or stopped; null for a turn a job ran, which ends quietly. */
function outcomeText(outcome: RunOutcome | null, status: 'done' | 'failed', quiet: boolean): string | null {
  if (outcome === RunOutcome.Stopped || outcome === RunOutcome.Paused) return STATUS_TEXT.stopped;
  if (status === 'failed') return STATUS_TEXT.failed;
  return quiet ? null : STATUS_TEXT.done;
}

/**
 * Speaks what happens in Sessions other than the open one, for the life of the page: a Session that comes to need the
 * operator, and each run's end, as "Needs approval: Fix the cart". Snoozed and archived Sessions stay quiet. The region
 * lives outside the sidebar, which goes inert when folded.
 */
export function BackgroundSessionAnnouncer() {
  const client = useQueryClient();
  const region = useLiveRegion();
  const said = useRef(new Set<string>()).current;
  const queued = useRef<string[]>([]);

  const say = (sessionId: string, key: string, status: string) => {
    if (sessionId === openSessionId() || said.has(key)) return;
    said.add(key);
    const session = client.getQueryData<Session[]>(queryKeys.sessions)?.find((one) => one.id === sessionId);
    if (session && (session.archived_at !== null || isSnoozed(session, Date.now()))) return;
    queued.current.push(`${status}: ${session?.title || 'Session'}`);
    // Events of one moment are read as one line: a second write would replace the first unheard.
    if (queued.current.length === 1) {
      queueMicrotask(() => {
        region.announce(queued.current.join('. '));
        queued.current = [];
      });
    }
  };

  useLiveEvent((event) => {
    switch (event.event) {
      case 'approval.requested':
        if (event.data.session_id !== null) {
          say(event.data.session_id, `approval:${event.data.approval_id}`, STATUS_TEXT.approval);
        }
        return;
      case 'question.asked':
      case 'secret.requested':
        say(event.data.session_id, `input:${event.data.request_id}`, STATUS_TEXT.input);
        return;
      case 'session.finished': {
        const text = outcomeText(event.data.outcome, event.data.status, event.data.started_by === 'console');
        if (text !== null) say(event.data.session_id, `end:${event.data.message_id}`, text);
        return;
      }
    }
  });

  // No role="status": Orca maps it to a status bar in Chromium and drops its updates.
  return <div ref={region.attach} aria-live="polite" data-testid="background-announcer" className="sr-only" />;
}
