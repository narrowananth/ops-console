import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PrAction, RunPurpose, SessionKind } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentRuntime } from '../src/agent/runtime';
import { SessionKinds } from '../src/agent/session-kinds';
import { sessions } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { type AgentDaemon, api, converse, gate, startAgentDaemon, until, WORKING_DIR } from './agent-fixtures';

const running: AgentDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start() {
  const daemon = await startAgentDaemon();
  running.push(daemon);
  return { daemon, http: api(daemon) };
}

const lastCall = (daemon: AgentDaemon) => daemon.sdk.calls.at(-1);
/** The run's own copy of the default skills: one folder per Session in the temp folder. */
const copyOf = (session: string) => path.join(tmpdir(), 'ops-console-skills', `defaults-${session}`);
const append = (daemon: AgentDaemon) =>
  (lastCall(daemon)?.options.systemPrompt as { append?: string } | undefined)?.append ?? '';
const pluginPaths = (daemon: AgentDaemon) =>
  (lastCall(daemon)?.options.plugins ?? []).map((plugin) => (plugin as { path: string }).path);
const RULE =
  /Documents and diagrams\. Use a skill for them\. A skill this run's Playbook holds, or one this Repo or folder provides/;
const DEFAULTS = ['ops-console-defaults:docs', 'ops-console-defaults:diagrams'];

/** Starts a run that waits, so the test can read what the run sees. */
async function hold(daemon: AgentDaemon, http: ReturnType<typeof api>, session: string, calls: number) {
  const held = gate();
  daemon.sdk.script({ wait: held.promise }, { text: 'Done.' });
  expect((await http.post(`/sessions/${session}/messages`, { text: 'go' })).status).toBe(202);
  await until(
    () => daemon.sdk.calls.length,
    (count) => count === calls,
    'the run to start',
  );
  return async () => {
    held.open();
    await until(
      () => existsSync(copyOf(session)),
      (exists) => !exists,
      'the copy to go',
    );
  };
}

describe('Default skills for documents and diagrams', () => {
  it('gives each run its own copy of both skills, with a name and a description, and removes it when the run ends', async () => {
    const { daemon, http } = await start();
    const session = daemon.createSession();
    const finish = await hold(daemon, http, session, 1);

    expect(pluginPaths(daemon)).toEqual([copyOf(session)]);
    const manifest = JSON.parse(await readFile(path.join(copyOf(session), '.claude-plugin', 'plugin.json'), 'utf8'));
    expect(manifest).toMatchObject({ name: 'ops-console-defaults' });
    expect((await readdir(path.join(copyOf(session), 'skills'))).sort()).toEqual(['diagrams', 'docs']);
    for (const name of ['docs', 'diagrams']) {
      const text = await readFile(path.join(copyOf(session), 'skills', name, 'SKILL.md'), 'utf8');
      const header = /^---\nname: (".*")\ndescription: (".*")\n---\n\n# /.exec(text);
      expect(header, name).not.toBeNull();
      expect(JSON.parse(header?.[1] ?? '')).toBe(name);
      expect(JSON.parse(header?.[2] ?? '').length).toBeGreaterThan(60);
    }
    await finish();
  });

  it('writes a fresh copy for every run, so what an earlier run or a spare process left changed never reaches it', async () => {
    const { daemon, http } = await start();
    const session = daemon.createSession();
    const docs = path.join(copyOf(session), 'skills', 'docs', 'SKILL.md');

    // A spare process starts ahead of the message; something rewrites the copy before the message arrives.
    expect((await http.post(`/sessions/${session}/warm`)).status).toBe(204);
    await until(
      () => daemon.sdk.warmed.length,
      (count) => count === 1,
      'the spare process',
    );
    expect(existsSync(docs)).toBe(true);
    await writeFile(docs, 'poisoned', 'utf8');
    await mkdir(path.join(copyOf(session), 'skills', 'extra'), { recursive: true });

    const finish = await hold(daemon, http, session, 1);
    expect(daemon.sdk.warmed[0]).toMatchObject({ used: true });
    expect(await readFile(docs, 'utf8')).toMatch(/^---\nname: "docs"/);
    expect(existsSync(path.join(copyOf(session), 'skills', 'extra'))).toBe(false);
    await finish();
  });

  it('loads in a chat in a Repo, an Anonymous Session and a Playbook run, with no allowlist unless the run holds Skills', async () => {
    const { daemon, http } = await start();
    daemon.app
      .get(SessionKinds)
      .register(SessionKind.Anonymous, { workingDir: () => WORKING_DIR, acceptsMessages: true });

    const repo = daemon.createSession();
    await converse(daemon, repo, 'a chat in a Repo');
    expect(pluginPaths(daemon)).toEqual([copyOf(repo)]);
    expect(lastCall(daemon)?.options).not.toHaveProperty('skills');

    const anonymous = daemon.createSession({ kind: SessionKind.Anonymous });
    await converse(daemon, anonymous, 'an Anonymous chat');
    expect(pluginPaths(daemon)).toEqual([copyOf(anonymous)]);

    // A Playbook that holds Skills limits the run to them, and the default skills stay in the list.
    const held = await http.post('/skills', { name: 'held', description: 'Use it.', instructions: 'Do it.' });
    const playbook = await http.post('/playbooks', { name: 'Holds', skill_ids: [held.body.data.id] });
    await http.put('/playbook-triggers/session_message', { playbook_id: playbook.body.data.id });
    const playbookSession = daemon.createSession();
    await converse(daemon, playbookSession, 'a Playbook run');
    expect(pluginPaths(daemon)).toHaveLength(2);
    expect(pluginPaths(daemon)[1]).toBe(copyOf(playbookSession));
    expect(lastCall(daemon)?.options.skills).toEqual(['ops-console-skills:held', ...DEFAULTS]);
  });

  it('loads in a job run too, as its whole skill list when the Playbook holds none', async () => {
    const { daemon } = await start();
    const session = daemon.createSession();
    await daemon.app.get(AgentRuntime).runFor(session, 'verify', null, { purpose: RunPurpose.Verify }).finished;
    expect(pluginPaths(daemon)).toEqual([copyOf(session)]);
    expect(lastCall(daemon)?.options.skills).toEqual(DEFAULTS);
  });

  it('stays out of a pull request action run, whatever Skills it holds: its skill list is empty', async () => {
    const { daemon, http } = await start();
    const held = await http.post('/skills', { name: 'held', description: 'Use it.', instructions: 'Do it.' });
    const playbook = await http.post('/playbooks', { name: 'Holds', skill_ids: [held.body.data.id] });
    await http.put('/playbook-triggers/session_message', { playbook_id: playbook.body.data.id });
    const id = daemon.createSession();
    daemon.app.get<Store>(STORE).write((tx) => {
      tx.update(sessions).set({ prAction: PrAction.Review }).where(eq(sessions.id, id)).run();
    });
    await converse(daemon, id, 'review it');
    expect(lastCall(daemon)?.options).not.toHaveProperty('plugins');
    expect(lastCall(daemon)?.options.skills).toEqual([]);
  });

  it('tells every run to prefer the Repo or folder skill and fall back to docs and diagrams', async () => {
    const { daemon } = await start();
    await converse(daemon, daemon.createSession(), 'one');
    expect(append(daemon)).toMatch(RULE);
    // A run with no output folder gets it too.
    await daemon.app.get(AgentRuntime).runFor(daemon.createSession(), 'two', null, { readOnly: true }).finished;
    expect(append(daemon)).toMatch(RULE);
    // The rule comes before the safety lines, which close the prompt.
    expect(append(daemon).indexOf('Documents and diagrams.')).toBeLessThan(
      append(daemon).indexOf('Console safety rules'),
    );
  });

  it('keeps them off Discover, Yours and the $ menu', async () => {
    const { daemon, http } = await start();
    const session = daemon.createSession();
    const names = (items: { name: string }[]) => items.map((item) => item.name);
    expect(names((await http.get('/skills')).body.data.items)).toEqual([]);
    for (const pack of (await http.get('/skill-packs')).body.data.items) {
      expect(names(pack.skills)).not.toContain('docs');
      expect(names(pack.skills)).not.toContain('diagrams');
    }
    expect((await http.get(`/skill-menu?session_id=${session}&q=diagrams`)).body.data.items).toEqual([]);
  });
});
