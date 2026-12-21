import { execFileSync } from 'node:child_process';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Model, withAttachments } from '@ops-console/shared';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { ReposModule } from '../src/repos/repos.module';
import { WorkspaceModule } from '../src/workspace/workspace.module';
import { type AgentDaemon, api, startAgentDaemon, until } from './agent-fixtures';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeGitHost } from './fakes/git-host';
import { FakeProbe } from './fakes/probe';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, stdio: 'pipe' });

/** A daemon with one imported Repo on `main`, and a new Repo Session in it. */
async function start() {
  const daemon = await startAgentDaemon({
    fixtureKinds: false,
    modules: [
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
      ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
      ReposModule.forRoot(),
      WorkspaceModule.forRoot({ hosts: new FakeGitHost() }),
    ],
  });
  running.push(daemon);
  const http = api(daemon);
  const dir = await realpath(await tempDir('ops-console-fanout-'));
  git(dir, 'init', '-q', '-b', 'main');
  await writeFile(path.join(dir, 'README.md'), 'hello\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'first');
  const repo = (await http.post('/repos', { path: dir })).body.data.id as string;
  const id = (await http.post('/sessions', { repo_id: repo, branch: 'main' })).body.data.id as string;
  const session = async (one: string) => (await http.get(`/sessions/${one}`)).body.data;
  return { daemon, http, id, session };
}

describe('multiple-model send', () => {
  it('runs a new Repo Session on the first model and starts a Session per other model on its branch (1, 2, 3)', async () => {
    const { daemon, http, id, session } = await start();
    const upload = await request(daemon.url)
      .post(`/api/sessions/${id}/attachments?name=notes.txt`)
      .set(daemon.auth)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from('notes'));
    const text = withAttachments('fix the rounding', [upload.body.data]);
    for (let i = 0; i < 3; i++) daemon.sdk.script({ text: 'done' });

    const sent = await http.post(`/sessions/${id}/fan-out`, {
      text,
      models: [Model.Haiku, Model.Sonnet, Model.Opus],
    });
    expect(sent.status).toBe(202);
    const started = sent.body.data.started as { model: string; session_id: string | null; error: string | null }[];
    expect(started.map((one) => one.model)).toEqual([Model.Haiku, Model.Sonnet, Model.Opus]);
    expect(started.every((one) => one.error === null)).toBe(true);
    expect(started[0]?.session_id).toBe(id);

    await until(
      () => daemon.sdk.calls.length,
      (count) => count === 3,
      'three runs',
    );
    expect(daemon.sdk.calls.map((call) => call.options.model).sort()).toEqual(
      [Model.Haiku, Model.Sonnet, Model.Opus].sort(),
    );
    for (const one of started.slice(1)) {
      const view = await session(one.session_id ?? '');
      expect(view).toMatchObject({ kind: 'repo', branch: 'main', model: one.model });
      // Its own copy of the file, in a folder its run may read.
      const call = daemon.sdk.calls.find((each) => each.options.model === one.model);
      const listed = /notes\.txt: (\S+)/.exec(call?.prompt ?? '')?.[1] ?? '';
      expect(path.dirname(listed)).toBe(path.join(daemon.dataDir, 'attachments', one.session_id ?? ''));
      expect(await readFile(listed, 'utf8')).toBe('notes');
    }
    expect((await session(id)).model).toBe(Model.Haiku);
  });

  it('is refused once the Session has run, for a Session with no Repo, and for a model named twice (4)', async () => {
    const { daemon, http, id, session } = await start();
    const twice = await http.post(`/sessions/${id}/fan-out`, { text: 'hi', models: [Model.Haiku, Model.Haiku] });
    expect(twice.status).toBe(400);

    daemon.sdk.script({ text: 'ok' });
    await http.post(`/sessions/${id}/messages`, { text: 'hi' });
    await until(
      async () => (await session(id)).state,
      (state) => state === 'idle',
      'the run to end',
    );
    const after = await http.post(`/sessions/${id}/fan-out`, { text: 'again', models: [Model.Haiku, Model.Sonnet] });
    expect(after.status).toBe(409);
    expect(after.body.error.code).toBe('invalid_state');

    const anonymous = (await http.post('/sessions', { kind: 'anonymous' })).body.data.id as string;
    const none = await http.post(`/sessions/${anonymous}/fan-out`, { text: 'hi', models: [Model.Haiku, Model.Sonnet] });
    expect(none.status).toBe(409);
  });

  it('refuses a message over 120,000 characters (message cap)', async () => {
    const { http, id } = await start();
    const long = await http.post(`/sessions/${id}/messages`, { text: 'a'.repeat(120_001) });
    expect(long.status).toBe(400);
    expect(long.body.error.code).toBe('validation_failed');
  });
});
