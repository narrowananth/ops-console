import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ConnectorId, FolderTarget, HealthStatus } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { connectors } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { ReposModule } from '../src/repos/repos.module';
import type { OpenAt } from '../src/workspace/folder-opener';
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
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    stdio: 'pipe',
    encoding: 'utf8',
  });

async function makeRepo(): Promise<string> {
  const dir = path.join(await tempDir('ops-console-turns-'), 'orders-api');
  await mkdir(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  await writeFile(path.join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'first');
  git(dir, 'remote', 'add', 'origin', 'git@github.com:acme/orders-api.git');
  return dir;
}

type Ctx = {
  daemon: AgentDaemon;
  http: ReturnType<typeof api>;
  dir: string;
  repoId: string;
  opened: string[][];
  positions: OpenAt[];
};

/** A daemon with one Repo; `dataIn` puts its data folder inside that Repo's folder. */
async function start(dataIn?: string): Promise<Ctx> {
  const opened: string[][] = [];
  const positions: OpenAt[] = [];
  const dir = await makeRepo();
  const daemon = await startAgentDaemon({
    fixtureKinds: false,
    ...(dataIn === undefined ? {} : { dataDir: path.join(dir, dataIn) }),
    modules: [
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
      ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
      ReposModule.forRoot(),
      WorkspaceModule.forRoot({
        hosts: new FakeGitHost(),
        opener: async (dir, target, file, at) => {
          opened.push([dir, target, ...(file ? [file] : [])]);
          positions.push(at ?? {});
        },
      }),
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
  const repoId = (await http.post('/repos', { path: dir })).body.data.id;
  return { daemon, http, dir, repoId, opened, positions };
}

const worktree = (ctx: Ctx, id: string) => path.join(ctx.daemon.dataDir, 'session-worktrees', id);

/** Sends `text`; the agent's turn writes `files` into its folder; resolves once the Session is idle again. */
async function turn(ctx: Ctx, id: string, text: string, files: Record<string, string>) {
  ctx.daemon.sdk.script(
    {
      act: async (cwd: string) => {
        for (const [name, body] of Object.entries(files)) await writeFile(path.join(cwd, name), body);
      },
    },
    { text: `did ${text}` },
  );
  expect((await ctx.http.post(`/sessions/${id}/messages`, { text })).status).toBe(202);
  await until(
    () => ctx.http.get(`/sessions/${id}`).then((res) => res.body.data.state),
    (state) => state === 'idle',
    `${text} ends`,
  );
}

const checkpoints = (ctx: Ctx, id: string) =>
  until(
    () => ctx.http.get(`/sessions/${id}/checkpoints`).then((res) => res.body),
    (body) => body.data !== undefined,
  );

const prompts = async (ctx: Ctx, id: string) =>
  ((await ctx.http.get(`/sessions/${id}/messages`)).body.data as { id: string; role: string }[]).filter(
    (message) => message.role === 'user',
  );

describe('Turn checkpoints in a Repo Session', () => {
  it('saves one per turn with its own files, gives the turn diff, and rewinds files and conversation to any prompt', async () => {
    const ctx = await start();
    const id = (await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'main' })).body.data.id as string;
    await turn(ctx, id, 'first', { 'a.txt': 'one\ntwo\n' });
    await turn(ctx, id, 'second', { 'b.txt': 'bee\n' });
    const listed = await until(
      () => checkpoints(ctx, id),
      (body) => body.data.length === 3,
      'three checkpoints',
    );
    expect(listed.meta).toEqual({ files_restore_refused: null });
    expect(listed.data.map((row: { ordinal: number; status: string }) => [row.ordinal, row.status])).toEqual([
      [0, 'ready'],
      [1, 'ready'],
      [2, 'ready'],
    ]);
    expect(listed.data[1].files).toEqual([{ path: 'a.txt', additions: 1, deletions: 0 }]);
    expect(listed.data[2].files).toEqual([{ path: 'b.txt', additions: 1, deletions: 0 }]);
    const asked = await prompts(ctx, id);
    expect(listed.data.slice(1).map((row: { message_id: string }) => row.message_id)).toEqual(
      asked.map((one) => one.id),
    );

    // Turn changes: the second turn's file only.
    const turnDiff = await ctx.http.get(`/sessions/${id}/diff?source=turn&turn=2`);
    expect(turnDiff.status).toBe(200);
    expect(turnDiff.body.data).toMatchObject({ source: 'turn', turn: 2, additions: 1, deletions: 0 });
    expect(turnDiff.body.data.files.map((file: { name: string }) => file.name)).toEqual(['b.txt']);
    expect((await ctx.http.get(`/sessions/${id}/checkpoints/2/diff`)).body.data.patch).toContain('+bee');
    expect((await ctx.http.get(`/sessions/${id}/diff?source=turn&turn=9`)).status).toBe(404);

    // The operator's own edit since goes too: Revert files too puts the folder back as checkpoint 0 held it.
    await writeFile(path.join(worktree(ctx, id), 'mine.txt'), 'mine\n');
    const rewound = await ctx.http.post(`/sessions/${id}/messages/${asked[0]?.id}/rewind`, { restore_files: true });
    expect(rewound.status).toBe(200);
    expect(rewound.body.data.reverted.files.sort()).toEqual(['a.txt', 'b.txt', 'mine.txt']);
    expect(await readFile(path.join(worktree(ctx, id), 'a.txt'), 'utf8')).toBe('one\n');
    expect(git(worktree(ctx, id), 'status', '--porcelain')).toBe('');
    expect(await prompts(ctx, id)).toEqual([]);
    const after = await checkpoints(ctx, id);
    expect(after.data.map((row: { ordinal: number }) => row.ordinal)).toEqual([0]);
    // The rewound turns' refs went with them.
    expect(git(ctx.dir, 'for-each-ref', `refs/ops-console/checkpoints/${id}/`).trim().split('\n')).toHaveLength(1);

    // The next message is turn 1 again.
    await turn(ctx, id, 'again', { 'c.txt': 'sea\n' });
    const again = await until(
      () => checkpoints(ctx, id),
      (body) => body.data.length === 2,
    );
    expect(again.data[1]).toMatchObject({ ordinal: 1, files: [{ path: 'c.txt', additions: 1, deletions: 0 }] });
  });

  it('Revert and keep changes rewinds the conversation only', async () => {
    const ctx = await start();
    const id = (await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'main' })).body.data.id as string;
    await turn(ctx, id, 'first', { 'a.txt': 'changed\n' });
    await until(
      () => checkpoints(ctx, id),
      (body) => body.data.length === 2,
    );
    const [first] = await prompts(ctx, id);
    const kept = await ctx.http.post(`/sessions/${id}/messages/${first?.id}/rewind`, { restore_files: false });
    expect(kept.body.data).toEqual({ reverted: null, unrestored: [] });
    expect(await readFile(path.join(worktree(ctx, id), 'a.txt'), 'utf8')).toBe('changed\n');
    expect(await prompts(ctx, id)).toEqual([]);
  });

  it('Delete of the last prompt puts its files back unless unticked', async () => {
    const ctx = await start();
    const id = (await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'main' })).body.data.id as string;
    await turn(ctx, id, 'first', { 'a.txt': 'changed\n' });
    await turn(ctx, id, 'second', { 'b.txt': 'bee\n' });
    await until(
      () => checkpoints(ctx, id),
      (body) => body.data.length === 3,
    );
    const [, second] = await prompts(ctx, id);
    const deleted = await ctx.http.delete(`/sessions/${id}/messages/${second?.id}?restore_files=true`);
    expect(deleted.status).toBe(200);
    expect(deleted.body.data.reverted.files).toEqual(['b.txt']);
    const [first] = await prompts(ctx, id);
    const left = await ctx.http.delete(`/sessions/${id}/messages/${first?.id}?restore_files=false`);
    expect(left.body.data.reverted).toBeNull();
    expect(await readFile(path.join(worktree(ctx, id), 'a.txt'), 'utf8')).toBe('changed\n');
  });

  it('copies the checkpoints up to the response to a fork, and deletes refs with the Session', async () => {
    const ctx = await start();
    const id = (await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'main' })).body.data.id as string;
    await turn(ctx, id, 'first', { 'a.txt': 'one\ntwo\n' });
    await turn(ctx, id, 'second', { 'b.txt': 'bee\n' });
    const source = await until(
      () => checkpoints(ctx, id),
      (body) => body.data.length === 3,
    );
    const messages = (await ctx.http.get(`/sessions/${id}/messages`)).body.data as { id: string; role: string }[];
    const firstReply = messages.find((message) => message.role === 'agent');
    const forked = await ctx.http.post(`/sessions/${id}/messages/${firstReply?.id}/fork`, {});
    expect(forked.status).toBe(201);
    const fork = forked.body.data.id as string;
    const copied = await checkpoints(ctx, fork);
    expect(copied.data.map((row: { ordinal: number }) => row.ordinal)).toEqual([0, 1]);
    expect(copied.data[1].files).toEqual(source.data[1].files);
    const forkRefs = git(ctx.dir, 'for-each-ref', '--format=%(objectname)', `refs/ops-console/checkpoints/${fork}/`);
    expect(forkRefs.trim().split('\n')).toHaveLength(2);
    expect(forkRefs).toContain(git(ctx.dir, 'rev-parse', `refs/ops-console/checkpoints/${id}/1`).trim());

    expect((await ctx.http.delete(`/sessions/${id}`)).status).toBe(204);
    await until(
      () => git(ctx.dir, 'for-each-ref', `refs/ops-console/checkpoints/${id}/`),
      (out) => out.trim() === '',
      'the deleted Session’s refs go',
    );
    expect(git(ctx.dir, 'for-each-ref', `refs/ops-console/checkpoints/${fork}/`).trim()).not.toBe('');
  });
});

async function makeOther(ctx: Ctx, name = 'billing'): Promise<{ dir: string; id: string }> {
  const dir = path.join(await tempDir('ops-console-turns-'), name);
  await mkdir(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  await writeFile(path.join(dir, 'x.txt'), 'x\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'x');
  return { dir, id: (await ctx.http.post('/repos', { path: dir })).body.data.id as string };
}

const names = (diff: { files: { name: string }[] }) => diff.files.map((file) => file.name);

describe('Turn ranges and Opened Repo checkpoints', () => {
  it('diffs a range of turns, from the checkpoint before its first', async () => {
    const ctx = await start();
    const id = (await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'main' })).body.data.id as string;
    await turn(ctx, id, 'first', { 'a.txt': 'one\ntwo\n' });
    await turn(ctx, id, 'second', { 'b.txt': 'bee\n' });
    await turn(ctx, id, 'third', { 'c.txt': 'sea\n' });
    await until(
      () => checkpoints(ctx, id),
      (body) => body.data.length === 4,
    );
    const range = (await ctx.http.get(`/sessions/${id}/diff?source=turn&from_turn=1&turn=2`)).body.data;
    expect(range).toMatchObject({ source: 'turn', turn: 2, from_turn: 1, additions: 2 });
    expect(names(range)).toEqual(['a.txt', 'b.txt']);
    const one = (await ctx.http.get(`/sessions/${id}/diff?source=turn&from_turn=3&turn=3`)).body.data;
    expect(one).toMatchObject({ turn: 3, from_turn: null });
    expect(names(one)).toEqual(['c.txt']);
    expect((await ctx.http.get(`/sessions/${id}/diff?source=turn&from_turn=3&turn=2`)).status).toBe(400);
  });

  it("saves each Opened Repo's checkpoints, diffs and reads them, and puts them back on a rewind", async () => {
    const ctx = await start();
    const other = await makeOther(ctx);
    const id = (await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'main' })).body.data.id as string;
    expect((await ctx.http.patch(`/sessions/${id}`, { extra_repo_ids: [other.id] })).status).toBe(200);
    // The Session works in its own worktree of the Opened Repo, made before its first checkpoint.
    const tree = path.join(ctx.daemon.dataDir, 'opened-repo-worktrees', id, other.id);
    ctx.daemon.sdk.script(
      {
        act: async (cwd: string) => {
          await writeFile(path.join(cwd, 'a.txt'), 'one\ntwo\n');
          await writeFile(path.join(tree, 'x.txt'), 'x\nmore\n');
        },
      },
      { text: 'did first' },
    );
    expect((await ctx.http.post(`/sessions/${id}/messages`, { text: 'first' })).status).toBe(202);
    await until(
      () => ctx.http.get(`/sessions/${id}`).then((res) => res.body.data.state),
      (state) => state === 'idle',
    );
    ctx.daemon.sdk.script({ act: async () => writeFile(path.join(tree, 'y.txt'), 'why\n') }, { text: 'did second' });
    expect((await ctx.http.post(`/sessions/${id}/messages`, { text: 'second' })).status).toBe(202);
    const listed = await until(
      () => checkpoints(ctx, id),
      (body) => body.data.length === 3 && body.data[2].repos.length === 1,
      'three checkpoints with the Opened Repo',
    );
    expect(listed.data.map((row: { repos: { repo_id: string; status: string }[] }) => row.repos)).toEqual([
      [{ repo_id: other.id, status: 'ready', files: [], additions: 0, deletions: 0 }],
      [
        {
          repo_id: other.id,
          status: 'ready',
          files: [{ path: 'x.txt', additions: 1, deletions: 0 }],
          additions: 1,
          deletions: 0,
        },
      ],
      [
        {
          repo_id: other.id,
          status: 'ready',
          files: [{ path: 'y.txt', additions: 1, deletions: 0 }],
          additions: 1,
          deletions: 0,
        },
      ],
    ]);

    const second = (await ctx.http.get(`/sessions/${id}/diff?source=turn&turn=2&repo_id=${other.id}`)).body.data;
    expect(names(second)).toEqual(['y.txt']);
    const both = (await ctx.http.get(`/sessions/${id}/diff?source=turn&from_turn=1&turn=2&repo_id=${other.id}`)).body
      .data;
    expect(names(both)).toEqual(['x.txt', 'y.txt']);
    expect(names((await ctx.http.get(`/sessions/${id}/diff?source=turn&turn=2`)).body.data)).toEqual([]);
    const read = await ctx.http.get(`/sessions/${id}/file?source=turn&turn=1&repo_id=${other.id}&path=x.txt`);
    expect(read.body.data.text).toBe('x\nmore\n');
    const stranger = await makeOther(ctx, 'stranger');
    expect((await ctx.http.get(`/sessions/${id}/diff?source=turn&turn=1&repo_id=${stranger.id}`)).status).toBe(404);

    const [first] = await prompts(ctx, id);
    const rewound = await ctx.http.post(`/sessions/${id}/messages/${first?.id}/rewind`, { restore_files: true });
    expect(rewound.status).toBe(200);
    expect(rewound.body.data.reverted.files.sort()).toEqual(['a.txt', 'billing/x.txt', 'billing/y.txt']);
    expect(rewound.body.data.unrestored).toEqual([]);
    expect(await readFile(path.join(tree, 'x.txt'), 'utf8')).toBe('x\n');
    expect(git(tree, 'status', '--porcelain')).toBe('');
    const after = await checkpoints(ctx, id);
    expect(after.data.map((row: { repos: unknown[] }) => row.repos.length)).toEqual([1]);
    const refs = git(other.dir, 'for-each-ref', '--format=%(refname)', `refs/ops-console/checkpoints/${id}/`);
    expect(refs.trim().split('\n')).toEqual([`refs/ops-console/checkpoints/${id}/repos/${other.id}/0`]);

    expect((await ctx.http.delete(`/sessions/${id}`)).status).toBe(204);
    await until(
      () => git(other.dir, 'for-each-ref', `refs/ops-console/checkpoints/${id}/`),
      (out) => out.trim() === '',
      "the deleted Session's refs go from the Opened Repo",
    );
  });

  it('leaves an Opened Repo another Session works in, and names it', async () => {
    const ctx = await start();
    const other = await makeOther(ctx);
    // In Repo folder mode the Session works in the Opened Repo's own folder, where another Session can work too.
    const id = (await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'main', workspace_mode: 'folder' }))
      .body.data.id as string;
    await ctx.http.patch(`/sessions/${id}`, { extra_repo_ids: [other.id] });
    ctx.daemon.sdk.script(
      { act: async () => writeFile(path.join(other.dir, 'x.txt'), 'changed\n') },
      { text: 'did first' },
    );
    expect((await ctx.http.post(`/sessions/${id}/messages`, { text: 'first' })).status).toBe(202);
    await until(
      () => checkpoints(ctx, id),
      (body) => body.data.length === 2 && body.data[1].repos.length === 1,
    );
    expect(
      (await ctx.http.post('/sessions', { repo_id: other.id, branch: 'main', workspace_mode: 'folder' })).status,
    ).toBe(201);
    const [first] = await prompts(ctx, id);
    const rewound = await ctx.http.post(`/sessions/${id}/messages/${first?.id}/rewind`, { restore_files: true });
    expect(rewound.status).toBe(200);
    expect(rewound.body.data.unrestored).toEqual(['billing']);
    expect(await readFile(path.join(other.dir, 'x.txt'), 'utf8')).toBe('changed\n');
  });
});

describe('Diff panel sources', () => {
  it('reads Changes against a picked base, Uncommitted, the branch’s commits and one commit, with or without whitespace', async () => {
    const ctx = await start();
    git(ctx.dir, 'branch', 'feature-1');
    const id = (await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'feature-1' })).body.data.id as string;
    const dir = worktree(ctx, id);
    await writeFile(path.join(dir, 'a.txt'), 'one\nfeature\n');
    git(dir, 'commit', '-q', '-am', 'Add feature');
    await writeFile(path.join(dir, 'a.txt'), 'one  \nfeature\n');
    await writeFile(path.join(dir, 'new.txt'), 'new\n');

    const changes = (await ctx.http.get(`/sessions/${id}/diff`)).body.data;
    expect(changes).toMatchObject({ source: 'branch', branch: 'feature-1', base: 'main' });
    expect(changes.files.map((file: { name: string }) => file.name)).toEqual(['a.txt', 'new.txt']);

    const uncommitted = (await ctx.http.get(`/sessions/${id}/diff?source=uncommitted`)).body.data;
    expect(uncommitted).toMatchObject({ source: 'uncommitted', base: 'HEAD', additions: 2, deletions: 1 });
    const quiet = (await ctx.http.get(`/sessions/${id}/diff?source=uncommitted&ignore_whitespace=true`)).body.data;
    expect(quiet.files.map((file: { name: string }) => file.name)).toEqual(['new.txt']);

    const commits = (await ctx.http.get(`/sessions/${id}/diff/commits`)).body.data;
    expect(commits).toMatchObject({ base: 'main', truncated: false });
    expect(commits.commits.map((one: { subject: string }) => one.subject)).toEqual(['Add feature']);
    const sha = commits.commits[0].sha;
    const one = (await ctx.http.get(`/sessions/${id}/diff?source=commit&commit=${sha}`)).body.data;
    expect(one).toMatchObject({ source: 'commit', commit: { sha, subject: 'Add feature' }, additions: 1 });

    const refs = (await ctx.http.get(`/sessions/${id}/diff/refs`)).body.data;
    expect(refs.automatic).toBe('main');
    expect(refs.choices.map((choice: { label: string }) => choice.label)).toEqual(['feature-1', 'main']);
    const againstSelf = (await ctx.http.get(`/sessions/${id}/diff?base=feature-1`)).body.data;
    expect(againstSelf.files.map((file: { name: string }) => file.name)).toEqual(['a.txt', 'new.txt']);
    expect(againstSelf.additions).toBe(2);
    const missing = await ctx.http.get(`/sessions/${id}/diff?base=no-such-branch`);
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('validation_failed');
  });

  it('reads an Opened Repo only when it is opened to the Session', async () => {
    const ctx = await start();
    const other = path.join(await tempDir('ops-console-turns-'), 'billing');
    await mkdir(other, { recursive: true });
    git(other, 'init', '-q', '-b', 'main');
    await writeFile(path.join(other, 'x.txt'), 'x\n');
    git(other, 'add', '.');
    git(other, 'commit', '-q', '-m', 'x');
    const otherId = (await ctx.http.post('/repos', { path: other })).body.data.id as string;
    const id = (await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'main' })).body.data.id as string;
    expect((await ctx.http.get(`/sessions/${id}/diff?source=uncommitted&repo_id=${otherId}`)).status).toBe(404);
    expect((await ctx.http.patch(`/sessions/${id}`, { extra_repo_ids: [otherId] })).status).toBe(200);
    await writeFile(path.join(other, 'x.txt'), 'x\ny\n');
    const read = (await ctx.http.get(`/sessions/${id}/diff?source=uncommitted&repo_id=${otherId}`)).body.data;
    expect(read.files.map((file: { name: string }) => file.name)).toEqual(['x.txt']);
  });

  it('opens a changed file in the editor, and refuses a path outside the folder', async () => {
    const ctx = await start();
    const id = (await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'main' })).body.data.id as string;
    const ok = await ctx.http.post(`/sessions/${id}/open-folder`, { target: FolderTarget.Editor, path: 'src/a.ts' });
    expect(ok.status).toBe(204);
    expect(ctx.opened.at(-1)).toEqual([worktree(ctx, id), 'editor', path.join(worktree(ctx, id), 'src/a.ts')]);
    const out = await ctx.http.post(`/sessions/${id}/open-folder`, { target: FolderTarget.Editor, path: '../x' });
    expect(out.status).toBe(400);
  });

  it('opens a file in the picked editor at a line and column, and the folder in it', async () => {
    const ctx = await start();
    const id = (await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'main' })).body.data.id as string;
    const open = (body: Record<string, unknown>) => ctx.http.post(`/sessions/${id}/open-folder`, body);
    expect((await open({ target: 'editor', path: 'a.txt', editor: 'zed', line: 12, column: 3 })).status).toBe(204);
    expect(ctx.opened.at(-1)).toEqual([worktree(ctx, id), 'editor', path.join(worktree(ctx, id), 'a.txt')]);
    expect(ctx.positions.at(-1)).toEqual({ editor: 'zed', line: 12, column: 3 });
    expect((await open({ target: 'editor', editor: 'cursor' })).status).toBe(204);
    expect(ctx.positions.at(-1)).toMatchObject({ editor: 'cursor' });
    expect((await open({ target: 'editor', editor: 'notepad' })).status).toBe(400);
    expect((await open({ target: 'editor', path: 'a.txt', line: 0 })).status).toBe(400);
  });

  it('reads a file of the folder: the working tree, a turn, a commit; refuses a path outside it', async () => {
    const ctx = await start();
    const id = (await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'main' })).body.data.id as string;
    await turn(ctx, id, 'first', { 'a.txt': 'one\nturn one\n' });
    await turn(ctx, id, 'second', { 'a.txt': 'one\nturn two\n' });
    await until(
      () => checkpoints(ctx, id),
      (body) => body.data.length === 3,
      'three checkpoints',
    );
    const read = (query: string) => ctx.http.get(`/sessions/${id}/file?${query}`);

    const now = await read('path=a.txt');
    expect(now.status).toBe(200);
    expect(now.body.data).toMatchObject({ path: 'a.txt', text: 'one\nturn two\n', binary: false, truncated: false });
    expect(now.body.data.version).toMatch(/^[0-9a-f]{32}$/);
    expect((await read('path=a.txt&source=turn&turn=1')).body.data.version).toBeNull();
    expect((await read('path=a.txt&source=turn&turn=1')).body.data.text).toBe('one\nturn one\n');
    expect((await read('path=a.txt&source=turn&turn=9')).status).toBe(404);

    const head = git(worktree(ctx, id), 'rev-parse', 'HEAD').trim();
    expect((await read(`path=a.txt&source=commit&commit=${head}`)).body.data.text).toBe('one\n');
    expect((await read(`path=gone.txt&source=commit&commit=${head}`)).body.data.text).toBeNull();

    expect((await read('path=gone.txt')).body.data).toEqual({
      path: 'gone.txt',
      text: null,
      binary: false,
      truncated: false,
      version: null,
    });
    await writeFile(path.join(worktree(ctx, id), 'bin.dat'), Buffer.from([1, 0, 2]));
    expect((await read('path=bin.dat')).body.data).toMatchObject({ text: null, binary: true });
    expect((await read('path=../x.txt')).status).toBe(400);
    await symlink(ctx.dir, path.join(worktree(ctx, id), 'out'));
    expect((await read('path=out/a.txt')).status).toBe(400);
  });

  it('saves an edit of a file, refuses one made over a change on disk unless forced, and stays in the folder', async () => {
    const ctx = await start();
    const id = (await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'main' })).body.data.id as string;
    const save = (body: Record<string, unknown>) => ctx.http.put(`/sessions/${id}/file`, body);
    const opened = (await ctx.http.get(`/sessions/${id}/file?path=a.txt`)).body.data;

    const saved = await save({ path: 'a.txt', text: 'one\ntwo\n', base_version: opened.version });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({ path: 'a.txt', text: 'one\ntwo\n' });
    expect(await readFile(path.join(worktree(ctx, id), 'a.txt'), 'utf8')).toBe('one\ntwo\n');

    // The agent wrote the file after the operator opened it: the stale edit is refused, and goes in only when forced.
    await writeFile(path.join(worktree(ctx, id), 'a.txt'), 'agent\n');
    const stale = await save({ path: 'a.txt', text: 'mine\n', base_version: saved.body.data.version });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('file_changed');
    expect(await readFile(path.join(worktree(ctx, id), 'a.txt'), 'utf8')).toBe('agent\n');
    expect(
      (await save({ path: 'a.txt', text: 'mine\n', base_version: saved.body.data.version, force: true })).status,
    ).toBe(200);
    expect(await readFile(path.join(worktree(ctx, id), 'a.txt'), 'utf8')).toBe('mine\n');

    // A new file in a new folder; a path out of the folder, or through a link out of it, is refused.
    expect((await save({ path: 'notes/new.md', text: '# hi\n', base_version: null })).status).toBe(200);
    expect(await readFile(path.join(worktree(ctx, id), 'notes/new.md'), 'utf8')).toBe('# hi\n');
    expect((await save({ path: '../x.txt', text: 'x', base_version: null })).status).toBe(400);
    await symlink(ctx.dir, path.join(worktree(ctx, id), 'out'));
    expect((await save({ path: 'out/b.txt', text: 'x', base_version: null })).status).toBe(400);

    // The Viewer reads a file's bytes; a link out of the folder is refused there too.
    const raw = await ctx.http.get(`/sessions/${id}/file/raw?path=notes/new.md`);
    expect(raw.status).toBe(200);
    expect(raw.text).toBe('# hi\n');
    expect((await ctx.http.get(`/sessions/${id}/file/raw?path=out/a.txt`)).status).toBe(400);
    expect((await ctx.http.get(`/sessions/${id}/file/raw?path=gone.bin`)).status).toBe(404);
  });

  it('writes nothing through a link that leads out of the folder, also to a file or folder not there yet', async () => {
    const ctx = await start();
    const id = (await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'main' })).body.data.id as string;
    const tree = worktree(ctx, id);
    const outside = await tempDir('ops-console-outside-');
    const save = (file: string) =>
      ctx.http.put(`/sessions/${id}/file`, { path: file, text: 'x\n', base_version: null });
    await symlink(path.join(outside, 'new.txt'), path.join(tree, 'NOTES.md'));
    await symlink('NOTES.md', path.join(tree, 'twice.md'));
    await symlink(path.join(outside, 'later'), path.join(tree, 'away'));
    await symlink('loop.md', path.join(tree, 'loop.md'));
    for (const file of ['NOTES.md', 'twice.md', 'away/new.txt', 'away/deep/new.txt', 'loop.md']) {
      const refused = await save(file);
      expect([file, await readdir(outside), refused.status]).toEqual([file, [], 400]);
      expect(refused.body.error.message).toBe('path: a file inside the folder');
    }

    await symlink(path.join('notes', 'today.md'), path.join(tree, 'today.md'));
    expect((await save('today.md')).body.data).toMatchObject({ path: 'today.md', text: 'x\n' });
    expect(await readFile(path.join(tree, 'notes', 'today.md'), 'utf8')).toBe('x\n');
  });

  it("refuses the console's own files on the file, raw and media routes alike", async () => {
    const ctx = await start('data');
    const id = (await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'main', workspace_mode: 'folder' }))
      .body.data.id as string;
    const own = ['runtime.json', 'db-backup/upd_1/state.db', 'open-pages/abc.html'];
    for (const file of own) {
      await mkdir(path.dirname(path.join(ctx.daemon.dataDir, file)), { recursive: true });
      await writeFile(path.join(ctx.daemon.dataDir, file), '{"token":"dummy"}');
      for (const route of ['file', 'file/raw', 'media']) {
        const refused = await ctx.http.get(`/sessions/${id}/${route}?path=data/${file}`);
        expect([file, route, refused.status, refused.body.error?.code]).toEqual([
          file,
          route,
          403,
          'server_internal_file',
        ]);
      }
    }
    // A save makes none that is not there yet either.
    // A disk that ignores case, as on macOS, makes the same file under the last two names.
    for (const file of ['service.env', 'open-pages/new.html', 'SERVICE.env', 'Open-Pages/new.html']) {
      const refused = await ctx.http.put(`/sessions/${id}/file`, {
        path: `data/${file}`,
        text: 'x',
        base_version: null,
      });
      expect([file, refused.status, refused.body.error?.code]).toEqual([file, 403, 'server_internal_file']);
      expect(existsSync(path.join(ctx.daemon.dataDir, file))).toBe(false);
    }
  });

  it('serves an image of the folder for a reply by its bytes, and refuses anything else', async () => {
    const ctx = await start();
    const id = (await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'main' })).body.data.id as string;
    await turn(ctx, id, 'first', { 'notes.txt': 'not an image\n' });
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    await mkdir(path.join(worktree(ctx, id), 'shots'), { recursive: true });
    await writeFile(path.join(worktree(ctx, id), 'shots', 'home.png'), png);
    await writeFile(path.join(worktree(ctx, id), 'page.png'), '<svg onload="alert(1)"></svg>');
    const media = (file: string) => ctx.http.get(`/sessions/${id}/media?path=${encodeURIComponent(file)}`);

    const shown = await media('shots/home.png');
    expect(shown.status).toBe(200);
    expect(shown.headers['content-type']).toBe('image/png');
    expect(shown.headers['content-security-policy']).toContain('sandbox');
    expect((await media(path.join(worktree(ctx, id), 'shots', 'home.png'))).status).toBe(200);
    expect((await media('page.png')).status).toBe(400);
    expect((await media('notes.txt')).status).toBe(400);
    expect((await media('gone.png')).status).toBe(404);
    expect((await media('../x.png')).status).toBe(400);
  });
});
