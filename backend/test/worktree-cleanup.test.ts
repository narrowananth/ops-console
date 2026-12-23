import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, realpath, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PrState, type WorktreeEntry } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { PrivacyModule } from '../src/privacy/privacy.module';
import { ReposModule } from '../src/repos/repos.module';
import { ReposService } from '../src/repos/repos.service';
import { WorkspaceModule } from '../src/workspace/workspace.module';
import { type AgentDaemon, api, startAgentDaemon } from './agent-fixtures';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeGitHost, hostPr } from './fakes/git-host';
import { FakeProbe } from './fakes/probe';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
const children: ChildProcess[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  for (const daemon of running.splice(0)) await daemon.stop();
});

/** Two days ago: older than the hour a fresh worktree is left alone. */
const OLD = new Date(Date.now() - 2 * 86_400_000);

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    stdio: 'pipe',
    env: { ...process.env, GIT_AUTHOR_DATE: OLD.toISOString(), GIT_COMMITTER_DATE: OLD.toISOString() },
  })
    .toString()
    .trim();

/** Ages a worktree's index, so only its commits say when it last changed. */
async function settle(tree: string) {
  await utimes(git(tree, 'rev-parse', '--path-format=absolute', '--git-path', 'index'), OLD, OLD);
}

/** A daemon with a Repo whose `origin` is a bare repository; branch `work` has one commit `main` lacks. */
async function start() {
  const host = new FakeGitHost();
  const daemon = await startAgentDaemon({
    fixtureKinds: false,
    modules: [
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
      ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
      ReposModule.forRoot(),
      WorkspaceModule.forRoot({ hosts: host, opener: async () => undefined }),
      PrivacyModule.forRoot(),
    ],
  });
  running.push(daemon);
  // Git names worktrees by their real path: macOS temp folders sit behind a link.
  const dir = path.join(await realpath(await tempDir('ops-console-git-')), 'orders-api');
  await mkdir(dir, { recursive: true });
  const dataDir = await realpath(daemon.dataDir);
  git(dir, 'init', '-q', '-b', 'main');
  // Many repos ignore Claude Code's folder, so a worktree inside another hides from its git status.
  await writeFile(path.join(dir, '.gitignore'), 'node_modules/\n.claude/\n');
  await writeFile(path.join(dir, 'README.md'), 'hello\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'first');
  const http = api(daemon);
  const repoId = (await http.post('/repos', { path: dir })).body.data.id as string;
  const remote = path.join(await tempDir('ops-console-origin-'), 'orders-api.git');
  git(path.dirname(remote), 'init', '-q', '--bare', '-b', 'main', remote);
  git(dir, 'remote', 'add', 'origin', remote);
  git(dir, 'push', '-q', 'origin', 'main');
  git(dir, 'switch', '-q', '-c', 'work');
  await writeFile(path.join(dir, 'fix.txt'), 'fixed\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'Fix the total');
  git(dir, 'switch', '-q', 'main');
  /** A Subagent worktree in the Repo's folder on a new branch from `from`. */
  const subagent = async (name: string, from = 'main') => {
    const tree = path.join(dir, '.claude', 'worktrees', `agent-${name}`);
    git(dir, 'worktree', 'add', '-q', '-b', name, tree, from);
    await settle(tree);
    return tree;
  };
  const session = async (branch: string) => {
    const id = (await http.post('/sessions', { repo_id: repoId, branch })).body.data.id as string;
    return { id, tree: path.join(dataDir, 'session-worktrees', id) };
  };
  const list = async (): Promise<WorktreeEntry[]> => (await http.get('/privacy/worktrees')).body.data.worktrees;
  const entry = async (tree: string) => (await list()).find((one) => one.path === tree);
  return { daemon, host, http, dir, repoId, subagent, session, list, entry };
}

describe('Worktree cleanup', () => {
  it('lists what Clean up now would do, removes what nothing needs and keeps the branch', async () => {
    const ctx = await start();
    const done = await ctx.subagent('done');
    const dirty = await ctx.subagent('dirty');
    await writeFile(path.join(dirty, 'notes.txt'), 'not committed\n');
    const fresh = await ctx.subagent('fresh');
    await utimes(git(fresh, 'rev-parse', '--path-format=absolute', '--git-path', 'index'), new Date(), new Date());
    const work = await ctx.subagent('ahead', 'work');
    // Installed packages are ignored, and go with the worktree.
    await mkdir(path.join(done, 'node_modules', 'left-pad'), { recursive: true });
    await writeFile(path.join(done, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1;\n');

    const listed = await ctx.list();
    const byPath = new Map(listed.map((one) => [one.path, one]));
    expect(listed[0]?.action).toBe('remove');
    expect(byPath.get(done)).toMatchObject({ kind: 'subagent', branch: 'done', action: 'remove', reason: 'unchanged' });
    expect(byPath.get(done)?.bytes).toBeGreaterThan(0);
    expect(byPath.get(dirty)).toMatchObject({ action: 'keep', reason: 'uncommitted_changes', bytes: null });
    expect(byPath.get(fresh)).toMatchObject({ action: 'keep', reason: 'recently_changed' });
    expect(byPath.get(work)).toMatchObject({ action: 'keep', reason: 'rule_unmet' });

    const storage = (await ctx.http.get('/privacy/storage')).body.data.items as { id: string; bytes: number }[];
    expect(storage.find((one) => one.id === 'subagent_worktrees')?.bytes).toBeGreaterThan(0);

    const cleaned = (await ctx.http.post('/privacy/worktrees/clean')).body.data;
    expect(cleaned.removed).toBe(1);
    expect(cleaned.freed_bytes).toBeGreaterThan(0);
    expect(cleaned.kept.map((one: WorktreeEntry) => one.path)).not.toContain(done);
    expect(existsSync(done)).toBe(false);
    expect(git(ctx.dir, 'branch', '--list', 'done')).toContain('done');
    expect([dirty, fresh, work].map(existsSync)).toEqual([true, true, true]);
    expect((await ctx.http.post('/privacy/worktrees/stop-processes', { path: ctx.dir })).status).toBe(400);
  });

  // Windows has no `lsof`, so the console finds no process there.
  it.skipIf(process.platform === 'win32')(
    'keeps a worktree a process works in, and Stop processes ends it, with KILL when TERM is ignored',
    async () => {
      const ctx = await start();
      const busy = await ctx.subagent('busy');
      // It shrugs off TERM, so only the KILL after the grace ends it.
      const sleeper = spawn('sh', ['-c', "trap '' TERM; while :; do sleep 0.1; done"], { cwd: busy, stdio: 'ignore' });
      children.push(sleeper);
      await expect.poll(async () => (await ctx.entry(busy))?.reason, { timeout: 15_000 }).toBe('in_use');

      const stopped = await ctx.http.post('/privacy/worktrees/stop-processes', { path: busy });
      expect(stopped.body.data.stopped).toBeGreaterThanOrEqual(1);
      await expect.poll(() => sleeper.exitCode !== null || sleeper.signalCode !== null, { timeout: 15_000 }).toBe(true);
      // The shell's last `sleep` outlives it for a moment, still in the folder.
      await expect
        .poll(() => ctx.entry(busy), { timeout: 15_000 })
        .toMatchObject({ action: 'remove', reason: 'unchanged' });
    },
  );

  it('keeps a Session worktree while its Session lives, and the sweep removes it by a rule turned on', async () => {
    const ctx = await start();
    const kept = await ctx.session('work');
    await expect.poll(() => existsSync(kept.tree), { timeout: 15_000 }).toBe(true);
    await settle(kept.tree);
    const onMain = await ctx.subagent('on-main');
    expect(await ctx.entry(kept.tree)).toMatchObject({ kind: 'session', action: 'keep', reason: 'session_exists' });

    expect((await ctx.http.delete(`/sessions/${kept.id}?worktree=keep`)).status).toBe(204);
    // Squash-merged on the host: production lacks the commit, the pull request names it.
    git(ctx.dir, 'remote', 'set-url', 'origin', 'https://github.com/acme/orders-api.git');
    await ctx.daemon.app.get(ReposService).syncRemotes();
    ctx.host.prs = [hostPr(7, { branch: 'work', head_sha: git(ctx.dir, 'rev-parse', 'work'), state: PrState.Merged })];
    ctx.host.down = 'failed';
    expect(await ctx.entry(kept.tree)).toMatchObject({ action: 'keep', reason: 'rule_unmet' });
    ctx.host.down = null;
    expect(await ctx.entry(kept.tree)).toMatchObject({ action: 'remove', reason: 'merged' });

    // A subagent's work inside it would go with it.
    const nested = path.join(kept.tree, '.claude', 'worktrees', 'agent-nested');
    git(kept.tree, 'worktree', 'add', '-q', '-b', 'nested', nested, 'main');
    await writeFile(path.join(nested, 'draft.txt'), 'half done\n');
    expect(await ctx.entry(nested)).toMatchObject({ kind: 'subagent', action: 'keep', reason: 'uncommitted_changes' });
    expect(await ctx.entry(kept.tree)).toMatchObject({ action: 'keep', reason: 'holds_kept_worktree' });
    git(ctx.dir, 'worktree', 'remove', '--force', nested);

    await ctx.http.patch('/settings', { storage_cleanup: { logs_after_days: null, worktree_on_merge: true } });
    await expect.poll(() => existsSync(kept.tree), { timeout: 15_000 }).toBe(false);
    // Unchanged is off, so the one production holds stays.
    expect(existsSync(onMain)).toBe(true);
  });

  it('with On Session delete on, takes a clean worktree with its Session and leaves one with changes', async () => {
    const ctx = await start();
    await ctx.http.patch('/settings', { storage_cleanup: { logs_after_days: null, worktree_on_delete: true } });
    const clean = await ctx.session('work');
    const changed = await ctx.session('work');
    await expect.poll(() => existsSync(changed.tree), { timeout: 15_000 }).toBe(true);
    await writeFile(path.join(changed.tree, 'draft.txt'), 'half done\n');
    expect((await ctx.http.delete(`/sessions/${clean.id}`)).status).toBe(204);
    expect((await ctx.http.delete(`/sessions/${changed.id}`)).status).toBe(204);
    await expect.poll(() => existsSync(clean.tree), { timeout: 15_000 }).toBe(false);
    expect(existsSync(path.join(changed.tree, 'draft.txt'))).toBe(true);
  });
});
