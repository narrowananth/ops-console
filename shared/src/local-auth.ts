import { z } from 'zod';

/** A Media ticket answers GETs of its path this long. */
export const MEDIA_TICKET_TTL_MS = 5 * 60_000;
/** The query parameter a Media ticket rides in. */
export const MEDIA_TICKET_PARAM = 'media_ticket';

export const createMediaTicketSchema = z.object({
  /** A GET path under `/api`, as `/api/sessions/s_1/outputs/clip.mp4`. */
  path: z
    .string()
    .max(2000)
    .regex(/^\/api\/[^?#]*$/, 'a path under /api, without a query'),
});
export const mediaTicketSchema = z.object({ ticket: z.string(), expires_at: z.string() });
export type MediaTicket = z.infer<typeof mediaTicketSchema>;

/** Whether a hostname names the machine it is read on. */
export function isLoopbackHost(hostname: string): boolean {
  const bare = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return bare === 'localhost' || bare === '::1' || /^127\.\d+\.\d+\.\d+$/.test(bare);
}
