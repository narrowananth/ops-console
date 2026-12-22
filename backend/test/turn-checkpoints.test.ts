import { execFileSync } from 'node:child_process';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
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

async function start(): Promise<Ctx> {
  const opened: string[][] = [];
  const positions: OpenAt[] = [];
  const daemon = await startAgentDaemon({
    fixtureKinds: false,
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
  const dir = await makeRepo();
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
});
