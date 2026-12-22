import { MEDIA_TICKET_PARAM, mediaTicketSchema } from '@ops-console/shared';
import { useCallback, useEffect, useState } from 'react';
import { z } from 'zod';
import { apiSend } from './api';

/** The daemon address `path` (as `/sessions/s_1/outputs/clip.mp4`) with a Media ticket for it, for a `<video>` src. */
async function ticketed(path: string): Promise<string> {
  const full = `/api${path}`;
  const { data } = await apiSend('POST', '/media-tickets', { path: full }, z.object({ data: mediaTicketSchema }));
  return `${full}?${MEDIA_TICKET_PARAM}=${encodeURIComponent(data.ticket)}`;
}

/**
 * A URL a `<video>` or `<audio>` element streams a daemon file from, seeking with range requests and never loading it
 * whole. The element sends no header, so the URL carries a Media ticket, good for 5 minutes. `renew` asks for a fresh
 * one, for when the element stops on an expired ticket partway through.
 */
export function useMediaUrl(path: string | null): { url: string | null; error: string | null; renew: () => void } {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (path === null) return;
    let live = true;
    void round;
    ticketed(path).then(
      (next) => live && setUrl(next),
      (failure: unknown) => live && setError(failure instanceof Error ? failure.message : String(failure)),
    );
    return () => {
      live = false;
    };
  }, [path, round]);
  const renew = useCallback(() => setRound((at) => at + 1), []);
  return { url, error, renew };
}
