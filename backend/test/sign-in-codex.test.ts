import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type AuthEndpoints,
  CODEX_CLIENT_ID,
  claimsOf,
  PortBusyError,
  RefreshRefusedError,
  refreshTokens,
  SignInCancelledError,
  SignInExpiredError,
  startBrowserSignIn,
  startDeviceSignIn,
} from '../src/accounts/sign-in/codex-oauth';

type Seen = { path: string; body: Record<string, string> };
type Answer = { status: number; json?: unknown; delayMs?: number };

/** An unsigned id token as OpenAI shapes its claims. */
function idToken(claims: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part(claims)}.sig`;
}

const OPERATOR_ID_TOKEN = idToken({
  email: 'operator@example.com',
  'https://api.openai.com/auth': { chatgpt_account_id: 'acct-1', chatgpt_plan_type: 'pro' },
});

const TOKENS = {
  access_token: 'access-1',
  refresh_token: 'refresh-2',
  id_token: OPERATOR_ID_TOKEN,
  expires_in: 3600,
};

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise((resolve) => {
          server.close(resolve);
          server.closeAllConnections();
        }),
    ),
  );
});

/** A fake auth.openai.com on an ephemeral port that answers each request through `answer`. */
async function fakeOpenAI(answer: (seen: Seen) => Answer): Promise<{ endpoints: AuthEndpoints; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString();
    });
    req.on('end', () => {
      const body: Record<string, string> = req.headers['content-type']?.includes('json')
        ? JSON.parse(raw)
        : Object.fromEntries(new URLSearchParams(raw));
      const request = { path: req.url ?? '', body };
      seen.push(request);
      const reply = answer(request);
      setTimeout(() => {
        res.writeHead(reply.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(reply.json ?? {}));
      }, reply.delayMs ?? 0);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { endpoints: { authBase: `http://127.0.0.1:${port}`, callbackPort: await freePort() }, seen };
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** Whether a new server can take the port on 127.0.0.1, which a sign-in still waiting would hold. */
async function portIsFree(port: number): Promise<boolean> {
  const probe = createServer();
  try {
    await new Promise<void>((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(port, '127.0.0.1', resolve);
    });
    await new Promise((resolve) => probe.close(resolve));
    return true;
  } catch {
    return false;
  }
}

/** A token endpoint that, as OpenAI does, gives tokens only for the code and a verifier matching the challenge. */
function tokenEndpoint(challenge: () => string) {
  return ({ path, body }: Seen): Answer => {
    if (path !== '/oauth/token') return { status: 404 };
    const verifierMatches =
      createHash('sha256')
        .update(body.code_verifier ?? '')
        .digest('base64url') === challenge();
    return body.code === 'code-1' && verifierMatches
      ? { status: 200, json: TOKENS }
      : { status: 400, json: { error: 'invalid_grant' } };
  };
}

describe('browser sign-in', () => {
  it('signs in through the loopback callback and names the account from the id token', async () => {
    let challenge = '';
    const openai = await fakeOpenAI(tokenEndpoint(() => challenge));
    const signIn = await startBrowserSignIn({
      endpoints: openai.endpoints,
      now: () => Date.parse('2026-12-16T10:00:00Z'),
    });
    const authorize = new URL(signIn.url);
    challenge = authorize.searchParams.get('code_challenge') ?? '';
    expect(authorize.origin + authorize.pathname).toBe(`${openai.endpoints.authBase}/oauth/authorize`);
    expect(authorize.searchParams.get('client_id')).toBe(CODEX_CLIENT_ID);
    // The address OpenAI's client allows, as the Codex CLI sends it.
    expect(authorize.searchParams.get('redirect_uri')).toBe(
      `http://127.0.0.1:${openai.endpoints.callbackPort}/auth/callback`,
    );

    const page = await fetch(
      `http://127.0.0.1:${openai.endpoints.callbackPort}/auth/callback?code=code-1&state=${authorize.searchParams.get('state')}`,
    );
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('close this tab');

    expect(await signIn.done).toEqual({
      access_token: 'access-1',
      refresh_token: 'refresh-2',
      id_token: OPERATOR_ID_TOKEN,
      expires_at: '2026-12-16T11:00:00.000Z',
      chatgpt_account_id: 'acct-1',
      email: 'operator@example.com',
      plan: 'pro',
    });
    expect(openai.seen[0]?.body.redirect_uri).toBe(authorize.searchParams.get('redirect_uri'));
    expect(await portIsFree(openai.endpoints.callbackPort)).toBe(true);
  });

  it('answers a callback with the wrong state with 400 and keeps waiting for the right one', async () => {
    let challenge = '';
    const openai = await fakeOpenAI(tokenEndpoint(() => challenge));
    const signIn = await startBrowserSignIn({ endpoints: openai.endpoints });
    const authorize = new URL(signIn.url);
    challenge = authorize.searchParams.get('code_challenge') ?? '';
    const callback = `http://127.0.0.1:${openai.endpoints.callbackPort}/auth/callback`;

    expect((await fetch(`${callback}?code=code-1&state=forged`)).status).toBe(400);
    // An address that does not parse is an unknown page.
    expect((await fetch(`http://127.0.0.1:${openai.endpoints.callbackPort}//`)).status).toBe(404);
    expect(openai.seen).toEqual([]);
    expect((await fetch(`${callback}?code=code-1&state=${authorize.searchParams.get('state')}`)).status).toBe(200);
    expect((await signIn.done).email).toBe('operator@example.com');
  });

  it('fails with PortBusyError when the port is taken', async () => {
    const openai = await fakeOpenAI(() => ({ status: 404 }));
    const holder = createServer();
    servers.push(holder);
    await new Promise<void>((resolve) => holder.listen(openai.endpoints.callbackPort, '127.0.0.1', resolve));

    const attempt = startBrowserSignIn({ endpoints: openai.endpoints });
    await expect(attempt).rejects.toBeInstanceOf(PortBusyError);
    await expect(attempt).rejects.toThrow(`Port ${openai.endpoints.callbackPort} is busy`);
  });

  it('expires when no callback comes in time and frees the port', async () => {
    const openai = await fakeOpenAI(() => ({ status: 404 }));
    const signIn = await startBrowserSignIn({ endpoints: openai.endpoints, timeoutMs: 50 });
    await expect(signIn.done).rejects.toBeInstanceOf(SignInExpiredError);
    expect(await portIsFree(openai.endpoints.callbackPort)).toBe(true);
  });

  it('ends on cancel and frees the port', async () => {
    const openai = await fakeOpenAI(() => ({ status: 404 }));
    const signIn = await startBrowserSignIn({ endpoints: openai.endpoints });
    expect(await portIsFree(openai.endpoints.callbackPort)).toBe(false);
    signIn.cancel();
    await expect(signIn.done).rejects.toBeInstanceOf(SignInCancelledError);
    expect(await portIsFree(openai.endpoints.callbackPort)).toBe(true);
  });
});

describe('device code sign-in', () => {
  it('waits while the code is not entered, then signs in with the grant OpenAI hands back', async () => {
    let polls = 0;
    const openai = await fakeOpenAI(({ path, body }) => {
      if (path === '/api/accounts/deviceauth/usercode') {
        return { status: 200, json: { device_auth_id: 'dev-1', usercode: 'ABCD-1234', interval: '5' } };
      }
      if (path === '/api/accounts/deviceauth/token') {
        polls += 1;
        return polls < 3
          ? { status: 403 }
          : { status: 200, json: { authorization_code: 'code-1', code_verifier: 'verifier-1', code_challenge: 'x' } };
      }
      return body.code === 'code-1' && body.code_verifier === 'verifier-1'
        ? { status: 200, json: TOKENS }
        : { status: 400, json: { error: 'invalid_grant' } };
    });

    const signIn = await startDeviceSignIn({ endpoints: openai.endpoints, pollMs: 10 });
    expect(signIn.userCode).toBe('ABCD-1234');
    expect(signIn.verificationUrl).toBe(`${openai.endpoints.authBase}/codex/device`);
    expect(Date.parse(signIn.expiresAt) - Date.now()).toBeGreaterThan(14 * 60_000);

    const tokens = await signIn.done;
    expect(tokens).toMatchObject({ email: 'operator@example.com', plan: 'pro', chatgpt_account_id: 'acct-1' });
    expect(polls).toBe(3);
    expect(openai.seen[0]?.body).toEqual({ client_id: CODEX_CLIENT_ID });
    expect(openai.seen[1]?.body).toEqual({ device_auth_id: 'dev-1', user_code: 'ABCD-1234' });
    expect(openai.seen.at(-1)?.body.redirect_uri).toBe(`${openai.endpoints.authBase}/deviceauth/callback`);
  });

  it('expires when the code is never entered', async () => {
    const openai = await fakeOpenAI(({ path }) =>
      path.endsWith('/usercode')
        ? { status: 200, json: { device_auth_id: 'dev-1', user_code: 'ABCD-1234' } }
        : { status: 404 },
    );
    const signIn = await startDeviceSignIn({ endpoints: openai.endpoints, timeoutMs: 100, pollMs: 10 });
    await expect(signIn.done).rejects.toThrow(SignInExpiredError);
    await expect(signIn.done).rejects.toThrow('code expired');
  });
});

describe('refresh', () => {
  it('trades the refresh token for new tokens', async () => {
    const openai = await fakeOpenAI(() => ({ status: 200, json: TOKENS }));
    const tokens = await refreshTokens('refresh-1', { endpoints: openai.endpoints });
    expect(tokens).toMatchObject({ refresh_token: 'refresh-2', email: 'operator@example.com', plan: 'pro' });
    expect(openai.seen).toEqual([
      {
        path: '/oauth/token',
        body: {
          grant_type: 'refresh_token',
          client_id: CODEX_CLIENT_ID,
          refresh_token: 'refresh-1',
          scope: 'openid profile email',
        },
      },
    ]);
  });

  it('refuses for good on a spent or revoked token, without naming the token', async () => {
    for (const json of [
      { error: 'invalid_grant' },
      { error: { code: 'refresh_token_reused', message: 'Your refresh token has already been used' } },
    ]) {
      const openai = await fakeOpenAI(() => ({ status: 400, json }));
      const refresh = refreshTokens('secret-refresh', { endpoints: openai.endpoints });
      await expect(refresh).rejects.toBeInstanceOf(RefreshRefusedError);
      await expect(refresh).rejects.not.toThrow('secret-refresh');
    }
    const unauthorized = await fakeOpenAI(() => ({ status: 401 }));
    await expect(refreshTokens('r', { endpoints: unauthorized.endpoints })).rejects.toBeInstanceOf(RefreshRefusedError);
  });

  it('fails plainly on a server error, so the account keeps its sign-in', async () => {
    const openai = await fakeOpenAI(() => ({ status: 503 }));
    const refresh = refreshTokens('refresh-1', { endpoints: openai.endpoints });
    await expect(refresh).rejects.toThrow('answered 503');
    await expect(refresh).rejects.not.toBeInstanceOf(RefreshRefusedError);
  });

  it('shares one request between concurrent refreshes of the same token', async () => {
    const openai = await fakeOpenAI(() => ({ status: 200, json: TOKENS, delayMs: 50 }));
    const [first, second] = await Promise.all([
      refreshTokens('refresh-1', { endpoints: openai.endpoints }),
      refreshTokens('refresh-1', { endpoints: openai.endpoints }),
    ]);
    expect(second).toEqual(first);
    expect(openai.seen).toHaveLength(1);
  });
});

describe('claimsOf', () => {
  it('reads email, plan and account id, with free when the token names no plan', () => {
    expect(claimsOf(OPERATOR_ID_TOKEN)).toEqual({
      email: 'operator@example.com',
      plan: 'pro',
      chatgpt_account_id: 'acct-1',
    });
    expect(claimsOf(idToken({ email: 'a@example.com' }))).toEqual({
      email: 'a@example.com',
      plan: 'free',
      chatgpt_account_id: '',
    });
    expect(() => claimsOf('not-a-jwt')).toThrow('not a JWT');
  });
});
