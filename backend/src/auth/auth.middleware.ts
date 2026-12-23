import { Inject, Injectable, type NestMiddleware } from '@nestjs/common';
import { ErrorCode, MEDIA_TICKET_PARAM } from '@ops-console/shared';
import type { NextFunction, Request, Response } from 'express';
import { ApiError } from '../common/errors';
import { SESSION, type Session } from '../common/session';
import { MediaTickets } from './media-tickets';

/**
 * Every `/api` request needs `Authorization: Bearer <session token>` (ADR 0003). A GET may carry a Media ticket in
 * place of the header. A middleware, not a guard, so an unknown path without the token is refused before routing can
 * answer `not_found`.
 */
@Injectable()
export class AuthMiddleware implements NestMiddleware {
  constructor(
    @Inject(SESSION) private readonly session: Session,
    @Inject(MediaTickets) private readonly media: MediaTickets,
  ) {}

  use(request: Request, _response: Response, next: NextFunction): void {
    const header = request.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : undefined;
    if (this.session.accepts(token) || this.byMediaTicket(request)) {
      next();
      return;
    }
    throw new ApiError(401, ErrorCode.Unauthorized, 'Missing or wrong session token. Run `ops-console open`.');
  }

  private byMediaTicket(request: Request): boolean {
    const ticket = request.query[MEDIA_TICKET_PARAM];
    if (request.method !== 'GET' || typeof ticket !== 'string') return false;
    return this.media.admits(ticket, request.originalUrl.split('?')[0] ?? '');
  }
}
