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

/** A route that takes a Masked field's value: a Paired device sends it only over HTTPS. */
export const TakesSecret = () => SetMetadata(TAKES_SECRET, true);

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

export function takesSecret(handler: Handler): boolean {
  return Reflect.getMetadata(TAKES_SECRET, handler) === true;
}
