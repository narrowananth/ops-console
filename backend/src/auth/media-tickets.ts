import { createHash, randomBytes } from 'node:crypto';
import { Body, Controller, Inject, Post } from '@nestjs/common';
import { createMediaTicketSchema, MEDIA_TICKET_TTL_MS, type MediaTicket } from '@ops-console/shared';
import { parseInput } from '../common/errors';

const key = (secret: string) => createHash('sha256').update(secret).digest('hex');

/**
 * Media tickets: for an element that loads a URL itself and sends no header, as `<video>`. Each answers GETs of one
 * path for 5 minutes, any number of times, since a video seeks with many range requests. In memory.
 */
export class MediaTickets {
  private readonly tickets = new Map<string, { path: string; expiresAt: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  issue(path: string): { ticket: string; expiresAt: number } {
    const now = this.now();
    for (const [k, held] of this.tickets) if (held.expiresAt <= now) this.tickets.delete(k);
    const ticket = randomBytes(32).toString('base64url');
    const expiresAt = now + MEDIA_TICKET_TTL_MS;
    this.tickets.set(key(ticket), { path, expiresAt });
    return { ticket, expiresAt };
  }

  /** Whether a ticket was issued for `path` and still holds. */
  admits(ticket: string, path: string): boolean {
    const held = this.tickets.get(key(ticket));
    return held !== undefined && held.path === path && held.expiresAt > this.now();
  }
}

@Controller()
export class MediaTicketsController {
  constructor(@Inject(MediaTickets) private readonly media: MediaTickets) {}

  /** A ticket a `<video>` or `<audio>` element loads one GET path with, since it sends no header. */
  @Post('media-tickets')
  mediaTicket(@Body() body: unknown): { data: MediaTicket } {
    const { path } = parseInput(createMediaTicketSchema, body, 'body');
    const issued = this.media.issue(path);
    return { data: { ticket: issued.ticket, expires_at: new Date(issued.expiresAt).toISOString() } };
  }
}
