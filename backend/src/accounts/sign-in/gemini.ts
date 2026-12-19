/**
 * Ported from Gemini CLI (Apache-2.0, google-gemini/gemini-cli, @google/gemini-cli-core 0.74.0),
 * `code_assist/oauth2.js`: the browser (loopback) and no-browser (pasted authcode) Google sign-ins.
 *
 * Endpoint keys (`options.endpoints`): `authUrl`, `tokenUrl`, `userInfoUrl`, and `callbackPort` (browser mode; 0 or
 * absent picks a free port, as Gemini CLI does). A Gemini run's chat goes to `codeAssistUrl`, default
 * https://cloudcode-pa.googleapis.com (`backend/src/accounts/harness/gemini-route.ts`).
 */
import {
  BROWSER_TTL_MS,
  endpoint,
  errorBody,
  expiresAt,
  fetchUserInfo,
  LINK_TTL_MS,
  parseTokens,
  pkcePair,
  port,
  postTokenForm,
  randomState,
  SignInRun,
  shortCode,
  type TokenResponse,
} from './google-oauth';
import { listenForCallback } from './loopback';
import {
  ClientSecretMissingError,
  type PendingSignIn,
  type ProviderSignIn,
  type ProviderTokens,
  RefreshRefusedError,
  type SignInEndpoints,
  type SignInMode,
} from './provider-sign-in';

// Gemini CLI's installed-app client. Its secret comes from the Keychain (`oauth-client:gemini`): this public repo holds none.
const OAUTH_CLIENT_ID = '681255809395-oo8ft2oprdrnp9e3aqf6av3hmdib135j.apps.googleusercontent.com';
const OAUTH_SCOPE = [
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
];
const USER_CODE_REDIRECT = 'https://codeassist.google.com/authcode';

const DEFAULTS = {
  authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  userInfoUrl: 'https://www.googleapis.com/oauth2/v2/userinfo',
};

type Urls = typeof DEFAULTS & { secret: string };

function urls(endpoints: SignInEndpoints | undefined, secret: string | undefined): Urls {
  if (!secret)
    throw new ClientSecretMissingError(
      `Google Gemini's OAuth client secret is not on this machine: sign the account in again to enter it`,
    );
  return {
    authUrl: endpoint(endpoints, 'authUrl', DEFAULTS.authUrl),
    tokenUrl: endpoint(endpoints, 'tokenUrl', DEFAULTS.tokenUrl),
    userInfoUrl: endpoint(endpoints, 'userInfoUrl', DEFAULTS.userInfoUrl),
    secret,
  };
}

function authUrl(base: string, params: Record<string, string>): string {
  const url = new URL(base);
  const query = {
    access_type: 'offline',
    scope: OAUTH_SCOPE.join(' '),
    response_type: 'code',
    client_id: OAUTH_CLIENT_ID,
    ...params,
  };
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return url.toString();
}

async function exchange(
  u: Urls,
  code: string,
  redirectUri: string,
  codeVerifier: string | null,
  signal: AbortSignal,
): Promise<ProviderTokens> {
  const form: Record<string, string> = {
    code,
    client_id: OAUTH_CLIENT_ID,
    client_secret: u.secret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  };
  if (codeVerifier) form.code_verifier = codeVerifier;
  const issued = Date.now();
  const { response, body } = await postTokenForm('Google sign-in', u.tokenUrl, form, signal);
  const token = parseTokens('Google sign-in', response, body);
  const user = await fetchUserInfo(u.userInfoUrl, token.access_token, signal);
  return toProviderTokens(token, issued, user.email, user.id, null);
}

function toProviderTokens(
  token: TokenResponse,
  issued: number,
  email: string,
  accountId: string | null,
  previousRefresh: string | null,
): ProviderTokens {
  return {
    access_token: token.access_token,
    refresh_token: token.refresh_token ?? previousRefresh,
    expires_at: expiresAt(token.expires_in, issued),
    email,
    plan: null,
    account_id: accountId,
    extra: {},
  };
}

async function startBrowser(u: Urls, endpoints: SignInEndpoints | undefined): Promise<PendingSignIn> {
  const state = randomState(32);
  const loopback = await listenForCallback({ port: port(endpoints, 0), path: '/oauth2callback', state });
  // Google only accepts a loopback IP literal for this client.
  const redirectUri = `http://127.0.0.1:${loopback.port}/oauth2callback`;
  const run = new SignInRun(BROWSER_TTL_MS, loopback.close);
  void loopback.params.then((params) => {
    const error = params.get('error');
    const code = params.get('code');
    if (error) return run.fail(new Error(`Google refused the sign-in (${shortCode(error) ?? 'error'})`));
    if (!code) return run.fail(new Error('Google sent no sign-in code'));
    run.complete((signal) => exchange(u, code, redirectUri, null, signal));
  });
  return run.pending(authUrl(u.authUrl, { redirect_uri: redirectUri, state }), false, () => {});
}

function startLink(u: Urls): PendingSignIn {
  const { verifier, challenge } = pkcePair(32);
  const state = randomState(32);
  const run = new SignInRun(LINK_TTL_MS);
  const url = authUrl(u.authUrl, {
    redirect_uri: USER_CODE_REDIRECT,
    code_challenge_method: 'S256',
    code_challenge: challenge,
    state,
  });
  return run.pending(url, true, (pasted) => {
    const code = pasted.trim();
    if (code) run.complete((signal) => exchange(u, code, USER_CODE_REDIRECT, verifier, signal));
  });
}

export const GEMINI_SIGN_IN: ProviderSignIn = {
  modes: ['browser', 'link'],
  clientSecret: true,

  async start(
    mode: SignInMode,
    options: { endpoints?: SignInEndpoints; clientSecret?: string },
  ): Promise<PendingSignIn> {
    const u = urls(options.endpoints, options.clientSecret);
    if (mode === 'browser') return startBrowser(u, options.endpoints);
    if (mode === 'link') return startLink(u);
    throw new Error(`Gemini does not sign in by ${mode}`);
  },

  async refresh(
    tokens: ProviderTokens,
    options: { endpoints?: SignInEndpoints; clientSecret?: string },
  ): Promise<ProviderTokens> {
    if (!tokens.refresh_token) throw new RefreshRefusedError('Gemini has no refresh token; sign in again');
    const u = urls(options.endpoints, options.clientSecret);
    const issued = Date.now();
    const { response, body } = await postTokenForm('Google token refresh', u.tokenUrl, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: OAUTH_CLIENT_ID,
      client_secret: u.secret,
    });
    if (!response.ok && errorBody(body)?.error === 'invalid_grant') {
      throw new RefreshRefusedError('Google refused the refresh token (invalid_grant)');
    }
    const token = parseTokens('Google token refresh', response, body);
    return {
      ...toProviderTokens(token, issued, tokens.email, tokens.account_id, tokens.refresh_token),
      extra: tokens.extra,
    };
  },
};
