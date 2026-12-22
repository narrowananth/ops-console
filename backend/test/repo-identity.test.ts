import { execFileSync } from 'node:child_process';
import { chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { otherProtocolUrl, parseCloneAddress } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { moveAside } from '../src/repos/git';
import { ReposModule } from '../src/repos/repos.module';
import { ReposService } from '../src/repos/repos.service';
import { WorkspaceModule } from '../src/workspace/workspace.module';
import { type AgentDaemon, api, startAgentDaemon, until } from './agent-fixtures';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeGitHost } from './fakes/git-host';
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

async function start(options: { workspace?: boolean } = {}) {
  const daemon = await startAgentDaemon({
    // The workspace module registers the repo Session kind the fixture kinds also register.
    fixtureKinds: !options.workspace,
    modules: [
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
      ReposModule.forRoot(),
      ...(options.workspace
        ? [
            ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
            WorkspaceModule.forRoot({ hosts: new FakeGitHost() }),
          ]
        : []),
    ],
  });
  running.push(daemon);
  return { daemon, http: api(daemon) };
}

describe('Repo identity (21-28)', () => {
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

  it('tries a failed clone again over the other protocol, for a Git host the console knows (26)', () => {
    const other = (url: string) => {
      const address = parseCloneAddress(url);
      if (!address.ok) throw new Error(address.reason);
      return otherProtocolUrl(address);
    };
    expect(other('https://github.com/acme/orders')).toBe('git@github.com:acme/orders.git');
    expect(other('git@github.com:acme/orders.git')).toBe('https://github.com/acme/orders.git');
    expect(other('git@ssh.bitbucket.org:acme/admin-panel.git')).toBe('https://bitbucket.org/acme/admin-panel.git');
    expect(other('https://git.example.com/acme/orders.git')).toBeNull();
  });

  it('moves a worktree aside before deleting it, so a cut-short removal leaves nothing in its place (27)', async () => {
    const dir = await makeRepo('orders-api');
    const tree = path.join(await tempDir('ops-console-tree-'), 'work');
    git(dir, 'worktree', 'add', '-q', '-b', 'work', tree);

    const aside = await moveAside(tree);
    expect(aside).not.toBeNull();
    expect(await stat(tree).catch(() => null)).toBeNull();
    expect(path.dirname(aside ?? '')).toBe(path.dirname(tree));
    expect(await readFile(path.join(aside ?? '', 'README.md'), 'utf8')).toBe('hello\n');
    expect(await moveAside(tree)).toBeNull();
  });

  it('copies the Project file’s worktreeCopy files into a new Session worktree, skipping a missing one (28)', async () => {
    const { daemon, http } = await start({ workspace: true });
    const dir = await makeRepo('orders-api');
    await writeFile(path.join(dir, '.gitignore'), '.env\n');
    await writeFile(path.join(dir, 'ops-console.json'), JSON.stringify({ worktreeCopy: ['.env', 'missing.env'] }));
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'Project file');
    await writeFile(path.join(dir, '.env'), 'TOKEN=example\n');
    const repoId = (await http.post('/repos', { path: dir })).body.data.id as string;

    const created = await http.post('/sessions', { repo_id: repoId, branch: 'work', new_branch: true });
    expect(created.status).toBe(201);
    const tree = path.join(daemon.dataDir, 'session-worktrees', created.body.data.id as string);
    const env = path.join(tree, '.env');
    await until(
      () =>
        stat(env).then(
          () => true,
          () => false,
        ),
      (copied) => copied,
      'the .env copy',
    );
    expect(await readFile(env, 'utf8')).toBe('TOKEN=example\n');
    expect(await readdir(tree)).not.toContain('missing.env');
  });
});
