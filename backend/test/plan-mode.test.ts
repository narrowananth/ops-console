import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  AccessMode,
  InteractionMode,
  Model,
  PLAN_IMPLEMENTATION_PROMPT_PREFIX,
  planFileName,
} from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { type AgentDaemon, api, converse, startAgentDaemon, until } from './agent-fixtures';

const running: AgentDaemon[] = [];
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

describe('planFileName', () => {
  it('slugs the first heading, and falls back to plan.md', () => {
    expect(planFileName('Intro\n\n## Ship *the* Café fix!\nbody')).toBe('ship-the-cafe-fix.md');
    expect(planFileName('no heading here')).toBe('plan.md');
    expect(planFileName('# CON')).toBe('con-plan.md');
    expect(planFileName(`# ${'a'.repeat(400)}`)).toBe(`${'a'.repeat(240)}.md`);
  });
});

