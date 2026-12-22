import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { ErrorCode, machineFromHost, RemoteAccessMode } from '@ops-console/shared';
import type { Request } from 'express';
import { ApiError } from '../common/errors';
import { holds, principalOf, reachedRemotePort } from '../remote/principal';
import { RemoteAccess } from '../remote/remote-access.service';
import { allowsPending, guestRoute, LOOPBACK_ONLY, scopeOf, takesSecret } from '../remote/route-scope';

/**
 * Holds a Paired device or Script token to the Scope each route names (ADR 0003). Loopback clients hold every Scope. A route that names
 * none, or is Loopback only, refuses every Paired device.
 */
@Injectable()
export class ScopeGuard implements CanActivate {
  constructor(@Inject(RemoteAccess) private readonly remote: RemoteAccess) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const principal = principalOf(request);
    const handler = context.getHandler();
    if (principal.kind === 'guest' || guestRoute(handler)) {
      // Guest routes take a Guest token only; a guest reaches nothing else.
      if (principal.kind === 'guest' && guestRoute(handler)) return true;
      throw new ApiError(403, ErrorCode.GuestLinkInvalid, 'A Guest link reaches only its own Session.');
    }
    if (principal.kind === 'loopback') return true;
    const scope = scopeOf(context.getClass(), handler, request.method === 'GET' || request.method === 'HEAD');
    if (principal.kind === 'pairing' || principal.kind === 'signing_in') {
      // The auth middleware lets only the pairing and sign-in routes through without a credential; they check the code.
      return true;
    }
    if (principal.kind === 'pending') {
      if (allowsPending(handler)) return true;
      throw new ApiError(
        403,
        ErrorCode.ApprovalPending,
        `This device waits for approval on ${machineFromHost(request.headers.host ?? '')}.`,
      );
    }
    if (scope === null || scope === LOOPBACK_ONLY) {
      throw new ApiError(403, ErrorCode.LoopbackOnly, 'Only a browser on the console’s own machine can do this.');
    }
    if (!holds(principal, scope)) {
      const who = principal.kind === 'script' ? 'This script token' : 'This device';
      throw new ApiError(403, ErrorCode.ScopeMissing, `${who} needs the ${scope} scope for that.`);
    }
    if (
      takesSecret(handler, request.body) &&
      reachedRemotePort(request) &&
      this.remote.mode() === RemoteAccessMode.Lan
    ) {
      throw new ApiError(
        403,
        ErrorCode.SecretNeedsHttps,
        `Type this secret on ${machineFromHost(request.headers.host ?? '')}, or reach the console through Tailscale.`,
      );
    }
    return true;
  }
}
