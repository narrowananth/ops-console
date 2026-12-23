import { Effort, Model } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { ClaudeModels } from '../src/agent/drivers/claude-models';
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

describe('Model options', () => {
  it('runs with fast mode, thinking off and ultracode where the model takes them, from the next run', async () => {
    const daemon = await start();
    const id = daemon.createSession({ model: Model.Opus });
    const patched = await api(daemon).patch(`/sessions/${id}`, {
      model_options: { fast: true, thinking: false, ultracode: true },
    });
    expect(patched.body.data.model_options).toEqual({
      fast: true,
      thinking: false,
      context_1m: false,
      ultracode: true,
    });
    await converse(daemon, id, 'go');
    const options = daemon.sdk.calls[0]?.options;
    expect(options?.settings).toMatchObject({ fastMode: true, alwaysThinkingEnabled: false, ultracode: true });
    expect(options?.thinking).toEqual({ type: 'disabled' });

    // Sonnet takes ultracode but not fast mode: the run goes without fast mode, the choice stays on the Session.
    await api(daemon).patch(`/sessions/${id}`, { model: Model.Sonnet, model_options: { thinking: true } });
    await converse(daemon, id, 'again');
    const next = daemon.sdk.calls[1]?.options;
    expect(next?.settings).not.toHaveProperty('fastMode');
    expect(next?.settings).toMatchObject({ ultracode: true });
    expect(next?.thinking).toBeUndefined();
    expect((await api(daemon).get(`/sessions/${id}`)).body.data.model_options.fast).toBe(true);
  });

  it('puts Ultrathink in the prompt as a keyword with no effort, and the transcript shows the words typed', async () => {
    const daemon = await start();
    const id = daemon.createSession({ model: Model.Opus, effort: Effort.Ultrathink });
    await converse(daemon, id, 'why is checkout slow?');
    expect(daemon.sdk.calls[0]?.prompt).toBe('Ultrathink:\nwhy is checkout slow?');
    expect(daemon.sdk.calls[0]?.options).not.toHaveProperty('effort');
    const messages = (await api(daemon).get(`/sessions/${id}/messages`)).body.data;
    expect(messages[0].parts).toEqual([{ kind: 'text', text: 'why is checkout slow?' }]);

    // A slash command goes as typed.
    await converse(daemon, id, '/compact');
    expect(daemon.sdk.calls[1]?.prompt).toBe('/compact');
  });

  it("lists Claude Code's own models beside the console's, with the options each takes, and runs the 1M window", async () => {
    const daemon = await start();
    daemon.sdk.models = [
      { value: 'default', displayName: 'Default', description: 'recommended' },
      {
        value: 'claude-sonnet-4-6',
        displayName: 'Sonnet 4.6',
        description: 'older',
        supportedEffortLevels: ['low', 'medium', 'high', 'max'],
        supportsFastMode: false,
      },
      { value: 'claude-sonnet-4-6[1m]', displayName: 'Sonnet 4.6 (1M context)', description: 'older, 1M' },
      { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus', description: 'alias' },
    ];
    await daemon.app.get(ClaudeModels).refresh();
    const models = (await api(daemon).get('/agent-accounts/models')).body.data as {
      id: string;
      name: string;
      capabilities: Record<string, boolean>;
    }[];
    const older = models.find((one) => one.id === 'claude-sonnet-4-6');
    expect(older).toMatchObject({ name: 'Sonnet 4.6', capabilities: { context_1m: true, fast: false } });
    expect(models.filter((one) => one.id === 'claude-sonnet-4-6')).toHaveLength(1);
    expect(models.some((one) => one.id === 'default' || one.id === 'opus')).toBe(false);
    expect(models.find((one) => one.id === Model.Opus)?.capabilities).toMatchObject({ fast: true, ultracode: true });

    const id = daemon.createSession({ model: 'claude-sonnet-4-6' });
    await api(daemon).patch(`/sessions/${id}`, { model_options: { context_1m: true } });
    await converse(daemon, id, 'read the whole repo');
    expect(daemon.sdk.calls[0]?.options.model).toBe('claude-sonnet-4-6[1m]');
  });

  it("keeps the console's list, 5.6 first, when Claude Code cannot list its models", async () => {
    const daemon = await start();
    daemon.sdk.models = null;
    await daemon.app.get(ClaudeModels).refresh();
    const models = (await api(daemon).get('/agent-accounts/models')).body.data as {
      id: string;
      capabilities: Record<string, boolean>;
    }[];
    expect(models.map((one) => one.id)).toEqual(
      expect.arrayContaining(['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-5', 'claude-sonnet-5-5']),
    );
    expect(models.find((one) => one.id === 'claude-sonnet-5-6')?.capabilities).toMatchObject({ ultracode: true });
    // A new Session starts on Sonnet 5.6 until the operator picks other defaults.
    expect((await api(daemon).get(`/sessions/${daemon.createSession()}`)).body.data.model).toBe('claude-sonnet-5-6');
  });
});

describe('Model preferences', () => {
  it('keeps favourite, hidden and ordered models, and refuses one the console does not run', async () => {
    const daemon = await start();
    const saved = await api(daemon).patch('/settings', {
      model_preferences: { favorites: [Model.Haiku], hidden: [Model.Fable], order: [Model.Sonnet, Model.Opus] },
    });
    expect(saved.body.data.model_preferences).toEqual({
      favorites: [Model.Haiku],
      hidden: [Model.Fable],
      order: [Model.Sonnet, Model.Opus],
    });
    const refused = await api(daemon).patch('/settings', {
      model_preferences: { favorites: ['not-a-model'], hidden: [], order: [] },
    });
    expect(refused.status).toBe(400);
  });
});

describe('a Repo default model', () => {
  it('starts a new Session in the Repo on its own model and effort, until cleared', async () => {
    const daemon = await start();
    const first = (await api(daemon).get(`/sessions/${daemon.createSession()}`)).body.data;
    const repoId = first.repo_id as string;
    expect((await api(daemon).get(`/repos/${repoId}/session-defaults`)).body.data).toEqual({
      model: null,
      effort: null,
    });
    const put = await api(daemon).put(`/repos/${repoId}/session-defaults`, { model: Model.Opus, effort: 'max' });
    expect(put.body.data).toEqual({ model: Model.Opus, effort: 'max' });
    const own = (await api(daemon).get(`/sessions/${daemon.createSession()}`)).body.data;
    expect(own).toMatchObject({ model: Model.Opus, effort: 'max' });

    await api(daemon).put(`/repos/${repoId}/session-defaults`, { model: null, effort: null });
    const back = (await api(daemon).get(`/sessions/${daemon.createSession()}`)).body.data;
    expect(back).toMatchObject({ model: first.model, effort: first.effort });
    expect((await api(daemon).get('/repos/no-such-repo/session-defaults')).status).toBe(404);
  });
});

describe('the Claude model list', () => {
  it('is read under the active account, not on every request', async () => {
    const daemon = await start();
    await until(
      async () => (await api(daemon).get('/agent-accounts/models')).status,
      (status) => status === 200,
      'the models',
    );
    await daemon.app.get(ClaudeModels).refresh();
    const reads = daemon.sdk.modelReads.length;
    await api(daemon).get('/agent-accounts/models');
    await api(daemon).get('/agent-accounts/models');
    expect(daemon.sdk.modelReads.length).toBe(reads);
    expect(daemon.sdk.modelReads[0]?.env?.CLAUDE_CONFIG_DIR).toBeTruthy();
  });
});
