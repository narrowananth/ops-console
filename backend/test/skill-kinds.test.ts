import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AccessMode, SessionKind, SKILL_LIMITS, type SkillPack } from '@ops-console/shared';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { operatorOnlyCopy } from '../src/agent/project-skills';
import { AgentRuntime } from '../src/agent/runtime';
import { SessionKinds } from '../src/agent/session-kinds';
import { DEFAULT_SKILLS } from '../src/skills/default-skills';
import { SKILL_CATALOG } from '../src/skills/skill-catalog';
import { TRIGGER_SKILLS } from '../src/triggers/trigger-skills';
import { type AgentDaemon, api, converse, gate, startAgentDaemon, until, WORKING_DIR } from './agent-fixtures';

const running: AgentDaemon[] = [];
const projectFolders: string[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
  for (const folder of projectFolders.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function start() {
  const daemon = await startAgentDaemon();
  running.push(daemon);
  return { daemon, http: api(daemon) };
}

type Http = ReturnType<typeof api>;

const names = (body: { data: { items: { name: string }[] } }) => body.data.items.map((item) => item.name);

async function installCaveman(http: Http) {
  const installed = await http.post('/skill-packs/caveman/install');
  expect(installed.status).toBe(200);
}

async function custom(http: Http, name: string, description = `Use when ${name}.`) {
  const made = await http.post('/skills', { name, description, instructions: `Follow ${name}.` });
  expect(made.status).toBe(201);
  return made.body.data as { id: string };
}

/** A skill in the Repo's own folder, the way Claude Code reads it. */
async function projectSkill(name: string, description: string, header = true) {
  const folder = path.join(WORKING_DIR, '.claude', 'skills', name);
  projectFolders.push(path.join(WORKING_DIR, '.claude'));
  await mkdir(folder, { recursive: true });
  await writeFile(
    path.join(folder, 'SKILL.md'),
    header ? `---\nname: ${name}\ndescription: ${description}\n---\n\nBody.\n` : 'No header here.\n',
  );
}

describe('Skill packs (Behavior 4, 5, 6)', () => {
  it('lists the catalog: Caveman with nine skills, Ops Console with nine', async () => {
    const { http } = await start();
    const { items } = (await http.get('/skill-packs')).body.data;
    expect(items.map((pack: { id: string }) => pack.id)).toEqual(['caveman', 'ops-console']);
    expect(items[0]).toMatchObject({ installed: false });
    expect(items[0].skills.map((skill: { name: string }) => skill.name)).toEqual([
      'caveman',
      'caveman-commit',
      'caveman-review',
      'investigate-first',
      'lean-build',
      'migration',
      'safe-refactor',
      'surgical-patch',
      'verify-and-stop',
    ]);
    expect(items[1]).toMatchObject({ installed: false });
    expect(items[1].skills.map((skill: { name: string }) => skill.name)).toEqual([
      'code-review',
      'commit-message',
      'grilling',
      'humanizer',
      'pr',
      'refactor',
      'retro',
      'ship',
      'spec',
    ]);
  });

  it('installs a pack once and refuses an unknown pack', async () => {
    const { http } = await start();
    await custom(http, 'zeta-method');
    expect((await http.post('/skill-packs/nope/install')).status).toBe(404);

    await installCaveman(http);
    await installCaveman(http);
    const { items } = (await http.get('/skills')).body.data;
    expect(items).toHaveLength(10);
    expect(items.map((item: { name: string }) => item.name)).toEqual([
      'caveman',
      'caveman-commit',
      'caveman-review',
      'investigate-first',
      'lean-build',
      'migration',
      'safe-refactor',
      'surgical-patch',
      'verify-and-stop',
      'zeta-method',
    ]);
    expect(items[0]).toMatchObject({ kind: 'builtin', pack: 'caveman', id: 'builtin:caveman/caveman' });
    expect(items[9]).toMatchObject({ kind: 'custom', pack: null });
    expect((await http.get('/skill-packs')).body.data.items[0].installed).toBe(true);
  });

  it('keeps a Built-in skill read-only (Behavior 3)', async () => {
    const { http } = await start();
    await installCaveman(http);
    const id = encodeURIComponent('builtin:caveman/migration');
    const edit = await http.patch(`/skills/${id}`, { description: 'Changed.' });
    expect([edit.status, edit.body.error.code]).toEqual([409, 'read_only']);
    expect((await http.delete(`/skills/${id}`)).body.error.code).toBe('read_only');
  });

  it('refuses a Custom name that is any built-in skill name, installed or not (Behavior 2)', async () => {
    const { http } = await start();
    for (const name of ['caveman', 'Caveman-Commit', 'PR', 'ship']) {
      const refused = await http.post('/skills', { name: name.toLowerCase(), description: 'd', instructions: 'i' });
      expect([refused.status, refused.body.error.code]).toEqual([409, 'duplicate']);
    }
    const ok = await custom(http, 'free-name');
    expect((await http.patch(`/skills/${ok.id}`, { name: 'surgical-patch' })).status).toBe(409);
  });
});

describe('Uninstalling a pack', () => {
  it('takes its skills out of Yours, and keeps the Trigger skills listed with Ops Console', async () => {
    const { http } = await start();
    await installCaveman(http);
    expect((await http.post('/skill-packs/ops-console/install')).status).toBe(200);
    await custom(http, 'my-method');
    for (const pack of ['caveman', 'ops-console']) {
      expect((await http.delete(`/skill-packs/${pack}/install`)).status).toBe(204);
    }
    expect(names((await http.get('/skills')).body)).toEqual(['my-method']);
    const packs = (await http.get('/skill-packs')).body.data.items as SkillPack[];
    const opsConsole = packs.find((pack) => pack.id === 'ops-console');
    expect(opsConsole?.installed).toBe(false);
    expect(opsConsole?.trigger_skills.map((skill) => [skill.trigger, skill.name])).toEqual(
      Object.entries(TRIGGER_SKILLS).map(([trigger, skill]) => [trigger, skill.name]),
    );
    expect(packs.filter((pack) => pack.id !== 'ops-console').every((pack) => pack.trigger_skills.length === 0)).toBe(
      true,
    );
  });
});

describe('The / menu (Behavior 8 to 12)', () => {
  it('lists Built-in and Custom for a Session with no Repo, A to Z', async () => {
    const { http } = await start();
    expect(names((await http.get('/skill-menu')).body)).toEqual([]);
    await installCaveman(http);
    await custom(http, 'alpha-method');
    const { items } = (await http.get('/skill-menu')).body.data;
    expect(items[0]).toMatchObject({ kind: 'custom', name: 'alpha-method', pack: null });
    expect(items[1]).toMatchObject({ kind: 'builtin', name: 'caveman', pack: 'caveman' });
    expect(items).toHaveLength(10);
  });

  it("adds the Repo's own skills to a Repo Session and skips a folder with no valid header", async () => {
    const { daemon, http } = await start();
    await installCaveman(http);
    await projectSkill('pr', 'Use when writing a PR body.');
    await projectSkill('broken', 'x', false);
    const session = daemon.createSession();
    const { items } = (await http.get(`/skill-menu?session_id=${session}`)).body.data;
    const project = items.filter((item: { kind: string }) => item.kind === 'project');
    expect(project).toEqual([{ kind: 'project', name: 'pr', description: 'Use when writing a PR body.', pack: null }]);
    expect(names({ data: { items } })).not.toContain('broken');
    // The same Repo, before its Session exists.
    const repo = (await http.get(`/sessions/${session}`)).body.data.repo_id as string;
    const early = (await http.get(`/skill-menu?repo_id=${repo}`)).body.data.items;
    expect(early.some((item: { name: string }) => item.name === 'pr')).toBe(true);
    expect((await http.get('/skill-menu?repo_id=nope')).status).toBe(404);
  });

  it('shows an Anonymous Session no Project skills, and a pull request reply Session no menu', async () => {
    const { daemon, http } = await start();
    await installCaveman(http);
    await projectSkill('pr', 'Use when writing a PR body.');
    daemon.app
      .get(SessionKinds)
      .register(SessionKind.Anonymous, { workingDir: () => WORKING_DIR, acceptsMessages: true });
    const anonymous = daemon.createSession({ kind: SessionKind.Anonymous });
    const anon = (await http.get(`/skill-menu?session_id=${anonymous}`)).body.data.items;
    expect(anon.some((item: { kind: string }) => item.kind === 'project')).toBe(false);
    expect(anon).toHaveLength(9);
    const review = daemon.createSession({ kind: SessionKind.PrReview });
    expect((await http.get(`/skill-menu?session_id=${review}`)).body.data.items).toEqual([]);
  });

  it('matches names first, then descriptions, A to Z, and shows a same name once per kind', async () => {
    const { daemon, http } = await start();
    await installCaveman(http);
    await projectSkill('caveman-commit', 'Project copy of commit rules.');
    await projectSkill('code-review', 'Review the changes.');
    await projectSkill('codebase-design', 'Shared vocabulary for deep modules.');
    const session = daemon.createSession();
    const match = (q: string) =>
      http
        .get(`/skill-menu?session_id=${session}&q=${encodeURIComponent(q)}`)
        .then((res) => res.body.data.items.map((item: { kind: string; name: string }) => `${item.kind}:${item.name}`));
    const code = await match('/code');
    // Names that hold "code" come first; then descriptions that do (caveman-review: "Compressed code review").
    expect(code.slice(0, 2)).toEqual(['project:code-review', 'project:codebase-design']);
    expect(code).toContain('builtin:caveman-review');
    expect(code.indexOf('builtin:caveman-review')).toBeGreaterThan(1);
    expect(await match('CAVEMAN-COM')).toEqual(['project:caveman-commit', 'builtin:caveman-commit']);
    // "pr": the skill named pr comes before names that only hold it, which come before descriptions.
    await projectSkill('pr', 'Use when writing a PR body.');
    await projectSkill('improve-architecture', 'Scan a codebase.');
    const pr = await match('pr');
    expect(pr.slice(0, 2)).toEqual(['project:pr', 'project:improve-architecture']);
    expect(await match('zzz-nothing')).toEqual([]);
    // Letters in order find a name with gaps between them, after every closer match.
    expect(await match('cvcm')).toEqual(['project:caveman-commit', 'builtin:caveman-commit']);
    // A word nearer the start of a name ranks first.
    expect((await match('review')).slice(0, 2)).toEqual(['project:code-review', 'builtin:caveman-review']);
  });
});

describe('Agent skills', () => {
  it("lists the agent's own skills once, beside the console's, and runs one picked as the agent takes it", async () => {
    const { daemon, http } = await start();
    await projectSkill('code-review', 'Review the changes.');
    daemon.sdk.commands = [
      { name: 'compact', description: 'Compact the conversation', argumentHint: '', builtin: true },
      { name: 'code-review', description: 'Review the changes.', argumentHint: '' },
      { name: 'release-notes', description: 'Write release notes from the tags.', argumentHint: '<tag>' },
      { name: 'figma:implement', description: 'Implement a Figma frame.', argumentHint: '' },
    ];
    const session = daemon.createSession();
    const items = (await http.get(`/skill-menu?session_id=${session}`)).body.data.items as {
      kind: string;
      name: string;
      pack: string | null;
    }[];
    const agent = items.filter((item) => item.kind === 'agent');
    expect(agent).toEqual([
      expect.objectContaining({ name: 'figma:implement', pack: 'Claude Code' }),
      expect.objectContaining({ name: 'release-notes', pack: 'Claude Code' }),
    ]);
    expect(items.filter((item) => item.name === 'code-review').map((item) => item.kind)).toEqual(['project']);
    // Claude Code read the Repo's own folder.
    expect(daemon.sdk.commandReads[0]?.cwd).toBe(WORKING_DIR);

    await http.post(`/sessions/${session}/messages`, {
      text: '$release-notes v2.1',
      skill: { kind: 'agent', name: 'release-notes' },
    });
    await until(
      () => daemon.sdk.calls.length,
      (count) => count === 1,
      'the run',
    );
    expect(daemon.sdk.calls.at(-1)?.prompt).toBe('/release-notes v2.1');
    await until(
      async () => (await http.get(`/sessions/${session}`)).body.data.state,
      (state) => state === 'idle',
      'the run to end',
    );
    const gone = await http.post(`/sessions/${session}/messages`, {
      text: 'go',
      skill: { kind: 'agent', name: 'not-listed' },
    });
    expect([gone.status, gone.body.error.code]).toEqual([404, 'skill_not_found']);
  });

  it('lists none when Claude Code cannot start, and the menu still answers', async () => {
    const { daemon, http } = await start();
    daemon.sdk.commands = null;
    const session = daemon.createSession();
    const items = (await http.get(`/skill-menu?session_id=${session}`)).body.data.items as { kind: string }[];
    expect(items.some((item) => item.kind === 'agent')).toBe(false);
  });
});

describe('Running a message (Behavior 13 to 16, 18, 20)', () => {
  const lastCall = (daemon: AgentDaemon) => daemon.sdk.calls.at(-1);
  const append = (daemon: AgentDaemon) =>
    (lastCall(daemon)?.options.systemPrompt as { append?: string } | undefined)?.append ?? '';

  /** A line of the console's own lines for a Session message, which a message that names a skill runs without. */
  const SESSION_MESSAGE_LINE = "Understand the operator's request and answer it accurately";

  it('runs a Built-in skill alone with no Session message lines, for that message only', async () => {
    const { daemon, http } = await start();
    await installCaveman(http);
    await custom(http, 'other-skill');
    const session = daemon.createSession();

    await converse(daemon, session, '/caveman-commit only the tax fix');
    const call = lastCall(daemon);
    expect(call?.prompt).toBe('Use the "ops-console-skills:caveman-commit" skill for this task.\n\nonly the tax fix');
    expect(append(daemon)).not.toContain(SESSION_MESSAGE_LINE);
    // The skill is added; the other skills the agent can find stay available.
    expect(call?.options.plugins).toHaveLength(2);
    expect(call?.options).not.toHaveProperty('skills');

    // A plain message runs with the console's lines and sees every skill.
    await converse(daemon, session, 'a plain message');
    expect(lastCall(daemon)?.prompt).toBe('a plain message');
    expect(append(daemon)).toContain(SESSION_MESSAGE_LINE);
    expect(lastCall(daemon)?.options).not.toHaveProperty('skills');
  });

  it('takes a typed $name as it takes a typed /name', async () => {
    const { daemon, http } = await start();
    await installCaveman(http);
    const session = daemon.createSession();

    await converse(daemon, session, '$caveman-commit only the tax fix');
    expect(lastCall(daemon)?.prompt).toBe(
      'Use the "ops-console-skills:caveman-commit" skill for this task.\n\nonly the tax fix',
    );
    expect(
      (await http.get(`/skill-menu?session_id=${session}&q=${encodeURIComponent('$caveman')}`)).body.data.items,
    ).not.toHaveLength(0);
  });

  it('hands a Custom skill to the run as a plugin holding that one skill, and removes it after (Behavior 20)', async () => {
    const { daemon, http } = await start();
    await custom(http, 'house-style');
    const held = gate();
    daemon.sdk.script({ wait: held.promise }, { text: 'Done.' });
    const session = daemon.createSession();
    const sent = await http.post(`/sessions/${session}/messages`, { text: '/house-style' });
    expect(sent.status).toBe(202);
    await until(
      () => daemon.sdk.calls.length,
      (count) => count === 1,
      'the run to start',
    );
    const folder = (lastCall(daemon)?.options.plugins?.[0] as { path: string } | undefined)?.path ?? '';
    expect(lastCall(daemon)?.prompt).toBe('Use the "ops-console-skills:house-style" skill for this task.');
    expect(await readFile(path.join(folder, 'skills', 'house-style', 'SKILL.md'), 'utf8')).toContain(
      'Follow house-style.',
    );
    expect(append(daemon)).not.toContain(SESSION_MESSAGE_LINE);
    held.open();
    await until(
      () => existsSync(folder),
      (exists) => !exists,
      'the folder to go',
    );
  });

  it('runs a Project skill from the Repo with no plugin of its own and no Session message lines', async () => {
    const { daemon } = await start();
    await projectSkill('pr', 'Use when writing a PR body.');
    const session = daemon.createSession();
    await converse(daemon, session, '/pr for the tax fix');
    const call = lastCall(daemon);
    expect(call?.prompt).toBe('Use the "pr" skill for this task.\n\nfor the tax fix');
    // The Repo's own skill loads through Claude Code; the only plugin is the default skills'.
    expect(call?.options.plugins).toEqual([
      expect.objectContaining({ path: expect.stringMatching(/defaults-[^/]+$/) }),
    ]);
    expect(call?.options).not.toHaveProperty('skills');
    expect(append(daemon)).not.toContain(SESSION_MESSAGE_LINE);
  });

  it('hands over a Project skill only the operator may start, since Claude Code refuses the agent one', async () => {
    const { daemon, http } = await start();
    await http.post('/skill-packs/ops-console/install');
    await projectSkill('spec', 'Project copy.');
    const folder = path.join(WORKING_DIR, '.claude', 'skills', 'spec');
    await writeFile(
      path.join(folder, 'SKILL.md'),
      `---\nname: spec\ndescription: Project copy.\ndisable-model-invocation: true\n---\n\nRun \`grilling\`, then \`spec\` is done. See \${CLAUDE_SKILL_DIR}/notes.md.\n`,
    );
    const held = gate();
    daemon.sdk.script({ wait: held.promise }, { text: 'Done.' });
    const session = daemon.createSession();
    await http.post(`/sessions/${session}/messages`, {
      text: '$spec repo-security-review',
      skill: { kind: 'project', name: 'spec' },
    });
    await until(
      () => daemon.sdk.calls.length,
      (count) => count === 1,
      'the run to start',
    );
    expect(lastCall(daemon)?.prompt).toBe(
      'Use the "ops-console-skills:spec" skill for this task.\n\nrepo-security-review',
    );
    const plugin = (lastCall(daemon)?.options.plugins?.[0] as { path: string } | undefined)?.path ?? '';
    expect(readdirSync(path.join(plugin, 'skills'))).toEqual(['spec']);
    const copy = await readFile(path.join(plugin, 'skills', 'spec', 'SKILL.md'), 'utf8');
    expect(copy).not.toContain('disable-model-invocation');
    // The Repo's `grilling` is meant: the run holds no pack copy of it.
    expect(copy).toContain('Run `grilling`, then');
    expect(copy).toContain(`The other files of this skill are in \`${folder}\`.`);
    expect(copy).toContain(`See ${folder}/notes.md.`);
    held.open();
    await until(
      async () => (await http.get(`/sessions/${session}`)).body.data.state,
      (state) => state === 'idle',
      'the run to end',
    );
    const messages = (await http.get(`/sessions/${session}/messages`)).body.data;
    expect(messages.find((message: { role: string }) => message.role === 'user')).toMatchObject({
      parts: [{ kind: 'text', text: '$spec repo-security-review' }],
      skill: { kind: 'project', name: 'spec' },
    });
  });

  it('leaves a Project skill only the operator may start refused in a message an agent or the console wrote', async () => {
    const { daemon } = await start();
    await projectSkill('deploy', 'Project copy.');
    await writeFile(
      path.join(WORKING_DIR, '.claude', 'skills', 'deploy', 'SKILL.md'),
      '---\nname: deploy\ndescription: Project copy.\ndisable-model-invocation: true\n---\n\nBody.\n',
    );
    const session = daemon.createSession();
    await converse(daemon, session, '$deploy staging');
    expect(lastCall(daemon)?.prompt).toBe('Use the "ops-console-skills:deploy" skill for this task.\n\nstaging');
    // What `spawn_sessions` does with an agent's task.
    daemon.app.get(AgentRuntime).send(session, '$deploy prod');
    await until(
      () => daemon.sdk.calls.length,
      (count) => count === 2,
      'the second run',
    );
    expect(lastCall(daemon)?.prompt).toBe('Use the "deploy" skill for this task.\n\nprod');
  });

  it('copies a Project skill for each way Claude Code reads the setting as true, and no other', async () => {
    await projectSkill('spec', 'Project copy.');
    const file = path.join(WORKING_DIR, '.claude', 'skills', 'spec', 'SKILL.md');
    const copied = async (value: string) => {
      const line = `disable-model-invocation: ${value}`;
      await writeFile(file, `---\nname: spec\ndescription: Project copy.\n${line}\n---\n\nBody.\n`);
      return operatorOnlyCopy(WORKING_DIR, 'spec') !== null;
    };
    for (const value of ['true', 'True', '"true"', 'yes', 'on', '1', 'true # the operator starts it']) {
      expect([value, await copied(value)]).toEqual([value, true]);
    }
    for (const value of ['false', '', 'false # not true', 'truely']) {
      expect([value, await copied(value)]).toEqual([value, false]);
    }
  });

  it('resolves a typed name Project first, then Custom, and runs a plain message when it matches none', async () => {
    const { daemon, http } = await start();
    await installCaveman(http);
    await projectSkill('caveman-commit', 'Project copy.');
    const session = daemon.createSession();
    await converse(daemon, session, '/caveman-commit');
    expect(lastCall(daemon)?.prompt).toBe('Use the "caveman-commit" skill for this task.');
    await converse(daemon, session, '/no-such-skill hello');
    expect(lastCall(daemon)?.prompt).toBe('/no-such-skill hello');
    expect(append(daemon)).toContain(SESSION_MESSAGE_LINE);
  });

  it('runs the exact skill picked from the menu, and refuses one that is gone without starting a run', async () => {
    const { daemon, http } = await start();
    await installCaveman(http);
    await projectSkill('caveman-commit', 'Project copy.');
    const session = daemon.createSession();
    await http.post(`/sessions/${session}/messages`, {
      text: '/caveman-commit',
      skill: { kind: 'builtin', name: 'caveman-commit' },
    });
    await until(
      () => daemon.sdk.calls.length,
      (count) => count === 1,
      'the run',
    );
    expect(lastCall(daemon)?.prompt).toBe('Use the "ops-console-skills:caveman-commit" skill for this task.');
    await until(
      async () => (await http.get(`/sessions/${session}`)).body.data.state,
      (state) => state === 'idle',
      'the run to end',
    );

    const before = daemon.sdk.calls.length;
    const gone = await http.post(`/sessions/${session}/messages`, {
      text: '/ghost do it',
      skill: { kind: 'custom', name: 'ghost' },
    });
    expect([gone.status, gone.body.error.code]).toEqual([404, 'skill_not_found']);
    expect(daemon.sdk.calls.length).toBe(before);
    expect((await http.get(`/sessions/${session}`)).body.data.state).toBe('idle');
    // A Project skill picked in a Session with no Repo is gone too.
    daemon.app
      .get(SessionKinds)
      .register(SessionKind.Anonymous, { workingDir: () => WORKING_DIR, acceptsMessages: true });
    const anonymous = daemon.createSession({ kind: SessionKind.Anonymous });
    const none = await http.post(`/sessions/${anonymous}/messages`, {
      text: '/caveman-commit',
      skill: { kind: 'project', name: 'caveman-commit' },
    });
    expect(none.body.error.code).toBe('skill_not_found');
  });

  it('shows the message as typed with its skill after a reload (Behavior 17)', async () => {
    const { daemon, http } = await start();
    await installCaveman(http);
    const session = daemon.createSession();
    await converse(daemon, session, '/caveman-review the auth change');
    await converse(daemon, session, 'thanks');
    const messages = (await http.get(`/sessions/${session}/messages`)).body.data;
    const users = messages.filter((message: { role: string }) => message.role === 'user');
    expect(users[0]).toMatchObject({
      parts: [{ kind: 'text', text: '/caveman-review the auth change' }],
      skill: { kind: 'builtin', name: 'caveman-review' },
    });
    expect(users[1].skill).toBeNull();
  });

  it('keeps the skill when the message is edited with a leading /name, and drops it when the name goes (Behavior 21)', async () => {
    const { daemon, http } = await start();
    await installCaveman(http);
    const session = daemon.createSession();
    await converse(daemon, session, '/caveman-commit first');
    const edit = async (text: string) => {
      const last = (await http.get(`/sessions/${session}/messages`)).body.data.findLast(
        (m: { role: string }) => m.role === 'user',
      );
      const res = await http.post(`/sessions/${session}/messages/${last.id}/edit`, { text });
      expect(res.status).toBe(202);
      await until(
        async () => (await http.get(`/sessions/${session}`)).body.data.state,
        (state) => state === 'idle',
        'the run to end',
      );
    };
    await edit('/caveman-review second');
    expect(lastCall(daemon)?.prompt).toBe('Use the "ops-console-skills:caveman-review" skill for this task.\n\nsecond');
    await edit('no skill any more');
    expect(lastCall(daemon)?.prompt).toBe('no skill any more');
    expect(append(daemon)).toContain(SESSION_MESSAGE_LINE);
  });

  it('runs the exact skill picked in the edit box, and refuses one that is gone before anything rewinds', async () => {
    const { daemon, http } = await start();
    await installCaveman(http);
    await projectSkill('caveman-review', 'Project copy.');
    const session = daemon.createSession();
    await converse(daemon, session, 'first');
    const last = async () =>
      (await http.get(`/sessions/${session}/messages`)).body.data.findLast((m: { role: string }) => m.role === 'user');

    const gone = await http.post(`/sessions/${session}/messages/${(await last()).id}/edit`, {
      text: '$ghost first',
      skill: { kind: 'custom', name: 'ghost' },
    });
    expect([gone.status, gone.body.error.code]).toEqual([404, 'skill_not_found']);
    expect((await last()).parts).toEqual([{ kind: 'text', text: 'first' }]);

    const edited = await http.post(`/sessions/${session}/messages/${(await last()).id}/edit`, {
      text: '$caveman-review first',
      skill: { kind: 'builtin', name: 'caveman-review' },
      restore_files: false,
    });
    expect(edited.status).toBe(202);
    await until(
      async () => (await http.get(`/sessions/${session}`)).body.data.state,
      (state) => state === 'idle',
      'the run to end',
    );
    expect(lastCall(daemon)?.prompt).toBe('Use the "ops-console-skills:caveman-review" skill for this task.\n\nfirst');
    expect((await last()).skill).toEqual({ kind: 'builtin', name: 'caveman-review' });
  });

  it('goes on with the same skill when a stopped run is played again (Behavior 21)', async () => {
    const { daemon, http } = await start();
    await installCaveman(http);
    const held = gate();
    daemon.sdk.script({ wait: held.promise });
    const session = daemon.createSession();
    await http.post(`/sessions/${session}/messages`, { text: '/caveman-review the diff' });
    await until(
      () => daemon.sdk.calls.length,
      (count) => count === 1,
      'the run to start',
    );
    expect((await http.post(`/sessions/${session}/stop`, {})).status).toBe(204);
    await until(
      async () => (await http.get(`/sessions/${session}`)).body.data.state,
      (state) => state === 'idle',
      'the run to stop',
    );
    expect((await http.post(`/sessions/${session}/resume`, {})).status).toBe(202);
    await until(
      () => daemon.sdk.calls.length,
      (count) => count === 2,
      'the second run',
    );
    expect(lastCall(daemon)?.prompt).toMatch(/^Use the "ops-console-skills:caveman-review" skill for this task\.\n\n/);
  });

  it('gives a played run back a Project skill only the operator may start when the operator named it, and never an agent', async () => {
    const { daemon, http } = await start();
    await projectSkill('deploy', 'Project copy.');
    await writeFile(
      path.join(WORKING_DIR, '.claude', 'skills', 'deploy', 'SKILL.md'),
      '---\nname: deploy\ndescription: Project copy.\ndisable-model-invocation: true\n---\n\nBody.\n',
    );
    const playedAgain = async (send: (session: string) => unknown) => {
      const before = daemon.sdk.calls.length;
      const held = gate();
      daemon.sdk.script({ wait: held.promise });
      const session = daemon.createSession();
      await send(session);
      await until(
        () => daemon.sdk.calls.length,
        (count) => count === before + 1,
        'the run to start',
      );
      expect((await http.post(`/sessions/${session}/stop`, {})).status).toBe(204);
      await until(
        async () => (await http.get(`/sessions/${session}`)).body.data.state,
        (state) => state === 'idle',
        'the run to stop',
      );
      expect((await http.post(`/sessions/${session}/resume`, {})).status).toBe(202);
      await until(
        () => daemon.sdk.calls.length,
        (count) => count === before + 2,
        'the second run',
      );
      return lastCall(daemon)?.prompt;
    };
    expect(await playedAgain((id) => http.post(`/sessions/${id}/messages`, { text: '$deploy staging' }))).toMatch(
      /^Use the "ops-console-skills:deploy" skill for this task\./,
    );
    expect(await playedAgain((id) => daemon.app.get(AgentRuntime).send(id, '$deploy prod'))).toMatch(
      /^Use the "deploy" skill for this task\./,
    );
  });

  it("runs /ship and /steward only as the console's own skill of that name, and refuses them with none (button-run-skill-allowlist 6)", async () => {
    const { daemon, http } = await start();
    // A Project skill of that name is the Repo's, not the console's.
    await projectSkill('ship', 'Project copy.');
    const session = daemon.createSession({ access_mode: AccessMode.Full });
    await converse(daemon, session, 'first');
    const calls = daemon.sdk.calls.length;

    for (const text of ['/ship the spec', '/steward']) {
      const refused = await http.post(`/sessions/${session}/messages`, { text });
      expect([refused.status, refused.body.error.code], text).toEqual([404, 'skill_not_found']);
      expect(refused.body.error.message, text).toMatch(/the console pushes and opens pull requests/);
    }
    // An edit to `/ship` is refused before any file goes back.
    const last = (await http.get(`/sessions/${session}/messages`)).body.data.findLast(
      (m: { role: string }) => m.role === 'user',
    );
    const edited = await http.post(`/sessions/${session}/messages/${last.id}/edit`, { text: '/ship' });
    expect([edited.status, edited.body.error.code]).toEqual([404, 'skill_not_found']);
    expect(daemon.sdk.calls.length).toBe(calls);
    expect((await http.get(`/sessions/${session}`)).body.data.state).toBe('idle');

    // The console's own skill runs, and no deny rule by name stops the agent loading it.
    await http.post('/skill-packs/ops-console/install');
    await custom(http, 'steward');
    daemon.sdk.script({ tool: 'Skill', input: { skill: 'ops-console-skills:ship' } }, { text: 'Done.' });
    await converse(daemon, session, '/ship the spec');
    expect(lastCall(daemon)?.prompt).toBe('Use the "ops-console-skills:ship" skill for this task.\n\nthe spec');
    expect(daemon.sdk.ran).toEqual([{ tool: 'Skill', input: { skill: 'ops-console-skills:ship' } }]);
    await converse(daemon, session, '/steward watch the checks');
    expect(lastCall(daemon)?.prompt).toBe(
      'Use the "ops-console-skills:steward" skill for this task.\n\nwatch the checks',
    );
  });
});

describe('Skills after a pack goes (Behavior 6)', () => {
  it('drops the pack from the menu, and refuses a picked skill from it', async () => {
    const { daemon, http } = await start();
    await installCaveman(http);
    const session = daemon.createSession();
    expect((await http.get(`/skill-menu?session_id=${session}`)).body.data.items).toHaveLength(9);
    await http.delete('/skill-packs/caveman/install');
    expect((await http.get(`/skill-menu?session_id=${session}`)).body.data.items).toEqual([]);
    const refused = await http.post(`/sessions/${session}/messages`, {
      text: '/caveman',
      skill: { kind: 'builtin', name: 'caveman' },
    });
    expect(refused.body.error.code).toBe('skill_not_found');
  });
});

describe('The skills the console ships', () => {
  const NAME = /^[a-z0-9-]+$/;
  const SHIPPED = [
    ...SKILL_CATALOG.flatMap((pack) => pack.skills.map((skill) => ({ pack: pack.id, ...skill }))),
    ...DEFAULT_SKILLS.map((skill) => ({ pack: 'defaults', ...skill })),
    ...Object.values(TRIGGER_SKILLS).map((skill) => ({ pack: 'trigger', ...skill })),
  ];

  /** Each line of the skills' descriptions and instructions that matches, as `<pack>/<skill>: <line>`. */
  const linesMatching = (pattern: RegExp, skills = SHIPPED) =>
    skills.flatMap((skill) =>
      [skill.description, ...skill.instructions.split('\n')]
        .filter((line) => pattern.test(line))
        .map((line) => `${skill.pack}/${skill.name}: ${line.trim()}`),
    );

  const skillNamed = (name: string) => {
    const found = SHIPPED.find((skill) => skill.name === name);
    if (!found) throw new Error(`no shipped skill named ${name}`);
    return found;
  };

  /** The line of a skill's instructions that holds the text. */
  const lineOf = (name: string, text: string) =>
    skillNamed(name)
      .instructions.split('\n')
      .find((line) => line.includes(text))
      ?.trim() ?? '';

  it('holds only skills a run can write: a valid name, and a description and instructions within the limits', () => {
    for (const skill of SHIPPED) {
      expect(skill.name).toMatch(NAME);
      expect(skill.name.length).toBeLessThanOrEqual(SKILL_LIMITS.name);
      expect(skill.description.length).toBeLessThanOrEqual(SKILL_LIMITS.description);
      expect(skill.instructions.length).toBeLessThanOrEqual(SKILL_LIMITS.instructions);
    }
  });

  it('names no fetch, pull, push, pull request create, merge or stash command (Behavior 1, 2, 12)', () => {
    expect(linesMatching(/\bgit\s+(fetch|pull|push|merge|stash)\b|\bgh\s+pr\s+(create|merge)\b/i)).toEqual([]);
  });

  it('says the console fetched origin in each skill that compares with the production branch (Behavior 1)', () => {
    const comparing = SHIPPED.filter((skill) => /origin\/</.test(skill.instructions));
    expect(comparing.map((skill) => skill.name)).toEqual(['code-review', 'refactor', 'ship']);
    for (const skill of comparing) {
      expect(skill.instructions).toContain(
        'The console fetched origin before this run: compare with `origin/<production branch>`, never the local branch of that name.',
      );
    }
  });

  it("speaks the console's words in the Ops Console pack: operator and production branch (Behavior 9)", () => {
    const pack = SHIPPED.filter((skill) => skill.pack === 'ops-console');
    expect(linesMatching(/\buser|\bdefault branch/i, pack)).toEqual([]);
  });

  it('undoes a refactor step with git restore (Behavior 2)', () => {
    expect(lineOf('refactor', 'Red: undo the step')).toContain('`git restore`');
  });

  it("names the console's process and browser tools in ship's run-it step, else unit only (Behavior 4)", () => {
    const verify = lineOf('ship', '**Verify.**');
    expect(verify).toContain('`start_process`');
    expect(verify).toMatch(/`browser_\w+`/);
    for (const without of ['a job', 'a pull request action', 'a read-only run']) expect(verify).toContain(without);
    expect(verify).toContain('`unit only`');
  });

  it('asks for the spec in code-review only in a chat (Behavior 5)', () => {
    const nothing = lineOf('code-review', 'Nothing found');
    expect(nothing).toMatch(/In a chat, ask/);
    expect(nothing).toMatch(/In a job or a pull request action, skip the Spec axis/);
  });

  it('says in the descriptions of grilling and spec that they need the operator, grilling in the third person (Behavior 6)', () => {
    for (const name of ['grilling', 'spec']) {
      expect(skillNamed(name).description).toMatch(/Interactive: [^.]*operator to answer[^.]*chat/);
    }
    expect(skillNamed('grilling').description).not.toMatch(/\byour?\b/i);
  });

  it('falls back to the diagrams skill in spec, and writes the spec to the output folder with no Repo (Behavior 7)', () => {
    expect(lineOf('spec', '`diagram-design`, or else')).toContain('`diagrams`');
    expect(lineOf('spec', 'With no Repo')).toMatch(/output folder[^.]*say so/);
  });

  it('asks in retro for the calls with the most output, and for the cost only when the operator shares it (Behavior 8)', () => {
    const evidence = lineOf('retro', '**Read the evidence.**');
    expect(evidence).toContain('most output');
    expect(evidence).toMatch(/Agent runs page[^.]*when the operator shares it/);
    expect(evidence).not.toMatch(/what each tool call cost/);
  });

  it("hands pr's title and description to the console's pull request tool (Behavior 13)", () => {
    expect(skillNamed('pr').instructions).toMatch(/title and description to the `open_pull_request` tool/);
  });

  it('loads the Caveman commit and review skills only when named (Behavior 10)', () => {
    for (const name of ['caveman-commit', 'caveman-review']) {
      expect(skillNamed(name).description).not.toMatch(
        /commit message|write a commit|\/commit\b|review this PR|review the diff/i,
      );
      expect(skillNamed(name).description).toMatch(/Use only when asked for by name/);
    }
    expect(skillNamed('commit-message').description).not.toMatch(/\/commit\b/);
  });

  it('names no Caveman piece the console does not ship (Behavior 11)', () => {
    const caveman = SHIPPED.filter((skill) => skill.pack === 'caveman');
    expect(linesMatching(/ultracave|megacave|caveman-compress|\bhook|Caveman mode:|\bCore\b/, caveman)).toEqual([]);
  });

  it('gives a skill message the whole pack, so /ship can run the skills it names, and leaves the other pack out (Behavior 3, 13)', async () => {
    const { daemon, http } = await start();
    await http.post('/skill-packs/ops-console/install');
    await installCaveman(http);
    const session = daemon.createSession();
    const menu = (await http.get(`/skill-menu?session_id=${session}&q=ship`)).body.data.items;
    expect(menu[0]).toMatchObject({ kind: 'builtin', name: 'ship', pack: 'ops-console' });

    const running = gate();
    daemon.sdk.script({ wait: running.promise }, { text: 'Done.' });
    await http.post(`/sessions/${session}/messages`, { text: '/ship the skill-menu spec' });
    await until(
      () => daemon.sdk.calls.length,
      (count) => count === 1,
      'the run to start',
    );
    const call = daemon.sdk.calls[0];
    expect(call?.prompt).toBe('Use the "ops-console-skills:ship" skill for this task.\n\nthe skill-menu spec');
    expect(call?.options).not.toHaveProperty('skills');
    const folder = (call?.options.plugins?.[0] as { path: string } | undefined)?.path ?? '';
    expect(readdirSync(path.join(folder, 'skills')).sort()).toEqual(
      SKILL_CATALOG[1]?.skills.map((skill) => skill.name).sort(),
    );
    const text = await readFile(path.join(folder, 'skills', 'ship', 'SKILL.md'), 'utf8');
    expect(text).toMatch(/^---\nname: "ship"\ndescription: "/);
    // A sibling goes by its name in the run, so a Repo's own `code-review` never answers; a skill the pack lacks keeps its name.
    expect(text).toContain('`ops-console-skills:code-review`');
    expect(text).toContain('`ops-console-skills:humanizer`');
    expect(text).not.toContain('`code-review`');
    expect(text).toContain('`tdd`');
    const spec = await readFile(path.join(folder, 'skills', 'spec', 'SKILL.md'), 'utf8');
    expect(spec).toContain('`ops-console-skills:grilling`');
    running.open();
    await until(
      async () => (await http.get(`/sessions/${session}`)).body.data.state,
      (state) => state === 'idle',
      'the run to end',
    );
  });
});

describe('The migration (Settled: Names)', () => {
  it('renames a Custom Skill that already has a built-in skill name, and again when that is taken', () => {
    const db = new Database(':memory:');
    db.exec(
      'CREATE TABLE sessions (id text primary key); CREATE TABLE playbooks (id text primary key); CREATE TABLE skills (id text primary key, name text not null, description text, instructions text); CREATE UNIQUE INDEX skills_name_idx ON skills (name COLLATE NOCASE);',
    );
    const add = db.prepare('INSERT INTO skills VALUES (?, ?, ?, ?)');
    for (const [id, name] of [
      ['1', 'Caveman'],
      ['2', 'migration'],
      ['3', 'migration-custom'],
      ['4', 'mine'],
    ] as const) {
      add.run(id, name, 'd', 'i');
    }
    const file = path.join(import.meta.dirname, '../drizzle/0030_skill_kinds.sql');
    for (const statement of readFileSync(file, 'utf8').split('--> statement-breakpoint')) db.exec(statement);
    const names = db.prepare('SELECT id, name FROM skills ORDER BY id').all();
    expect(names).toEqual([
      { id: '1', name: 'Caveman-custom' },
      { id: '2', name: 'migration-custom-2' },
      { id: '3', name: 'migration-custom' },
      { id: '4', name: 'mine' },
    ]);
  });
});
