import { PrAction, SessionKind } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { sessions } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { type AgentDaemon, api, converse, gate, startAgentDaemon, until } from './agent-fixtures';

const running: AgentDaemon[] = [];
async function start(options: Parameters<typeof startAgentDaemon>[0] = {}) {
  const daemon = await startAgentDaemon(options);
  running.push(daemon);
  return daemon;
}

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

const warmed = async (daemon: AgentDaemon, count: number) =>
  until(
    () => daemon.sdk.warmed.length,
    (n) => n === count,
    'the spare process',
  );

describe('a spare Claude Code process for the next message', () => {
  it('serves the message the operator sends next', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    expect((await api(daemon).post(`/sessions/${id}/warm`)).status).toBe(204);
    await warmed(daemon, 1);

    daemon.sdk.script({ text: 'Hello.' });
    const session = await converse(daemon, id, 'hi');

    expect(daemon.sdk.warmed).toHaveLength(1);
    expect(daemon.sdk.warmed[0]).toMatchObject({ used: true, closed: false });
    expect(session.last_message_preview).toBe('Hello.');
    const messages = (await api(daemon).get(`/sessions/${id}/messages`)).body.data;
    expect(messages.map((message: { role: string }) => message.role)).toEqual(['user', 'agent']);
  });

  it('is closed and replaced when the message would start Claude Code differently', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    await api(daemon).post(`/sessions/${id}/warm`);
    await warmed(daemon, 1);
    await api(daemon).patch(`/sessions/${id}`, { model: 'claude-opus-5-5' });

    await converse(daemon, id, 'hi');

    expect(daemon.sdk.warmed[0]).toMatchObject({ used: false, closed: true });
    expect(daemon.sdk.calls[0]?.options.model).toBe('claude-opus-5-5');
  });

  it('starts with the skill list and blocks of the run it serves, and is not used when the list differs', async () => {
    const daemon = await start();
    // A pull request action Round: an empty skill list and the bundled skills blocked.
    const round = daemon.createSession();
    daemon.app.get<Store>(STORE).write((tx) => {
      tx.update(sessions).set({ prAction: PrAction.Review }).where(eq(sessions.id, round)).run();
    });
    await api(daemon).post(`/sessions/${round}/warm`);
    await warmed(daemon, 1);
    expect(daemon.sdk.warmed[0]?.options.skills).toEqual([]);
    expect(daemon.sdk.warmed[0]?.options.disallowedTools).toEqual(
      expect.arrayContaining(['Skill(ship)', 'Skill(steward)', 'Skill(verify)', 'Skill(run)', 'Skill(code-review)']),
    );
    await converse(daemon, round, 'review it');
    expect(daemon.sdk.warmed[0]).toMatchObject({ used: true });

    // A spare made with no list does not serve a message that gets one.
    const chat = daemon.createSession();
    await api(daemon).post(`/sessions/${chat}/warm`);
    await warmed(daemon, 2);
    expect(daemon.sdk.warmed[1]?.options).not.toHaveProperty('skills');
    const held = await api(daemon).post('/skills', { name: 'held', description: 'Use it.', instructions: 'Do it.' });
    const playbook = await api(daemon).post('/playbooks', { name: 'Holds', skill_ids: [held.body.data.id] });
    await api(daemon).put('/playbook-triggers/session_message', { playbook_id: playbook.body.data.id });
    await converse(daemon, chat, 'hi');
    expect(daemon.sdk.warmed[1]).toMatchObject({ used: false, closed: true });
    expect(daemon.sdk.calls.at(-1)?.options.skills).toEqual([
      'ops-console-skills:held',
      'ops-console-defaults:docs',
      'ops-console-defaults:diagrams',
    ]);
  });

  it('is closed when no message comes', async () => {
    const daemon = await start({ warmTtlMs: 50 });
    const id = daemon.createSession();
    await api(daemon).post(`/sessions/${id}/warm`);
    await warmed(daemon, 1);
    await until(
      () => daemon.sdk.warmed[0]?.closed,
      (closed) => closed === true,
      'the unused process to close',
    );
    expect(daemon.sdk.warmed[0]?.used).toBe(false);
  });

  it('is refused while the Session runs, and for a Session that takes no messages', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const hold = gate();
    daemon.sdk.script({ wait: hold.promise });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'long job' });
    const busy = await api(daemon).post(`/sessions/${id}/warm`);
    expect(busy.status).toBe(409);
    expect(busy.body.error.code).toBe('session_busy');
    hold.open();

    const review = daemon.createSession({ kind: SessionKind.PrReview });
    expect((await api(daemon).post(`/sessions/${review}/warm`)).status).toBe(409);
    expect(daemon.sdk.warmed).toHaveLength(0);
  });
});
