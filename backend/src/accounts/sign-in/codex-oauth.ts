/**
 * ChatGPT sign-in through OpenAI's Codex OAuth: browser sign-in with PKCE, device code sign-in, and token refresh.
 * Ported from CLIProxyAPI (MIT, router-for-me/CLIProxyAPI at be4991ff), Copyright (c) 2025 Luis Pater;
 * 2025.9-present Router-For.ME.
 *
 * Tokens never reach an error message: OpenAI's answers are reduced to a status and its short error code.
 */
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { listenForCallback, PortBusyError } from './codex-callback';
import {
  SignInCancelledError as AnyCancelled,
  SignInExpiredError as AnyExpired,
  RefreshRefusedError as AnyRefreshRefused,
} from './provider-sign-in';

export { PortBusyError };

/** The Codex CLI's public client; CLIProxy ships it too. */
export const CODEX_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';

export type CodexTokens = {
  access_token: string;
  refresh_token: string;
  id_token: string;
  /** ISO time the access token ends. */
  expires_at: string;
  chatgpt_account_id: string;
  email: string;
  /** free, plus, pro, team and so on, from the token's claims. */
  plan: string;
};

export type AuthEndpoints = { authBase: string; callbackPort: number };

export const OPENAI_AUTH: AuthEndpoints = { authBase: 'https://auth.openai.com', callbackPort: 1455 };
/** The second callback port OpenAI's client allows, for when 1455 is taken. */
const FALLBACK_CALLBACK_PORT = 1457;

/** Listens for the callback on the first of `ports` that is free; the last one's PortBusyError when none is. */
async function listenOnFirstFree(ports: number[], state: string) {
  for (const [at, port] of ports.entries()) {
    try {
      return { callback: await listenForCallback(port, state), port };
    } catch (error) {
      if (!(error instanceof PortBusyError) || at === ports.length - 1) throw error;
    }
  }
  throw new PortBusyError(ports[0] ?? FALLBACK_CALLBACK_PORT);
}

export class SignInExpiredError extends AnyExpired {
  constructor(message = 'The ChatGPT sign-in expired; start it again') {
    super(message);
    this.name = 'SignInExpiredError';
  }
}

export class SignInCancelledError extends AnyCancelled {
  constructor() {
    super('The ChatGPT sign-in was cancelled');
    this.name = 'SignInCancelledError';
  }
}

/** OpenAI will not refresh this sign-in again; the account must sign in again. */
export class RefreshRefusedError extends AnyRefreshRefused {
  constructor(reason: string) {
    super(`OpenAI refused to refresh the sign-in (${reason}); sign in again`);
    this.name = 'RefreshRefusedError';
  }
}

const BROWSER_TIMEOUT_MS = 5 * 60_000;
const DEVICE_TIMEOUT_MS = 15 * 60_000;
const DEVICE_POLL_MS = 5_000;
const REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_PLAN = 'free';

/** Refusals after which the refresh token can never work again. */
const TERMINAL_REFRESH = [
  'refresh_token_reused',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'token_revoked',
  'invalid_grant',
  'invalid_client',
];

const Claims = z.object({
  email: z.string().optional(),
  'https://api.openai.com/auth': z
    .object({ chatgpt_account_id: z.string().optional(), chatgpt_plan_type: z.string().optional() })
    .optional(),
  // Access tokens carry the email here rather than at the top.
  'https://api.openai.com/profile': z.object({ email: z.string().optional() }).optional(),
});

const SignInAnswer = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  id_token: z.string().min(1),
  expires_in: z.number().positive(),
});

// OpenAI may leave the id token out of a refresh; the access token then names the account.
const RefreshAnswer = SignInAnswer.extend({ id_token: z.string().optional() });

const DeviceCode = z.object({
  device_auth_id: z.string().min(1),
  user_code: z.string().optional(),
  usercode: z.string().optional(),
  interval: z.union([z.number(), z.string()]).optional(),
});

const DeviceGrant = z.object({ authorization_code: z.string().min(1), code_verifier: z.string().min(1) });

const OAuthError = z.object({
  error: z.union([z.string(), z.object({ code: z.string().optional() })]),
});

/** Email, plan and ChatGPT account id from a token's claims. The signature is not checked: the token came from OpenAI over TLS. */
export function claimsOf(idToken: string): { email: string; plan: string; chatgpt_account_id: string } {
  const payload = idToken.split('.')[1];
  if (!payload) throw new Error('The ChatGPT token is not a JWT');
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch (cause) {
    throw new Error('The ChatGPT token has unreadable claims', { cause });
  }
  const claims = Claims.parse(json);
  const auth = claims['https://api.openai.com/auth'];
  return {
    email: claims.email || claims['https://api.openai.com/profile']?.email || '',
    plan: auth?.chatgpt_plan_type?.trim() || DEFAULT_PLAN,
    chatgpt_account_id: auth?.chatgpt_account_id ?? '',
  };
}

export async function startBrowserSignIn(
  options: { endpoints?: AuthEndpoints; timeoutMs?: number; now?: () => number } = {},
): Promise<{ url: string; done: Promise<CodexTokens>; cancel(): void }> {
  const endpoints = options.endpoints ?? OPENAI_AUTH;
  const now = options.now ?? Date.now;
  const verifier = randomBytes(96).toString('base64url');
  const state = randomBytes(32).toString('base64url');
  // OpenAI's client allows 127.0.0.1 on 1455, or 1457 when 1455 is taken, as the Codex CLI does.
  const { callback, port } = await listenOnFirstFree(
    endpoints.authBase === OPENAI_AUTH.authBase
      ? [endpoints.callbackPort, FALLBACK_CALLBACK_PORT]
      : [endpoints.callbackPort],
    state,
  );
  const redirectUri = `http://127.0.0.1:${port}/auth/callback`;
  const url = `${endpoints.authBase}/oauth/authorize?${new URLSearchParams({
    client_id: CODEX_CLIENT_ID,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: 'openid profile email offline_access',
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    prompt: 'login',
    id_token_add_organizations: 'true',
    codex_cli_simplified_flow: 'true',
    originator: 'codex_cli_rs',
  })}`;

  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(new SignInExpiredError()), options.timeoutMs ?? BROWSER_TIMEOUT_MS);
  const done = (async () => {
    try {
      const code = await untilAborted(callback.code, stop.signal);
      clearTimeout(timer);
      await callback.close();
      return await exchangeCode(
        endpoints,
        { code, redirect_uri: redirectUri, code_verifier: verifier },
        now,
        stop.signal,
      );
    } finally {
      clearTimeout(timer);
      await callback.close();
    }
  })();
  // The caller may cancel and never await `done`; its rejection must not end the daemon.
  done.catch(() => {});
  return { url, done, cancel: () => stop.abort(new SignInCancelledError()) };
}

export async function startDeviceSignIn(
  options: { endpoints?: AuthEndpoints; timeoutMs?: number; pollMs?: number } = {},
): Promise<{
  verificationUrl: string;
  userCode: string;
  expiresAt: string;
  done: Promise<CodexTokens>;
  cancel(): void;
}> {
  const endpoints = options.endpoints ?? OPENAI_AUTH;
  const timeoutMs = options.timeoutMs ?? DEVICE_TIMEOUT_MS;
  const res = await request(
    `${endpoints.authBase}/api/accounts/deviceauth/usercode`,
    jsonBody({ client_id: CODEX_CLIENT_ID }),
  );
  if (!res.ok) throw await failure(res, "OpenAI's device sign-in");
  const device = DeviceCode.parse(await res.json());
  const userCode = (device.user_code || device.usercode || '').trim();
  if (!userCode) throw new Error("OpenAI's device sign-in gave no code");
  const pollMs = options.pollMs ?? (Number(device.interval) > 0 ? Number(device.interval) * 1000 : DEVICE_POLL_MS);

  const stop = new AbortController();
  const timer = setTimeout(
    () => stop.abort(new SignInExpiredError('The ChatGPT sign-in code expired; start the sign-in again')),
    timeoutMs,
  );
  const done = (async () => {
    try {
      const body = jsonBody({ device_auth_id: device.device_auth_id, user_code: userCode });
      for (;;) {
        const poll = await request(`${endpoints.authBase}/api/accounts/deviceauth/token`, body, stop.signal);
        // 403 and 404 mean the code was not entered yet.
        if (poll.status === 403 || poll.status === 404) {
          await poll.body?.cancel();
          await sleep(pollMs, stop.signal);
          continue;
        }
        if (!poll.ok) throw await failure(poll, "OpenAI's device sign-in");
        const grant = DeviceGrant.parse(await poll.json());
        clearTimeout(timer);
        return await exchangeCode(
          endpoints,
          {
            code: grant.authorization_code,
            redirect_uri: `${endpoints.authBase}/deviceauth/callback`,
            code_verifier: grant.code_verifier,
          },
          Date.now,
          stop.signal,
        );
      }
    } finally {
      clearTimeout(timer);
    }
  })();
  done.catch(() => {});
  return {
    verificationUrl: `${endpoints.authBase}/codex/device`,
    userCode,
    expiresAt: new Date(Date.now() + timeoutMs).toISOString(),
    done,
    cancel: () => stop.abort(new SignInCancelledError()),
  };
}

// OpenAI rotates the refresh token, so two refreshes with the same one would spend it twice and the second is refused.
const refreshing = new Map<string, Promise<CodexTokens>>();

/** New tokens for a refresh token. Concurrent calls with the same token share one request. */
export function refreshTokens(refreshToken: string, options: { endpoints?: AuthEndpoints } = {}): Promise<CodexTokens> {
  const running = refreshing.get(refreshToken);
  if (running) return running;
  const call = refreshOnce(refreshToken, options.endpoints ?? OPENAI_AUTH).finally(() =>
    refreshing.delete(refreshToken),
  );
  refreshing.set(refreshToken, call);
  return call;
}

async function refreshOnce(refreshToken: string, endpoints: AuthEndpoints): Promise<CodexTokens> {
  const res = await request(
    `${endpoints.authBase}/oauth/token`,
    formBody({
      grant_type: 'refresh_token',
      client_id: CODEX_CLIENT_ID,
      refresh_token: refreshToken,
      scope: 'openid profile email',
    }),
  );
  if (!res.ok) {
    const text = (await res.text()).toLowerCase();
    const terminal = TERMINAL_REFRESH.find((code) => text.includes(code));
    if (terminal) throw new RefreshRefusedError(terminal);
    if (res.status === 401) throw new RefreshRefusedError('401');
    throw new Error(`OpenAI's token refresh answered ${res.status}`);
  }
  // A 200 spends the old refresh token; without a usable new one the account cannot refresh again.
  const answer = RefreshAnswer.safeParse(await res.json().catch(() => null));
  if (!answer.success) throw new RefreshRefusedError('no new refresh token');
  return tokensOf(answer.data, Date.now);
}

async function exchangeCode(
  endpoints: AuthEndpoints,
  grant: { code: string; redirect_uri: string; code_verifier: string },
  now: () => number,
  stop: AbortSignal,
): Promise<CodexTokens> {
  const res = await request(
    `${endpoints.authBase}/oauth/token`,
    formBody({ grant_type: 'authorization_code', client_id: CODEX_CLIENT_ID, ...grant }),
    stop,
  );
  if (!res.ok) throw await failure(res, "OpenAI's sign-in");
  const tokens = tokensOf(SignInAnswer.parse(await res.json()), now);
  if (!tokens.email) throw new Error("OpenAI's sign-in named no email");
  return tokens;
}

function tokensOf(answer: z.infer<typeof RefreshAnswer>, now: () => number): CodexTokens {
  return {
    access_token: answer.access_token,
    refresh_token: answer.refresh_token,
    id_token: answer.id_token ?? '',
    expires_at: new Date(now() + answer.expires_in * 1000).toISOString(),
    ...claimsOf(answer.id_token ?? answer.access_token),
  };
}

function formBody(fields: Record<string, string>): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(fields).toString(),
  };
}

function jsonBody(fields: Record<string, string>): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(fields),
  };
}

/** A request to OpenAI that gives up after 30 s, or at once when `stop` fires, rejecting with stop's reason. */
async function request(url: string, init: RequestInit, stop?: AbortSignal): Promise<Response> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: stop ? AbortSignal.any([stop, timeout]) : timeout });
  } catch (cause) {
    if (stop?.aborted) throw stop.reason;
    throw new Error(`Could not reach ${new URL(url).host}`, { cause });
  }
}

/** A safe error for a refused request: the status and OpenAI's error code, never the body. */
async function failure(res: Response, what: string): Promise<Error> {
  const parsed = OAuthError.safeParse(await res.json().catch(() => null));
  const raw = parsed.success
    ? typeof parsed.data.error === 'string'
      ? parsed.data.error
      : parsed.data.error.code
    : '';
  const code = raw && /^[\w.-]{1,60}$/.test(raw) ? `: ${raw}` : '';
  return new Error(`${what} answered ${res.status}${code}`);
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    promise.then(resolve, reject);
  });
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
