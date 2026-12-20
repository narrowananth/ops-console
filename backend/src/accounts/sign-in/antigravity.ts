/**
 * Ported from CLIProxyAPI (MIT, router-for-me/CLIProxyAPI at be4991ff): `internal/auth/antigravity` and
 * `sdk/auth/antigravity*.go`. Google sign-in with PKCE, then Cloud Code's loadCodeAssist (and onboardUser when the
 * account has no project yet) for the project id and plan.
 *
 * Endpoint keys (`options.endpoints`):
 * - `authUrl`: Google's consent page, default https://accounts.google.com/o/oauth2/v2/auth
 * - `tokenUrl`: default https://oauth2.googleapis.com/token
 * - `userInfoUrl`: default https://www.googleapis.com/oauth2/v2/userinfo?alt=json
 * - `cloudCodeUrl`: Cloud Code base, default https://daily-cloudcode-pa.googleapis.com; an Antigravity run's chat goes
 *   there too (`backend/src/accounts/harness/antigravity-route.ts`)
 * - `callbackPort`: loopback port in the redirect, default 51121
 */
import { z } from 'zod';
import {
  BROWSER_TTL_MS,
  endpoint,
  errorBody,
  expiresAt,
  fetchUserInfo,
  GoogleRequestError,
  googleFetch,
  LINK_TTL_MS,
  parseTokens,
  pkcePair,
  port,
  postTokenForm,
  randomState,
  readJson,
  SignInRun,
  shortCode,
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

// Antigravity's installed-app client. Its secret comes from the Keychain (`oauth-client:antigravity`): this public repo
// holds none.
const CLIENT_ID = '1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com';
const CALLBACK_PORT = 51121;
const CALLBACK_PATH = '/oauth-callback';
const SCOPES = [
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/aicode',
  'https://www.googleapis.com/auth/cclog',
  'https://www.googleapis.com/auth/experimentsandconfigs',
];
/** The Antigravity client's User-Agent, which its sign-in and its chat (`harness/antigravity-route.ts`) send. */
export const USER_AGENT = 'antigravity/hub/2.40.0 (aidev_client; os_type=darwin; arch=arm64; cl=1042482837)';
const MAX_TOKEN_SECONDS = 24 * 60 * 60;
const ONBOARD_POLL_MS = 1_000;
const ONBOARD_POLLS = 30;

const DEFAULTS = {
  authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  userInfoUrl: 'https://www.googleapis.com/oauth2/v2/userinfo?alt=json',
  cloudCodeUrl: 'https://daily-cloudcode-pa.googleapis.com',
};

type Urls = typeof DEFAULTS & { secret: string };

function urls(endpoints: SignInEndpoints | undefined, secret: string | undefined): Urls {
  if (!secret)
    throw new ClientSecretMissingError(
      `Antigravity's OAuth client secret is not on this machine: sign the account in again to enter it`,
    );
  return {
    authUrl: endpoint(endpoints, 'authUrl', DEFAULTS.authUrl),
    tokenUrl: endpoint(endpoints, 'tokenUrl', DEFAULTS.tokenUrl),
    userInfoUrl: endpoint(endpoints, 'userInfoUrl', DEFAULTS.userInfoUrl),
    secret,
    cloudCodeUrl: endpoint(endpoints, 'cloudCodeUrl', DEFAULTS.cloudCodeUrl),
  };
}

const tierSchema = z
  .object({ id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/) })
  .optional()
  .catch(undefined);
const projectSchema = z
  .union([z.string(), z.object({ id: z.string() })])
  .optional()
  .catch(undefined);

const loadCodeAssistSchema = z.object({
  cloudaicompanionProject: projectSchema,
  paidTier: tierSchema,
  currentTier: tierSchema,
  allowedTiers: z
    .array(z.object({ id: z.string(), isDefault: z.boolean().optional() }))
    .optional()
    .catch(undefined),
});
type LoadCodeAssist = z.infer<typeof loadCodeAssistSchema>;

const onboardSchema = z.object({
  name: z.string().optional(),
  done: z.boolean().optional(),
  response: z.object({ cloudaicompanionProject: projectSchema }).optional(),
});

const refreshSchema = z.object({
  access_token: z.string().trim().min(1),
  refresh_token: z.string().trim().optional(),
  expires_in: z.number().positive(),
});

/** A bare project id; `projects/x` loses its prefix, workspace placeholders count as none. */
function projectId(value: z.infer<typeof projectSchema>): string | null {
  const raw = (typeof value === 'string' ? value : value?.id)?.trim();
  if (!raw) return null;
  const id = raw.toLowerCase().startsWith('projects/') ? raw.slice('projects/'.length) : raw;
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(id)) return null;
  if (['default-cli-project', 'outside-of-project', 'agy-sobi-project'].includes(id)) return null;
  return id;
}

/** The tier onboarding asks for: paid, then current, then the default allowed tier. */
function onboardTier(load: LoadCodeAssist): string | null {
  return load.paidTier?.id ?? load.currentTier?.id ?? load.allowedTiers?.find((tier) => tier.isDefault)?.id ?? null;
}

/** The plan to show: the paid tier when there is one, else the current tier (such as `free-tier`). */
function planName(load: LoadCodeAssist): string | null {
  const paid = load.paidTier?.id;
  if (paid && paid.toLowerCase() !== 'free-tier') return paid;
  return load.currentTier?.id ?? paid ?? null;
}

function cloudCodeHeaders(accessToken: string): Record<string, string> {
  return { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', 'User-Agent': USER_AGENT };
}

async function loadCodeAssist(u: Urls, accessToken: string, project: string | null, signal: AbortSignal) {
  const body: Record<string, unknown> = { metadata: { ideType: 'ANTIGRAVITY' }, mode: 'FULL_ELIGIBILITY_CHECK' };
  if (project) body.cloudaicompanionProject = project;
  const response = await googleFetch(
    'Antigravity plan lookup',
    `${u.cloudCodeUrl}/v1internal:loadCodeAssist`,
    { method: 'POST', headers: cloudCodeHeaders(accessToken), body: JSON.stringify(body) },
    signal,
  );
  return readJson('Antigravity plan lookup', response, loadCodeAssistSchema);
}

async function onboard(u: Urls, accessToken: string, tierId: string, signal: AbortSignal): Promise<string> {
  const what = 'Antigravity project set-up';
  const first = await googleFetch(
    what,
    `${u.cloudCodeUrl}/v1internal:onboardUser`,
    {
      method: 'POST',
      headers: cloudCodeHeaders(accessToken),
      body: JSON.stringify({ tierId, metadata: { ideType: 'ANTIGRAVITY' } }),
    },
    signal,
  );
  let operation = await readJson(what, first, onboardSchema);
  const name = operation.name?.trim().replace(/^\/?v1internal\//, '');
  for (let poll = 0; !operation.done; poll++) {
    if (!name || !/^[A-Za-z0-9._~:/-]{1,512}$/.test(name) || name.split('/').some((s) => s === '' || s === '..')) {
      throw new Error(`${what} gave no operation to wait on`);
    }
    if (poll >= ONBOARD_POLLS) throw new Error(`${what} did not finish`);
    await new Promise((resolve) => setTimeout(resolve, ONBOARD_POLL_MS));
    const next = await googleFetch(
      what,
      `${u.cloudCodeUrl}/v1internal/${name}`,
      { headers: cloudCodeHeaders(accessToken) },
      signal,
    );
    operation = await readJson(what, next, onboardSchema);
  }
  const id = projectId(operation.response?.cloudaicompanionProject);
  if (!id) throw new Error(`${what} returned no project`);
  return id;
}

/** Project id and plan, as CLIProxy's login does: loadCodeAssist, onboarding when there is no project yet. */
async function discoverProject(u: Urls, accessToken: string, signal: AbortSignal) {
  const load = await loadCodeAssist(u, accessToken, null, signal);
  const found = projectId(load.cloudaicompanionProject);
  if (!found) {
    const tier = onboardTier(load);
    if (!tier) throw new Error('Antigravity offered this account no plan');
    return { projectId: await onboard(u, accessToken, tier, signal), plan: planName(load) };
  }
  if (load.paidTier) return { projectId: found, plan: planName(load) };
  // The paid tier comes back only when the request names the project.
  const second = await loadCodeAssist(u, accessToken, found, signal);
  return {
    projectId: projectId(second.cloudaicompanionProject) ?? found,
    plan: planName({ ...load, paidTier: second.paidTier, currentTier: second.currentTier ?? load.currentTier }),
  };
}

async function exchange(
  u: Urls,
  code: string,
  redirectUri: string,
  verifier: string,
  signal: AbortSignal,
): Promise<ProviderTokens> {
  const issued = Date.now();
  const { response, body } = await postTokenForm(
    'Antigravity sign-in',
    u.tokenUrl,
    {
      code,
      client_id: CLIENT_ID,
      client_secret: u.secret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: verifier,
    },
    signal,
  );
  const token = parseTokens('Antigravity sign-in', response, body);
  if (!token.refresh_token) throw new Error('Antigravity sign-in returned no refresh token');
  const user = await fetchUserInfo(u.userInfoUrl, token.access_token, signal, { 'User-Agent': USER_AGENT });
  const project = await discoverProject(u, token.access_token, signal);
  return {
    access_token: token.access_token,
    refresh_token: token.refresh_token,
    expires_at: expiresAt(Math.min(token.expires_in, MAX_TOKEN_SECONDS), issued),
    email: user.email,
    plan: project.plan,
    account_id: user.id,
    extra: { project_id: project.projectId },
  };
}

/** Code and state from the address the browser ended on, its query or fragment, or a bare code. */
export function parsePastedCallback(
  pasted: string,
): { code: string | null; state: string | null; error: string | null } | null {
  const trimmed = pasted.trim();
  if (!trimmed) return null;
  let candidate = trimmed;
  if (!candidate.includes('://')) {
    if (candidate.startsWith('?')) candidate = `http://localhost${candidate}`;
    else if (/[/?#:]/.test(candidate)) candidate = `http://${candidate}`;
    else if (candidate.includes('=')) candidate = `http://localhost/?${candidate}`;
    else return { code: candidate, state: null, error: null };
  }
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return { code: null, state: null, error: 'invalid_callback' };
  }
  const fragment = new URLSearchParams(url.hash.replace(/^#/, ''));
  const read = (key: string) => url.searchParams.get(key)?.trim() || fragment.get(key)?.trim() || null;
  let code = read('code');
  let state = read('state');
  if (code && !state && code.includes('#'))
    [code, state] = [code.slice(0, code.indexOf('#')), code.slice(code.indexOf('#') + 1)];
  const error = read('error') ?? (read('error_description') ? 'error' : null);
  return { code, state, error };
}

function codeHandler(u: Urls, run: SignInRun, redirectUri: string, state: string, verifier: string) {
  /** Handles a code from the loopback page or the pasted address; a bare pasted code carries no state to check. */
  const accept = (code: string | null, gotState: string | null, error: string | null) => {
    if (error) return run.fail(new Error(`Google refused the sign-in (${shortCode(error) ?? 'error'})`));
    if (gotState !== null && gotState !== state)
      return run.fail(new Error('The pasted address is from another sign-in'));
    if (!code) return run.fail(new Error('Google sent no sign-in code'));
    run.complete((signal) => exchange(u, code, redirectUri, verifier, signal));
  };
  return (pasted: string) => {
    const parsed = parsePastedCallback(pasted);
    if (parsed) accept(parsed.code, parsed.state, parsed.error);
  };
}

function authUrl(base: string, redirectUri: string, state: string, challenge: string): string {
  const url = new URL(base);
  const params = {
    access_type: 'offline',
    client_id: CLIENT_ID,
    prompt: 'consent',
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  };
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

/** CLIProxy's terminal refresh errors: these mean the account must sign in again; anything else may pass. */
function refreshRefused(status: number, body: unknown): boolean {
  if (status !== 400 && status !== 401 && status !== 403) return false;
  const parsed = errorBody(body);
  if (!parsed) return false;
  const code = parsed.error.trim().toLowerCase();
  if (
    [
      'invalid_client',
      'unauthorized_client',
      'invalid_rapt',
      'token_revoked',
      'refresh_token_revoked',
      'refresh_token_expired',
    ].includes(code)
  ) {
    return true;
  }
  if (code !== 'invalid_grant') return false;
  if (parsed.error_subtype?.trim().toLowerCase() === 'invalid_rapt') return true;
  const description = parsed.error_description?.trim().toLowerCase().replace(/\.$/, '');
  return [
    'token has been expired or revoked',
    'refresh token expired',
    'refresh token revoked',
    'refresh token has been revoked',
  ].includes(description ?? '');
}

export const ANTIGRAVITY_SIGN_IN: ProviderSignIn = {
  modes: ['browser', 'link'],
  clientSecret: true,

  async start(
    mode: SignInMode,
    options: { endpoints?: SignInEndpoints; clientSecret?: string },
  ): Promise<PendingSignIn> {
    if (mode !== 'browser' && mode !== 'link') throw new Error(`Antigravity does not sign in by ${mode}`);
    const u = urls(options.endpoints, options.clientSecret);
    const state = randomState(16);
    const { verifier, challenge } = pkcePair(96);
    const wanted = port(options.endpoints, CALLBACK_PORT);

    if (mode === 'link') {
      // The redirect stays the loopback address; the operator pastes where the browser ended.
      const redirectUri = `http://localhost:${wanted}${CALLBACK_PATH}`;
      const run = new SignInRun(LINK_TTL_MS);
      return run.pending(
        authUrl(u.authUrl, redirectUri, state, challenge),
        true,
        codeHandler(u, run, redirectUri, state, verifier),
      );
    }

    const loopback = await listenForCallback({ port: wanted, path: CALLBACK_PATH, state });
    const redirectUri = `http://localhost:${loopback.port}${CALLBACK_PATH}`;
    const run = new SignInRun(BROWSER_TTL_MS, loopback.close);
    const submit = codeHandler(u, run, redirectUri, state, verifier);
    void loopback.params.then((params) => submit(`?${params.toString()}`));
    // CLIProxy also takes the pasted address while it waits, for a browser on another machine.
    return run.pending(authUrl(u.authUrl, redirectUri, state, challenge), false, submit);
  },

  async refresh(
    tokens: ProviderTokens,
    options: { endpoints?: SignInEndpoints; clientSecret?: string },
  ): Promise<ProviderTokens> {
    if (!tokens.refresh_token) throw new RefreshRefusedError('Antigravity has no refresh token; sign in again');
    const u = urls(options.endpoints, options.clientSecret);
    const issued = Date.now();
    const { response, body } = await postTokenForm('Antigravity token refresh', u.tokenUrl, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: CLIENT_ID,
      client_secret: u.secret,
    });
    if (!response.ok && refreshRefused(response.status, body)) {
      throw new RefreshRefusedError(`Google refused the refresh token (${errorBody(body)?.error ?? 'error'})`);
    }
    if (!response.ok)
      throw new GoogleRequestError('Antigravity token refresh', response.status, errorBody(body)?.error ?? null);
    const parsed = refreshSchema.safeParse(body);
    if (!parsed.success) throw new Error('Antigravity token refresh gave an answer the console cannot read');
    return {
      ...tokens,
      access_token: parsed.data.access_token,
      refresh_token: parsed.data.refresh_token || tokens.refresh_token,
      expires_at: expiresAt(Math.min(parsed.data.expires_in, MAX_TOKEN_SECONDS), issued),
    };
  },
};
