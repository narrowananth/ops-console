import { AccessMode, PrAction, RunPurpose, type SkillCopy, SkillKind } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentRuntime } from '../src/agent/runtime';
import { sessions } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { type AgentDaemon, api, converse, startAgentDaemon } from './agent-fixtures';

const running: AgentDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start() {
  const daemon = await startAgentDaemon();
  running.push(daemon);
  return { daemon, http: api(daemon) };
}

const DEFAULTS = ['ops-console-defaults:docs', 'ops-console-defaults:diagrams'];
const lastOptions = (daemon: AgentDaemon) => daemon.sdk.calls.at(-1)?.options;
const skillRules = (daemon: AgentDaemon) =>
  (lastOptions(daemon)?.disallowedTools ?? []).filter((rule) => rule.startsWith('Skill('));
const copy = (name: string, kind?: SkillCopy['kind']): SkillCopy => ({
  id: name,
  ...(kind ? { kind } : {}),
  name,
  description: `Use when ${name}.`,
  instructions: `Follow ${name}.`,
});

describe('Skills a Trigger run sees', () => {
  it('limits a job run to its Skills and the Default skills, and blocks the bundled skills but a name it holds (Behavior 1, 5, 9)', async () => {
    const { daemon } = await start();
    const session = daemon.createSession({ access_mode: AccessMode.Full });
    daemon.sdk.script({ tool: 'Skill', input: { skill: 'ops-console-skills:code-review' } }, { text: 'Done.' });

    const summary = await daemon.app.get(AgentRuntime).runFor(session, 'review the change', null, {
      purpose: RunPurpose.Fix,
      skills: [copy('code-review', SkillKind.Builtin), copy('debugging')],
    }).finished;

    expect(summary).toMatchObject({ ok: true, text: 'Done.' });
    expect(lastOptions(daemon)?.skills).toEqual([
      'ops-console-skills:code-review',
      'ops-console-skills:debugging',
      ...DEFAULTS,
    ]);
    // Claude Code matches `Skill(code-review)` on the held `ops-console-skills:code-review` too: that one stays open.
    expect(skillRules(daemon)).toEqual(['Skill(ship)', 'Skill(steward)', 'Skill(verify)', 'Skill(run)']);
    expect(daemon.sdk.ran).toEqual([{ tool: 'Skill', input: { skill: 'ops-console-skills:code-review' } }]);
  });

  it('refuses a skill outside the list and a blocked one, shows both calls in the transcript, and goes on (Behavior 7)', async () => {
    const { daemon, http } = await start();
    const session = daemon.createSession({ access_mode: AccessMode.Full });
    daemon.sdk.script(
      // The Repo's own skill, which the list leaves out.
      { tool: 'Skill', input: { skill: 'repo-skill' } },
      // A subagent, which the list does not reach, asks for the bundled `verify`.
      { task: { id: 'sub-1', description: 'Check the route' } },
      { tool: 'Skill', input: { skill: 'verify' }, agent: 'sub-1' },
      { text: 'Done without them.' },
    );

    const summary = await daemon.app.get(AgentRuntime).runFor(session, 'verify the route', null, {
      purpose: RunPurpose.Verify,
    }).finished;

    expect(summary).toMatchObject({ ok: true, text: 'Done without them.' });
    expect(daemon.sdk.ran).toEqual([]);
    const messages = (await http.get(`/sessions/${session}/messages`)).body.data;
    expect(messages.at(-1).parts).toEqual(
      expect.arrayContaining([
        {
          kind: 'step',
          text: 'Skill repo-skill',
          tool: expect.objectContaining({ name: 'Skill', status: 'failed', output: 'Unknown skill: repo-skill' }),
        },
        {
          kind: 'step',
          text: 'Skill verify',
          tool: expect.objectContaining({
            name: 'Skill',
            status: 'failed',
            output: 'Permission to use Skill has been denied.',
          }),
        },
        { kind: 'text', text: 'Done without them.' },
      ]),
    );
    const rows = (await http.get(`/action-log?session_id=${session}`)).body.data;
    expect(rows).toEqual([expect.objectContaining({ kind: 'skill', command: 'Skill verify', outcome: 'denied' })]);
  });

  it("keeps a skill message's own skill in a pull request action Session, and only that one (Behavior 2, 9)", async () => {
    const { daemon, http } = await start();
    await http.post('/skills', { name: 'house-style', description: 'Use it.', instructions: 'Do it.' });
    const session = daemon.createSession();
    daemon.app.get<Store>(STORE).write((tx) => {
      tx.update(sessions).set({ prAction: PrAction.AddressComments }).where(eq(sessions.id, session)).run();
    });
    await converse(daemon, session, '$house-style the naming threads');
    expect(lastOptions(daemon)?.plugins).toHaveLength(1);
    expect(lastOptions(daemon)?.skills).toEqual(['ops-console-skills:house-style']);
    expect(skillRules(daemon)).toEqual([
      'Skill(ship)',
      'Skill(steward)',
      'Skill(verify)',
      'Skill(run)',
      'Skill(code-review)',
    ]);
  });

  it('blocks no skill by name in a Session message, with or without a skill it names (Behavior 3, 4)', async () => {
    const { daemon, http } = await start();
    const session = daemon.createSession();
    await converse(daemon, session, 'hello');
    expect(lastOptions(daemon)).not.toHaveProperty('skills');
    expect(skillRules(daemon)).toEqual([]);

    await http.post('/skills', { name: 'held', description: 'Use it.', instructions: 'Do it.' });
    await converse(daemon, session, '/held again');
    expect(lastOptions(daemon)).not.toHaveProperty('skills');
    expect(skillRules(daemon)).toEqual([]);
  });
});
