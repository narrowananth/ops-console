import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Agent, ResetCreditOutcome } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../src/accounts/accounts.service';
import { resetOptions } from '../src/accounts/claude-reset-credits';
import { api, startAgentDaemon } from './agent-fixtures';
import { FakeAnthropic } from './fakes/anthropic';
import { FakeClaudeCredentials } from './fakes/claude-credentials';

const running: { stop: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const item of running.splice(0).reverse()) await item.stop();
});

const later = new Date(Date.now() + 86_400_000).toISOString();
const grant = (id: string, extra: object = {}) => ({ id, resets_left: 1, usable_now: true, ends_at: later, ...extra });

describe('reset options', () => {
  it('groups usable grants by kind, sums what is left and names the first grant of each', () => {
    const options = resetOptions({
      eligible: true,
      grants: [
        grant('s1', { clears: ['five_hour'] }),
        grant('s2', { clears: ['five_hour'], resets_left: 2 }),
        grant('w1', { type: 'weekly' }),
        grant('f1', { gives_back_weekly: true }),
        grant('x1', { clears: ['five_hour', 'seven_day'] }),
      ],
    });
    expect(options.map((one) => [one.credit_id, one.label, one.available])).toEqual([
      ['s1', '5-hour reset', 3],
      ['w1', 'Weekly reset', 1],
      ['f1', 'Fable reset', 1],
      ['x1', 'Full reset', 1],
    ]);
  });

  it('leaves out paused, spent, ended and not-yet-usable grants, and everything when the account is not eligible', () => {
    expect(
      resetOptions({
        eligible: true,
        grants: [
          grant('a', { paused: true }),
          grant('b', { resets_left: 0 }),
          grant('c', { ends_at: '2000-01-01T00:00:00Z' }),
          grant('d', { usable_now: false }),
          { id: 'BAD ID', resets_left: 1, usable_now: true },
        ],
      }),
    ).toEqual([]);
    expect(resetOptions({ eligible: false, grants: [grant('a')] })).toEqual([]);
    expect(resetOptions(undefined)).toEqual([]);
  });
});

async function start() {
  const anthropic = new FakeAnthropic();
  await anthropic.start();
  running.push({ stop: () => anthropic.close() });
  const credentials = new FakeClaudeCredentials();
  const daemon = await startAgentDaemon({ relay: { upstream: anthropic.url, credentials } });
  running.push(daemon);
  credentials.claude.set(daemon.home, { accessToken: 'tok-claude', expiresAt: Date.now() + 3_600_000 });
  await writeFile(
    path.join(daemon.home, '.claude.json'),
    JSON.stringify({ oauthAccount: { organizationUuid: 'org-1' } }),
  );
  daemon.usage.set(daemon.home, { fiveHour: { pct: 100, resetsAt: later }, weekly: { pct: 40, resetsAt: later } });
  const list = (await api(daemon).get('/agent-accounts')).body.data as { id: string; agent: string }[];
  const id = list.find((one) => one.agent === Agent.Claude)?.id ?? '';
  return { daemon, anthropic, id };
}

describe('Claude reset credits', () => {
  it("lists an account's reset credits after its usage read and claims one with the account's sign-in", async () => {
    const { daemon, anthropic, id } = await start();
    const claims: { body: unknown; auth: unknown; path: string }[] = [];
    let left = 1;
    anthropic.answer = (method, url, body, headers) => {
      if (method === 'GET' && url.startsWith('/api/oauth/usage'))
        return { status: 200, body: { cedar_ember: { eligible: true, grants: left ? [grant('g1')] : [] } } };
      if (method === 'POST' && url.includes('/reset_rate_limits')) {
        claims.push({ body, auth: headers.authorization, path: url });
        left = 0;
        return { status: 200, body: { result: 'reset' } };
      }
      return undefined;
    };
    await daemon.app.get(AccountsService).pollUsage();
    const account = (await api(daemon).get('/agent-accounts')).body.data.find((one: { id: string }) => one.id === id);
    expect(account.reset_credits).toMatchObject([{ credit_id: 'g1', label: 'Full reset', available: 1 }]);

    const claimed = await api(daemon).post(`/agent-accounts/${id}/reset-credits`, { credit_id: 'g1' });
    expect(claimed.status).toBe(200);
    expect(claimed.body.data).toEqual({ outcome: ResetCreditOutcome.Reset });
    expect(claims[0]).toMatchObject({
      path: '/api/organizations/org-1/reset_rate_limits',
      auth: 'Bearer tok-claude',
      body: { program: 'cedar_ember', grant_id: 'g1' },
    });
    const after = (await api(daemon).get('/agent-accounts')).body.data.find((one: { id: string }) => one.id === id);
    expect(after.reset_credits).toEqual([]);
  });

  it('claims again with the same request id when the first answer never came, and a new one after an answer', async () => {
    const { daemon, anthropic, id } = await start();
    const ids: string[] = [];
    let answer: 'unavailable' | 'already_used' = 'unavailable';
    anthropic.answer = (method, url, body) => {
      if (method !== 'POST' || !url.includes('/reset_rate_limits')) return undefined;
      ids.push((body as { request_id: string }).request_id);
      return { status: 200, body: { result: answer } };
    };
    const first = await api(daemon).post(`/agent-accounts/${id}/reset-credits`, { credit_id: 'g1' });
    expect(first.status).toBe(502);
    answer = 'already_used';
    const second = await api(daemon).post(`/agent-accounts/${id}/reset-credits`, { credit_id: 'g1' });
    expect(second.body.data).toEqual({ outcome: ResetCreditOutcome.AlreadyUsed });
    await api(daemon).post(`/agent-accounts/${id}/reset-credits`, { credit_id: 'g1' });
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[1]);
  });

  it('refuses a bad credit id and a signed-out account', async () => {
    const { daemon, id } = await start();
    expect((await api(daemon).post(`/agent-accounts/${id}/reset-credits`, { credit_id: '../x' })).status).toBe(400);
    await writeFile(path.join(daemon.home, '.claude.json'), '{}');
    expect((await api(daemon).post(`/agent-accounts/${id}/reset-credits`, { credit_id: 'g1' })).status).toBe(409);
  });
});
