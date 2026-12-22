import { errorBodySchema, isLoopbackHost, machineFromHost, signInMadeSchema } from '@ops-console/shared';
import { z } from 'zod';
import { deviceKey, deviceProof, newDeviceKey } from './device-key';

/** The session token a `#token=` link brought: the Desktop app and tests. */
const KEY = 'ops-console.token';
/** A Sign-in token, swapped for the Sign-in code `ops-console open` brought. */
const SIGN_IN_KEY = 'ops-console.sign-in-token';
/** A Paired device's Device token. Local storage is per origin, so it goes only to the address it paired with. */
const DEVICE_KEY = 'ops-console.device-token';
/** Set while the token kept here is bound to this browser's Device key: each request then carries a proof. */
const BOUND_KEY = 'ops-console.device-key-bound';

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

let signInFailure: string | null = null;

/** Why the Sign-in code this page came with did not sign it in, or null. */
export function signInError(): string | null {
  return signInFailure;
}

/**
 * Takes the credential a link brought in its fragment, which never reaches the server, out of the address bar.
 * `ops-console open` brings a one-use Sign-in code, swapped here for a Sign-in token bound to a new Device key where the
 * browser has WebCrypto. The Desktop app and tests bring the session token itself. Either is kept in local storage, so
 * closing the tab and opening the console again stays signed in.
 */
export async function takeCredentialFromUrl(): Promise<void> {
  if (remoteOrigin()) return;
  const params = new URLSearchParams(window.location.hash.slice(1));
  const token = params.get('token');
  const code = params.get('signin');
  if (!token && !code) return;
  // Out of the address bar first, so a reload never sends a used code again.
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  if (token) {
    keep(KEY, token, false);
    return;
  }
  if (code) await signIn(code);
}

async function signIn(code: string): Promise<void> {
  const path = '/api/sign-ins';
  const pair = await newDeviceKey();
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(pair === null ? {} : { DPoP: await deviceProof(pair, 'POST', path, null) }),
      },
      body: JSON.stringify({ code }),
    });
    const body: unknown = await response.json().catch(() => undefined);
    const made = z.object({ data: signInMadeSchema }).safeParse(body);
    if (response.ok && made.success) {
      keep(SIGN_IN_KEY, made.data.data.token, made.data.data.sign_in.bound);
      return;
    }
    const error = errorBodySchema.safeParse(body);
    signInFailure = error.success ? error.data.error.message : `The daemon answered ${response.status}.`;
  } catch {
    signInFailure = 'The daemon did not answer. Run `ops-console open` again.';
  }
}

/** Keeps one credential for this machine in place of the other. */
function keep(key: typeof KEY | typeof SIGN_IN_KEY, token: string, bound: boolean): void {
  localStorage.removeItem(key === KEY ? SIGN_IN_KEY : KEY);
  localStorage.setItem(key, token);
  if (bound) localStorage.setItem(BOUND_KEY, '1');
  else localStorage.removeItem(BOUND_KEY);
}

/** The credential every `/api` request carries: the Sign-in or session token here, the Device token on a Paired device. */
export function sessionToken(): string | null {
  if (remoteOrigin()) return localStorage.getItem(DEVICE_KEY);
  const signedIn = localStorage.getItem(SIGN_IN_KEY);
  if (signedIn !== null) return signedIn;
  const kept = localStorage.getItem(KEY);
  if (kept !== null) return kept;
  // A tab signed in by an older build holds it in session storage; keep it from now on.
  const tab = sessionStorage.getItem(KEY);
  if (tab !== null) localStorage.setItem(KEY, tab);
  return tab;
}

/**
 * The headers that prove who sends a request to `url`: the credential, and a fresh Device key proof when the
 * credential is bound to one. None at all without a credential, as pairing on the Remote port needs.
 */
export async function credentialHeaders(method: string, url: string): Promise<Record<string, string>> {
  const token = sessionToken();
  if (token === null) return {};
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (localStorage.getItem(BOUND_KEY) !== null) {
    const pair = await deviceKey();
    if (pair !== null) headers.DPoP = await deviceProof(pair, method, url, token);
  }
  return headers;
}

/** A proof binding the token `url` answers to a new Device key, or no header without WebCrypto. */
export async function bindingHeaders(method: string, url: string): Promise<Record<string, string>> {
  const pair = await newDeviceKey();
  return pair === null ? {} : { DPoP: await deviceProof(pair, method, url, null) };
}

/** The daemon turned the token down, after a reinstall made a new one: sign in again with `ops-console open`. */
export function forgetToken(): void {
  if (remoteOrigin()) {
    forgetDevice();
    return;
  }
  localStorage.removeItem(KEY);
  localStorage.removeItem(SIGN_IN_KEY);
  localStorage.removeItem(BOUND_KEY);
  sessionStorage.removeItem(KEY);
}

/** Keeps the Device token pairing returned, and whether it is bound to this browser's Device key. */
export function keepDevice(token: string, bound: boolean): void {
  localStorage.setItem(DEVICE_KEY, token);
  if (bound) localStorage.setItem(BOUND_KEY, '1');
  else localStorage.removeItem(BOUND_KEY);
}

/** Revoked, expired or forgotten: the page shows the Pair page again. */
export function forgetDevice(): void {
  localStorage.removeItem(DEVICE_KEY);
  localStorage.removeItem(BOUND_KEY);
}

/**
 * What a socket sends as its second subprotocol: the session token on this machine; with a Sign-in token or on a Paired
 * device a fresh Socket ticket, 30 seconds and one socket, so that token never rides in a handshake. Ask again at
 * every (re)connect.
 */
export async function socketCredential(): Promise<string | null> {
  const token = sessionToken();
  if (token === null || (!remoteOrigin() && localStorage.getItem(SIGN_IN_KEY) === null)) return token;
  try {
    const path = '/api/socket-tickets';
    const response = await fetch(path, { method: 'POST', headers: await credentialHeaders('POST', path) });
    if (!response.ok) return null;
    const body = (await response.json()) as { data?: { ticket?: unknown } };
    return typeof body.data?.ticket === 'string' ? body.data.ticket : null;
  } catch {
    return null;
  }
}
