/** The WHATWG `URL` and `URLSearchParams` both Node and the browser have; this package compiles with neither's types. */
interface LinkSearchParams {
  get(name: string): string | null;
  set(name: string, value: string): void;
  toString(): string;
}
interface LinkUrl {
  href: string;
  protocol: string;
  username: string;
  password: string;
  host: string;
  pathname: string;
  searchParams: LinkSearchParams;
}
declare const URL: new (input: string) => LinkUrl;
declare const URLSearchParams: new (init?: Record<string, string>) => LinkSearchParams;
type URL = LinkUrl;

/** The scheme the desktop app registers with the OS: `ops-console://…` opens a page in it. */
export const DESKTOP_SCHEME = 'ops-console';

/** The address of a Session on the Sessions page; with `messageId`, that message in view. */
export function sessionPagePath(sessionId: string, messageId?: string): string {
  const params = new URLSearchParams({ session: sessionId });
  if (messageId !== undefined) params.set('message', messageId);
  return `/sessions?${params}`;
}

/** The address of a pull request in an imported Repo, on the Pull requests page. */
export function pullRequestPagePath(repoId: string, number: number): string {
  return `/pull-requests?${new URLSearchParams({ pr: `${repoId}/${number}` })}`;
}

/** What a desktop link asks for: a page of the console on this machine. */
export type DesktopLink = { kind: 'page'; path: string };

export const desktopSessionLink = (sessionId: string) =>
  `${DESKTOP_SCHEME}://sessions/${encodeURIComponent(sessionId)}`;

export const desktopPullRequestLink = (repoId: string, number: number) =>
  `${DESKTOP_SCHEME}://pull-requests/${encodeURIComponent(repoId)}/${number}`;

/** Session, Repo and message ids: what the daemon makes, and nothing that could break out of a query value. */
const ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Reads an `ops-console://` link the OS handed the desktop app. Anything else, an unknown page or an id the daemon
 * would never make, reads as `null` and opens nothing.
 */
export function readDesktopLink(value: string): DesktopLink | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== `${DESKTOP_SCHEME}:`) return null;
  const parts = url.pathname.split('/').filter((part) => part !== '');
  const segments = parts.map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return '';
    }
  });
  if (url.host === 'sessions' && segments.length === 1 && ID.test(segments[0] ?? '')) {
    const message = url.searchParams.get('message');
    if (message !== null && !ID.test(message)) return null;
    return { kind: 'page', path: sessionPagePath(segments[0] as string, message ?? undefined) };
  }
  if (url.host === 'pull-requests' && segments.length === 2) {
    const [repoId = '', number = ''] = segments;
    if (!ID.test(repoId) || !/^[1-9]\d{0,9}$/.test(number)) return null;
    return { kind: 'page', path: pullRequestPagePath(repoId, Number(number)) };
  }
  return null;
}
