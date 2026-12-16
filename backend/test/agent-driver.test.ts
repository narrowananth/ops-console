import { Model } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { type AgentDaemon, api, converse, startAgentDaemon, until } from './agent-fixtures';

const running: AgentDaemon[] = [];
async function start() {
  const daemon = await startAgentDaemon();
  running.push(daemon);
  return daemon;
}

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

describe("a Session's run goes through its agent's driver", () => {
  it('runs a Claude model on Claude Code and fixes the agent at the first run', async () => {
    const daemon = await start();
    const id = daemon.createSession({ model: Model.Sonnet });
    const fresh = (await api(daemon).get(`/sessions/${id}`)).body.data;
    expect(fresh).toMatchObject({ agent: null, supports: { edit: true, warm: true } });

    daemon.sdk.script({ text: 'Hello.' });
    const session = await converse(daemon, id, 'hi');

    expect(daemon.sdk.calls).toHaveLength(1);
    expect(daemon.sdk.calls[0]?.options.model).toBe(Model.Sonnet);
    expect(session).toMatchObject({ state: 'idle', agent: 'claude', last_message_preview: 'Hello.' });
  });

  it('offers the warm start and edit with file rewind on a Claude Session', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    expect((await api(daemon).post(`/sessions/${id}/warm`)).status).toBe(204);
    await until(
      () => daemon.sdk.warmed.length,
      (n) => n === 1,
      'the spare process',
    );
    await converse(daemon, id, 'first');
    expect(daemon.sdk.warmed[0]).toMatchObject({ used: true });

    const messages = (await api(daemon).get(`/sessions/${id}/messages`)).body.data as { id: string; role: string }[];
    const prompt = messages.find((message) => message.role === 'user');
    daemon.sdk.rewindResult = { canRewind: true, filesChanged: [], insertions: 0, deletions: 0 };
    const edited = await api(daemon).post(`/sessions/${id}/messages/${prompt?.id}/edit`, { text: 'first, edited' });

    expect(edited.status).toBe(202);
    expect(edited.body.data).toMatchObject({ reverted: { files: [] }, revert_error: null });
    expect(daemon.sdk.rewinds).toHaveLength(1);
  });
});
