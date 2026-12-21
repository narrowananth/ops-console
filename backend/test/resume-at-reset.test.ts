import path from 'node:path';
import { AGENT_RUNTIME_DEFAULTS } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AccountsService } from '../src/accounts/accounts.service';
import { PENDING_RESUMES, ResumeAtReset } from '../src/agent/resume-at-reset';
import { settings } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { SettingsService } from '../src/settings/settings.service';
import { type AgentDaemon, api, converse, signIn, startAgentDaemon, until } from './agent-fixtures';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start(options: Parameters<typeof startAgentDaemon>[0] = {}) {
  const daemon = await startAgentDaemon(options);
  running.push(daemon);
  return daemon;
}

const hoursFromNow = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const past = (at: string, ms: number) => new Date(Date.parse(at) + ms);

async function addSignedIn(daemon: AgentDaemon, label: string): Promise<{ id: string; configDir: string }> {
  const added = await api(daemon).post('/agent-accounts');
  const configDir = path.join(daemon.dataDir, 'accounts', added.body.data.account.id);
  await signIn(configDir, `${label}@example.com`, 'pro');
  await api(daemon).post(`/agent-accounts/${added.body.data.account.id}/checks`);
  return { id: added.body.data.account.id, configDir };
}

/** The account's 5-hour window is spent until `resetsAt`, as the usage poll reads it. */
async function usedUntil(daemon: AgentDaemon, configDir: string, resetsAt: string) {
  daemon.usage.set(configDir, { fiveHour: { pct: 100, resetsAt }, weekly: { pct: 20, resetsAt: hoursFromNow(48) } });
  await daemon.app.get(AccountsService).pollUsage();
}

/** The operator's account is refused for its limit, and every other account is used up: the run ends `rate_limited`. */
async function limitedRun(daemon: AgentDaemon) {
  const [primary] = (await api(daemon).get('/agent-accounts')).body.data;
  await api(daemon).post(`/agent-accounts/${primary.id}/activate`);
  const id = daemon.createSession();
  daemon.sdk.script({ task: { id: 't1', description: 'Run the tests' } }, { rejected: true });
  expect((await converse(daemon, id, 'go')).state).toBe('failed');
  return id;
}

const runOf = async (daemon: AgentDaemon, id: string) =>
  (await api(daemon).get('/agent-runs')).body.data.find((run: { session: { id: string } }) => run.session.id === id);

const idle = (daemon: AgentDaemon, id: string) =>
  until(
    async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
    (state) => state === 'idle',
    'the resumed run to end',
  );

describe('Resume at reset', () => {
  it('waits for the first account to free up, then a minute past its reset resumes the run as Retry does', async () => {
    const daemon = await start();
    const personal = await addSignedIn(daemon, 'personal');
    const resetsAt = hoursFromNow(1);
    await usedUntil(daemon, personal.configDir, resetsAt);
    const id = await limitedRun(daemon);

    expect((await runOf(daemon, id)).resume).toEqual({
      at: past(resetsAt, 60_000).toISOString(),
      account: 'personal@example.com',
    });
    const resumes = daemon.app.get(ResumeAtReset);
    await resumes.tick(past(resetsAt, 30_000));
    expect(daemon.sdk.calls).toHaveLength(1);

    await resumes.tick(past(resetsAt, 61_000));
    await idle(daemon, id);
    const [cut, resumed] = daemon.sdk.calls;
    expect(resumed).toMatchObject({ configDir: personal.configDir, sessionId: cut?.sessionId });
    expect(resumed?.prompt).toContain('Try again');
    expect(resumed?.prompt).toContain('- `t1` (general-purpose): Run the tests');
    expect(await runOf(daemon, id)).toBeUndefined();
  });

  it("drops the resume and the tray entry when the run's prompt is deleted", async () => {
    const daemon = await start();
    const personal = await addSignedIn(daemon, 'personal');
    const resetsAt = hoursFromNow(1);
    await usedUntil(daemon, personal.configDir, resetsAt);
    const id = await limitedRun(daemon);
    expect((await runOf(daemon, id)).resume).not.toBeNull();

    const prompt = (await api(daemon).get(`/sessions/${id}/messages`)).body.data.findLast(
      (message: { role: string }) => message.role === 'user',
    );
    expect((await api(daemon).delete(`/sessions/${id}/messages/${prompt.id}`)).status).toBe(200);
    expect(await runOf(daemon, id)).toBeUndefined();
    await daemon.app.get(ResumeAtReset).tick(past(resetsAt, 61_000));
    expect(daemon.sdk.calls).toHaveLength(1);
  });

  it('forgets the resume of a Session that is deleted', async () => {
    const daemon = await start();
    const personal = await addSignedIn(daemon, 'personal');
    await usedUntil(daemon, personal.configDir, hoursFromNow(1));
    const id = await limitedRun(daemon);
    const pending = () => daemon.app.get(SettingsService).get(PENDING_RESUMES, z.record(z.string(), z.unknown()));
    expect(Object.keys(pending())).toEqual([id]);

    expect((await api(daemon).delete(`/sessions/${id}`)).status).toBe(204);
    await until(
      () => Object.keys(pending()).length,
      (count) => count === 0,
      'the resume to go',
    );
    expect(await runOf(daemon, id)).toBeUndefined();
  });

  it('waits for the next reset when every account is still used up at the first', async () => {
    const daemon = await start();
    const personal = await addSignedIn(daemon, 'personal');
    const work = await addSignedIn(daemon, 'work');
    const first = hoursFromNow(1);
    const second = hoursFromNow(3);
    await usedUntil(daemon, personal.configDir, first);
    await usedUntil(daemon, work.configDir, second);
    const id = await limitedRun(daemon);
    // `personal` filled its next window before the first reset came.
    await usedUntil(daemon, personal.configDir, hoursFromNow(5));

    const resumes = daemon.app.get(ResumeAtReset);
    await resumes.tick(past(first, 61_000));
    expect(daemon.sdk.calls).toHaveLength(1);
    expect((await runOf(daemon, id)).resume).toEqual({
      at: past(second, 60_000).toISOString(),
      account: 'work@example.com',
    });

    await resumes.tick(past(second, 61_000));
    await idle(daemon, id);
    expect(daemon.sdk.calls.at(-1)?.configDir).toBe(work.configDir);
  });

  it('drops the resume of a run that moved on: a new message, a dismiss, or one a day overdue', async () => {
    const daemon = await start();
    const personal = await addSignedIn(daemon, 'personal');
    const resetsAt = hoursFromNow(1);
    await usedUntil(daemon, personal.configDir, resetsAt);
    const messaged = await limitedRun(daemon);
    const dismissed = await limitedRun(daemon);
    await converse(daemon, messaged, 'something else');
    expect((await api(daemon).delete(`/agent-runs/${dismissed}`)).status).toBe(204);
    const calls = daemon.sdk.calls.length;

    await daemon.app.get(ResumeAtReset).tick(past(resetsAt, 61_000));
    expect(daemon.sdk.calls).toHaveLength(calls);

    const late = await limitedRun(daemon);
    await daemon.app.get(ResumeAtReset).tick(past(resetsAt, 25 * 3_600_000));
    expect(daemon.sdk.calls).toHaveLength(calls + 1);
    expect((await runOf(daemon, late)).resume).toBeNull();
  });

  it('does not resume with Auto-resume off', async () => {
    const daemon = await start();
    const personal = await addSignedIn(daemon, 'personal');
    const resetsAt = hoursFromNow(1);
    await usedUntil(daemon, personal.configDir, resetsAt);
    const id = await limitedRun(daemon);
    const off = { ...AGENT_RUNTIME_DEFAULTS, auto_resume_limited: false };
    expect((await api(daemon).patch('/settings', { agent_runtime: off })).status).toBe(200);

    expect((await runOf(daemon, id)).resume).toBeNull();
    await daemon.app.get(ResumeAtReset).tick(past(resetsAt, 61_000));
    expect(daemon.sdk.calls).toHaveLength(1);
  });

  it('snoozes the Session until a minute past the reset with Snooze until the reset on', async () => {
    const daemon = await start();
    await api(daemon).patch('/settings', { agent_runtime: { ...AGENT_RUNTIME_DEFAULTS, snooze_limited: true } });
    const personal = await addSignedIn(daemon, 'personal');
    const resetsAt = hoursFromNow(1);
    await usedUntil(daemon, personal.configDir, resetsAt);
    const id = await limitedRun(daemon);
    const session = (await api(daemon).get(`/sessions/${id}`)).body.data;
    expect(session.snoozed_until).toBe(new Date(Date.parse(resetsAt) + 60_000).toISOString());
    expect((await runOf(daemon, id)).resume).not.toBeNull();
  });

  it("does not resume once the operator chose Don't resume", async () => {
    const daemon = await start();
    const personal = await addSignedIn(daemon, 'personal');
    const resetsAt = hoursFromNow(1);
    await usedUntil(daemon, personal.configDir, resetsAt);
    const id = await limitedRun(daemon);

    expect((await api(daemon).delete(`/agent-runs/${id}/resume`)).status).toBe(204);
    expect((await runOf(daemon, id)).resume).toBeNull();
    await daemon.app.get(ResumeAtReset).tick(past(resetsAt, 61_000));
    expect(daemon.sdk.calls).toHaveLength(1);
  });

  it('drops the switch of its own it once had, and resumes with Auto-resume on', async () => {
    const first = await start();
    first.app.get<Store>(STORE).write((tx) => {
      tx.insert(settings).values({ key: 'resume_at_reset', value: 'false' }).run();
    });
    await running.pop()?.stop();

    const daemon = await start({ dataDir: first.dataDir });
    expect((await api(daemon).get('/settings')).body.data).not.toHaveProperty('resume_at_reset');
    const off = { active_account_id: null, auto_switch: false, threshold: 95, smart_usage: true };
    await api(daemon).patch('/settings', {
      agent_accounts: { ...off, active_account_id: (await api(daemon).get('/agent-accounts')).body.data[0].id },
    });
    const personal = await addSignedIn(daemon, 'personal');
    const resetsAt = hoursFromNow(1);
    await usedUntil(daemon, personal.configDir, resetsAt);
    const id = await limitedRun(daemon);
    expect((await runOf(daemon, id)).resume).toMatchObject({ account: 'personal@example.com' });
  });

  it('keeps a waiting resume across a daemon restart', async () => {
    const first = await start();
    const personal = await addSignedIn(first, 'personal');
    const resetsAt = hoursFromNow(1);
    await usedUntil(first, personal.configDir, resetsAt);
    const id = await limitedRun(first);
    const sessionId = first.sdk.calls[0]?.sessionId;
    await running.pop()?.stop();

    const again = await start({ dataDir: first.dataDir });
    await again.app.get(ResumeAtReset).tick(past(resetsAt, 61_000));
    await idle(again, id);
    expect(again.sdk.calls[0]).toMatchObject({ configDir: personal.configDir, sessionId });
  });
});
