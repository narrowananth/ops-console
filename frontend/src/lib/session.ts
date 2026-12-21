import { isLoopbackHost, machineFromHost } from '@ops-console/shared';

const KEY = 'ops-console.token';
/** A Paired device's Device token. Local storage is per origin, so it goes only to the address it paired with. */
const DEVICE_KEY = 'ops-console.device-token';

/**
 * Whether this page came from another machine's Remote port (ADR 0003). Such a page sends only its Device token, never
 * the session token, and never tries `127.0.0.1`, which names its own machine.
 */
export function remoteOrigin(): boolean {
  return !isLoopbackHost(window.location.hostname);
}

/** The console's machine as this browser names it, from the address it reached. */
export function machineName(): string {
  return machineFromHost(window.location.host);
}

/**
 * `ops-console open` passes the token in the URL fragment, which never reaches the server. Move it into local
 * storage, so closing the tab and opening the console again stays signed in, and out of the address bar.
 */
export function takeTokenFromUrl(): void {
  if (remoteOrigin()) return;
  const token = new URLSearchParams(window.location.hash.slice(1)).get('token');
  if (!token) return;
  localStorage.setItem(KEY, token);
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
}

/** The credential every `/api` request carries: the session token here, the Device token on a Paired device. */
export function sessionToken(): string | null {
  if (remoteOrigin()) return localStorage.getItem(DEVICE_KEY);
  const kept = localStorage.getItem(KEY);
  if (kept !== null) return kept;
  // A tab signed in by an older build holds it in session storage; keep it from now on.
  const tab = sessionStorage.getItem(KEY);
  if (tab !== null) localStorage.setItem(KEY, tab);
  return tab;
}

/** The daemon turned the token down, after a reinstall made a new one: sign in again with `ops-console open`. */
export function forgetToken(): void {
  if (remoteOrigin()) {
    forgetDevice();
    return;
  }
  localStorage.removeItem(KEY);
  sessionStorage.removeItem(KEY);
}

/** Keeps the Device token pairing returned. */
export function keepDevice(token: string): void {
  localStorage.setItem(DEVICE_KEY, token);
}

/** Revoked, expired or forgotten: the page shows the Pair page again. */
export function forgetDevice(): void {
  localStorage.removeItem(DEVICE_KEY);
}

/**
 * What a socket sends as its second subprotocol: the session token on this machine; on a Paired device a fresh Socket
 * ticket, 30 seconds and one socket, so the Device token never rides in a handshake. Ask again at every (re)connect.
 */
export async function socketCredential(): Promise<string | null> {
  const token = sessionToken();
  if (token === null || !remoteOrigin()) return token;
  try {
    const response = await fetch('/api/socket-tickets', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { data?: { ticket?: unknown } };
    return typeof body.data?.ticket === 'string' ? body.data.ticket : null;
  } catch {
    return null;
  }
}
