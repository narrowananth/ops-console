import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEEPSEEK_SIGN_IN } from '../src/accounts/sign-in/deepseek';
import {
  type ProviderTokens,
  RefreshRefusedError,
  SignInCancelledError,
  SignInExpiredError,
} from '../src/accounts/sign-in/provider-sign-in';
import { XAI_SIGN_IN } from '../src/accounts/sign-in/xai';

type Reply = { status: number; body: unknown };
type Handler = (req: IncomingMessage, body: string, origin: string) => Reply;

/** An in-process HTTP stand-in: each test sets `routes` to what the provider should answer. */
async function fakeServer(routes: () => Record<string, Handler>): Promise<{ origin: string; server: Server }> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const route = routes()[`${req.method} ${new URL(req.url ?? '/', origin).pathname}`];
      const reply = route ? route(req, body, origin) : { status: 404, body: { error: 'not_found' } };
      res.writeHead(reply.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

function idToken(claims: Record<string, string>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part(claims)}.sig`;
}

describe('xAI sign-in', () => {
  let origin: string;
  let server: Server;
  let tokenReplies: Reply[];
  let tokenForms: URLSearchParams[];
  let discovery: (origin: string) => Record<string, string>;
  let challenge: string | null;

  const endpoints = () => ({ discoveryUrl: `${origin}/.well-known/openid-configuration`, callbackPort: 0 });

  beforeEach(async () => {
    tokenReplies = [];
    tokenForms = [];
    challenge = null;
    discovery = (o) => ({
      authorization_endpoint: `${o}/authorize`,
      device_authorization_endpoint: `${o}/device`,
      token_endpoint: `${o}/token`,
    });
    ({ origin, server } = await fakeServer(() => ({
      'GET /.well-known/openid-configuration': (_req, _body, o) => ({ status: 200, body: discovery(o) }),
      'POST /device': () => {
        return {
          status: 200,
          body: {
            device_code: 'device-abc',
            user_code: 'ABCD-1234',
            verification_uri: 'https://accounts.x.ai/device',
            verification_uri_complete: 'https://accounts.x.ai/device?user_code=ABCD-1234',
            expires_in: 600,
            interval: 0.01,
          },
        };
      },
      'POST /token': (_req, body) => {
        const form = new URLSearchParams(body);
        tokenForms.push(form);
        const verifier = form.get('code_verifier');
        if (verifier && createHash('sha256').update(verifier).digest('base64url') !== challenge) {
          return { status: 400, body: { error: 'invalid_grant' } };
        }
        return tokenReplies.shift() ?? { status: 400, body: { error: 'authorization_pending' } };
      },
    })));
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  const granted = (accessToken: string): Reply => ({
    status: 200,
    body: {
      access_token: accessToken,
      refresh_token: 'refresh-1',
      expires_in: 3600,
      id_token: idToken({ email: 'grok@example.com', sub: 'user-1' }),
    },
  });

  it('link mode waits out authorization_pending and slow_down, then returns the account', async () => {
    tokenReplies = [
      { status: 400, body: { error: 'authorization_pending' } },
      { status: 400, body: { error: 'slow_down' } },
      granted('access-1'),
    ];
    const pending = await XAI_SIGN_IN.start('link', { endpoints: endpoints() });
    expect(pending.url).toBe('https://accounts.x.ai/device');
    expect(pending.code).toBe('ABCD-1234');

    const tokens = await pending.done;
    expect(tokens).toMatchObject({
      access_token: 'access-1',
      refresh_token: 'refresh-1',
      email: 'grok@example.com',
      account_id: 'user-1',
      plan: null,
    });
    expect(Date.parse(tokens.expires_at ?? '')).toBeGreaterThan(Date.now());
    expect(tokenForms[0]?.get('client_id')).toBe('b1a00492-073a-47ea-816f-4c329264a828');
    expect(tokenForms.map((f) => f.get('grant_type'))).toEqual(
      Array(3).fill('urn:ietf:params:oauth:grant-type:device_code'),
    );
  });

  it('link mode rejects with SignInExpiredError when the device code expires', async () => {
    tokenReplies = [{ status: 400, body: { error: 'expired_token' } }];
    const pending = await XAI_SIGN_IN.start('link', { endpoints: endpoints() });
    await expect(pending.done).rejects.toBeInstanceOf(SignInExpiredError);
  });

  it('cancel stops polling and rejects with SignInCancelledError', async () => {
    const pending = await XAI_SIGN_IN.start('link', { endpoints: endpoints() });
    await new Promise((resolve) => setTimeout(resolve, 30));
    pending.cancel();
    await expect(pending.done).rejects.toBeInstanceOf(SignInCancelledError);
    // A poll sent just before the cancel can reach the server after it; count from once it has landed.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const polls = tokenForms.length;
    // Five polling intervals: a poller still running would send more.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(tokenForms.length).toBe(polls);
  });

  it('a failed sign-in nobody awaits raises no unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', listener);
    tokenReplies = [{ status: 400, body: { error: 'expired_token' } }];
    await XAI_SIGN_IN.start('link', { endpoints: endpoints() });
    await new Promise((resolve) => setTimeout(resolve, 50));
    process.off('unhandledRejection', listener);
    expect(unhandled).toEqual([]);
  });

  it('refuses discovery endpoints outside the discovery origin', async () => {
    discovery = (o) => ({ device_authorization_endpoint: `${o}/device`, token_endpoint: 'https://evil.example/token' });
    await expect(XAI_SIGN_IN.start('link', { endpoints: endpoints() })).rejects.toThrow(/token_endpoint outside xAI/);
  });

  it('browser mode sends xAI back to the loopback callback with a PKCE code', async () => {
    const pending = await XAI_SIGN_IN.start('browser', { endpoints: endpoints() });
    const authorize = new URL(pending.url);
    expect(`${authorize.origin}${authorize.pathname}`).toBe(`${origin}/authorize`);
    expect(authorize.searchParams.get('client_id')).toBe('b1a00492-073a-47ea-816f-4c329264a828');
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    const redirect = authorize.searchParams.get('redirect_uri') ?? '';
    expect(redirect).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);

    challenge = authorize.searchParams.get('code_challenge');
    tokenReplies = [granted('access-browser')];
    // An address that does not parse is not the callback, and the sign-in keeps waiting.
    expect((await fetch(`${new URL(redirect).origin}//`)).status).toBe(400);
    const callback = await fetch(`${redirect}?code=auth-code&state=${authorize.searchParams.get('state')}`);
    expect(callback.status).toBe(200);
    await expect(pending.done).resolves.toMatchObject({ access_token: 'access-browser', email: 'grok@example.com' });
    expect(tokenForms[0]?.get('grant_type')).toBe('authorization_code');
  });

  const signedIn = (): ProviderTokens => ({
    access_token: 'old-access',
    refresh_token: 'refresh-1',
    expires_at: null,
    email: 'grok@example.com',
    plan: null,
    account_id: 'user-1',
    extra: {},
  });

  it('refresh trades the refresh token for a new access token', async () => {
    tokenReplies = [{ status: 200, body: { access_token: 'access-2', expires_in: 3600 } }];
    const tokens = await XAI_SIGN_IN.refresh?.(signedIn(), { endpoints: endpoints() });
    expect(tokens).toMatchObject({ access_token: 'access-2', refresh_token: 'refresh-1', email: 'grok@example.com' });
    expect(tokenForms[0]?.get('grant_type')).toBe('refresh_token');
  });

  it('refresh throws RefreshRefusedError when xAI refuses the refresh token', async () => {
    tokenReplies = [{ status: 400, body: { error: 'invalid_grant' } }];
    await expect(XAI_SIGN_IN.refresh?.(signedIn(), { endpoints: endpoints() })).rejects.toBeInstanceOf(
      RefreshRefusedError,
    );
  });
});

describe('DeepSeek sign-in', () => {
  const GOOD_KEY = 'sk-good-0123456789abcd';
  const BAD_KEY = 'sk-bad-secret-9876';
  let origin: string;
  let server: Server;

  beforeEach(async () => {
    ({ origin, server } = await fakeServer(() => ({
      'GET /models': (req) =>
        req.headers.authorization === `Bearer ${GOOD_KEY}`
          ? { status: 200, body: { object: 'list', data: [{ id: 'deepseek-chat' }] } }
          : { status: 401, body: { error: { message: `Authentication Fails, key ${BAD_KEY} is invalid` } } },
    })));
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('a good key resolves to tokens that hold the key', async () => {
    const pending = await DEEPSEEK_SIGN_IN.start('api_key', { apiKey: GOOD_KEY, endpoints: { baseUrl: origin } });
    expect(pending.url).toBe('https://platform.deepseek.com/api_keys');
    expect(pending.paste).toBe(false);
    await expect(pending.done).resolves.toEqual({
      access_token: GOOD_KEY,
      refresh_token: null,
      expires_at: null,
      email: 'DeepSeek key …abcd',
      plan: null,
      account_id: null,
      extra: {},
    });
  });

  it('a refused key rejects with a message that leaves the key out', async () => {
    const pending = await DEEPSEEK_SIGN_IN.start('api_key', { apiKey: BAD_KEY, endpoints: { baseUrl: origin } });
    const error = await pending.done.catch((err: unknown) => err);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('DeepSeek refused the API key');
    expect(String((error as Error).stack)).not.toContain(BAD_KEY);
  });
});
