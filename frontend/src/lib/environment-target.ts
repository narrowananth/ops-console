import { environmentApiPrefix, environmentSocketPrefix } from '@ops-console/shared';
import { remoteOrigin } from './session';

/** The Linked environment this tab shows; each tab picks its own, and a new one starts on this console. */
const KEY = 'ops-console.environment';

/** The Linked environment the page shows through this console, or null for this console itself. */
export function activeEnvironment(): string | null {
  // A Paired device reaches one console only: the switcher is a Loopback client's.
  if (remoteOrigin()) return null;
  return sessionStorage.getItem(KEY);
}

/**
 * Shows another environment in this tab, or this console again with null. The page loads afresh, on the Sessions page or
 * the page given, since every list, socket and address it holds belongs to the environment it leaves.
 */
export function switchEnvironment(id: string | null, page = '/sessions'): void {
  if (id === null) sessionStorage.removeItem(KEY);
  else sessionStorage.setItem(KEY, id);
  window.location.assign(page);
}

/** Where an API call goes: this console's `/api`, or through it to the Linked environment the tab shows. */
export function apiBase(local = false): string {
  const id = local ? null : activeEnvironment();
  return id === null ? '/api' : `/api${environmentApiPrefix(id)}`;
}

/** A socket path (`/ws`, a terminal, a Browser panel tab) as this tab reaches it. */
export function socketPath(path: string): string {
  const id = activeEnvironment();
  return id === null ? path : `${environmentSocketPrefix(id)}${path}`;
}

/** The full `ws:` or `wss:` address of a socket path, on the page's own host. */
export function socketUrl(path: string): string {
  return `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}${socketPath(path)}`;
}
