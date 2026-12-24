import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { ANTIGRAVITY_SIGN_IN } from '../src/accounts/sign-in/antigravity';
import { GEMINI_SIGN_IN } from '../src/accounts/sign-in/gemini';
import {
  ClientSecretMissingError,
  type PendingSignIn,
  PortBusyError,
  type ProviderTokens,
  RefreshRefusedError,
  SignInCancelledError,
} from '../src/accounts/sign-in/provider-sign-in';

type TokenForm = Record<string, string>;

/** A stand-in for Google's token, userinfo and Cloud Code endpoints. */
async function fakeGoogle() {
  const tokenForms: TokenForm[] = [];
  const loadBodies: unknown[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
      };
      const url = new URL(req.url ?? '/', 'http://fake');
      if (url.pathname === '/token') {
        const form = Object.fromEntries(new URLSearchParams(raw));
        tokenForms.push(form);
        if (form.grant_type === 'refresh_token') {
          if (form.refresh_token === 'revoked') {
            return json(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
          }
          return json(200, { access_token: 'access-refreshed', expires_in: 3599 });
        }
        if (form.code !== 'good-code')
          return json(400, { error: 'invalid_grant', error_description: 'secret-ish detail' });
        return json(200, { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3599, scope: 'x' });
      }
      if (url.pathname === '/userinfo') {
        if (!req.headers.authorization?.startsWith('Bearer access-')) return json(401, { error: 'unauthorized' });
        return json(200, { email: 'Operator@Example.com', id: '1234567890', verified_email: true });
      }
      if (url.pathname === '/v1internal:loadCodeAssist') {
        const body: unknown = JSON.parse(raw);
        loadBodies.push(body);
        return json(200, {
          cloudaicompanionProject: 'proj-abc123',
          currentTier: { id: 'free-tier' },
          paidTier: { id: 'g1-pro-tier' },
        });
      }
      json(404, { error: 'not_found' });
    });
  });
  const port = await listenOn(server, 0);
  servers.push(server);
  const base = `http://127.0.0.1:${port}`;
  return {
    tokenForms,
    loadBodies,
    endpoints: {
      authUrl: `${base}/auth`,
      tokenUrl: `${base}/token`,
      userInfoUrl: `${base}/userinfo`,
      cloudCodeUrl: base,
    },
  };
}

const servers: Server[] = [];
const pendings: PendingSignIn[] = [];
/** Stands in for the client secret the operator saves once; the repo holds no real one. */
const CLIENT_SECRET = 'test-client-secret';
afterEach(async () => {
  for (const pending of pendings.splice(0)) pending.cancel();
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

function listenOn(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

async function freePort(): Promise<number> {
  const server = createServer();
  const port = await listenOn(server, 0);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function track(pending: PendingSignIn): PendingSignIn {
  pendings.push(pending);
  return pending;
}

/** Plays the browser: Google redirects back to the loopback page with `code` and `state`. */
async function redirectBack(pending: PendingSignIn, params: Record<string, string>): Promise<Response> {
  const auth = new URL(pending.url);
  const callback = new URL(auth.searchParams.get('redirect_uri') ?? '');
  callback.hostname = '127.0.0.1';
  for (const [key, value] of Object.entries(params)) callback.searchParams.set(key, value);
  return fetch(callback);
}

const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

describe('Gemini sign-in', () => {
  it('signs in through the loopback page and reads the email', async () => {
    const google = await fakeGoogle();
    const pending = track(
      await GEMINI_SIGN_IN.start('browser', { endpoints: google.endpoints, clientSecret: CLIENT_SECRET }),
    );
    const auth = new URL(pending.url);
    expect(auth.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth2callback$/);
    expect(pending.paste).toBe(false);

    const page = await redirectBack(pending, { code: 'good-code', state: auth.searchParams.get('state') ?? '' });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('You can close this tab');

    const tokens = await pending.done;
    expect(tokens).toMatchObject({
      access_token: 'access-1',
      refresh_token: 'refresh-1',
      email: 'operator@example.com',
      account_id: '1234567890',
    });
    expect(Date.parse(tokens.expires_at ?? '')).toBeGreaterThan(Date.now());
    expect(google.tokenForms[0]).toMatchObject({
      code: 'good-code',
      redirect_uri: auth.searchParams.get('redirect_uri'),
      client_secret: CLIENT_SECRET,
    });
  });

  it('does not start without the client secret the operator saved', async () => {
    const google = await fakeGoogle();
    await expect(GEMINI_SIGN_IN.start('link', { endpoints: google.endpoints })).rejects.toBeInstanceOf(
      ClientSecretMissingError,
    );
    await expect(ANTIGRAVITY_SIGN_IN.start('link', { endpoints: google.endpoints })).rejects.toBeInstanceOf(
      ClientSecretMissingError,
    );
  });

  it('keeps waiting when the callback carries another state', async () => {
    const google = await fakeGoogle();
    const pending = track(
      await GEMINI_SIGN_IN.start('browser', { endpoints: google.endpoints, clientSecret: CLIENT_SECRET }),
    );
    const state = new URL(pending.url).searchParams.get('state') ?? '';

    const wrong = await redirectBack(pending, { code: 'good-code', state: 'someone-else' });
    expect(wrong.status).toBe(400);
    // An address that does not parse is an unknown page.
    const redirect = new URL(pending.url).searchParams.get('redirect_uri') ?? '';
    expect((await fetch(`http://127.0.0.1:${new URL(redirect).port}//`)).status).toBe(404);
    expect(google.tokenForms).toHaveLength(0);

    await redirectBack(pending, { code: 'good-code', state });
    await expect(pending.done).resolves.toMatchObject({ email: 'operator@example.com' });
  });

  it('link mode sends the authcode redirect with a PKCE challenge and exchanges the pasted code with its verifier', async () => {
    const google = await fakeGoogle();
    const pending = track(
      await GEMINI_SIGN_IN.start('link', { endpoints: google.endpoints, clientSecret: CLIENT_SECRET }),
    );
    const auth = new URL(pending.url);
    expect(pending.paste).toBe(true);
    expect(auth.searchParams.get('redirect_uri')).toBe('https://codeassist.google.com/authcode');
    expect(auth.searchParams.get('code_challenge_method')).toBe('S256');
    expect(Date.parse(pending.expiresAt) - Date.now()).toBeGreaterThan(14 * 60_000);

    pending.submit('  good-code \n');
    await expect(pending.done).resolves.toMatchObject({ access_token: 'access-1', email: 'operator@example.com' });
    const form = google.tokenForms[0];
    expect(form?.redirect_uri).toBe('https://codeassist.google.com/authcode');
    expect(challengeOf(form?.code_verifier ?? '')).toBe(auth.searchParams.get('code_challenge'));
  });

  it('a refused code rejects with the status and code only', async () => {
    const google = await fakeGoogle();
    const pending = track(
      await GEMINI_SIGN_IN.start('link', { endpoints: google.endpoints, clientSecret: CLIENT_SECRET }),
    );
    pending.submit('bad-code');
    const error = await pending.done.catch((e: unknown) => e);
    expect(String(error)).toContain('status 400, invalid_grant');
    expect(String(error)).not.toContain('secret-ish');
  });

  it('port busy rejects with PortBusyError', async () => {
    const google = await fakeGoogle();
    const holder = createServer();
    const port = await listenOn(holder, 0);
    servers.push(holder);
    await expect(
      GEMINI_SIGN_IN.start('browser', {
        endpoints: { ...google.endpoints, callbackPort: port },
        clientSecret: CLIENT_SECRET,
      }),
    ).rejects.toBeInstanceOf(PortBusyError);
  });

  it('cancel frees the port and rejects done', async () => {
    const google = await fakeGoogle();
    const port = await freePort();
    const pending = await GEMINI_SIGN_IN.start('browser', {
      endpoints: { ...google.endpoints, callbackPort: port },
      clientSecret: CLIENT_SECRET,
    });
    pending.cancel();
    await expect(pending.done).rejects.toBeInstanceOf(SignInCancelledError);

    const again = createServer();
    await expect(listenOn(again, port)).resolves.toBe(port);
    servers.push(again);
  });

  it('refreshes, and invalid_grant means sign in again', async () => {
    const google = await fakeGoogle();
    const tokens: ProviderTokens = {
      access_token: 'old',
      refresh_token: 'refresh-1',
      expires_at: new Date().toISOString(),
      email: 'operator@example.com',
      plan: null,
      account_id: null,
      extra: {},
    };
    const refreshed = await GEMINI_SIGN_IN.refresh?.(tokens, {
      endpoints: google.endpoints,
      clientSecret: CLIENT_SECRET,
    });
    expect(refreshed).toMatchObject({ access_token: 'access-refreshed', refresh_token: 'refresh-1' });

    await expect(
      GEMINI_SIGN_IN.refresh?.(
        { ...tokens, refresh_token: 'revoked' },
        { endpoints: google.endpoints, clientSecret: CLIENT_SECRET },
      ),
    ).rejects.toBeInstanceOf(RefreshRefusedError);
  });
});

describe('Antigravity sign-in', () => {
  it('signs in through the loopback page, with PKCE, and keeps the project and plan', async () => {
    const google = await fakeGoogle();
    const port = await freePort();
    const pending = track(
      await ANTIGRAVITY_SIGN_IN.start('browser', {
        endpoints: { ...google.endpoints, callbackPort: port },
        clientSecret: CLIENT_SECRET,
      }),
    );
    const auth = new URL(pending.url);
    expect(auth.searchParams.get('redirect_uri')).toBe(`http://localhost:${port}/oauth-callback`);
    expect(auth.searchParams.get('scope')).toContain('https://www.googleapis.com/auth/aicode');

    const page = await redirectBack(pending, { code: 'good-code', state: auth.searchParams.get('state') ?? '' });
    expect(page.status).toBe(200);

    await expect(pending.done).resolves.toMatchObject({
      access_token: 'access-1',
      refresh_token: 'refresh-1',
      email: 'operator@example.com',
      plan: 'g1-pro-tier',
      extra: { project_id: 'proj-abc123' },
    });
    expect(challengeOf(google.tokenForms[0]?.code_verifier ?? '')).toBe(auth.searchParams.get('code_challenge'));
    expect(google.loadBodies[0]).toMatchObject({ metadata: { ideType: 'ANTIGRAVITY' } });
  });

  it('link mode takes the pasted address without listening', async () => {
    const google = await fakeGoogle();
    const port = await freePort();
    const pending = track(
      await ANTIGRAVITY_SIGN_IN.start('link', {
        endpoints: { ...google.endpoints, callbackPort: port },
        clientSecret: CLIENT_SECRET,
      }),
    );
    expect(pending.paste).toBe(true);
    const auth = new URL(pending.url);
    const redirect = auth.searchParams.get('redirect_uri');
    expect(redirect).toBe(`http://localhost:${port}/oauth-callback`);
    await expect(fetch(`http://127.0.0.1:${port}/oauth-callback`)).rejects.toThrow();

    pending.submit(`${redirect}?state=${auth.searchParams.get('state')}&code=good-code&scope=x`);
    await expect(pending.done).resolves.toMatchObject({
      email: 'operator@example.com',
      extra: { project_id: 'proj-abc123' },
    });
    expect(google.tokenForms[0]).toMatchObject({ code: 'good-code', redirect_uri: redirect });
  });

  it('link mode rejects an address from another sign-in', async () => {
    const google = await fakeGoogle();
    const pending = track(
      await ANTIGRAVITY_SIGN_IN.start('link', { endpoints: google.endpoints, clientSecret: CLIENT_SECRET }),
    );
    pending.submit('http://localhost:51121/oauth-callback?state=other&code=good-code');
    await expect(pending.done).rejects.toThrow('another sign-in');
    expect(google.tokenForms).toHaveLength(0);
  });

  it('port busy rejects with PortBusyError', async () => {
    const google = await fakeGoogle();
    const holder = createServer();
    const port = await listenOn(holder, 0);
    servers.push(holder);
    await expect(
      ANTIGRAVITY_SIGN_IN.start('browser', {
        endpoints: { ...google.endpoints, callbackPort: port },
        clientSecret: CLIENT_SECRET,
      }),
    ).rejects.toBeInstanceOf(PortBusyError);
  });

  it('refreshes, and a revoked token means sign in again', async () => {
    const google = await fakeGoogle();
    const tokens: ProviderTokens = {
      access_token: 'old',
      refresh_token: 'refresh-1',
      expires_at: new Date().toISOString(),
      email: 'operator@example.com',
      plan: 'g1-pro-tier',
      account_id: '1234567890',
      extra: { project_id: 'proj-abc123' },
    };
    await expect(
      ANTIGRAVITY_SIGN_IN.refresh?.(tokens, { endpoints: google.endpoints, clientSecret: CLIENT_SECRET }),
    ).resolves.toMatchObject({
      access_token: 'access-refreshed',
      refresh_token: 'refresh-1',
      extra: { project_id: 'proj-abc123' },
    });
    await expect(
      ANTIGRAVITY_SIGN_IN.refresh?.(
        { ...tokens, refresh_token: 'revoked' },
        { endpoints: google.endpoints, clientSecret: CLIENT_SECRET },
      ),
    ).rejects.toBeInstanceOf(RefreshRefusedError);
  });
});
