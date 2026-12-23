import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { ReposModule } from '../src/repos/repos.module';
import { WorkspaceModule } from '../src/workspace/workspace.module';
import { type AgentDaemon, api, startAgentDaemon } from './agent-fixtures';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeGitHost } from './fakes/git-host';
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

/** A daemon with a Repo whose `origin` is a bare repository; branch `work` has one commit beyond `main`. */
async function start() {
  const daemon = await startAgentDaemon({
    fixtureKinds: false,
    modules: [
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
      ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
      ReposModule.forRoot(),
      WorkspaceModule.forRoot({ hosts: new FakeGitHost(), opener: async () => undefined }),
    ],
  });
  running.push(daemon);
  const dir = path.join(await tempDir('ops-console-git-'), 'orders-api');
  await mkdir(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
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
  const session = async (branch: string) => {
    const id = (await http.post('/sessions', { repo_id: repoId, branch })).body.data.id as string;
    return { id, tree: path.join(daemon.dataDir, 'session-worktrees', id) };
  };
  return { daemon, http, session };
}

describe('Session delete', () => {
  it('keeps the worktree when asked to, and otherwise takes it with the Session', async () => {
    const ctx = await start();
    const kept = await ctx.session('work');
    const gone = await ctx.session('work');
    expect((await ctx.http.delete(`/sessions/${kept.id}?worktree=keep`)).status).toBe(204);
    expect((await ctx.http.delete(`/sessions/${gone.id}`)).status).toBe(204);
    await expect.poll(() => existsSync(gone.tree), { timeout: 15_000 }).toBe(false);
    expect(existsSync(kept.tree)).toBe(true);
    expect((await ctx.http.delete('/sessions/x?worktree=maybe')).status).toBe(400);
  });
});

describe('Storage cleanup', () => {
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
    // The change asks for a sweep at once.
    await ctx.http.patch('/settings', { storage_cleanup: { logs_after_days: 14 } });
    await expect.poll(() => existsSync(rotated), { timeout: 15_000 }).toBe(false);
    expect([existsSync(active), existsSync(recent)]).toEqual([true, true]);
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
    await expect.poll(() => existsSync(stale), { timeout: 15_000 }).toBe(false);
    expect([existsSync(fresh), existsSync(open)]).toEqual([true, true]);
  });
});
