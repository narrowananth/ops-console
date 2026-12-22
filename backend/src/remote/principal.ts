import type { IncomingMessage } from 'node:http';
import type { PairedDeviceKind, PairedDeviceRoute, Scope } from '@ops-console/shared';

/** A Paired device as a request carries it, read once per request. */
export type DeviceIdentity = {
  id: string;
  name: string;
  scopes: readonly Scope[];
  route: PairedDeviceRoute;
  /** `console` for another console's Link. */
  kind: PairedDeviceKind;
};

/** A Script token as a request carries it. */
export type ScriptIdentity = { id: string; name: string; scopes: readonly Scope[] };

/**
 * Who a request comes from. Trust follows the listener the request reached, never its address (ADR 0003): a request on
 * the daemon's own port with the session token or a Sign-in token is a Loopback client; one on the Remote port is a
 * Paired device, one waiting for approval, or nobody yet on the routes that pair. A Script token holds its own Scopes
 * on either port.
 */
export type Principal =
  // `signInId` names the Sign-in a browser holds; null for the session token.
  | { kind: 'loopback'; signInId: string | null }
  | { kind: 'device'; device: DeviceIdentity }
  | { kind: 'script'; script: ScriptIdentity }
  // Paired while approval is required, not yet approved: it may only learn whether it has been, or cancel.
  | { kind: 'pending'; device: DeviceIdentity }
  | { kind: 'pairing' }
  // A browser on this machine swapping a Sign-in code for a Sign-in token.
  | { kind: 'signing_in' }
  // Holds a live Guest token: it may only read its one Session and propose messages there.
  | { kind: 'guest'; shareId: string; sessionId: string };

const remoteRequests = new WeakSet<IncomingMessage>();
const principals = new WeakMap<IncomingMessage, Principal>();

/** Marks a request or upgrade that reached the Remote port. */
export function markRemote(request: IncomingMessage): void {
  remoteRequests.add(request);
}

export function reachedRemotePort(request: IncomingMessage): boolean {
  return remoteRequests.has(request);
}

export function setPrincipal(request: IncomingMessage, principal: Principal): void {
  principals.set(request, principal);
}

/** Set by the auth middleware on every `/api` request before routing. */
export function principalOf(request: IncomingMessage): Principal {
  const principal = principals.get(request);
  if (principal === undefined) throw new Error('a request reached a route without the auth middleware');
  return principal;
}

export function holds(principal: Principal, scope: Scope): boolean {
  if (principal.kind === 'loopback') return true;
  if (principal.kind === 'script') return principal.script.scopes.includes(scope);
  return principal.kind === 'device' && principal.device.scopes.includes(scope);
}
