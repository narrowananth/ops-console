const CODES = /^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|EHOSTUNREACH|ENETUNREACH|UND_ERR_\w+)$/;
const WORDS = /fetch failed|socket hang up|could not reach|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN/i;

/**
 * An error thrown before a provider answered: the connection, not the sign-in. A sign-in's own request wraps the
 * fetch's error, so the causes are read too.
 */
export function isNetwork(error: unknown): boolean {
  for (let at: unknown = error, depth = 0; at instanceof Error && depth < 5; at = at.cause, depth++) {
    const code = (at as NodeJS.ErrnoException).code ?? '';
    if (at.name === 'AbortError' || at.name === 'TimeoutError' || CODES.test(code) || WORDS.test(at.message)) {
      return true;
    }
  }
  return false;
}
