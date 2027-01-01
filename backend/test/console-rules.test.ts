import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccessMode, AGENT_MODELS, Agent, type Harness, ownHarness } from '@ops-console/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountsService } from '../src/accounts/accounts.service';
import { AgentSignIns } from '../src/accounts/sign-in/agent-sign-ins';
import { AgentDrivers } from '../src/agent/drivers/agent-drivers';
import { KEYCHAIN, type Keychain } from '../src/keychain/keychain';
import { type AgentDaemon, api, converse, startAgentDaemon, until } from './agent-fixtures';
import { tempDir } from './helpers';

const fake = (name: string) => path.join(path.dirname(fileURLToPath(import.meta.url)), 'fakes', name);
/** Nothing listens here: no test request leaves the machine. */
const NOWHERE = 'http://127.0.0.1:9';

/** What every agent is told, whichever program runs it, in the order it reads them. */
const RULES = ['Repository standards.', 'Commit hooks.', 'Secure code.', 'How to work.', 'Console safety rules.'];

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
  vi.unstubAllEnvs();
});

type Logged = { method?: string; received?: Logged; params?: Record<string, unknown> };
const logged = async (folder: string): Promise<Logged[]> =>
  (await readFile(path.join(folder, 'log.jsonl'), 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));

async function start() {
  vi.stubEnv('XDG_CONFIG_HOME', await tempDir());
  vi.stubEnv('CURSOR_CONFIG_DIR', '');
  const codexState = await tempDir('ops-console-codex-');
  const daemon = await startAgentDaemon({
    codex: { command: process.execPath, args: [fake('codex-app-server.mjs'), codexState] },
    cursor: { command: process.execPath, args: [fake('cursor-agent.mjs')] },
    signIns: {
      [Agent.Cursor]: { command: process.execPath, arg: fake('cursor-agent.mjs') },
      [Agent.Gemini]: { codeAssistUrl: NOWHERE, tokenUrl: NOWHERE },
      [Agent.Antigravity]: { cloudCodeUrl: NOWHERE, tokenUrl: NOWHERE },
      [Agent.Grok]: { chatBaseUrl: NOWHERE },
      [Agent.DeepSeek]: { baseUrl: NOWHERE },
    },
  });
  running.push(daemon);
  return { daemon, codexState };
}

/** Adds a signed-in account of `agent`. */
async function addAccount(daemon: AgentDaemon, agent: Agent): Promise<string> {
  const id: string = (await api(daemon).post('/agent-accounts', { agent })).body.data.account.id;
  if (agent === Agent.Cursor) {
    await api(daemon).post(`/agent-accounts/${id}/logins`, { via: 'link' });
    await writeFile(path.join(cursorState(daemon, id), 'approve'), '');
    await until(
      async () => (await api(daemon).get('/agent-accounts')).body.data as { id: string; signed_in: boolean }[],
      (list) => list.some((one) => one.id === id && one.signed_in),
      'Cursor signed in',
    );
    return id;
  }
  await daemon.app.get<Keychain>(KEYCHAIN).set(`oauth-client:${agent}`, 'test-client-secret');
  await daemon.app.get(AgentSignIns).save(agent, id, {
    access_token: `token-${agent}`,
    refresh_token: `refresh-${agent}`,
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    email: `${agent}@example.com`,
    plan: null,
    account_id: `account-${agent}`,
    extra: { project_id: 'project-1' },
  });
  await api(daemon).post(`/agent-accounts/${id}/checks`);
  return id;
}

const cursorState = (daemon: AgentDaemon, id: string) =>
  path.join(daemon.app.get(AccountsService).get(id).configDir ?? '', '.fake-cursor');

describe("the console's rules reach every agent", () => {
  // Every `Agent` value: one added later has to pass too, and a new program needs its own line in `told`.
  it.each(Object.values(Agent))('%s is told them, the repository standards first', async (agent) => {
    const { daemon, codexState } = await start();
    const account = agent === Agent.Claude ? '' : await addAccount(daemon, agent);
    const model = AGENT_MODELS.find((one) => one.agent === agent)?.id;
    const session = daemon.createSession({ model, access_mode: AccessMode.Full });
    expect(await converse(daemon, session, 'go')).toMatchObject({ state: 'idle', agent });

    const told: Record<Harness, () => Promise<unknown>> = {
      [Agent.Claude]: async () =>
        (daemon.sdk.calls.at(-1)?.options.systemPrompt as { append: string } | undefined)?.append,
      [Agent.Codex]: async () =>
        (await logged(codexState)).find((one) => one.method === 'thread/start')?.params?.developerInstructions,
      [Agent.Cursor]: async () => {
        const sent = (await logged(cursorState(daemon, account))).find(
          (one) => one.received?.method === 'session/prompt',
        );
        return (sent?.received?.params?.prompt as { text: string }[] | undefined)?.[0]?.text;
      },
    };
    const text = String(await told[ownHarness(agent)]());
    const places = RULES.map((rule) => text.indexOf(rule));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });

  it('has a driver for every agent', async () => {
    const { daemon } = await start();
    const drivers = daemon.app.get(AgentDrivers).all();
    expect(drivers.map((one) => one.agent).sort()).toEqual(Object.values(Agent).sort());
  });
});
