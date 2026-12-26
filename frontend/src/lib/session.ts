/** The session token a `#token=` link brought: `ops-console open`, the Desktop app and tests. */
const KEY = 'ops-console.token';

/**
 * Takes the session token a link brought in its fragment, which never reaches the server, out of the address bar. It is
 * kept in local storage, so closing the tab and opening the console again stays signed in. `page` is where the link
 * leads: `ops-console open` always comes in at `/`, the one address a page outside the console may open. Any website can
 * send the browser there, so a link whose token the daemon refuses changes nothing in a console that is signed in.
 */
export async function takeCredentialFromUrl(): Promise<void> {
  const link = new URLSearchParams(window.location.hash.slice(1));
  const token = link.get('token');
  if (!token) return;
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  const kept = sessionToken();
  if (kept !== null && kept !== token && !(await accepts(token))) return;
  localStorage.setItem(KEY, token);
  const page = link.get('page');
  if (page?.startsWith('/')) window.history.replaceState(null, '', window.location.origin + page);
}

/** Whether the daemon answers a request that carries this token. */
const accepts = (token: string): Promise<boolean> =>
  fetch('/api/health', { headers: { Authorization: `Bearer ${token}` } }).then(
    (response) => response.ok,
    () => false,
  );

/** The session token every `/api` request and socket carries. */
export function sessionToken(): string | null {
  const kept = localStorage.getItem(KEY);
  if (kept !== null) return kept;
  // A tab signed in by an older build holds it in session storage; keep it from now on.
  const tab = sessionStorage.getItem(KEY);
  if (tab !== null) localStorage.setItem(KEY, tab);
  return tab;
}

/** The header that proves who sends a request; none without a token. */
export function credentialHeaders(): Record<string, string> {
  const token = sessionToken();
  return token === null ? {} : { Authorization: `Bearer ${token}` };
}

/** The daemon turned the token down, after a reinstall made a new one: sign in again with `ops-console open`. */
export function forgetToken(): void {
  localStorage.removeItem(KEY);
  sessionStorage.removeItem(KEY);
}

/** The full `ws:` or `wss:` address of a socket path, on the page's own host. */
export function socketUrl(path: string): string {
  return `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}${path}`;
}
