import type { Message } from '@ops-console/shared';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { readStored, writeStored } from '../lib/remember';

/**
 * The visit watermark (t3code `ThreadVisitWatermark`): per browser, the newest message time the operator saw in each
 * Session. Opening the Session again draws "New since your last visit" above the first agent message that came or
 * finished after it. Times are the daemon's, so the browser's clock plays no part.
 */

const key = (sessionId: string) => `session-visit:${sessionId}`;
const visitSchema = z.string();

/** When a message last changed for the reader: when its turn ended, or when it began while it runs. */
const stamp = (message: Message) => message.ended_at ?? message.created_at;

/** The newest stamp of `messages`; '' for none. ISO times sort as text. */
export function newestStamp(messages: readonly Message[]): string {
  let newest = '';
  for (const message of messages) if (stamp(message) > newest) newest = stamp(message);
  return newest;
}

/** The first agent message newer than `seen`, the one the marker goes above; null for none or a first visit. */
export function firstNewMessage(messages: readonly Message[], seen: string): string | null {
  if (seen === '') return null;
  return messages.find((message) => message.role === 'agent' && stamp(message) > seen)?.id ?? null;
}

const viewed = () => document.visibilityState === 'visible' && document.hasFocus();

/**
 * The id of the message the marker goes above in `sessionId`'s conversation, or null. It is picked once, when the
 * Session's messages first show, from what the operator saw last time, so it stays put for the visit and a reply to a
 * message sent now gets none. While the page is in view the watermark moves to the newest message; messages that came
 * while the page was hidden or unfocused move the marker to the first of them.
 */
export function useVisitMarker(sessionId: string, messages: readonly Message[] | undefined): string | null {
  const [marker, setMarker] = useState<{ sessionId: string; id: string | null } | null>(null);
  const newest = messages ? newestStamp(messages) : '';
  const latest = useRef(messages);
  latest.current = messages;
  // A message came while the page was hidden or unfocused.
  const missed = useRef(false);
  const picked = marker?.sessionId === sessionId;

  useEffect(() => {
    if (newest === '' || !latest.current) return;
    if (!picked) {
      missed.current = false;
      setMarker({ sessionId, id: firstNewMessage(latest.current, readStored(key(sessionId), visitSchema, '')) });
    }
    const mark = () => {
      const stored = readStored(key(sessionId), visitSchema, '');
      if (stored >= newest) return;
      if (!viewed()) {
        missed.current = true;
        return;
      }
      if (missed.current && latest.current) {
        const id = firstNewMessage(latest.current, stored);
        if (id) setMarker({ sessionId, id });
      }
      missed.current = false;
      writeStored(key(sessionId), newest, '');
    };
    mark();
    window.addEventListener('focus', mark);
    document.addEventListener('visibilitychange', mark);
    return () => {
      window.removeEventListener('focus', mark);
      document.removeEventListener('visibilitychange', mark);
    };
  }, [sessionId, newest, picked]);

  return marker?.sessionId === sessionId ? marker.id : null;
}
