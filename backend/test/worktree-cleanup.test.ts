import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type CleanupReport,
  KeepWhen,
  PrState,
  WORKTREE_CLEANUP_DEFAULT,
  type WorktreeCleanupRules,
} from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { queuedMessages, sessionPullRequests, sessions } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { ReposModule } from '../src/repos/repos.module';
import { SettingsService } from '../src/settings/settings.service';
import { WorkspaceModule } from '../src/workspace/workspace.module';
import { type AgentDaemon, api, startAgentDaemon } from './agent-fixtures';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeGitHost, hostPr } from './fakes/git-host';
import { FakeProbe } from './fakes/probe';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, stdio: 'pipe' })
    .toString()
    .trim();

const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** A daemon with a Repo whose `origin` is a bare repository; branch `work` has one commit beyond `main`. */
async function start() {
  const host = new FakeGitHost();
  const daemon = await startAgentDaemon({
    fixtureKinds: false,
    modules: [
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
      ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
      ReposModule.forRoot(),
      WorkspaceModule.forRoot({ hosts: host, opener: async () => undefined }),
    ],
  });
  running.push(daemon);
  const dir = path.join(await tempDir('ops-console-git-'), 'orders-api');
  await mkdir(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  await writeFile(path.join(dir, 'README.md'), 'hello\n');
  await writeFile(path.join(dir, '.gitignore'), '.env\nnode_modules/\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'first');
  git(dir, 'remote', 'add', 'origin', 'git@github.com:acme/orders-api.git');
  const http = api(daemon);
  const repoId = (await http.post('/repos', { path: dir })).body.data.id as string;
  const remote = path.join(await tempDir('ops-console-origin-'), 'orders-api.git');
  git(path.dirname(remote), 'init', '-q', '--bare', '-b', 'main', remote);
  git(dir, 'remote', 'set-url', 'origin', remote);
  git(dir, 'push', '-q', 'origin', 'main');
  git(dir, 'switch', '-q', '-c', 'work');
  await writeFile(path.join(dir, 'fix.txt'), 'fixed\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'Fix the total');
  git(dir, 'switch', '-q', 'main');
  const store = daemon.app.get<Store>(STORE);
  const settings = daemon.app.get(SettingsService);
  const session = async (branch: string) => {
    const id = (await http.post('/sessions', { repo_id: repoId, branch })).body.data.id as string;
    return { id, tree: path.join(daemon.dataDir, 'session-worktrees', id) };
  };
  /** Sets the global rules without the sweep a `PATCH` asks for, so the test's own Delete now sees everything. */
  const rules = (patch: Partial<WorktreeCleanupRules>) =>
    store.write((tx) => settings.set(tx, 'worktree_cleanup', { ...WORKTREE_CLEANUP_DEFAULT, ...patch }));
  const row = (id: string, values: Partial<typeof sessions.$inferInsert>) =>
    store.write((tx) => tx.update(sessions).set(values).where(eq(sessions.id, id)).run());
  const sweep = async (): Promise<CleanupReport> => {
    const answer = await http.post('/storage-cleanup/runs', {});
    expect(answer.status).toBe(200);
    return answer.body.data;
  };
  const entryOf = (report: CleanupReport, id: string) => report.entries.find((entry) => entry.session_id === id);
  return { daemon, http, host, dir, remote, repoId, store, session, rules, row, sweep, entryOf };
}

describe('Worktree cleanup', () => {
  it('refuses Delete now with every rule off, and has no report yet', async () => {
    const ctx = await start();
    const refused = await ctx.http.post('/storage-cleanup/runs', {});
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatchObject({ code: 'invalid_state', message: 'Turn on a cleanup rule to use this.' });
    expect((await ctx.http.get('/storage-cleanup')).body.data).toEqual({
      automatic: null,
      manual: null,
      running: false,
    });
  });

  it('removes an inactive worktree and keeps the Session and branch; a push makes the worktree again', async () => {
    const ctx = await start();
    const old = await ctx.session('work');
    const fresh = await ctx.session('work');
    ctx.row(old.id, { createdAt: ago(10 * DAY), lastActiveAt: ago(10 * DAY) });
    ctx.rules({ inactive_after_days: 7 });

    const report = await ctx.sweep();

    expect(ctx.entryOf(report, old.id)).toMatchObject({ outcome: 'removed', reason: 'inactive for 7 days' });
    expect(ctx.entryOf(report, fresh.id)).toMatchObject({ outcome: 'kept', reason: 'no rule matched' });
    expect(report.freed_bytes).toBeGreaterThan(0);
    expect(existsSync(old.tree)).toBe(false);
    expect(git(ctx.dir, 'branch', '--list', 'work')).toContain('work');
    expect((await ctx.http.get(`/sessions/${old.id}`)).status).toBe(200);
    expect((await ctx.http.get('/storage-cleanup')).body.data.manual.counts.removed).toBe(1);

    const pushed = await ctx.http.post(`/sessions/${old.id}/push`, {});
    expect(pushed.status).toBe(200);
    expect(git(old.tree, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('work');
  });

  it('keeps worktrees with local changes as Keep worktrees with says', async () => {
    const ctx = await start();
    const untracked = await ctx.session('work');
    const ignored = await ctx.session('work');
    const modules = await ctx.session('work');
    await writeFile(path.join(untracked.tree, 'notes.txt'), 'mine\n');
    await writeFile(path.join(ignored.tree, '.env'), 'TOKEN=x\n');
    await mkdir(path.join(modules.tree, 'node_modules', 'left-pad'), { recursive: true });
    await writeFile(path.join(modules.tree, 'node_modules', 'left-pad', 'index.js'), '\n');
    for (const one of [untracked, ignored, modules])
      ctx.row(one.id, { createdAt: ago(9 * DAY), lastActiveAt: ago(9 * DAY) });

    ctx.rules({ inactive_after_days: 1, keep_when: KeepWhen.AnyLocalFiles });
    let report = await ctx.sweep();
    expect(ctx.entryOf(report, untracked.id)).toMatchObject({ outcome: 'kept', reason: 'local changes' });
    expect(ctx.entryOf(report, ignored.id)).toMatchObject({ outcome: 'kept', reason: 'ignored local files' });
    expect(ctx.entryOf(report, modules.id)?.outcome).toBe('removed');

    ctx.rules({ inactive_after_days: 1, keep_when: KeepWhen.UncommittedChanges });
    report = await ctx.sweep();
    expect(ctx.entryOf(report, untracked.id)?.outcome).toBe('kept');
    expect(ctx.entryOf(report, ignored.id)?.outcome).toBe('removed');

    ctx.rules({ inactive_after_days: 1, keep_when: KeepWhen.TrackedChanges });
    report = await ctx.sweep();
    expect(ctx.entryOf(report, untracked.id)?.outcome).toBe('removed');
  });

  it('counts a changed file git was told to assume unchanged as a local change', async () => {
    const ctx = await start();
    const one = await ctx.session('work');
    git(one.tree, 'update-index', '--assume-unchanged', 'fix.txt');
    await writeFile(path.join(one.tree, 'fix.txt'), 'changed in secret\n');
    ctx.row(one.id, { createdAt: ago(9 * DAY), lastActiveAt: ago(9 * DAY) });
    ctx.rules({ inactive_after_days: 1 });
    expect(ctx.entryOf(await ctx.sweep(), one.id)).toMatchObject({ outcome: 'kept', reason: 'local changes' });
  });

  it('removes a settled worktree after its days, 0 being the next sweep once a minute has passed', async () => {
    const ctx = await start();
    const just = await ctx.session('work');
    const earlier = await ctx.session('work');
    ctx.row(just.id, { settledAt: ago(5_000) });
    ctx.row(earlier.id, { settledAt: ago(5 * 60_000), createdAt: ago(10 * 60_000), lastActiveAt: ago(10 * 60_000) });
    ctx.rules({ settled_after_days: 0 });
    const report = await ctx.sweep();
    expect(ctx.entryOf(report, just.id)).toMatchObject({ outcome: 'kept', reason: 'settled moments ago' });
    expect(ctx.entryOf(report, earlier.id)).toMatchObject({ outcome: 'removed', reason: 'settled' });
  });

  it('removes a settled worktree with no commits beyond the default branch, rebased ones too', async () => {
    const ctx = await start();
    const clean = await ctx.session('main');
    const own = await ctx.session('work');
    for (const one of [clean, own]) ctx.row(one.id, { settledAt: ago(DAY) });
    ctx.rules({ unchanged: true });
    let report = await ctx.sweep();
    expect(ctx.entryOf(report, clean.id)).toMatchObject({
      outcome: 'removed',
      reason: 'no commits beyond the default branch',
    });
    expect(ctx.entryOf(report, own.id)).toMatchObject({ outcome: 'kept', reason: 'no rule matched' });

    // The branch's commit lands on main as a new commit with the same change, as a rebase merge does.
    git(ctx.dir, 'cherry-pick', 'work');
    git(ctx.dir, 'push', '-q', 'origin', 'main');
    report = await ctx.sweep();
    expect(ctx.entryOf(report, own.id)).toMatchObject({ outcome: 'removed' });
  });

  it('removes the worktree of a squash-merged pull request by its head commit, and keeps it past a later commit', async () => {
    const ctx = await start();
    const merged = await ctx.session('work');
    const head = git(merged.tree, 'rev-parse', 'HEAD');
    ctx.store.write((tx) =>
      tx
        .insert(sessionPullRequests)
        .values({
          sessionId: merged.id,
          number: 7,
          url: 'https://github.com/acme/orders-api/pull/7',
          branch: 'work',
          createdAt: ago(DAY),
        })
        .run(),
    );
    ctx.host.closed = [hostPr(7, { branch: 'work', head_sha: head, state: PrState.Merged, merged_at: ago(DAY) })];
    ctx.rules({ on_merge: true });

    await writeFile(path.join(merged.tree, 'more.txt'), 'later\n');
    git(merged.tree, 'add', '.');
    git(merged.tree, 'commit', '-q', '-m', 'After the merge');
    expect(ctx.entryOf(await ctx.sweep(), merged.id)).toMatchObject({ outcome: 'kept', reason: 'no rule matched' });

    git(merged.tree, 'reset', '-q', '--hard', head);
    const report = await ctx.sweep();
    expect(ctx.entryOf(report, merged.id)).toMatchObject({ outcome: 'removed', reason: 'pull request merged' });
    const stored = ctx.store.db.select().from(sessionPullRequests).where(eq(sessionPullRequests.number, 7)).get();
    expect(stored).toMatchObject({ headSha: head, state: PrState.Merged });
  });

  it('never removes the worktree of a Session with pending work', async () => {
    const ctx = await start();
    const busy = await ctx.session('work');
    ctx.row(busy.id, { createdAt: ago(9 * DAY), lastActiveAt: ago(9 * DAY) });
    ctx.store.write((tx) =>
      tx
        .insert(queuedMessages)
        .values({ id: 'q1', sessionId: busy.id, text: 'next', position: 0, createdAt: ago(0) })
        .run(),
    );
    ctx.rules({ inactive_after_days: 1 });
    expect(ctx.entryOf(await ctx.sweep(), busy.id)).toMatchObject({
      outcome: 'kept',
      reason: 'Session is running or has pending work',
    });
    expect(existsSync(busy.tree)).toBe(true);
  });

  it('lists a folder no Session uses and never removes it', async () => {
    const ctx = await start();
    ctx.rules({ inactive_after_days: 1 });
    const stray = path.join(ctx.daemon.dataDir, 'session-worktrees', '0f0f0f0f-0000-4000-8000-000000000000');
    await mkdir(stray, { recursive: true });
    await writeFile(path.join(stray, 'left.txt'), 'x\n');
    const old = new Date(Date.now() - 2 * 3_600_000);
    await utimes(stray, old, old);
    const report = await ctx.sweep();
    expect(report.entries.find((entry) => entry.path === stray)).toMatchObject({
      outcome: 'kept',
      session_id: null,
      reason: "No Session uses this worktree, and it isn't a git worktree",
    });
    expect(existsSync(stray)).toBe(true);
  });

  it('follows a Repo set to Inherit, Off or Custom', async () => {
    const ctx = await start();
    const one = await ctx.session('work');
    ctx.row(one.id, { createdAt: ago(9 * DAY), lastActiveAt: ago(9 * DAY) });
    ctx.rules({ inactive_after_days: 30 });

    const off = await ctx.http.patch(`/repos/${ctx.repoId}`, { worktree_cleanup: { mode: 'off' } });
    expect(off.body.data.worktree_cleanup).toEqual({ mode: 'off' });
    const custom = await ctx.http.patch(`/repos/${ctx.repoId}`, {
      worktree_cleanup: { mode: 'custom', rules: { inactive_after_days: 3 } },
    });
    // Custom starts as a copy of the global rules, with the change on top.
    expect(custom.body.data.worktree_cleanup).toEqual({
      mode: 'custom',
      rules: { ...WORKTREE_CLEANUP_DEFAULT, inactive_after_days: 3 },
    });
    // The change asks for a sweep at once; Delete now runs after it.
    await ctx.sweep();
    const automatic = (await ctx.http.get('/storage-cleanup')).body.data.automatic as CleanupReport;
    expect(ctx.entryOf(automatic, one.id)).toMatchObject({ outcome: 'removed', reason: 'inactive for 3 days' });

    const inherit = await ctx.http.patch(`/repos/${ctx.repoId}`, { worktree_cleanup: { mode: 'inherit' } });
    expect(inherit.body.data.worktree_cleanup).toBeNull();
  });

  it('asks nothing of a delete with Delete worktrees with deleted Sessions off: keep leaves it, else it goes', async () => {
    const ctx = await start();
    const kept = await ctx.session('work');
    const gone = await ctx.session('work');
    expect((await ctx.http.delete(`/sessions/${kept.id}?worktree=keep`)).status).toBe(204);
    expect((await ctx.http.delete(`/sessions/${gone.id}`)).status).toBe(204);
    await expect.poll(() => existsSync(gone.tree), { timeout: 15_000 }).toBe(false);
    expect(existsSync(kept.tree)).toBe(true);
    expect((await ctx.http.delete('/sessions/x?worktree=maybe')).status).toBe(400);
  });

  it('leaves a deleted Session’s worktree to the sweep with the rule on, which keeps it while it has changes', async () => {
    const ctx = await start();
    const clean = await ctx.session('work');
    const dirty = await ctx.session('work');
    await writeFile(path.join(dirty.tree, 'unsaved.txt'), 'mine\n');
    await ctx.http.patch('/settings', { worktree_cleanup: { ...WORKTREE_CLEANUP_DEFAULT, on_delete: true } });

    expect((await ctx.http.delete(`/sessions/${clean.id}`)).status).toBe(204);
    expect((await ctx.http.delete(`/sessions/${dirty.id}`)).status).toBe(204);

    await expect.poll(() => existsSync(clean.tree), { timeout: 15_000 }).toBe(false);
    const report = await ctx.sweep();
    expect(report.entries.find((entry) => entry.path === dirty.tree)).toMatchObject({
      outcome: 'kept',
      reason: 'local changes',
      session_id: dirty.id,
    });
    expect(existsSync(dirty.tree)).toBe(true);
  });

  it('deletes rotated log files past their retention and keeps the current one', async () => {
    const ctx = await start();
    const traces = path.join(ctx.daemon.dataDir, 'traces');
    await mkdir(traces, { recursive: true });
    const active = path.join(traces, 'daemon.trace.ndjson');
    const rotated = path.join(traces, 'daemon.trace.ndjson.3');
    const recent = path.join(traces, 'daemon.trace.ndjson.1');
    for (const file of [active, rotated, recent]) await writeFile(file, '{}\n');
    const old = new Date(Date.now() - 20 * DAY);
    for (const file of [active, rotated]) await utimes(file, old, old);
    await ctx.http.patch('/settings', { storage_cleanup: { logs_after_days: 14 } });
    // The change asks for a sweep at once; Delete now runs after it.
    await ctx.sweep();
    const report = (await ctx.http.get('/storage-cleanup')).body.data.automatic as CleanupReport;
    expect(report.entries.filter((entry) => entry.kind === 'logs')).toMatchObject([
      { outcome: 'removed', path: rotated, reason: 'older than 14 days' },
    ]);
    expect([existsSync(active), existsSync(rotated), existsSync(recent)]).toEqual([true, false, true]);
  });

  it('deletes browser panel data unused past its retention, and keeps one Chromium holds open', async () => {
    const ctx = await start();
    const root = path.join(ctx.daemon.dataDir, 'browser');
    const folder = async (name: string, files: string[], daysAgo: number) => {
      const dir = path.join(root, name);
      await mkdir(dir, { recursive: true });
      const when = new Date(Date.now() - daysAgo * DAY);
      for (const file of files) {
        await writeFile(path.join(dir, file), 'x');
        await utimes(path.join(dir, file), when, when);
      }
      await utimes(dir, when, when);
      return dir;
    };
    const stale = await folder('stale-session', ['Cookies'], 40);
    const fresh = await folder('fresh-session', ['Cookies'], 2);
    const open = await folder('open-session', ['Cookies', 'SingletonLock'], 40);
    await ctx.http.patch('/settings', { storage_cleanup: { logs_after_days: null, browser_after_days: 30 } });
    await ctx.sweep();
    const report = (await ctx.http.get('/storage-cleanup')).body.data.automatic as CleanupReport;
    expect(report.entries.filter((entry) => entry.kind === 'browser')).toMatchObject([
      { outcome: 'removed', path: stale, reason: 'browser data unused for over 30 days' },
    ]);
    expect([existsSync(stale), existsSync(fresh), existsSync(open)]).toEqual([false, true, true]);
  });

  it('runs one sweep at a time', async () => {
    const ctx = await start();
    ctx.rules({ inactive_after_days: 1 });
    const [first, second] = await Promise.all([ctx.sweep(), ctx.sweep()]);
    expect(Date.parse(second.started_at)).toBeGreaterThanOrEqual(Date.parse(first.finished_at));
  });
});
