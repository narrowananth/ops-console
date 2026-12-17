import { Model } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { type AgentDaemon, api, converse, startAgentDaemon } from './agent-fixtures';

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
});
