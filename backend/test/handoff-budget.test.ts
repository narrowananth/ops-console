import { AccessMode, Model } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { rememberSecret } from '../src/secrets/secret-values';
import { type AgentDaemon, api, converse, startAgentDaemon } from './agent-fixtures';

type Handler = (input: object, extra: object) => Promise<{ content: { text: string }[] }>;

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start() {
  const daemon = await startAgentDaemon();
  running.push(daemon);
  return daemon;
}

/** The latest run's `read_session`, as Claude Code would call it in process. */
function readSession(daemon: AgentDaemon): Handler | undefined {
  const server = daemon.sdk.calls.at(-1)?.options.mcpServers?.['ops-console'] as
    | { instance: { _registeredTools: Record<string, { handler: Handler }> } }
    | undefined;
  return server?.instance._registeredTools.read_session?.handler;
}

describe('Handoff size', () => {
  it('takes a whole number of tokens from 1,024 to 64,000, 16,000 until set', async () => {
    const daemon = await start();
    expect((await api(daemon).get('/settings')).body.data.handoff_tokens).toBe(16_000);
    for (const bad of [1_023, 64_001, 2_048.5, '8192']) {
      const refused = await api(daemon).patch('/settings', { handoff_tokens: bad });
      expect(refused.status, String(bad)).toBe(400);
      expect(refused.body.error.code).toBe('validation_failed');
      expect(refused.body.error.message).toContain('must be a whole number from 1024 to 64000');
    }
    const saved = await api(daemon).patch('/settings', { handoff_tokens: 8_192 });
    expect(saved.status).toBe(200);
    expect(saved.body.data.handoff_tokens).toBe(8_192);
  });
});

describe('a message larger than the model can take', () => {
  it('is refused before the run with message_too_large, never shortened', async () => {
    const daemon = await start();
    // A run reported a 20,000-token window for the model: 10,000 stays for the work.
    await api(daemon).patch('/settings', { model_windows: { [Model.Opus]: 20_000 } });
    const id = daemon.createSession({ model: Model.Opus, access_mode: AccessMode.Full });
    const refused = await api(daemon).post(`/sessions/${id}/messages`, { text: 'x'.repeat(10_001) });
    expect(refused.status).toBe(422);
    expect(refused.body.error).toEqual({
      code: 'message_too_large',
      message: 'This message is larger than Claude Opus 5.5 can take. Shorten it or pick a model with a larger window.',
    });
    expect(daemon.sdk.calls).toHaveLength(0);
    daemon.sdk.script({ text: 'ok' });
    expect((await converse(daemon, id, 'x'.repeat(9_000))).state).toBe('idle');
  });
});

describe('read_session', () => {
  it("reads the operator chat's own Session in process, a page or an item at a time, masked", async () => {
    const daemon = await start();
    // A secret the console holds, as a Keychain item it read.
    rememberSecret('sk-supersecret-4471');
    const id = daemon.createSession({ model: Model.Opus, access_mode: AccessMode.Full });
    daemon.sdk.script({ text: 'First answer.' });
    daemon.sdk.script({ text: 'Second answer.' });
    await converse(daemon, id, 'the password is sk-supersecret-4471');
    await converse(daemon, id, 'carry on');

    const read = readSession(daemon);
    if (!read) throw new Error('read_session is not offered to the chat');
    const page = JSON.parse((await read({ limit: 3 }, {})).content[0]?.text ?? '{}');
    expect(page.items.map((one: { role: string; kind: string }) => [one.role, one.kind])).toEqual([
      ['operator', 'message'],
      ['agent', 'text'],
      ['operator', 'message'],
    ]);
    expect(page.items[0].text).not.toContain('sk-supersecret-4471');
    expect(page.items[0].text).toContain('[redacted]');
    expect(page.next).toBe(page.items[2].id);
    const rest = JSON.parse((await read({ after: page.next }, {})).content[0]?.text ?? '{}');
    expect(rest).toMatchObject({ items: [{ text: 'Second answer.' }], next: null });
    const cut = JSON.parse((await read({ item_id: page.items[1].id, max_chars: 5 }, {})).content[0]?.text ?? '{}');
    expect(cut.items[0]).toMatchObject({ text: 'First', next_text_offset: 5 });

    // A run the console starts for itself, with no handoff, gets no console tools.
    await daemon.app.get((await import('../src/agent/runtime')).AgentRuntime).runFor(id, 'a job', null).finished;
    expect(daemon.sdk.calls.at(-1)?.options.mcpServers).toBeUndefined();
  });
});
