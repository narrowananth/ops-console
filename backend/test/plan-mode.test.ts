import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  AccessMode,
  Agent,
  InteractionMode,
  Model,
  PLAN_IMPLEMENTATION_PROMPT_PREFIX,
  planFileName,
  planTitle,
} from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../src/accounts/accounts.service';
import { ResumeAtReset } from '../src/agent/resume-at-reset';
import {
  type AgentDaemon,
  api,
  converse,
  gate,
  signIn,
  startAgentDaemon,
  startWithGeminiAccount,
  until,
} from './agent-fixtures';
import type { Step } from './fakes/agent-sdk';
import { cpuTime } from './helpers';

const running: { stop: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start() {
  const daemon = await startAgentDaemon();
  running.push(daemon);
  return daemon;
}

const PLAN = '# Fix the checkout 500s\n\n1. Read the handler.\n2. Guard the empty cart.';

type Listed = { role: string; parts: { kind: string; text?: string }[] };

/** A Session in plan mode, as the composer's Plan switch sets it. */
async function planSession(daemon: AgentDaemon, accessMode = AccessMode.Full): Promise<string> {
  const id = daemon.createSession({ access_mode: accessMode });
  const patched = await api(daemon).patch(`/sessions/${id}`, { interaction_mode: InteractionMode.Plan });
  expect(patched.body.data).toMatchObject({ interaction_mode: 'plan', supports: { plan: true } });
  return id;
}

describe('plan mode on Claude Code (plan-mode)', () => {
  it('runs Claude Code in plan mode, in Full access too, and shows the proposed plan as a plan part', async () => {
    const daemon = await start();
    const id = await planSession(daemon);
    daemon.sdk.script(
      { tool: 'Read', input: { file_path: '/repo/checkout.ts' } },
      { tool: 'ExitPlanMode', input: { plan: PLAN } },
      { text: 'The plan is ready for you.' },
    );
    await converse(daemon, id, 'why does checkout fail?');

    const options = daemon.sdk.calls[0]?.options;
    expect(options?.permissionMode).toBe('plan');
    expect(options?.allowDangerouslySkipPermissions).toBeUndefined();
    // The plan is captured, never carried out: Claude Code is told to stop and wait.
    expect(daemon.sdk.ran.map((one) => one.tool)).toEqual(['Read']);
    expect((await api(daemon).get('/approvals')).body.data).toEqual([]);

    const messages = (await api(daemon).get(`/sessions/${id}/messages`)).body.data as Listed[];
    expect(messages.at(-1)?.parts).toContainEqual({ kind: 'plan', text: PLAN });
  });

  it('asks the operator about an edit in plan mode even in Full access, and never in default mode', async () => {
    const daemon = await start();
    const id = await planSession(daemon);
    daemon.sdk.script({ tool: 'Edit', input: { file_path: '/repo/a.ts', old_string: 'a', new_string: 'b' } });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'go' });
    const pending = await until(
      async () => (await api(daemon).get('/approvals?status=pending')).body.data as { id: string; kind: string }[],
      (list) => list.length === 1,
      'the plan-mode Approval',
    );
    expect(pending[0]?.kind).toBe('edit');
    await api(daemon).post(`/approvals/${pending[0]?.id}/decision`, { decision: 'denied' });
    await until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
      (state) => state === 'idle',
      'idle',
    );
    expect(daemon.sdk.ran).toEqual([]);

    await api(daemon).patch(`/sessions/${id}`, { interaction_mode: InteractionMode.Default });
    daemon.sdk.script({ tool: 'Edit', input: { file_path: '/repo/a.ts', old_string: 'a', new_string: 'b' } });
    await converse(daemon, id, 'go again');
    expect(daemon.sdk.calls[1]?.options.permissionMode).toBe('bypassPermissions');
    expect(daemon.sdk.ran.map((one) => one.tool)).toEqual(['Edit']);
    expect((await api(daemon).get('/approvals')).body.data).toHaveLength(1);
  });

  it('asks the operator before a console tool that acts, in Full access too, and runs one that only reads', async () => {
    const daemon = await start();
    const id = await planSession(daemon);
    const read = { tool: 'mcp__ops-console__read_session', input: {} };
    const save = { tool: 'mcp__ops-console__save_file', input: { name: 'report.txt', folder: '/work' } };
    daemon.sdk.script(read, save);
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'save the report' });
    const [asked] = await until(
      async () => (await api(daemon).get('/approvals?status=pending')).body.data as { id: string; summary: string }[],
      (list) => list.length === 1,
      'the plan-mode Approval',
    );
    expect(asked?.summary).toBe(`ops-console: save_file\n${JSON.stringify(save.input)}`);
    expect(daemon.sdk.ran).toEqual([read]);
    await api(daemon).post(`/approvals/${asked?.id}/decision`, { decision: 'denied' });
    await until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
      (state) => state === 'idle',
      'idle',
    );
    expect(daemon.sdk.ran).toEqual([read]);
    const rows = (await api(daemon).get(`/action-log?session_id=${id}`)).body.data;
    expect(rows).toEqual([expect.objectContaining({ command: 'save_file report.txt to /work', outcome: 'denied' })]);

    await api(daemon).patch(`/sessions/${id}`, { interaction_mode: InteractionMode.Default });
    daemon.sdk.script(save);
    await converse(daemon, id, 'save it now');
    expect(daemon.sdk.ran).toEqual([read, save]);
    expect((await api(daemon).get('/approvals')).body.data).toHaveLength(1);
  });

  it('Approve leaves plan mode and sends the plan, as edited, for the agent to carry out', async () => {
    const daemon = await start();
    const id = await planSession(daemon);
    daemon.sdk.script({ tool: 'ExitPlanMode', input: { plan: PLAN } });
    await converse(daemon, id, 'plan it');

    const edited = `${PLAN}\n3. Add a test.`;
    const approved = await api(daemon).post(`/sessions/${id}/plan/approve`, { markdown: edited });
    expect(approved.status).toBe(202);
    await until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data,
      (session) => session.state === 'idle' && daemon.sdk.calls.length === 2,
      'the approved run',
    );
    expect((await api(daemon).get(`/sessions/${id}`)).body.data.interaction_mode).toBe('default');
    expect(daemon.sdk.calls[1]?.prompt).toBe(`${PLAN_IMPLEMENTATION_PROMPT_PREFIX}${edited}`);
    expect(daemon.sdk.calls[1]?.options.permissionMode).toBe('bypassPermissions');
  });

  it('Save writes the plan to the output folder, named from its title, and refuses an empty plan', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const saved = await api(daemon).post(`/sessions/${id}/plan/save`, { markdown: PLAN });
    expect(saved.status).toBe(201);
    expect(saved.body.data).toMatchObject({ name: 'fix-the-checkout-500s.md' });
    const listed = (await api(daemon).get(`/sessions/${id}/outputs`)).body.data as { name: string }[];
    expect(listed.map((one) => one.name)).toEqual(['fix-the-checkout-500s.md']);
    const written = await readFile(path.join(daemon.dataDir, 'outputs', id, 'fix-the-checkout-500s.md'), 'utf8');
    expect(written).toBe(`${PLAN}\n`);

    expect((await api(daemon).post(`/sessions/${id}/plan/save`, { markdown: '  ' })).status).toBe(400);
    expect((await api(daemon).post('/sessions/nope/plan/save', { markdown: PLAN })).status).toBe(404);
  });

  it('offers plan mode only where the agent has it: not on Cursor or a harness agent', async () => {
    const daemon = await start();
    for (const [model, plan] of [
      [Model.Sonnet, true],
      [Model.GptAstra, true],
      [Model.CursorAuto, false],
      [Model.Gemini31Pro, false],
    ] as const) {
      const id = daemon.createSession({ model });
      expect((await api(daemon).get(`/sessions/${id}`)).body.data.supports.plan).toBe(plan);
    }
  });
});

describe('a plan run and the accounts that run out', () => {
  const EDIT = { tool: 'Edit', input: { file_path: '/repo/a.ts', old_string: 'a', new_string: 'b' } };
  /** The account's 5-hour window fills, resets in an hour, and the next request is refused. */
  const LIMIT: Step[] = [
    { rateLimit: { status: 'rejected', five_hour: { pct: 100, resetsInHours: 1 } } },
    { rejected: true },
  ];

  async function startWithGemini() {
    const started = await startWithGeminiAccount();
    running.push(started);
    return started;
  }

  it('ends at its limit on Claude Code and starts again in plan mode after the reset', async () => {
    const { daemon } = await startWithGemini();
    const id = await planSession(daemon);
    daemon.sdk.script(...LIMIT);
    const ended = await converse(daemon, id, 'why does checkout fail?');
    expect(ended).toMatchObject({ state: 'failed', agent: Agent.Claude, interaction_mode: 'plan' });
    expect(daemon.sdk.calls.map((call) => call.options.permissionMode)).toEqual(['plan']);

    daemon.sdk.script(EDIT);
    await daemon.app.get(ResumeAtReset).tick(new Date(Date.now() + 3_700_000));
    const [pending] = await until(
      async () => (await api(daemon).get('/approvals?status=pending')).body.data as { id: string }[],
      (list) => list.length === 1,
      'the Approval of the resumed run',
    );
    expect(daemon.sdk.calls.at(-1)?.options.permissionMode).toBe('plan');
    await api(daemon).post(`/approvals/${pending?.id}/decision`, { decision: 'denied' });
    expect(daemon.sdk.ran).toEqual([]);
  });

  it.each([{ ranBefore: true }, { ranBefore: false }])(
    'starts on Claude Code with every Claude account spent (ran before: $ranBefore)',
    async ({ ranBefore }) => {
      const { daemon } = await startWithGemini();
      const id = await planSession(daemon);
      if (ranBefore) await converse(daemon, id, 'first');
      const resetsAt = new Date(Date.now() + 3_600_000).toISOString();
      daemon.usage.set(daemon.home, { fiveHour: { pct: 100, resetsAt }, weekly: { pct: 20, resetsAt } });
      await daemon.app.get(AccountsService).pollUsage();
      daemon.sdk.script(...LIMIT);
      const ended = await converse(daemon, id, 'why does checkout fail?');
      expect(ended).toMatchObject({ state: 'failed', agent: Agent.Claude });
      expect(daemon.sdk.calls.at(-1)?.options.permissionMode).toBe('plan');
    },
  );

  it('moves to another Claude account in plan mode, and a run in default mode moves to the other agent', async () => {
    const { daemon, gemini } = await startWithGemini();
    const second = (await api(daemon).post('/agent-accounts')).body.data.account.id as string;
    const secondDir = path.join(daemon.dataDir, 'accounts', second);
    await signIn(secondDir, 'second@example.com');
    await api(daemon).post(`/agent-accounts/${second}/checks`);
    const id = await planSession(daemon);
    daemon.sdk.script(...LIMIT);
    daemon.sdk.script({ text: 'planned' });
    expect(await converse(daemon, id, 'plan it')).toMatchObject({ state: 'idle', agent: Agent.Claude });
    expect(daemon.sdk.calls.map((call) => [call.configDir, call.options.permissionMode])).toEqual([
      [daemon.home, 'plan'],
      [secondDir, 'plan'],
    ]);

    daemon.sdk.script(...LIMIT);
    daemon.sdk.script({ text: 'done' });
    const ordinary = await converse(daemon, daemon.createSession({ access_mode: AccessMode.Full }), 'fix it');
    expect(ordinary).toMatchObject({ state: 'idle', agent: Agent.Gemini, account_id: gemini });
  });
});

describe('the Access mode of a run', () => {
  it('stays the one the run started with, on its next account too, when the operator changes the Session', async () => {
    const daemon = await start();
    const second = (await api(daemon).post('/agent-accounts')).body.data.account.id as string;
    await signIn(path.join(daemon.dataDir, 'accounts', second), 'second@example.com');
    await api(daemon).post(`/agent-accounts/${second}/checks`);
    const changed = gate();
    daemon.sdk.script(
      { wait: changed.promise },
      { rateLimit: { status: 'rejected', five_hour: { pct: 100, resetsInHours: 1 } } },
      { rejected: true },
    );
    daemon.sdk.script({ text: 'done' });
    const id = daemon.createSession({ access_mode: AccessMode.Supervised });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'go' });
    await api(daemon).patch(`/sessions/${id}`, { access_mode: AccessMode.Full });
    changed.open();
    await until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
      (state) => state === 'idle',
      'idle',
    );
    const modes = () =>
      daemon.sdk.calls.map(({ options }) => [options.permissionMode, options.allowDangerouslySkipPermissions]);
    expect(modes()).toEqual([
      ['default', false],
      ['default', false],
    ]);

    await converse(daemon, id, 'and the next message');
    expect(modes().at(-1)).toEqual(['bypassPermissions', true]);
  });
});

describe('planFileName', () => {
  it('slugs the first heading, and falls back to plan.md', () => {
    expect(planFileName('Intro\n\n## Ship *the* Café fix!\nbody')).toBe('ship-the-cafe-fix.md');
    expect(planFileName('no heading here')).toBe('plan.md');
    expect(planFileName('# CON')).toBe('con-plan.md');
    expect(planFileName(`# ${'a'.repeat(400)}`)).toBe(`${'a'.repeat(240)}.md`);
    expect(planFileName(`# ${'я'.repeat(400)}`)).toBe(`${'я'.repeat(120)}.md`);
  });

  it('names a plan with a very long heading in a moment', async () => {
    let name = '';
    expect(
      await cpuTime(() => {
        name = planFileName(`# ${'a'.repeat(100_000)}`);
      }),
    ).toBeLessThan(1000);
    expect(name).toBe(`${'a'.repeat(240)}.md`);
  });
});

describe('planTitle', () => {
  it('reads the heading without its marks', () => {
    expect(planTitle('intro\n  ##  Ship *it*  ##  \nbody')).toBe('Ship it');
    expect(planTitle('# Use C#')).toBe('Use C#');
    expect(planTitle('# #\n')).toBe('#');
    expect(planTitle('#hashtag\n####### seven')).toBeNull();
  });

  it('reads a heading with a long run of spaces in a moment', async () => {
    let title: string | null = null;
    expect(
      await cpuTime(() => {
        title = planTitle(`# a${' '.repeat(100_000)}b`);
      }),
    ).toBeLessThan(1000);
    expect(title).toBe(`a${' '.repeat(100_000)}b`);
  });
});
