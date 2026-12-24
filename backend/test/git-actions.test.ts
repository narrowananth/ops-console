import { execFileSync } from 'node:child_process';
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ConnectorId, HealthStatus, type WsEvent } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { connectors } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { hookPackagesNeeded } from '../src/repos/hook-packages';
import { ReposModule } from '../src/repos/repos.module';
import { forgetSecrets, rememberSecret } from '../src/secrets/secret-values';
import { WorkspaceModule } from '../src/workspace/workspace.module';
import { type AgentDaemon, api, listen, startAgentDaemon, until } from './agent-fixtures';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeGitHost } from './fakes/git-host';
import { FakeProbe } from './fakes/probe';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
  forgetSecrets();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, stdio: 'pipe' })
    .toString()
    .trim();

const exists = (file: string) =>
  stat(file).then(
    () => true,
    () => false,
  );

/** A Repo `name` whose `origin` is a bare repository, with `main` pushed. */
async function repoFolder(name: string) {
  const dir = path.join(await tempDir('ops-console-git-'), name);
  await mkdir(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  await writeFile(path.join(dir, 'README.md'), 'hello\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'first');
  const remote = path.join(await tempDir('ops-console-origin-'), `${name}.git`);
  git(path.dirname(remote), 'init', '-q', '--bare', '-b', 'main', remote);
  git(dir, 'remote', 'add', 'origin', `git@github.com:acme/${name}.git`);
  return { dir, remote };
}

/** A daemon with GitHub connected, Repo `orders-api` with a branch `work`, and a Session on it. */
async function start() {
  const host = new FakeGitHost();
  const daemon = await startAgentDaemon({
    fixtureKinds: false,
    modules: [
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
      ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
      ReposModule.forRoot(),
      WorkspaceModule.forRoot({ hosts: host }),
    ],
  });
  running.push(daemon);
  daemon.app.get<Store>(STORE).write((tx) => {
    tx.update(connectors)
      .set({ status: HealthStatus.Ok, login: 'octo-operator' })
      .where(eq(connectors.id, ConnectorId.Github))
      .run();
  });
  const http = api(daemon);
  const { dir, remote } = await repoFolder('orders-api');
  const repoId = (await http.post('/repos', { path: dir })).body.data.id as string;
  git(dir, 'remote', 'set-url', 'origin', remote);
  git(dir, 'push', '-q', 'origin', 'main');
  git(dir, 'switch', '-q', '-c', 'work');
  await writeFile(path.join(dir, 'fix.txt'), 'fixed\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'Fix the total');
  git(dir, 'switch', '-q', 'main');
  const id = (await http.post('/sessions', { repo_id: repoId, branch: 'work' })).body.data.id as string;
  const tree = path.join(daemon.dataDir, 'session-worktrees', id);
  return { daemon, host, http, dir, remote, repoId, id, tree };
}

/** An executable hook in the Repo's own hooks folder, which its worktrees share. */
/** `file` as a hook's `sh` reads it: Git for Windows runs hooks in its own sh, where a `\` is an escape. */
const shPath = (file: string) => file.split(path.sep).join('/');

async function hook(dir: string, name: string, script: string) {
  const file = path.join(dir, '.git', 'hooks', name);
  await writeFile(file, `#!/bin/sh\n${script}\n`);
  await chmod(file, 0o755);
}

/** A `pre-push` hook the branch itself carries in `.githooks`. */
async function trackedHook(dir: string, script: string) {
  await mkdir(path.join(dir, '.githooks'), { recursive: true });
  const file = path.join(dir, '.githooks', 'pre-push');
  await writeFile(file, `#!/bin/sh\n${script}\n`);
  await chmod(file, 0o755);
}

const progress = (events: WsEvent[]) =>
  events.flatMap((event) => (event.event === 'git_action.progressed' ? [event.data] : []));

describe('Git actions', () => {
  it('runs the Repo’s commit hooks and streams what they print (5)', async () => {
    const ctx = await start();
    const socket = await listen(ctx.daemon);
    await hook(ctx.dir, 'pre-commit', 'echo "lint: 3 files clean"');
    await writeFile(path.join(ctx.tree, 'a.txt'), 'a\n');
    const done = await ctx.http.post(`/sessions/${ctx.id}/git-actions`, {
      action_id: 'one',
      action: 'commit',
      message: 'Add a',
    });
    expect(done.status).toBe(200);
    expect(done.body.data).toMatchObject({ action: 'commit', branch: 'work', commit: { message: 'Add a', files: 1 } });
    expect(git(ctx.tree, 'log', '-1', '--format=%s')).toBe('Add a');
    await until(
      () => progress(socket.events).find((event) => event.kind === 'finished'),
      (found) => found !== undefined,
      'git_action finished',
    );
    const mine = progress(socket.events).filter((event) => event.action_id === 'one');
    expect(mine.some((event) => event.kind === 'output' && event.text === 'lint: 3 files clean')).toBe(true);
    expect(mine.some((event) => event.kind === 'phase' && event.label === 'Committing, running pre-commit')).toBe(true);
    socket.close();
  });

  it('stops on a failing hook with its output, and commits nothing (5)', async () => {
    const ctx = await start();
    await hook(ctx.dir, 'pre-commit', 'echo "a.txt: trailing space" >&2\nexit 1');
    await writeFile(path.join(ctx.tree, 'a.txt'), 'a \n');
    const refused = await ctx.http.post(`/sessions/${ctx.id}/git-actions`, { action: 'commit', message: 'Add a' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('hook_failed');
    expect(refused.body.error.message).toContain('a.txt: trailing space');
    expect(git(ctx.tree, 'log', '-1', '--format=%s')).toBe('Fix the total');
  });

  it('commits only the files the operator kept ticked (3)', async () => {
    const ctx = await start();
    await writeFile(path.join(ctx.tree, 'a.txt'), 'a\n');
    await writeFile(path.join(ctx.tree, 'b.txt'), 'b\n');
    const done = await ctx.http.post(`/sessions/${ctx.id}/git-actions`, {
      action: 'commit',
      file_paths: ['a.txt'],
    });
    expect(done.body.data.commit).toMatchObject({ message: 'Update a.txt', files: 1 });
    expect(git(ctx.tree, 'show', '--name-only', '--format=', 'HEAD')).toBe('a.txt');
    expect(git(ctx.tree, 'status', '--porcelain')).toBe('?? b.txt');
  });

  it('commits a message with a stored secret as [redacted], and names the new branch without it (3, 10)', async () => {
    const ctx = await start();
    rememberSecret('dummy-db-password');
    await writeFile(path.join(ctx.tree, 'a.txt'), 'a\n');
    const done = await ctx.http.post(`/sessions/${ctx.id}/git-actions`, {
      action: 'commit_push',
      message: 'Drop dummy-db-password\n\nIt was dummy-db-password.',
      new_branch: true,
    });
    expect(done.body.data).toMatchObject({ branch: 'ops/drop-redacted', pushed: true });
    expect(git(ctx.remote, 'log', '-1', '--format=%B', 'ops/drop-redacted')).toBe(
      'Drop [redacted]\n\nIt was [redacted].',
    );
  });

  it('asks before a pre-push hook runs, and again once it changes (7)', async () => {
    const ctx = await start();
    const marker = path.join(await tempDir('ops-console-marker-'), 'pushed');
    await hook(ctx.dir, 'pre-push', `echo checked > ${shPath(marker)}`);
    const refused = await ctx.http.post(`/sessions/${ctx.id}/git-actions`, { action: 'push' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('push_hooks_unapproved');
    expect(await exists(marker)).toBe(false);

    const hooks = (await ctx.http.get(`/sessions/${ctx.id}/push-hooks`)).body.data;
    expect(hooks).toMatchObject({ repo_id: ctx.repoId, approved: false });
    expect(hooks.files[0].text).toContain(`echo checked > ${shPath(marker)}`);
    expect(hooks.files[0].path).toBe('$GIT_DIR/hooks/pre-push');
    const approve = await ctx.http.post(`/repos/${ctx.repoId}/push-hook-approvals`, { digest: hooks.digest });
    expect(approve.status).toBe(204);

    const pushed = await ctx.http.post(`/sessions/${ctx.id}/git-actions`, { action: 'push' });
    expect(pushed.status).toBe(200);
    expect(await readFile(marker, 'utf8')).toBe('checked\n');
    expect(git(ctx.remote, 'log', '-1', '--format=%s', 'work')).toBe('Fix the total');

    await hook(ctx.dir, 'pre-push', `echo changed > ${shPath(marker)}`);
    const again = await ctx.http.post(`/sessions/${ctx.id}/git-actions`, { action: 'push' });
    expect(again.body.error.code).toBe('push_hooks_unapproved');
  });

  /** A Session on `work` whose tracked `pre-push` hook is approved and pushed, one commit ahead of a teammate's newer one. */
  async function behindTeammate(change: (clone: string) => Promise<void>) {
    const ctx = await start();
    const marker = path.join(await tempDir('ops-console-marker-'), 'pushed');
    git(ctx.dir, 'config', 'core.hooksPath', '.githooks');
    await trackedHook(ctx.tree, `echo approved >> ${shPath(marker)}`);
    git(ctx.tree, 'add', '.');
    git(ctx.tree, 'commit', '-q', '-m', 'Add the hook');
    git(ctx.tree, '-c', 'core.hooksPath=/dev/null', 'push', '-q', 'origin', 'work');
    const clone = path.join(await tempDir('ops-console-clone-'), 'other');
    git(path.dirname(clone), 'clone', '-q', '-b', 'work', ctx.remote, clone);
    await change(clone);
    git(clone, 'add', '.');
    git(clone, 'commit', '-q', '-m', 'From a teammate');
    git(clone, 'push', '-q', 'origin', 'work');
    await writeFile(path.join(ctx.tree, 'a.txt'), 'a\n');
    git(ctx.tree, 'add', '.');
    git(ctx.tree, 'commit', '-q', '-m', 'Add a');
    const hooks = (await ctx.http.get(`/sessions/${ctx.id}/push-hooks`)).body.data;
    await ctx.http.post(`/repos/${ctx.repoId}/push-hook-approvals`, { digest: hooks.digest });
    return { ...ctx, marker };
  }

  it('stops when the rebase onto a moved branch brings a changed pre-push hook (7, 8)', async () => {
    const markers = path.join(await tempDir('ops-console-marker-'), 'changed');
    const ctx = await behindTeammate((clone) => trackedHook(clone, `echo changed > ${shPath(markers)}`));
    const refused = await ctx.http.post(`/sessions/${ctx.id}/git-actions`, { action: 'push' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('push_hooks_unapproved');
    expect(await exists(markers)).toBe(false);
    expect(git(ctx.remote, 'log', '-1', '--format=%s', 'work')).toBe('From a teammate');
    const hooks = (await ctx.http.get(`/sessions/${ctx.id}/push-hooks`)).body.data;
    expect(hooks).toMatchObject({ approved: false });
    expect(hooks.files[0].text).toContain('echo changed');
  });

  it('pushes again with the approved hook when the rebase leaves it as it was (7, 8)', async () => {
    const ctx = await behindTeammate((clone) => writeFile(path.join(clone, 'b.txt'), 'b\n'));
    const pushed = await ctx.http.post(`/sessions/${ctx.id}/git-actions`, { action: 'push' });
    expect(pushed.status).toBe(200);
    expect(await readFile(ctx.marker, 'utf8')).toBe('approved\napproved\n');
    expect(git(ctx.remote, 'log', '-2', '--format=%s', 'work')).toBe('Add a\nFrom a teammate');
  });

  it('runs the same pre-push hook approval when Create PR’s form opens the pull request (7)', async () => {
    const ctx = await start();
    const marker = path.join(await tempDir('ops-console-marker-'), 'pushed');
    await hook(ctx.dir, 'pre-push', `echo checked > ${shPath(marker)}`);
    const form = { title: 'Fix the total', description: 'Rounds the total.', base_branch: 'main' };
    const refused = await ctx.http.post(`/sessions/${ctx.id}/pull-request`, form);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('push_hooks_unapproved');
    expect(await exists(marker)).toBe(false);
    expect(ctx.host.opened).toHaveLength(0);

    const hooks = (await ctx.http.get(`/sessions/${ctx.id}/push-hooks`)).body.data;
    await ctx.http.post(`/repos/${ctx.repoId}/push-hook-approvals`, { digest: hooks.digest });
    const socket = await listen(ctx.daemon);
    const opened = await ctx.http.post(`/sessions/${ctx.id}/pull-request`, form);
    expect(opened.status).toBe(201);
    expect(await readFile(marker, 'utf8')).toBe('checked\n');
    expect(ctx.host.opened.at(-1)).toMatchObject({ head: 'work', title: 'Fix the total' });
    await until(
      () => progress(socket.events).find((event) => event.kind === 'finished'),
      (found) => found?.action === 'create_pr',
      'create_pr finished',
    );
    socket.close();
  });

  it('commits, pushes and opens the pull request in one step with written text (4)', async () => {
    const ctx = await start();
    await writeFile(path.join(ctx.tree, 'a.txt'), 'a\n');
    const done = await ctx.http.post(`/sessions/${ctx.id}/git-actions`, { action: 'commit_push_pr', message: 'Add a' });
    expect(done.status).toBe(200);
    expect(done.body.data).toMatchObject({ pushed: true, pull_request: { created: true } });
    expect(git(ctx.remote, 'log', '-1', '--format=%s', 'work')).toBe('Add a');
    expect(ctx.host.opened.at(-1)).toMatchObject({ head: 'work', base: 'main', title: 'Fix the total' });
  });

  it('refuses a push from the default branch and moves the work to a new branch first (8)', async () => {
    const ctx = await start();
    const onMain = (await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'main' })).body.data.id as string;
    const tree = path.join(ctx.daemon.dataDir, 'session-worktrees', onMain);
    await writeFile(path.join(tree, 'c.txt'), 'c\n');
    const refused = await ctx.http.post(`/sessions/${onMain}/git-actions`, { action: 'commit_push', message: 'Add C' });
    expect(refused.status).toBe(409);
    const moved = await ctx.http.post(`/sessions/${onMain}/git-actions`, {
      action: 'commit_push',
      message: 'Add C',
      new_branch: true,
    });
    expect(moved.body.data).toMatchObject({ branch: 'ops/add-c', pushed: true });
    expect((await ctx.http.get(`/sessions/${onMain}`)).body.data.branch).toBe('ops/add-c');
  });

  it('stops when the checkout is on another branch than the operator saw (9)', async () => {
    const ctx = await start();
    await writeFile(path.join(ctx.tree, 'a.txt'), 'a\n');
    const refused = await ctx.http.post(`/sessions/${ctx.id}/git-actions`, {
      action: 'commit',
      expected_branch: 'other',
    });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('branch_changed');
    expect(git(ctx.tree, 'status', '--porcelain')).toBe('?? a.txt');
  });

  it('counts commits behind origin and pulls them (10, 13)', async () => {
    const ctx = await start();
    git(ctx.tree, 'push', '-q', 'origin', 'work');
    const other = path.join(await tempDir('ops-console-clone-'), 'other');
    git(path.dirname(other), 'clone', '-q', '-b', 'work', ctx.remote, other);
    await writeFile(path.join(other, 'b.txt'), 'b\n');
    git(other, 'add', '.');
    git(other, 'commit', '-q', '-m', 'From a teammate');
    git(other, 'push', '-q', 'origin', 'work');
    git(ctx.dir, 'fetch', '-q', 'origin');
    expect((await ctx.http.get(`/sessions/${ctx.id}/pull-request`)).body.data).toMatchObject({
      behind: 1,
      ahead: 0,
      has_upstream: true,
    });
    const pulled = await ctx.http.post(`/sessions/${ctx.id}/git-actions`, { action: 'pull' });
    expect(pulled.status).toBe(200);
    expect(git(ctx.tree, 'log', '-1', '--format=%s')).toBe('From a teammate');
    expect((await ctx.http.get(`/sessions/${ctx.id}/pull-request`)).body.data.behind).toBe(0);
  });

  it('names new branches ops/ and the message, numbered when taken (14)', async () => {
    const ctx = await start();
    await writeFile(path.join(ctx.tree, 'a.txt'), 'a\n');
    const done = await ctx.http.post(`/sessions/${ctx.id}/git-actions`, {
      action: 'commit',
      message: 'Fix the rounding',
      new_branch: true,
    });
    expect(done.body.data.branch).toBe('ops/fix-the-rounding');
    git(ctx.tree, 'checkout', '-q', '--detach');
    await writeFile(path.join(ctx.tree, 'b.txt'), 'b\n');
    const next = await ctx.http.post(`/sessions/${ctx.id}/git-actions`, {
      action: 'commit',
      message: 'Fix the rounding',
      new_branch: true,
    });
    expect(next.body.data.branch).toBe('ops/fix-the-rounding-2');
  });
});

describe('Workspace mode', () => {
  it('works in the Repo folder, then moves to a worktree and back (15-17)', async () => {
    const ctx = await start();
    const made = await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'work', workspace_mode: 'folder' });
    expect(made.status).toBe(201);
    const id = made.body.data.id as string;
    expect(made.body.data.workspace_mode).toBe('folder');
    expect(git(ctx.dir, 'branch', '--show-current')).toBe('work');
    expect(await exists(path.join(ctx.daemon.dataDir, 'session-worktrees', id))).toBe(false);

    await writeFile(path.join(ctx.dir, 'local.txt'), 'l\n');
    const committed = await ctx.http.post(`/sessions/${id}/git-actions`, { action: 'commit', message: 'Local work' });
    expect(committed.body.data.branch).toBe('work');
    expect(git(ctx.dir, 'log', '-1', '--format=%s')).toBe('Local work');

    const moved = await ctx.http.post(`/sessions/${id}/workspace`, { mode: 'worktree' });
    expect(moved.status).toBe(200);
    expect(moved.body.data.workspace_mode).toBe('worktree');
    const tree = path.join(ctx.daemon.dataDir, 'session-worktrees', id);
    expect(git(tree, 'branch', '--show-current')).toBe('work');
    expect(git(ctx.dir, 'branch', '--show-current')).toBe('main');

    await writeFile(path.join(tree, 'dirty.txt'), 'd\n');
    const refused = await ctx.http.post(`/sessions/${id}/workspace`, { mode: 'folder' });
    expect(refused.status).toBe(409);
  });

  it('refuses the Repo folder when it has changes on another branch (16)', async () => {
    const ctx = await start();
    await writeFile(path.join(ctx.dir, 'wip.txt'), 'w\n');
    const refused = await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'work', workspace_mode: 'folder' });
    expect(refused.status).toBe(409);
  });
});

describe('Opened Repos', () => {
  it('gives an Opened Repo a worktree of its own, with Git actions there (18, 19)', async () => {
    const ctx = await start();
    const other = await repoFolder('admin-panel');
    git(other.dir, 'remote', 'set-url', 'origin', other.remote);
    git(other.dir, 'push', '-q', 'origin', 'main');
    // Added under a GitHub address, then pointed at the bare repository.
    git(other.dir, 'remote', 'set-url', 'origin', `git@github.com:acme/admin-panel.git`);
    const otherId = (await ctx.http.post('/repos', { path: other.dir })).body.data.id as string;
    git(other.dir, 'remote', 'set-url', 'origin', other.remote);
    await ctx.http.patch(`/sessions/${ctx.id}`, { extra_repo_ids: [otherId] });

    const status = await ctx.http.get(`/sessions/${ctx.id}/pull-request?repo_id=${otherId}`);
    expect(status.body.data).toMatchObject({ branch: 'main', on_default_branch: true });

    const opened = path.join(ctx.daemon.dataDir, 'opened-repo-worktrees', ctx.id, otherId);
    const pull = await ctx.http.post(`/sessions/${ctx.id}/git-actions`, { action: 'pull', repo_id: otherId });
    expect(pull.status).toBe(200);
    expect(await exists(path.join(opened, '.git'))).toBe(true);

    await writeFile(path.join(opened, 'panel.txt'), 'p\n');
    const done = await ctx.http.post(`/sessions/${ctx.id}/git-actions`, {
      action: 'commit_push',
      repo_id: otherId,
      message: 'Add panel',
      new_branch: true,
    });
    expect(done.status).toBe(200);
    expect(done.body.data).toMatchObject({ branch: 'ops/add-panel', pushed: true });
    expect(git(other.remote, 'log', '-1', '--format=%s', 'ops/add-panel')).toBe('Add panel');
    // The Session's own branch is untouched, and the operator's folder never moved.
    expect((await ctx.http.get(`/sessions/${ctx.id}`)).body.data.branch).toBe('work');
    expect(git(other.dir, 'status', '--porcelain')).toBe('');
  });
});

describe('Hook packages', () => {
  it('installs only for a Repo whose hooks use a package and that has none installed (6)', async () => {
    const dir = await tempDir('ops-console-pkg-');
    expect(await hookPackagesNeeded(dir)).toBeNull();
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ devDependencies: { typescript: '1' } }));
    expect(await hookPackagesNeeded(dir)).toBeNull();
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ devDependencies: { husky: '9' } }));
    await writeFile(path.join(dir, 'pnpm-lock.yaml'), '');
    expect(await hookPackagesNeeded(dir)).toEqual({ manager: 'pnpm', command: ['pnpm', 'install'] });
    await writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ packageManager: 'yarn@4.0.0', 'lint-staged': { '*.ts': 'biome' } }),
    );
    expect(await hookPackagesNeeded(dir)).toEqual({ manager: 'yarn', command: ['yarn', 'install'] });
    await mkdir(path.join(dir, 'node_modules'));
    expect(await hookPackagesNeeded(dir)).toBeNull();
  });
});
