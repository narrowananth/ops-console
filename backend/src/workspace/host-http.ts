import { ErrorCode } from '@ops-console/shared';
import { ApiError } from '../common/errors';
import { hostCliPool } from '../common/spawn-pool';

const TIMEOUT_MS = 60_000;

/** What an HTTPS host call sends: a JSON body, or raw text back. */
export type HttpCall = { method?: string; body?: unknown; text?: boolean; contentType?: string };

/**
 * One HTTPS request to a Git host's API, from the daemon. It goes only to `base`'s server and never follows a redirect,
 * so a token reaches no other host. Errors name the call only: the answer may echo the token.
 */
export async function hostRequest(
  base: string,
  path: string,
  authorization: string | null,
  what: string,
  call: HttpCall = {},
): Promise<unknown> {
  const url = new URL(path.replace(/^\//, ''), base.endsWith('/') ? base : `${base}/`);
  if (url.origin !== new URL(base).origin)
    throw new ApiError(400, ErrorCode.ValidationFailed, 'that path leaves the host');
  return hostCliPool.run(async () => {
    let response: Response;
    try {
      response = await fetch(url, {
        method: call.method ?? 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          accept: 'application/json',
          ...(authorization ? { authorization } : {}),
          ...(call.body !== undefined ? { 'content-type': call.contentType ?? 'application/json' } : {}),
        },
        ...(call.body !== undefined ? { body: JSON.stringify(call.body) } : {}),
      });
    } catch {
      throw new ApiError(502, ErrorCode.UpstreamFailed, `\`${what}\` could not reach the host`);
    }
    if (response.status === 429)
      throw new ApiError(429, ErrorCode.RateLimited, 'The Git host is rate limiting the console');
    if (response.status === 404) throw new ApiError(404, ErrorCode.NotFound, `\`${what}\` found nothing`);
    if (response.status === 401 || response.status === 403) {
      throw new ApiError(502, ErrorCode.UpstreamFailed, `\`${what}\`: the host refused the account's sign-in`);
    }
    if (response.status === 409 || response.status === 422 || response.status === 405) {
      throw new ApiError(409, ErrorCode.InvalidState, `\`${what}\` was refused by the host`);
    }
    if (!response.ok) throw new ApiError(502, ErrorCode.UpstreamFailed, `\`${what}\` failed`);
    const text = await response.text();
    if (call.text) return text;
    return text.trim() ? JSON.parse(text) : null;
  });
}
