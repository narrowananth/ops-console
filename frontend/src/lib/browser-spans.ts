import { API_PREFIX, BROWSER_SPAN_BATCH, type BrowserSpan } from '@ops-console/shared';
import { sessionToken } from './session';

/** How often the held spans go to the daemon. */
const FLUSH_MS = 10_000;
/** Most spans held between sends; older ones drop first when the daemon is away. */
const HELD = BROWSER_SPAN_BATCH * 5;
/** The Diagnostics tab polls these; timing them would fill its own view. */
const SKIPPED = ['/diagnostics'];

let held: BrowserSpan[] = [];
let timer: ReturnType<typeof setInterval> | null = null;

/**
 * A path as a span name: the query goes, and any segment that reads as an id (digits, a long token, a uuid) becomes
 * `:id`, so names never hold ids and requests to one route share a name.
 */
export function spanPath(path: string): string {
  const bare = path.split(/[?#]/)[0] ?? '';
  return bare
    .split('/')
    .map((segment) => (segment === '' || (!/\d/.test(segment) && segment.length <= 24) ? segment : ':id'))
    .join('/');
}

function hold(span: BrowserSpan): void {
  held.push(span);
  if (held.length > HELD) held = held.slice(-HELD);
  timer ??= setInterval(() => void flushBrowserSpans(), FLUSH_MS);
}

/** Times one `/api` request as the browser saw it: from send to answer, a 5xx or no answer counting as a failure. */
export function recordRequest(method: string, path: string, startMs: number, failure: string | null): void {
  if (SKIPPED.some((skip) => path.startsWith(skip))) return;
  hold({
    name: `fetch ${method} /${API_PREFIX}${spanPath(path)}`,
    start_ms: startMs,
    end_ms: Date.now(),
    attributes: { 'http.request.method': method },
    failure,
  });
}

/** Times a page from the address changing to the next painted frame. */
export function recordPageView(pathname: string, startMs: number): void {
  const route = spanPath(pathname);
  hold({
    name: `view ${route}`,
    start_ms: startMs,
    end_ms: Date.now(),
    attributes: { 'page.route': route },
    failure: null,
  });
}

/** Sends what is held, a batch at a time. A send that fails drops its batch: timings are worth less than a retry loop. */
export async function flushBrowserSpans(): Promise<void> {
  const token = sessionToken();
  while (held.length > 0 && token !== null) {
    const batch = held.slice(0, BROWSER_SPAN_BATCH);
    held = held.slice(BROWSER_SPAN_BATCH);
    try {
      await fetch(`/${API_PREFIX}/diagnostics/browser-spans`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ spans: batch }),
        keepalive: true,
      });
    } catch {
      return;
    }
  }
}
