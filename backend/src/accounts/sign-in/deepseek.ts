/**
 * DeepSeek sign-in: an API key, checked with one read-only request. DeepSeek has no OAuth, and CLIProxyAPI has no
 * DeepSeek sign-in to port.
 *
 * Endpoint keys (`options.endpoints`):
 * - `baseUrl` (string): DeepSeek's API. Default `https://api.deepseek.com`; the check is `GET {baseUrl}/models`.
 */
import {
  type PendingSignIn,
  type ProviderSignIn,
  type ProviderTokens,
  SignInCancelledError,
  type SignInMode,
} from './provider-sign-in';

const BASE_URL = 'https://api.deepseek.com';
const API_KEYS_PAGE = 'https://platform.deepseek.com/api_keys';
const REQUEST_TIMEOUT_MS = 30_000;

async function checkKey(apiKey: string, baseUrl: string, signal: AbortSignal): Promise<ProviderTokens> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl.replace(/\/+$/, '')}/models`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
  } catch (err) {
    if (signal.aborted) throw new SignInCancelledError('DeepSeek sign-in was cancelled');
    if (err instanceof Error && err.name === 'TimeoutError') throw new Error('DeepSeek key check timed out');
    throw new Error('DeepSeek key check could not reach DeepSeek');
  }
  await res.body?.cancel();
  if (res.status === 401) throw new Error('DeepSeek refused the API key');
  if (!res.ok) throw new Error(`DeepSeek key check failed (status ${res.status})`);
  return {
    access_token: apiKey,
    refresh_token: null,
    expires_at: null,
    // A DeepSeek key carries no email or account; the label names the key by its last 4 characters.
    email: `DeepSeek key …${apiKey.slice(-4)}`,
    plan: null,
    account_id: null,
    extra: {},
  };
}

export const DEEPSEEK_SIGN_IN: ProviderSignIn = {
  modes: ['api_key'],

  async start(mode: SignInMode, options): Promise<PendingSignIn> {
    if (mode !== 'api_key') throw new Error('DeepSeek signs in with an API key only');
    const apiKey = options.apiKey?.trim();
    if (!apiKey) throw new Error('DeepSeek needs an API key');
    const baseUrl = options.endpoints?.baseUrl;
    const controller = new AbortController();
    const done = checkKey(apiKey, typeof baseUrl === 'string' ? baseUrl : BASE_URL, controller.signal);
    // Keeps a `done` nobody awaits from becoming an unhandled rejection; awaiters still see the error.
    done.catch(() => {});
    return {
      url: API_KEYS_PAGE,
      code: null,
      paste: false,
      expiresAt: new Date(Date.now() + REQUEST_TIMEOUT_MS).toISOString(),
      done,
      submit() {},
      cancel() {
        controller.abort();
      },
    };
  },
};
