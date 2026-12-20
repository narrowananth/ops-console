import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AccessMode, PrAction, SKILL_LIMITS } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentRuntime } from '../src/agent/runtime';
import { sessions } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { type AgentDaemon, api, converse, gate, startAgentDaemon, until } from './agent-fixtures';

const running: AgentDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start() {
  const daemon = await startAgentDaemon();
  running.push(daemon);
  return { daemon, http: api(daemon) };
}

type Http = ReturnType<typeof api>;

const skill = (name: string, extra: object = {}) => ({
  name,
  description: `Use when the work calls for ${name}.`,
  instructions: `Follow the ${name} method.`,
  ...extra,
});

async function createSkill(http: Http, name: string, extra: object = {}) {
  const created = await http.post('/skills', skill(name, extra));
  expect(created.status).toBe(201);
  return created.body.data as { id: string; name: string };
}

const listed = async (http: Http) =>
  (await http.get('/skills')).body.data.items.map((item: { name: string }) => item.name) as string[];

describe('Skills', () => {
  it('lists Skills A to Z (Behavior 1)', async () => {
    const { http } = await start();
    expect((await http.get('/skills')).body.data.items).toEqual([]);
    await createSkill(http, 'zebra-method');
    await createSkill(http, 'alpha-method');

    const { items } = (await http.get('/skills')).body.data;
    expect(items.map((item: { name: string }) => item.name)).toEqual(['alpha-method', 'zebra-method']);
    expect(items[0]).toMatchObject({ kind: 'custom', pack: null });
  });

  it('refuses a bad name, an empty field, a field over its limit, and a name taken ignoring case (Behavior 2, 3)', async () => {
    const { http } = await start();
    for (const body of [
      skill('Has Capitals'),
      skill('under_score'),
      skill('has space'),
      skill('x'.repeat(SKILL_LIMITS.name + 1)),
      skill('ok', { description: '' }),
      skill('ok', { instructions: '   ' }),
      skill('ok', { description: 'd'.repeat(SKILL_LIMITS.description + 1) }),
      skill('ok', { instructions: 'i'.repeat(SKILL_LIMITS.instructions + 1) }),
    ]) {
      expect((await http.post('/skills', body)).body.error.code).toBe('validation_failed');
    }
    expect((await http.get('/skills')).body.data.items).toEqual([]);

    const first = await createSkill(http, 'debugging');
    const other = await createSkill(http, 'review');
    const clash = await http.post('/skills', skill('debugging'));
    expect([clash.status, clash.body.error.code]).toEqual([409, 'duplicate']);
    expect((await http.patch(`/skills/${other.id}`, { name: 'debugging' })).status).toBe(409);
    // Saving a Skill under its own name is no clash, and a Trigger skill's name is taken.
    expect((await http.patch(`/skills/${first.id}`, { name: 'debugging', description: 'New text.' })).status).toBe(200);
    expect((await http.post('/skills', skill('pr-review'))).status).toBe(409);
  });

  it('edits a Skill (Behavior 5)', async () => {
    const { http } = await start();
    const made = await createSkill(http, 'old-name');
    const patched = await http.patch(`/skills/${made.id}`, { name: 'new-name', instructions: 'Changed.' });
    expect(patched.body.data).toMatchObject({ name: 'new-name', instructions: 'Changed.' });
    expect(await listed(http)).toEqual(['new-name']);
    expect((await http.patch('/skills/nope', { name: 'x' })).status).toBe(404);
  });

  it('deletes a Skill (Behavior 4)', async () => {
    const { http } = await start();
    const made = await createSkill(http, 'going');
    await createSkill(http, 'staying');
    expect((await http.delete(`/skills/${made.id}`)).status).toBe(204);
    expect((await http.delete(`/skills/${made.id}`)).status).toBe(404);
    expect(await listed(http)).toEqual(['staying']);
  });
});

describe('Skills in a run', () => {
  const optionsOf = (daemon: AgentDaemon) => daemon.sdk.calls.at(-1)?.options;

  /** A PR Session in a Review PR Round: its turns load the Review PR Trigger skill. */
  function reviewRound(daemon: AgentDaemon): string {
    const id = daemon.createSession();
    daemon.app.get<Store>(STORE).write((tx) => {
      tx.update(sessions).set({ prAction: PrAction.Review }).where(eq(sessions.id, id)).run();
    });
    return id;
  }

  it('hands the run its Trigger skill as a plugin, and removes it when the run ends (Behavior 11, 16)', async () => {
    const { daemon, http } = await start();
    // A Custom Skill of the operator's is not the Round's to load.
    await createSkill(http, 'review');

    const held = gate();
    daemon.sdk.script({ wait: held.promise }, { text: 'Done.' });
    const session = reviewRound(daemon);
    expect((await http.post(`/sessions/${session}/messages`, { text: 'go' })).status).toBe(202);
    await until(
      () => daemon.sdk.calls.length,
      (count) => count === 1,
      'the run to start',
    );

    const options = optionsOf(daemon);
    const plugin = options?.plugins?.[0];
    expect(plugin).toMatchObject({ type: 'local' });
    const folder = (plugin as { path: string }).path;
    expect(options?.skills).toEqual(['ops-console-skills:pr-review']);
    expect(JSON.parse(await readFile(path.join(folder, '.claude-plugin', 'plugin.json'), 'utf8'))).toMatchObject({
      name: 'ops-console-skills',
    });
    expect(await readFile(path.join(folder, 'skills', 'pr-review', 'SKILL.md'), 'utf8')).toContain(
      '# Review a pull request',
    );
    // The text reaches the agent through the Skill tool, not the prompt.
    expect((options?.systemPrompt as { append?: string } | undefined)?.append).not.toContain('# Review a pull request');

    held.open();
    await until(
      async () => (await http.get(`/sessions/${session}`)).body.data.state,
      (state) => state === 'idle',
      'the run to end',
    );
    expect(existsSync(folder)).toBe(false);
  });

  it("writes a skill's name and description as quoted frontmatter (Behavior 11)", async () => {
    const { daemon } = await start();
    const held = gate();
    daemon.sdk.script({ wait: held.promise }, { text: 'Done.' });
    const run = daemon.app.get(AgentRuntime).runFor(daemon.createSession(), 'go', null, {
      skills: [
        {
          id: 'debugging',
          name: 'debugging',
          description: 'Use it: "quoted" and\nmultiline.',
          instructions: 'Follow the debugging method.',
        },
      ],
    });
    await until(
      () => daemon.sdk.calls.length,
      (count) => count === 1,
      'the run to start',
    );
    const plugin = optionsOf(daemon)?.plugins?.[0];
    expect(plugin).toMatchObject({ type: 'local' });
    const text = await readFile(
      path.join((plugin as { path: string }).path, 'skills', 'debugging', 'SKILL.md'),
      'utf8',
    );
    expect(text).toContain('Follow the debugging method.');
    expect(text).toMatch(/^---\nname: "debugging"\ndescription: "Use it: \\"quoted\\" and\\nmultiline\."\n---/);
    held.open();
    expect(await run.finished).toMatchObject({ ok: true });
  });

  it('runs a Session message with no skills of its own as before (Behavior 13)', async () => {
    const { daemon } = await start();
    await converse(daemon, daemon.createSession(), 'go');
    // Only the default skills' plugin, and no allowlist.
    expect(optionsOf(daemon)?.plugins).toEqual([
      expect.objectContaining({ path: expect.stringMatching(/defaults-[^/]+$/) }),
    ]);
    expect(optionsOf(daemon)).not.toHaveProperty('skills');
  });

  it("keeps the safety lines after the Trigger's lines, and denies no merge (Behavior 12)", async () => {
    const { daemon } = await start();
    await converse(daemon, reviewRound(daemon), 'go');
    const append = (optionsOf(daemon)?.systemPrompt as { append?: string } | undefined)?.append ?? '';
    expect(append.indexOf('Base every conclusion on real logs')).toBeGreaterThan(-1);
    expect(append.indexOf('Base every conclusion on real logs')).toBeLessThan(append.indexOf('Console safety rules'));
    expect(optionsOf(daemon)?.disallowedTools).not.toContain('Bash(gh pr merge:*)');
  });

  it("loads the Round's Trigger skill alone at each message (Behavior 10)", async () => {
    const { daemon, http } = await start();
    await createSkill(http, 'first-skill');
    const session = reviewRound(daemon);
    for (const text of ['one', 'two']) {
      await converse(daemon, session, text);
      expect(optionsOf(daemon)?.skills).toEqual(['ops-console-skills:pr-review']);
    }
  });

  it('fails the run with the reason when the Skills cannot be handed over, and never runs without them (Behavior 15)', async () => {
    const { daemon } = await start();
    // A file where the temp folder should be makes the run's folder impossible to make.
    const blocker = path.join(daemon.dataDir, 'not-a-folder');
    await writeFile(blocker, 'in the way');
    // The temp folder is TMPDIR on macOS and Linux, and TEMP or TMP on Windows.
    vi.stubEnv('TMPDIR', blocker);
    vi.stubEnv('TEMP', blocker);
    vi.stubEnv('TMP', blocker);
    try {
      const session = daemon.createSession();
      const summary = await daemon.app.get(AgentRuntime).runFor(session, 'go', null, {
        skills: [{ id: 'x', name: 'needed', description: 'd', instructions: 'i' }],
      }).finished;
      expect(summary).toMatchObject({ ok: false });
      expect(summary.failure).toMatch(/^could not hand the Skills to the run: /);
      expect(daemon.sdk.ran).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('removes the folder of a run the operator stops (Behavior 16)', async () => {
    const { daemon, http } = await start();
    const held = gate();
    daemon.sdk.script({ wait: held.promise });
    const session = reviewRound(daemon);
    await http.post(`/sessions/${session}/messages`, { text: 'go' });
    await until(
      () => daemon.sdk.calls.length,
      (count) => count === 1,
      'the run to start',
    );
    const folder = (optionsOf(daemon)?.plugins?.[0] as { path?: string } | undefined)?.path ?? '';
    expect(existsSync(folder)).toBe(true);
    expect((await http.post(`/sessions/${session}/stop`, {})).status).toBe(204);
    await until(
      () => existsSync(folder),
      (exists) => !exists,
      'the folder to go',
    );
  });

  it('gives two Sessions their own copies (Behavior 16)', async () => {
    const { daemon, http } = await start();
    const a = gate();
    const b = gate();
    daemon.sdk.script({ wait: a.promise }, { text: 'a' });
    daemon.sdk.script({ wait: b.promise }, { text: 'b' });
    const ids = [reviewRound(daemon), reviewRound(daemon)];
    for (const id of ids) await http.post(`/sessions/${id}/messages`, { text: 'go' });
    await until(
      () => daemon.sdk.calls.length,
      (count) => count === 2,
      'both runs to start',
    );
    const folders = daemon.sdk.calls.map((call) => (call.options.plugins?.[0] as { path?: string } | undefined)?.path);
    expect(new Set(folders).size).toBe(2);
    a.open();
    await until(
      () => existsSync(folders[0] ?? ''),
      (exists) => !exists,
      'the first folder to go',
    );
    expect(existsSync(folders[1] ?? '')).toBe(true);
    b.open();
    await until(
      () => existsSync(folders[1] ?? ''),
      (exists) => !exists,
      'the second folder to go',
    );
  });

  it("records a Skill the agent loads in the Action Log, by the Skill's name (Behavior 14)", async () => {
    const { daemon, http } = await start();
    const session = daemon.createSession({ access_mode: AccessMode.Full });
    daemon.sdk.script({ tool: 'Skill', input: { skill: 'ops-console-skills:debugging' } }, { text: 'Done.' });
    await converse(daemon, session, 'go');
    const rows = (await http.get(`/action-log?session_id=${session}`)).body.data;
    expect(rows).toEqual([expect.objectContaining({ kind: 'skill', command: 'Skill debugging', outcome: 'ok' })]);
  });
});
