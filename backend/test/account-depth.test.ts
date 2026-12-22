import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../src/accounts/accounts.service';
import { KEYCHAIN, type Keychain } from '../src/keychain/keychain';
import { type AgentDaemon, api, signIn, startAgentDaemon } from './agent-fixtures';

const running: AgentDaemon[] = [];
afterEach(async () => {
  delete process.env.FAKE_LOGIN;
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start() {
  const daemon = await startAgentDaemon();
  running.push(daemon);
  return daemon;
}

type Account = { id: string; [key: string]: unknown };

const list = async (daemon: AgentDaemon): Promise<Account[]> => (await api(daemon).get('/agent-accounts')).body.data;
const hoursFromNow = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

describe('adding an account', () => {
  it('takes a Display name at once, which it keeps once signed in', async () => {
    const daemon = await start();
    const added = await api(daemon).post('/agent-accounts', { agent: 'claude', display_name: 'Work' });
    expect(added.body.data.account.settings.display_name).toBe('Work');
    const id = added.body.data.account.id as string;
    await signIn(path.join(daemon.dataDir, 'accounts', id), 'work@example.com', 'pro');
    await api(daemon).post(`/agent-accounts/${id}/checks`);
    expect((await list(daemon)).find((one) => one.id === id)).toMatchObject({
      label: 'work@example.com',
      settings: expect.objectContaining({ display_name: 'Work' }),
    });
  });

  it('Skip for now stops the sign-in and keeps the new account, not signed in; a plain cancel deletes it', async () => {
    process.env.FAKE_LOGIN = 'hang';
    const daemon = await start();
    const kept = (await api(daemon).post('/agent-accounts')).body.data.account.id as string;
    await api(daemon).post(`/agent-accounts/${kept}/logins`);
    expect((await api(daemon).delete(`/agent-accounts/${kept}/logins?keep=true`)).status).toBe(204);
    expect((await list(daemon)).find((one) => one.id === kept)).toMatchObject({ signed_in: false, signing_in: false });

    const dropped = (await api(daemon).post('/agent-accounts')).body.data.account.id as string;
    await api(daemon).post(`/agent-accounts/${dropped}/logins`);
    await api(daemon).delete(`/agent-accounts/${dropped}/logins`);
    expect((await list(daemon)).map((one) => one.id)).not.toContain(dropped);
  });
});

describe('Check all', () => {
  it('checks every signed-in account and stamps when; a signed-out one is left alone', async () => {
    const daemon = await start();
    const [first] = await list(daemon);
    const second = (await api(daemon).post('/agent-accounts')).body.data.account.id as string;
    const before = (await list(daemon)).find((one) => one.id === first?.id)?.last_checked_at as string;
    await new Promise((resolve) => setTimeout(resolve, 5));
    const checked = await api(daemon).post('/agent-accounts/checks');
    expect(checked.status).toBe(200);
    const after = (checked.body.data as Account[]).find((one) => one.id === first?.id);
    expect(Date.parse(after?.last_checked_at as string)).toBeGreaterThan(Date.parse(before));
    expect((checked.body.data as Account[]).find((one) => one.id === second)?.last_checked_at).toBeNull();
  });
});

describe('Read usage', () => {
  it('off, the poll leaves the account alone; on again, the next poll reads it', async () => {
    const daemon = await start();
    const [primary] = await list(daemon);
    const id = String(primary?.id);
    expect(primary?.read_usage).toBe(true);
    daemon.usage.set(path.join(daemon.dataDir, 'accounts', id), {
      fiveHour: { pct: 30, resetsAt: hoursFromNow(2) },
      weekly: { pct: 10, resetsAt: hoursFromNow(48) },
    });
    const off = await api(daemon).patch(`/agent-accounts/${id}`, { read_usage: false });
    expect(off.body.data.read_usage).toBe(false);
    await daemon.app.get(AccountsService).pollUsage();
    expect((await list(daemon))[0]).toMatchObject({ five_hour_pct: null, usage_seen_at: null });

    await api(daemon).patch(`/agent-accounts/${id}`, { read_usage: true });
    await daemon.app.get(AccountsService).pollUsage();
    expect((await list(daemon))[0]).toMatchObject({ five_hour_pct: 30, weekly_pct: 10, read_usage: true });
  });
});

describe('Reset to defaults', () => {
  it('clears every Account setting and takes its secrets out of the Keychain; the sign-in stays', async () => {
    const daemon = await start();
    const [primary] = await list(daemon);
    const id = String(primary?.id);
    await api(daemon).patch(`/agent-accounts/${id}`, {
      display_name: 'Main',
      accent_color: '#112233',
      launch_args: '--verbose',
      check_timeout_s: 30,
    });
    await api(daemon).put(`/agent-accounts/${id}/variables/TOKEN`, { value: 'hidden-value', secret: true });
    await api(daemon).put(`/agent-accounts/${id}/variables/REGION`, { value: 'eu', secret: false });
    await api(daemon).put(`/agent-accounts/${id}/models`, { models: [{ id: 'claude-house-1', name: 'House' }] });
    const keychain = daemon.app.get<Keychain>(KEYCHAIN);
    expect(await keychain.get(`account-variable:${id}:TOKEN`)).toBe('hidden-value');

    const reset = await api(daemon).delete(`/agent-accounts/${id}/settings`);
    expect(reset.status).toBe(200);
    expect(reset.body.data).toMatchObject({
      signed_in: true,
      settings: {
        display_name: null,
        accent_color: null,
        program: null,
        launch_args: null,
        endpoint: null,
        check_timeout_s: null,
        variables: [],
        models: [],
      },
    });
    expect(await keychain.get(`account-variable:${id}:TOKEN`)).toBeNull();
  });
});
