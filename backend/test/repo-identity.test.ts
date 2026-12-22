import { execFileSync } from 'node:child_process';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { ReposModule } from '../src/repos/repos.module';
import { ReposService } from '../src/repos/repos.service';
import { type AgentDaemon, api, startAgentDaemon } from './agent-fixtures';
import { FakeProbe } from './fakes/probe';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
const PATH = process.env.PATH;
afterEach(async () => {
  process.env.PATH = PATH;
  for (const daemon of running.splice(0)) await daemon.stop();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, stdio: 'pipe' })
    .toString()
    .trim();

async function makeRepo(name: string): Promise<string> {
  const dir = path.join(await tempDir('ops-console-git-'), name);
  await mkdir(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  await writeFile(path.join(dir, 'README.md'), 'hello\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'first');
  return dir;
}

async function start() {
  const daemon = await startAgentDaemon({
    modules: [
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
      ReposModule.forRoot(),
    ],
  });
  running.push(daemon);
  return { daemon, http: api(daemon) };
}

describe('Repo identity (21-25)', () => {
  it('keeps a Repo’s look, pin, hide and group, and lists pinned Repos first (21, 22)', async () => {
    const { http } = await start();
    const alpha = (await http.post('/repos', { path: await makeRepo('alpha') })).body.data.id as string;
    const zeta = (await http.post('/repos', { path: await makeRepo('zeta') })).body.data.id as string;
    expect((await http.get('/repos')).body.data.map((repo: { name: string }) => repo.name)).toEqual(['alpha', 'zeta']);

    const patched = await http.patch(`/repos/${zeta}`, {
      color: '#30a46c',
      icon: '🚀',
      pinned: true,
      group_name: 'Payments',
    });
    expect(patched.status).toBe(200);
    expect(patched.body.data).toMatchObject({ color: '#30a46c', icon: '🚀', group_name: 'Payments' });
    expect(patched.body.data.pinned_at).not.toBeNull();
    expect((await http.get('/repos')).body.data.map((repo: { name: string }) => repo.name)).toEqual(['zeta', 'alpha']);

    const hidden = await http.patch(`/repos/${alpha}`, { hidden: true, default_workspace_mode: 'folder' });
    expect(hidden.body.data.hidden_at).not.toBeNull();
    expect(hidden.body.data.default_workspace_mode).toBe('folder');
    const shown = await http.patch(`/repos/${alpha}`, { hidden: false, group_name: '' });
    expect(shown.body.data).toMatchObject({ hidden_at: null, group_name: null });
    expect((await http.patch(`/repos/${alpha}`, { color: 'green' })).status).toBe(400);
  });

  it('moves a clean folder on the default branch forward after a fetch, only with Auto-pull on (24)', async () => {
    const { daemon, http } = await start();
    const dir = await makeRepo('orders-api');
    const remote = path.join(await tempDir('ops-console-origin-'), 'orders-api.git');
    git(path.dirname(remote), 'init', '-q', '--bare', '-b', 'main', remote);
    git(dir, 'remote', 'add', 'origin', remote);
    git(dir, 'push', '-q', 'origin', 'main');
    const imported = (await http.post('/repos', { path: dir })).body.data as { id: string; path: string };
    const id = imported.id;
    const other = path.join(await tempDir('ops-console-clone-'), 'other');
    git(path.dirname(other), 'clone', '-q', remote, other);
    await writeFile(path.join(other, 'b.txt'), 'b\n');
    git(other, 'add', '.');
    git(other, 'commit', '-q', '-m', 'From a teammate');
    git(other, 'push', '-q', 'origin', 'main');
    git(dir, 'fetch', '-q', 'origin');
    const repos = daemon.app.get(ReposService);

    await repos.autoPull(imported.path);
    expect(git(dir, 'log', '-1', '--format=%s')).toBe('first');

    await http.patch(`/repos/${id}`, { auto_pull: true });
    await writeFile(path.join(dir, 'wip.txt'), 'w\n');
    await repos.autoPull(imported.path);
    expect(git(dir, 'log', '-1', '--format=%s')).toBe('first');

    git(dir, 'clean', '-fq');
    await repos.autoPull(imported.path);
    expect(git(dir, 'log', '-1', '--format=%s')).toBe('From a teammate');
  });

  it('publishes a Repo with no origin through gh, and follows the origin it set (25)', async () => {
    const { http } = await start();
    const dir = await makeRepo('ledger');
    const id = (await http.post('/repos', { path: dir })).body.data.id as string;
    // `gh repo create NAME --private --source DIR --remote origin --push`, as GitHub's CLI would leave the folder.
    const bin = await tempDir('ops-console-gh-');
    await writeFile(
      path.join(bin, 'gh'),
      '#!/bin/sh\ngit -C "$6" remote add origin "git@github.com:octo-operator/$3.git"\n',
    );
    await chmod(path.join(bin, 'gh'), 0o755);
    process.env.PATH = `${bin}${path.delimiter}${PATH}`;

    const published = await http.post(`/repos/${id}/publish`, { name: 'ledger-service' });
    expect(published.status).toBe(200);
    expect(published.body.data).toMatchObject({ host: 'github', remote_slug: 'octo-operator/ledger-service' });
    const again = await http.post(`/repos/${id}/publish`, { name: 'ledger-service' });
    expect(again.status).toBe(409);
  });
});
