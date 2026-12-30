import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccessMode, Agent, Model, type WsEvent } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../src/accounts/accounts.service';
import { AgentSignIns } from '../src/accounts/sign-in/agent-sign-ins';
import { SessionsService } from '../src/agent/sessions.service';
import { type AgentDaemon, api, converse, listen, signIn, startAgentDaemon } from './agent-fixtures';
import { tempDir } from './helpers';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fakes', 'codex-app-server.mjs');

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

type Account = { id: string; agent: string; is_active: boolean };
type List = {
  data: Account[];
  meta: { active_account_id: string | null; active_by_agent: Record<string, string | null> };
};

/** A daemon whose first Claude account is active, with a signed-in ChatGPT account on `plan` and the fake Codex. */
async function start(plan = 'plus') {
  const state = await tempDir('ops-console-codex-');
  const daemon = await startAgentDaemon({ codex: { command: process.execPath, args: [FAKE, state] } });
  running.push(daemon);
  const added = await api(daemon).post('/agent-accounts', { agent: Agent.Codex });
  const codexId: string = added.body.data.account.id;
  await daemon.app.get(AgentSignIns).save(Agent.Codex, codexId, {
    access_token: 'at-codex',
    refresh_token: 'rt-codex',
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    email: 'codex@example.com',
    plan,
    account_id: 'acct-1',
    extra: {},
  });
  await api(daemon).post(`/agent-accounts/${codexId}/checks`);
  const claudeId = (await list(daemon)).data.find((one) => one.agent === Agent.Claude)?.id ?? '';
  return { daemon, claudeId, codexId, state };
}

const list = async (daemon: AgentDaemon): Promise<List> => (await api(daemon).get('/agent-accounts')).body;
const activeIds = async (daemon: AgentDaemon) =>
  (await list(daemon)).data.filter((one) => one.is_active).map((one) => one.id);
const modelOf = (daemon: AgentDaemon, id: string) => daemon.app.get(SessionsService).get(id).model;

/** One Codex turn that reports the account's 5-hour and weekly usage. */
async function codexUsage(daemon: AgentDaemon, state: string, fiveHour: number, weekly: number) {
  const reset = Math.floor(Date.now() / 1000) + 3600;
  const rateLimits = {
    primary: { usedPercent: fiveHour, windowDurationMins: 300, resetsAt: reset },
    secondary: { usedPercent: weekly, windowDurationMins: 10080, resetsAt: reset + 86_400 },
  };
  await writeFile(path.join(state, 'script.json'), JSON.stringify({ turns: [[{ rateLimits }, { text: 'ok' }]] }));
  await converse(daemon, daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full }), 'usage');
}

/** Sets what Anthropic reports for a Claude config dir, then reads it, as the 5-minute poll does. */
async function claudeUsage(daemon: AgentDaemon, configDir: string, fiveHour: number) {
  const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
  daemon.usage.set(configDir, { fiveHour: { pct: fiveHour, resetsAt: at(2) }, weekly: { pct: 10, resetsAt: at(48) } });
  await daemon.app.get(AccountsService).pollUsage();
}

/** Auto-switch on, Smart usage off, threshold 90: moves follow the 5-hour usage alone. */
async function autoSwitchOnly(daemon: AgentDaemon, active: string) {
  const setting = { active_account_id: active, auto_switch: true, threshold: 90, smart_usage: false };
  await api(daemon).patch('/settings', { agent_accounts: setting });
}

describe('one active account across agents', () => {
  it('keeps one account active across Claude Code and Codex; Use on a Codex account makes it the one', async () => {
    const { daemon, claudeId, codexId } = await start();
    expect(await activeIds(daemon)).toEqual([claudeId]);
    expect((await list(daemon)).meta.active_by_agent).toMatchObject({ claude: claudeId, codex: null });

    const used = await api(daemon).post(`/agent-accounts/${codexId}/activate`);
    expect(used.body.data).toMatchObject({ id: codexId, is_active: true });
    expect(await activeIds(daemon)).toEqual([codexId]);
    expect((await list(daemon)).meta).toMatchObject({
      active_account_id: codexId,
      active_by_agent: { claude: null, codex: codexId },
    });
    // A new Session starts on the active account's agent, on its plan's first model.
    expect(modelOf(daemon, daemon.createSession())).toBe(Model.GptAstra);

    await api(daemon).post(`/agent-accounts/${claudeId}/activate`);
    expect(await activeIds(daemon)).toEqual([claudeId]);
    expect(modelOf(daemon, daemon.createSession())).toBe(Model.Sonnet);
  });

  it("keeps a new Session on the active account's agent in a Repo with a model of another agent", async () => {
    const { daemon, claudeId, codexId } = await start();
    const repoId = daemon.app.get(SessionsService).get(daemon.createSession()).repoId;
    await api(daemon).put(`/repos/${repoId}/settings/session_defaults.model`, { value: Model.Opus });
    expect(modelOf(daemon, daemon.createSession())).toBe(Model.Opus);

    await api(daemon).post(`/agent-accounts/${codexId}/activate`);
    expect(modelOf(daemon, daemon.createSession())).toBe(Model.GptAstra);

    await api(daemon).post(`/agent-accounts/${claudeId}/activate`);
    expect(modelOf(daemon, daemon.createSession())).toBe(Model.Opus);
  });

  it('starts a new Session on GPT 6.0 Luna with a free ChatGPT account active', async () => {
    const { daemon, codexId } = await start('free');
    await api(daemon).post(`/agent-accounts/${codexId}/activate`);
    expect(modelOf(daemon, daemon.createSession())).toBe(Model.GptLuna);
  });

  it('Auto-switch moves the active account from a Claude account past the threshold to a Codex one with room', async () => {
    const { daemon, claudeId, codexId, state } = await start();
    const { events, close } = await listen(daemon);
    await autoSwitchOnly(daemon, claudeId);
    await codexUsage(daemon, state, 10, 20);
    expect(await activeIds(daemon)).toEqual([claudeId]);

    await claudeUsage(daemon, daemon.home, 95);
    expect(await activeIds(daemon)).toEqual([codexId]);
    const switched = events.flatMap((event: WsEvent) => (event.event === 'account.switched' ? [event.data] : []));
    expect(switched.at(-1)).toMatchObject({ from: claudeId, to: codexId, reason: 'auto' });

    // The next new Session starts on Codex, with Codex's default model.
    await writeFile(path.join(state, 'script.json'), JSON.stringify({ turns: [[{ text: 'On Codex.' }]] }));
    const id = daemon.createSession();
    const ran = await converse(daemon, id, 'hi');
    expect(ran).toMatchObject({ agent: 'codex', model: Model.GptAstra, account_id: codexId });
    close();
  });

  it('moves a Claude Session at its limit only to another Claude account, the active Codex account kept', async () => {
    const { daemon, claudeId, codexId, state } = await start();
    const added = await api(daemon).post('/agent-accounts');
    const secondId: string = added.body.data.account.id;
    const secondDir = path.join(daemon.dataDir, 'accounts', secondId);
    await signIn(secondDir, 'second@example.com', 'pro');
    await api(daemon).post(`/agent-accounts/${secondId}/checks`);
    await autoSwitchOnly(daemon, claudeId);
    await claudeUsage(daemon, daemon.home, 10);
    await claudeUsage(daemon, secondDir, 20);
    await codexUsage(daemon, state, 1, 1);
    await api(daemon).post(`/agent-accounts/${codexId}/activate`);

    const id = daemon.createSession({ model: Model.Sonnet });
    expect(await converse(daemon, id, 'first')).toMatchObject({ account_id: claudeId });
    daemon.sdk.script({ text: 'cut' }, { rejected: true });
    const session = await converse(daemon, id, 'second');

    expect(session).toMatchObject({ agent: 'claude', account_id: secondId });
    expect(await activeIds(daemon)).toEqual([codexId]);
  });
});
