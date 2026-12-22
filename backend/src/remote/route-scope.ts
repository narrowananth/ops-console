import { SetMetadata } from '@nestjs/common';
import { Scope } from '@ops-console/shared';

const ROUTE_SCOPE = 'ops-console:route-scope';
const TAKES_SECRET = 'ops-console:takes-secret';

/** A route only a Loopback client calls. */
export const LOOPBACK_ONLY = 'loopback';

export type RouteScope = Scope | typeof LOOPBACK_ONLY;

/**
 * The Scope a Paired device needs for a route (ADR 0003). On a method it is that route's. On a controller it is what
 * the controller's writes need, and its GETs need `read`, unless it is Loopback only. A route that names none refuses
 * every Paired device.
 */
export const RequiresScope = (scope: RouteScope) => SetMetadata(ROUTE_SCOPE, scope);

/**
 * A route that takes a Masked field's value: a Paired device sends it only over HTTPS. With `fields`, only a body that
 * fills one of them holds a secret (an object field counts when it has any entry); without, every body does.
 */
export const TakesSecret = (fields: readonly string[] = []) => SetMetadata(TAKES_SECRET, fields);

type Handler = object;
type ControllerClass = object;

/** The Scope a route needs, or null when it names none. */
export function scopeOf(controller: ControllerClass, handler: Handler, isGet: boolean): RouteScope | null {
  const own = Reflect.getMetadata(ROUTE_SCOPE, handler) as RouteScope | undefined;
  if (own !== undefined) return own;
  const write = Reflect.getMetadata(ROUTE_SCOPE, controller) as RouteScope | undefined;
  if (write === undefined) return null;
  return isGet && write !== LOOPBACK_ONLY ? Scope.Read : write;
}

/** Whether a request body to `handler` carries a Masked field's value. */
export function takesSecret(handler: Handler, body: unknown): boolean {
  const fields = Reflect.getMetadata(TAKES_SECRET, handler) as readonly string[] | undefined;
  if (fields === undefined) return false;
  if (fields.length === 0) return true;
  if (typeof body !== 'object' || body === null) return false;
  return fields.some((field) => filled((body as Record<string, unknown>)[field]));
}

function filled(value: unknown): boolean {
  if (value === undefined || value === null || value === '' || value === false) return false;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return true;
}

const ALLOWS_PENDING = 'ops-console:allows-pending';

/**
 * A route a Paired device still waiting for approval may call: reading whether it has been approved, and cancelling.
 * Every other route refuses it with 403 `approval_pending`.
 */
export const AllowsPending = () => SetMetadata(ALLOWS_PENDING, true);

export function allowsPending(handler: Handler): boolean {
  return Reflect.getMetadata(ALLOWS_PENDING, handler) === true;
}

const GUEST_ROUTE = 'ops-console:guest-route';

/** A route a guest calls with a Guest token, on either port. Every other route refuses a guest. */
export const GuestRoute = () => SetMetadata(GUEST_ROUTE, true);

export function guestRoute(handler: Handler): boolean {
  return Reflect.getMetadata(GUEST_ROUTE, handler) === true;
}
