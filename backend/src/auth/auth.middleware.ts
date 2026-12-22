import { Inject, Injectable, type NestMiddleware } from '@nestjs/common';
import { API_PREFIX, ErrorCode } from '@ops-console/shared';
import type { NextFunction, Request, Response } from 'express';
import { ApiError } from '../common/errors';
import { SESSION, type Session } from '../common/session';
import { GuestTokens } from '../remote/guest-tokens';
import { PairedDevices } from '../remote/paired-devices';
import { reachedRemotePort, setPrincipal } from '../remote/principal';

/** The one route the Remote port answers without a credential: swapping a Pairing code for a Device token. */
const PAIRINGS_PATH = `/${API_PREFIX}/pairings`;
/** Routes a guest calls with `Authorization: Guest <token>`, on either port. */
const GUEST_PATH = `/${API_PREFIX}/guest`;

/**
 * Every `/api` request needs `Authorization: Bearer <credential>` (ADR 0003). On the daemon's own port that is the
 * session token; on the Remote port a Device token, never the session token. A middleware, not a guard, so an unknown
 * path without the credential is refused before routing can answer `not_found`.
 */
@Injectable()
export class AuthMiddleware implements NestMiddleware {
  constructor(
    @Inject(SESSION) private readonly session: Session,
    @Inject(PairedDevices) private readonly devices: PairedDevices,
    @Inject(GuestTokens) private readonly guests: GuestTokens,
  ) {}

  use(request: Request, _response: Response, next: NextFunction): void {
    const header = request.headers.authorization;
    const pathname = request.originalUrl.split('?')[0] ?? '';
    if (pathname === GUEST_PATH || pathname.startsWith(`${GUEST_PATH}/`)) {
      const share = header?.startsWith('Guest ') ? this.guests.verify(header.slice('Guest '.length)) : null;
      if (share === null) {
        throw new ApiError(401, ErrorCode.GuestLinkInvalid, 'This Guest link ended. Ask for a new one.');
      }
      setPrincipal(request, { kind: 'guest', shareId: share.id, sessionId: share.sessionId });
      next();
      return;
    }
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : undefined;
    if (!reachedRemotePort(request)) {
      if (!this.session.accepts(token)) {
        throw new ApiError(401, ErrorCode.Unauthorized, 'Missing or wrong session token. Run `ops-console open`.');
      }
      setPrincipal(request, { kind: 'loopback' });
      next();
      return;
    }
    if (token === undefined && request.method === 'POST' && pathname === PAIRINGS_PATH) {
      setPrincipal(request, { kind: 'pairing' });
      next();
      return;
    }
    const found = token === undefined ? null : this.devices.authenticate(token, request.socket.remoteAddress ?? null);
    if (found === null) {
      throw new ApiError(401, ErrorCode.Unauthorized, 'This device is not paired, or its access ended. Pair it again.');
    }
    setPrincipal(request, { kind: found.pending ? 'pending' : 'device', device: found.device });
    next();
  }
}
