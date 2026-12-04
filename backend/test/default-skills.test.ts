import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PrAction, RunPurpose, SessionKind } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentRuntime } from '../src/agent/runtime';
import { SessionKinds } from '../src/agent/session-kinds';
import { sessions } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { type AgentDaemon, api, converse, startAgentDaemon, WORKING_DIR } from './agent-fixtures';

const running: AgentDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start(dataDir?: string) {
  const daemon = await startAgentDaemon(dataDir === undefined ? {} : { dataDir });
  running.push(daemon);
  return { daemon, http: api(daemon) };
}

const lastCall = (daemon: AgentDaemon) => daemon.sdk.calls.at(-1);
const folderOf = (daemon: AgentDaemon) => path.join(daemon.dataDir, 'default-skills');
const append = (daemon: AgentDaemon) =>
  (lastCall(daemon)?.options.systemPrompt as { append?: string } | undefined)?.append ?? '';
const pluginPaths = (daemon: AgentDaemon) =>
  (lastCall(daemon)?.options.plugins ?? []).map((plugin) => (plugin as { path: string }).path);
const RULE = /Documents and diagrams\. Use a skill for them\. A skill this Repo or folder provides/;
const DEFAULTS = ['ops-console-defaults:docs', 'ops-console-defaults:diagrams'];

describe('Default skills for documents and diagrams', () => {
  it('writes both skills as a plugin in the data folder, each with a name and a description', async () => {
    const { daemon } = await start();
    const manifest = JSON.parse(await readFile(path.join(folderOf(daemon), '.claude-plugin', 'plugin.json'), 'utf8'));
    expect(manifest).toMatchObject({ name: 'ops-console-defaults' });
    expect((await readdir(path.join(folderOf(daemon), 'skills'))).sort()).toEqual(['diagrams', 'docs']);
    for (const name of ['docs', 'diagrams']) {
      const text = await readFile(path.join(folderOf(daemon), 'skills', name, 'SKILL.md'), 'utf8');
      const header = /^---\nname: (".*")\ndescription: (".*")\n---\n\n# /.exec(text);
      expect(header, name).not.toBeNull();
      expect(JSON.parse(header?.[1] ?? '')).toBe(name);
      expect(JSON.parse(header?.[2] ?? '').length).toBeGreaterThan(60);
    }
  });

  it('rewrites the folder at each start, so an update changes the text and a removed skill goes', async () => {
    const { daemon } = await start();
    const dataDir = daemon.dataDir;
    await daemon.stop();
    running.pop();
    await mkdir(path.join(dataDir, 'default-skills', 'skills', 'retired'), { recursive: true });
    await writeFile(path.join(dataDir, 'default-skills', 'skills', 'docs', 'SKILL.md'), 'edited', 'utf8');
    const again = await start(dataDir);
    expect(existsSync(path.join(folderOf(again.daemon), 'skills', 'retired'))).toBe(false);
    expect(await readFile(path.join(folderOf(again.daemon), 'skills', 'docs', 'SKILL.md'), 'utf8')).toMatch(
      /^---\nname: "docs"/,
    );
  });

  it('loads in a chat in a Repo, an Anonymous Session and a Playbook run, with no allowlist unless the run holds Skills', async () => {
    const { daemon, http } = await start();
    daemon.app
      .get(SessionKinds)
      .register(SessionKind.Anonymous, { workingDir: () => WORKING_DIR, acceptsMessages: true });

    await converse(daemon, daemon.createSession(), 'a chat in a Repo');
    expect(pluginPaths(daemon)).toEqual([folderOf(daemon)]);
    expect(lastCall(daemon)?.options).not.toHaveProperty('skills');

    await converse(daemon, daemon.createSession({ kind: SessionKind.Anonymous }), 'an Anonymous chat');
    expect(pluginPaths(daemon)).toEqual([folderOf(daemon)]);

    // A Playbook that holds Skills limits the run to them, and the default skills stay in the list.
    const held = await http.post('/skills', { name: 'held', description: 'Use it.', instructions: 'Do it.' });
    const playbook = await http.post('/playbooks', { name: 'Holds', skill_ids: [held.body.data.id] });
    await http.put('/playbook-triggers/session_message', { playbook_id: playbook.body.data.id });
    await converse(daemon, daemon.createSession(), 'a Playbook run');
    expect(pluginPaths(daemon)).toHaveLength(2);
    expect(pluginPaths(daemon)[1]).toBe(folderOf(daemon));
    expect(lastCall(daemon)?.options.skills).toEqual(['ops-console-skills:held', ...DEFAULTS]);
  });

  it('loads in a job run too', async () => {
    const { daemon } = await start();
    await daemon.app.get(AgentRuntime).runFor(daemon.createSession(), 'verify', null, { purpose: RunPurpose.Verify })
      .finished;
    expect(pluginPaths(daemon)).toEqual([folderOf(daemon)]);
  });

  it('stays out of a pull request action run, whatever Skills it holds', async () => {
    const { daemon } = await start();
    const id = daemon.createSession();
    daemon.app.get<Store>(STORE).write((tx) => {
      tx.update(sessions).set({ prAction: PrAction.Review }).where(eq(sessions.id, id)).run();
    });
    await converse(daemon, id, 'review it');
    expect(lastCall(daemon)?.options).not.toHaveProperty('plugins');
    expect(lastCall(daemon)?.options).not.toHaveProperty('skills');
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
