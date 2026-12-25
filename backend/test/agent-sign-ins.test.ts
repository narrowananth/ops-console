import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Agent, RUNNABLE_AGENTS } from '@ops-console/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AGENT_DRIVERS_SUPPORTED } from '../src/agent/drivers/agent-driver';
import { type AgentDaemon, api, startAgentDaemon, until } from './agent-fixtures';
import { FakeKeychain } from './fakes/keychain';

/** An unsigned JWT with these claims, as OpenAI's and Google's id tokens carry them. */
const jwt = (claims: object) =>
  `${['{"alg":"none"}', JSON.stringify(claims)].map((part) => Buffer.from(part).toString('base64url')).join('.')}.sig`;

/**
 * One stand-in for the providers: DeepSeek's model list, OpenAI's device code sign-in and Google's token and userinfo
 * endpoints, each at its own path.
 */
class FakeProviders {
  url = '';
  private server!: Server;

  async start(): Promise<void> {
    this.server = createServer((request, response) => {
      request.resume();
      request.on('end', () => {
        const json = (status: number, value: unknown) => {
          response.writeHead(status, { 'content-type': 'application/json' });
          response.end(JSON.stringify(value));
        };
        const path = (request.url ?? '').split('?')[0];
        if (path === '/deepseek/models') {
          return request.headers.authorization === 'Bearer sk-good-1234'
            ? json(200, { object: 'list', data: [{ id: 'deepseek-chat' }] })
            : json(401, { error: { message: 'Authentication Fails' } });
        }
        if (path === '/openai/api/accounts/deviceauth/usercode') {
          return json(200, { device_auth_id: 'dev-1', user_code: 'ABCD-1234', interval: '0.05' });
        }
        if (path === '/openai/api/accounts/deviceauth/token') {
          return json(200, { authorization_code: 'code-1', code_verifier: 'v', code_challenge: 'c' });
        }
        if (path === '/openai/oauth/token') {
          return json(200, {
            access_token: 'at-openai',
            refresh_token: 'rt-openai',
            id_token: jwt({
              email: 'codex@example.com',
              'https://api.openai.com/auth': { chatgpt_plan_type: 'plus', chatgpt_account_id: 'acct-1' },
            }),
            expires_in: 864_000,
          });
        }
        if (path === '/google/token') {
          return json(200, {
            access_token: 'at-google',
            refresh_token: 'rt-google',
            expires_in: 3600,
            token_type: 'Bearer',
            scope: 'openid email',
            id_token: jwt({ email: 'gemini@example.com' }),
          });
        }
        if (path === '/google/userinfo') return json(200, { email: 'gemini@example.com', id: '42' });
        json(404, { error: 'not found' });
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  close(): Promise<void> {
    this.server.closeAllConnections();
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}

const running: { stop: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const one of running.splice(0).reverse()) await one.stop();
});

type Account = {
  id: string;
  agent: string;
  signed_in: boolean;
  signing_in: boolean;
  email: string | null;
  label: string;
  plan: string | null;
};

async function start(): Promise<{ daemon: AgentDaemon; keychain: FakeKeychain }> {
  const providers = new FakeProviders();
  await providers.start();
  running.push({ stop: () => providers.close() });
  const keychain = new FakeKeychain();
  const daemon = await startAgentDaemon({
    keychain,
    signIns: {
      deepseek: { baseUrl: `${providers.url}/deepseek` },
      codex: { authBase: `${providers.url}/openai`, callbackPort: 0 },
      gemini: {
        authUrl: `${providers.url}/google/auth`,
        tokenUrl: `${providers.url}/google/token`,
        userInfoUrl: `${providers.url}/google/userinfo`,
        callbackPort: 0,
      },
    },
  });
  running.push(daemon);
  return { daemon, keychain };
}

const accounts = async (daemon: AgentDaemon) => (await api(daemon).get('/agent-accounts')).body;
const accountOf = async (daemon: AgentDaemon, id: string) =>
  (await accounts(daemon)).data.find((one: Account) => one.id === id) as Account | undefined;

/** Google sends the browser back to the sign-in's page on this Mac, with the code and the sign-in's state. */
async function googleBack(url: string): Promise<void> {
  const auth = new URL(url);
  const back = new URL(auth.searchParams.get('redirect_uri') ?? '');
  back.hostname = '127.0.0.1';
  back.searchParams.set('code', 'browser-code');
  back.searchParams.set('state', auth.searchParams.get('state') ?? '');
  expect((await fetch(back)).status).toBe(200);
}

async function add(daemon: AgentDaemon, agent: string): Promise<string> {
  const added = await api(daemon).post('/agent-accounts', { agent });
  expect(added.body.data.sign_in_command).toBeNull();
  return added.body.data.account.id as string;
}

describe('sign-ins the console runs itself', () => {
  it('keeps a DeepSeek API key it checked, in the Keychain only', async () => {
    const { daemon, keychain } = await start();
    const id = await add(daemon, 'deepseek');
    await api(daemon).post(`/agent-accounts/${id}/logins`, { via: 'api_key', api_key: 'sk-good-1234' });
    const account = await until(
      () => accountOf(daemon, id),
      (one) => one?.signed_in === true,
      'signed in',
    );
    expect(account).toMatchObject({ agent: 'deepseek', signed_in: true });
    expect(account?.label).toContain('1234');
    expect(keychain.values.get(`agent:deepseek:${id}`)).toContain('sk-good-1234');
    expect(JSON.stringify(await accounts(daemon))).not.toContain('sk-good-1234');
  });

  it('removes an account whose DeepSeek key is refused', async () => {
    const { daemon } = await start();
    const id = await add(daemon, 'deepseek');
    await api(daemon).post(`/agent-accounts/${id}/logins`, { via: 'api_key', api_key: 'sk-bad' });
    await until(
      () => accountOf(daemon, id),
      (one) => one === undefined,
      'removed',
    );
  });

  it('refuses a way an agent does not sign in', async () => {
    const { daemon } = await start();
    const id = await add(daemon, 'deepseek');
    const refused = await api(daemon).post(`/agent-accounts/${id}/logins`, { via: 'browser' });
    expect(refused.status).toBe(422);
  });

  it('shows a Codex device code, and signs the account in once OpenAI answers', async () => {
    const { daemon, keychain } = await start();
    const id = await add(daemon, 'codex');
    const started = await api(daemon).post(`/agent-accounts/${id}/logins`, { via: 'link' });
    expect(started.body.data).toMatchObject({ signing_in: true, sign_in_code: 'ABCD-1234', sign_in_paste: false });
    const account = await until(
      () => accountOf(daemon, id),
      (one) => one?.signed_in === true,
      'signed in',
    );
    expect(account).toMatchObject({ email: 'codex@example.com', plan: 'plus', label: 'codex@example.com' });
    expect(keychain.values.get(`agent:codex:${id}`)).toContain('at-openai');
  });

  it('signs Gemini in through this browser only, and keeps the client secret it signed in with', async () => {
    const { daemon, keychain } = await start();
    // Google's sign-in comes back to a page on this Mac: no link to open elsewhere.
    const linked = await add(daemon, 'gemini');
    expect((await api(daemon).post(`/agent-accounts/${linked}/logins`, { via: 'link' })).status).toBe(422);
    const first = await add(daemon, 'gemini');
    const refused = await api(daemon).post(`/agent-accounts/${first}/logins`, { via: 'browser' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('client_secret_missing');
    // A sign-in that never started leaves no new account behind.
    expect(await accountOf(daemon, first)).toBeUndefined();
    const id = await add(daemon, 'gemini');
    const started = await api(daemon).post(`/agent-accounts/${id}/logins`, {
      via: 'browser',
      client_secret: 'test-client-secret',
    });
    expect(started.body.data).toMatchObject({ signing_in: true, sign_in_paste: false });
    expect(started.body.data.sign_in_link.url).toContain('/google/auth');
    await googleBack(started.body.data.sign_in_link.url);
    const account = await until(
      () => accountOf(daemon, id),
      (one) => one?.signed_in === true,
      'signed in',
    );
    expect(account).toMatchObject({ agent: 'gemini', email: 'gemini@example.com' });
    expect(keychain.values.get('oauth-client:gemini')).toBe('test-client-secret');
  });

  it('runs Sessions on every agent it signs accounts in for: a signed-in Gemini account can be Used', async () => {
    expect(new Set(RUNNABLE_AGENTS)).toEqual(new Set(Object.values(Agent)));
    expect(new Set(AGENT_DRIVERS_SUPPORTED)).toEqual(new Set(Object.values(Agent)));
    const { daemon } = await start();
    const id = await add(daemon, 'gemini');
    const started = await api(daemon).post(`/agent-accounts/${id}/logins`, {
      via: 'browser',
      client_secret: 'test-client-secret',
    });
    await googleBack(started.body.data.sign_in_link.url);
    await until(
      () => accountOf(daemon, id),
      (one) => one?.signed_in === true,
      'signed in',
    );
    expect((await api(daemon).post(`/agent-accounts/${id}/activate`)).status).toBeLessThan(300);
    const list = await accounts(daemon);
    expect(list.meta.active_account_id).toBe(id);
    expect(list.meta.active_by_agent.gemini).toBe(id);
    expect(list.data.find((one: Account) => one.id === id)).toMatchObject({ signed_in: true, is_active: true });
  });

  it('signs an account out and removes it, Keychain item and all', async () => {
    const { daemon, keychain } = await start();
    const id = await add(daemon, 'deepseek');
    await api(daemon).post(`/agent-accounts/${id}/logins`, { via: 'api_key', api_key: 'sk-good-1234' });
    await until(
      () => accountOf(daemon, id),
      (one) => one?.signed_in === true,
      'signed in',
    );
    const out = await api(daemon).post(`/agent-accounts/${id}/logout`);
    expect(out.body.data.signed_in).toBe(false);
    expect(keychain.values.has(`agent:deepseek:${id}`)).toBe(false);
    expect((await api(daemon).delete(`/agent-accounts/${id}`)).status).toBe(204);
    expect(await accountOf(daemon, id)).toBeUndefined();
  });

  it('leaves no credential behind when the operator signs out while a sign-in is being saved', async () => {
    const { daemon, keychain } = await start();
    const id = await add(daemon, 'deepseek');
    const item = `agent:deepseek:${id}`;
    let written = () => {};
    const slow = new Promise<void>((resolve) => {
      written = resolve;
    });
    const write = keychain.set.bind(keychain);
    const store = vi.spyOn(keychain, 'set').mockImplementation(async (key, value) => {
      if (key === item) await slow;
      await write(key, value);
    });
    await api(daemon).post(`/agent-accounts/${id}/logins`, { via: 'api_key', api_key: 'sk-good-1234' });
    await vi.waitFor(() => expect(store).toHaveBeenCalledWith(item, expect.anything()));
    expect((await api(daemon).post(`/agent-accounts/${id}/logout`)).status).toBeLessThan(300);
    written();
    await vi.waitFor(async () => expect((await accountOf(daemon, id))?.signing_in).toBe(false));
    expect(keychain.values.has(item)).toBe(false);
    expect(await accountOf(daemon, id)).toMatchObject({ signed_in: false });
  });

  it('keeps an account whose token could not be deleted in the list, and removes it on the next try', async () => {
    const { daemon, keychain } = await start();
    const id = await add(daemon, 'deepseek');
    await api(daemon).post(`/agent-accounts/${id}/logins`, { via: 'api_key', api_key: 'sk-good-1234' });
    await until(
      () => accountOf(daemon, id),
      (one) => one?.signed_in === true,
      'signed in',
    );
    const store = vi.spyOn(keychain, 'delete').mockRejectedValue(new Error('the secret store did not answer'));
    expect((await api(daemon).delete(`/agent-accounts/${id}`)).status).toBe(500);
    expect(keychain.values.has(`agent:deepseek:${id}`)).toBe(true);
    expect(await accountOf(daemon, id)).toBeDefined();

    store.mockRestore();
    expect((await api(daemon).delete(`/agent-accounts/${id}`)).status).toBe(204);
    expect(keychain.values.has(`agent:deepseek:${id}`)).toBe(false);
    expect(await accountOf(daemon, id)).toBeUndefined();
  });

  it('removes an account one of whose secret variables can’t be read', async () => {
    const { daemon, keychain } = await start();
    const id = await add(daemon, 'deepseek');
    await api(daemon).put(`/agent-accounts/${id}/variables/TOKEN`, { value: 'hidden-value', secret: true });
    const get = keychain.get.bind(keychain);
    vi.spyOn(keychain, 'get').mockImplementation(async (key) => {
      if (key === `account-variable:${id}:TOKEN`) throw new Error('the secret store did not answer');
      return get(key);
    });
    expect((await api(daemon).delete(`/agent-accounts/${id}`)).status).toBe(204);
    expect(await accountOf(daemon, id)).toBeUndefined();
  });
});
