/**
 * xAI (Grok) sign-in. Ported from CLIProxyAPI (MIT, router-for-me/CLIProxyAPI at be4991ff):
 * internal/auth/xai and sdk/auth/xai*.go, browser_login.go.
 *
 * `browser`: authorization code + PKCE, xAI sends the browser back to a loopback server on this machine.
 * `link`: device authorization; the operator opens `verification_uri` anywhere and types `user_code`.
 *
 * Endpoint keys (`options.endpoints`):
 * - `discoveryUrl` (string): OIDC discovery document. Default `https://auth.x.ai/.well-known/openid-configuration`.
 *   With the default, discovered endpoints must be https on x.ai; with an override, they must share its origin.
 * - `callbackPort` (number): loopback port for `browser`. Default 56121, the port xAI's client allows; 0 picks one.
 * - `chatBaseUrl` (string): where a Grok run's chat goes (`backend/src/accounts/harness/grok-route.ts`). Default the
 *   Grok CLI's chat proxy, `https://cli-chat-proxy.grok.com/v1`.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import {
  type PendingSignIn,
  PortBusyError,
  type ProviderSignIn,
  type ProviderTokens,
  RefreshRefusedError,
  SignInCancelledError,
  type SignInEndpoints,
  SignInExpiredError,
  type SignInMode,
} from './provider-sign-in';

const DISCOVERY_URL = 'https://auth.x.ai/.well-known/openid-configuration';
const CLIENT_ID = 'b1a00492-073a-47ea-816f-4c329264a828';
const SCOPE = 'openid profile email offline_access grok-cli:access api:access';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const API_BASE_URL = 'https://api.x.ai/v1';
const CALLBACK_PORT = 56121;
const DEFAULT_INTERVAL_S = 5;
const MAX_WAIT_MS = 30 * 60_000;
const BROWSER_WAIT_MS = 10 * 60_000;
const REQUEST_TIMEOUT_MS = 30_000;

const discoverySchema = z.object({
  authorization_endpoint: z.string().optional(),
  device_authorization_endpoint: z.string().optional(),
  token_endpoint: z.string(),
});
const deviceCodeSchema = z
  .object({
    device_code: z.string().min(1),
    user_code: z.string().min(1),
    verification_uri: z.string().optional(),
    verification_uri_complete: z.string().optional(),
    expires_in: z.number().positive().optional(),
    interval: z.number().positive().optional(),
  })
  .refine((d) => d.verification_uri || d.verification_uri_complete);
const tokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().nullish(),
  id_token: z.string().nullish(),
  expires_in: z.number().nullish(),
});
const oauthErrorSchema = z.object({ error: z.string() });
const idClaimsSchema = z.object({ email: z.string().optional(), sub: z.string().optional() });

type Endpoints = { discoveryUrl: string; callbackPort: number };
type TokenResponse = z.infer<typeof tokenSchema>;

function readEndpoints(endpoints: SignInEndpoints | undefined): Endpoints {
  const discoveryUrl = endpoints?.discoveryUrl;
  const callbackPort = endpoints?.callbackPort;
  return {
    discoveryUrl: typeof discoveryUrl === 'string' ? discoveryUrl : DISCOVERY_URL,
    callbackPort: typeof callbackPort === 'number' ? callbackPort : CALLBACK_PORT,
  };
}

/** A short OAuth error code, or null when the body holds none worth showing. */
function errorCode(body: unknown): string | null {
  const parsed = oauthErrorSchema.safeParse(body);
  return parsed.success && /^[a-z_]{1,40}$/.test(parsed.data.error) ? parsed.data.error : null;
}

function failure(step: string, status: number, code: string | null): Error {
  return new Error(`xAI ${step} failed (status ${status}${code ? `, ${code}` : ''})`);
}

async function request(
  step: string,
  url: string,
  init: { form?: Record<string, string>; signal?: AbortSignal },
): Promise<{ status: number; body: unknown }> {
  const signals = [AbortSignal.timeout(REQUEST_TIMEOUT_MS)];
  if (init.signal) signals.push(init.signal);
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.form ? 'POST' : 'GET',
      headers: init.form
        ? { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }
        : { Accept: 'application/json' },
      body: init.form ? new URLSearchParams(init.form).toString() : undefined,
      signal: AbortSignal.any(signals),
    });
  } catch (err) {
    if (init.signal?.aborted) throw new SignInCancelledError('xAI sign-in was cancelled');
    if (err instanceof Error && err.name === 'TimeoutError') throw new Error(`xAI ${step} timed out`);
    throw new Error(`xAI ${step} could not reach xAI`);
  }
  const text = await res.text();
  try {
    return { status: res.status, body: text ? JSON.parse(text) : null };
  } catch {
    throw failure(step, res.status, 'not_json');
  }
}

/** CLIProxy's ValidateOAuthEndpoint: https on x.ai, or the overridden discovery's own origin. */
function checkEndpoint(raw: string | undefined, field: string, discoveryUrl: string): string {
  let url: URL;
  try {
    url = new URL((raw ?? '').trim());
  } catch {
    throw new Error(`xAI discovery gave no usable ${field}`);
  }
  const ok =
    discoveryUrl === DISCOVERY_URL
      ? url.protocol === 'https:' && (url.hostname === 'x.ai' || url.hostname.endsWith('.x.ai'))
      : url.origin === new URL(discoveryUrl).origin;
  if (!ok) throw new Error(`xAI discovery gave a ${field} outside xAI`);
  return url.toString();
}

/** xAI's endpoints from its discovery document, checked as CLIProxy does; `field` names the one a flow starts at. */
async function discover(
  discoveryUrl: string,
  field?: 'authorization_endpoint' | 'device_authorization_endpoint',
): Promise<{ start: string; token: string }> {
  const { status, body } = await request('discovery', discoveryUrl, {});
  if (status !== 200) throw failure('discovery', status, errorCode(body));
  const parsed = discoverySchema.safeParse(body);
  if (!parsed.success) throw failure('discovery', status, 'bad_response');
  return {
    start: field ? checkEndpoint(parsed.data[field], field, discoveryUrl) : '',
    token: checkEndpoint(parsed.data.token_endpoint, 'token_endpoint', discoveryUrl),
  };
}

/** Reads email and subject from the id_token without checking its signature, as CLIProxy does. */
function identity(idToken: string | null | undefined): { email: string | null; sub: string | null } {
  const payload = idToken?.split('.')[1];
  if (!payload) return { email: null, sub: null };
  try {
    const claims = idClaimsSchema.safeParse(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')));
    if (!claims.success) return { email: null, sub: null };
    return { email: claims.data.email?.trim() || null, sub: claims.data.sub?.trim() || null };
  } catch {
    return { email: null, sub: null };
  }
}

function toTokens(token: TokenResponse, tokenEndpoint: string, previous?: ProviderTokens): ProviderTokens {
  const id = identity(token.id_token);
  return {
    access_token: token.access_token,
    refresh_token: token.refresh_token || previous?.refresh_token || null,
    expires_at: token.expires_in ? new Date(Date.now() + token.expires_in * 1000).toISOString() : null,
    // CLIProxy labels an account with no email in its id_token "xAI".
    email: id.email ?? previous?.email ?? 'xAI',
    plan: null,
    account_id: id.sub ?? previous?.account_id ?? null,
    extra: { token_endpoint: tokenEndpoint, base_url: API_BASE_URL },
  };
}

function parseToken(step: string, status: number, body: unknown): TokenResponse {
  if (status !== 200) throw failure(step, status, errorCode(body));
  const parsed = tokenSchema.safeParse(body);
  if (!parsed.success) throw failure(step, status, 'bad_response');
  return parsed.data;
}

/** Keeps a `done` nobody awaits from becoming an unhandled rejection; awaiters still see the error. */
function quiet<T>(done: Promise<T>): Promise<T> {
  done.catch(() => {});
  return done;
}

async function startDevice(endpoints: Endpoints): Promise<PendingSignIn> {
  const { start, token: tokenEndpoint } = await discover(endpoints.discoveryUrl, 'device_authorization_endpoint');
  const { status, body } = await request('device code request', start, {
    form: { client_id: CLIENT_ID, scope: SCOPE },
  });
  if (status !== 200) throw failure('device code request', status, errorCode(body));
  const parsed = deviceCodeSchema.safeParse(body);
  if (!parsed.success) throw failure('device code request', status, 'bad_response');
  const device = parsed.data;

  const deadline = Date.now() + Math.min(MAX_WAIT_MS, (device.expires_in ?? Number.POSITIVE_INFINITY) * 1000);
  const step = (device.interval ?? DEFAULT_INTERVAL_S) * 1000;
  const controller = new AbortController();

  const poll = async (): Promise<ProviderTokens> => {
    let interval = step;
    for (;;) {
      const res = await request('token request', tokenEndpoint, {
        form: { grant_type: DEVICE_GRANT, device_code: device.device_code, client_id: CLIENT_ID },
        signal: controller.signal,
      });
      const code = errorCode(res.body);
      if (code === 'expired_token') throw new SignInExpiredError('The xAI sign-in code expired');
      if (code === 'access_denied') throw new Error('xAI sign-in was denied');
      // RFC 8628 adds 5 s on slow_down; this adds the starting interval, which xAI sets to 5 s.
      if (code === 'slow_down') interval += step;
      if (code !== 'authorization_pending' && code !== 'slow_down') {
        return toTokens(parseToken('token request', res.status, res.body), tokenEndpoint);
      }
      if (Date.now() + interval > deadline) throw new SignInExpiredError('The xAI sign-in code expired');
      try {
        await sleep(interval, undefined, { signal: controller.signal });
      } catch {
        throw new SignInCancelledError('xAI sign-in was cancelled');
      }
    }
  };

  return {
    // The verification URI is printed for `link`; the code goes alongside it.
    url: device.verification_uri ?? device.verification_uri_complete ?? '',
    code: device.user_code,
    paste: false,
    expiresAt: new Date(deadline).toISOString(),
    done: quiet(poll()),
    submit() {},
    cancel() {
      controller.abort();
    },
  };
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', (err: NodeJS.ErrnoException) => {
      reject(err.code === 'EADDRINUSE' ? new PortBusyError(`Port ${port} is taken; xAI sign-in needs it`) : err);
    });
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      // listen() on a TCP port always yields an AddressInfo, never a pipe name.
      resolve(typeof address === 'object' && address ? address.port : port);
    });
  });
}

async function startBrowser(endpoints: Endpoints): Promise<PendingSignIn> {
  const { start, token: tokenEndpoint } = await discover(endpoints.discoveryUrl, 'authorization_endpoint');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(16).toString('base64url');
  const nonce = randomBytes(16).toString('base64url');
  const controller = new AbortController();

  let settle: { resolve(tokens: ProviderTokens): void; reject(err: Error): void } | undefined;
  const done = quiet(
    new Promise<ProviderTokens>((resolve, reject) => {
      settle = { resolve, reject };
    }),
  );
  let finished = false;
  const finish = (outcome: ProviderTokens | Error) => {
    if (finished) return;
    finished = true;
    clearTimeout(expiry);
    server.close();
    if (outcome instanceof Error) settle?.reject(outcome);
    else settle?.resolve(outcome);
  };

  const exchange = async (code: string) => {
    const res = await request('token request', tokenEndpoint, {
      form: {
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: CLIENT_ID,
        code_verifier: verifier,
      },
      signal: controller.signal,
    });
    return toTokens(parseToken('token request', res.status, res.body), tokenEndpoint);
  };

  /** Takes the callback's query; returns false when it is not this sign-in's callback. */
  const callback = (params: URLSearchParams): boolean => {
    if (params.get('state') !== state) return false;
    const error = params.get('error');
    const code = params.get('code');
    if (error || !code) {
      finish(new Error(`xAI sign-in failed (${errorCode({ error }) ?? 'no_code'})`));
      return true;
    }
    exchange(code).then(finish, (err: unknown) =>
      finish(err instanceof Error ? err : new Error('xAI token request failed')),
    );
    return true;
  };

  const server = createServer((req, res) => {
    const url = URL.parse(req.url ?? '/', 'http://127.0.0.1');
    const ours = url?.pathname === '/callback' && callback(url.searchParams);
    res.writeHead(ours ? 200 : 400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(ours ? 'xAI sign-in received. You can close this tab.' : 'This is not an xAI sign-in callback.');
  });
  const port = await listen(server, endpoints.callbackPort);
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  const expiry = setTimeout(() => finish(new SignInExpiredError('The xAI sign-in took too long')), BROWSER_WAIT_MS);

  const url = new URL(start);
  for (const [key, value] of Object.entries({
    response_type: 'code',
    client_id: CLIENT_ID,
    redirect_uri: redirectUri,
    scope: SCOPE,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    nonce,
    plan: 'generic',
    referrer: 'cli-proxy-api',
  })) {
    url.searchParams.set(key, value);
  }

  return {
    url: url.toString(),
    code: null,
    paste: false,
    expiresAt: new Date(Date.now() + BROWSER_WAIT_MS).toISOString(),
    done,
    /** Takes the address the browser ended on, for when the callback could not reach this machine. */
    submit(pasted: string) {
      try {
        callback(new URL(pasted.trim()).searchParams);
      } catch {
        // Not an address; the sign-in keeps waiting.
      }
    },
    cancel() {
      controller.abort();
      finish(new SignInCancelledError('xAI sign-in was cancelled'));
    },
  };
}

export const XAI_SIGN_IN: ProviderSignIn = {
  modes: ['browser', 'link'],

  async start(mode: SignInMode, options) {
    const endpoints = readEndpoints(options.endpoints);
    if (mode === 'browser') return startBrowser(endpoints);
    if (mode === 'link') return startDevice(endpoints);
    throw new Error('xAI signs in through the browser or a link');
  },

  async refresh(tokens, options) {
    if (!tokens.refresh_token) throw new RefreshRefusedError('xAI account has no refresh token; sign in again');
    const tokenEndpoint =
      tokens.extra.token_endpoint ?? (await discover(readEndpoints(options.endpoints).discoveryUrl)).token;
    const res = await request('token refresh', tokenEndpoint, {
      form: { grant_type: 'refresh_token', client_id: CLIENT_ID, refresh_token: tokens.refresh_token },
    });
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new RefreshRefusedError(
        `xAI refused the refresh token (status ${res.status}${errorCode(res.body) ? `, ${errorCode(res.body)}` : ''})`,
      );
    }
    return toTokens(parseToken('token refresh', res.status, res.body), tokenEndpoint, tokens);
  },
};
