import { Inject, Injectable, type NestMiddleware } from '@nestjs/common';
import { API_PREFIX, ErrorCode, MEDIA_TICKET_PARAM, SCRIPT_TOKEN_PREFIX } from '@ops-console/shared';
import type { NextFunction, Request, Response } from 'express';
import { ApiError } from '../common/errors';
import { SESSION, type Session } from '../common/session';
import { DeviceProofs, DPOP_HEADER } from '../remote/device-proof';
import { GuestTokens } from '../remote/guest-tokens';
import { PairedDevices } from '../remote/paired-devices';
import { MediaTickets } from '../remote/pairing-codes';
import { type Principal, reachedRemotePort, setPrincipal } from '../remote/principal';
import { ScriptTokens } from '../remote/script-tokens';
import { SignIns } from '../remote/sign-ins';

/** The one route the Remote port answers without a credential: swapping a Pairing code for a Device token. */
const PAIRINGS_PATH = `/${API_PREFIX}/pairings`;
/** The one route the daemon's own port answers without a credential: swapping a Sign-in code for a Sign-in token. */
const SIGN_INS_PATH = `/${API_PREFIX}/sign-ins`;
/** Routes a guest calls with `Authorization: Guest <token>`, on either port. */
const GUEST_PATH = `/${API_PREFIX}/guest`;

/**
 * Every `/api` request needs `Authorization: Bearer <credential>` (ADR 0003). On the daemon's own port that is the
 * session token or a Sign-in token; on the Remote port a Device token, never either of those. A Script token works on
 * both. A token bound to a Device key also needs a fresh proof signed with it. A GET may carry a Media ticket in place
 * of the header. A middleware, not a guard, so an unknown path without the credential is refused before routing can
 * answer `not_found`.
 */
@Injectable()
export class AuthMiddleware implements NestMiddleware {
  constructor(
    @Inject(SESSION) private readonly session: Session,
    @Inject(PairedDevices) private readonly devices: PairedDevices,
    @Inject(SignIns) private readonly signIns: SignIns,
    @Inject(ScriptTokens) private readonly scripts: ScriptTokens,
    @Inject(DeviceProofs) private readonly proofs: DeviceProofs,
    @Inject(MediaTickets) private readonly media: MediaTickets,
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
    setPrincipal(request, this.principal(request));
    next();
  }

  private principal(request: Request): Principal {
    const header = request.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : undefined;
    const pathname = request.originalUrl.split('?')[0] ?? '';
    const remote = reachedRemotePort(request);
    const proof = request.headers[DPOP_HEADER];
    const proven = (jkt: string) =>
      token !== undefined &&
      this.proofs.check(typeof proof === 'string' ? proof : undefined, request.method, pathname, token) === jkt;

    if (token === undefined) {
      if (request.method === 'POST' && pathname === (remote ? PAIRINGS_PATH : SIGN_INS_PATH)) {
        return remote ? { kind: 'pairing' } : { kind: 'signing_in' };
      }
      const ticket = request.query[MEDIA_TICKET_PARAM];
      if (request.method === 'GET' && typeof ticket === 'string') {
        const held = this.byMediaTicket(ticket, pathname, remote);
        if (held !== null) return held;
      }
    } else if (token.startsWith(SCRIPT_TOKEN_PREFIX)) {
      const script = this.scripts.authenticate(token);
      if (script !== null) return { kind: 'script', script };
    } else if (!remote) {
      if (this.session.accepts(token)) return { kind: 'loopback', signInId: null };
      const signInId = this.signIns.authenticate(token, proven);
      if (signInId !== null) return { kind: 'loopback', signInId };
    } else {
      const found = this.devices.authenticate(token, request.socket.remoteAddress ?? null, proven);
      if (found !== null) return { kind: found.pending ? 'pending' : 'device', device: found.device };
    }
    throw new ApiError(
      401,
      ErrorCode.Unauthorized,
      remote
        ? 'This device is not paired, or its access ended. Pair it again.'
        : 'Missing or wrong session token. Run `ops-console open`.',
    );
  }

  /** The client a Media ticket was issued to, while it still holds; a ticket from one port never works on the other. */
  private byMediaTicket(ticket: string, path: string, remote: boolean): Principal | null {
    const holder = this.media.holder(ticket, path);
    if (holder === null) return null;
    if (holder.kind === 'device') {
      const device = remote ? this.devices.active(holder.id) : null;
      return device === null ? null : { kind: 'device', device };
    }
    if (remote) return null;
    if (holder.kind === 'session') return { kind: 'loopback', signInId: null };
    return this.signIns.active(holder.id) ? { kind: 'loopback', signInId: holder.id } : null;
  }
}
