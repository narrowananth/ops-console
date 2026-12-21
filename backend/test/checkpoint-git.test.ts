import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CheckpointGit, checkpointPrefix, checkpointRef } from '../src/repos/checkpoint-git';
import { tempDir } from './helpers';

const sh = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    stdio: 'pipe',
    encoding: 'utf8',
  });

async function makeRepo(): Promise<string> {
  const dir = path.join(await tempDir('ops-console-checkpoints-'), 'repo');
  await mkdir(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  await writeFile(path.join(dir, 'a.txt'), 'one\n');
  await writeFile(path.join(dir, '.gitignore'), '.env\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'first');
  return dir;
}

const git = new CheckpointGit();
const status = (dir: string) => sh(dir, 'status', '--porcelain');

describe('turn checkpoints in git', () => {
  it('saves the folder with HEAD as parent in a hidden ref, and leaves branch, index and files alone', async () => {
    const dir = await makeRepo();
    await writeFile(path.join(dir, 'a.txt'), 'one\ntwo\n');
    await writeFile(path.join(dir, 'new.txt'), 'new\n');
    sh(dir, 'add', 'a.txt');
    const before = status(dir);
    const head = sh(dir, 'rev-parse', 'HEAD').trim();

    const commit = await git.capture(dir, checkpointRef('s1', 1));

    expect(sh(dir, 'rev-parse', `${commit}^`).trim()).toBe(head);
    expect(sh(dir, 'rev-parse', 'HEAD').trim()).toBe(head);
    expect(sh(dir, 'branch', '--show-current').trim()).toBe('main');
    expect(status(dir)).toBe(before);
    expect(sh(dir, 'show', `${commit}:new.txt`)).toBe('new\n');
    expect(sh(dir, 'rev-parse', checkpointRef('s1', 1)).trim()).toBe(commit);
    expect(sh(dir, 'log', '--branches', '--format=%H')).not.toContain(commit);
  });

  it('saves a clean folder from HEAD’s own tree', async () => {
    const dir = await makeRepo();
    const commit = await git.capture(dir, checkpointRef('s1', 0));
    expect(sh(dir, 'rev-parse', `${commit}^{tree}`).trim()).toBe(sh(dir, 'rev-parse', 'HEAD^{tree}').trim());
  });

  it('knows a folder below the top of a repository, or outside one, is no checkpoint root', async () => {
    const dir = await makeRepo();
    await mkdir(path.join(dir, 'sub'));
    expect(await git.isRoot(dir)).toBe(true);
    expect(await git.isRoot(path.join(dir, 'sub'))).toBe(false);
    expect(await git.isRoot(await tempDir())).toBe(false);
  });

  it('counts each turn’s lines and gives its patch', async () => {
    const dir = await makeRepo();
    const zero = await git.capture(dir, checkpointRef('s1', 0));
    await writeFile(path.join(dir, 'a.txt'), 'one\ntwo\nthree\n');
    await writeFile(path.join(dir, 'b.txt'), 'b\n');
    const one = await git.capture(dir, checkpointRef('s1', 1));

    expect(await git.changes(dir, zero, one)).toEqual([
      { path: 'a.txt', additions: 2, deletions: 0 },
      { path: 'b.txt', additions: 1, deletions: 0 },
    ]);
    const { patch, truncated } = await git.patch(dir, zero, one);
    expect(truncated).toBe(false);
    expect(patch).toContain('+three');
  });

  it('puts the folder back: edits undone, new files gone, deleted files back, ignored files kept, HEAD unmoved', async () => {
    const dir = await makeRepo();
    await writeFile(path.join(dir, 'untracked.txt'), 'kept untracked\n');
    const zero = await git.capture(dir, checkpointRef('s1', 0));
    await writeFile(path.join(dir, 'a.txt'), 'changed\n');
    await writeFile(path.join(dir, 'made.txt'), 'made\n');
    await writeFile(path.join(dir, '.env'), 'SECRET=1\n');
    sh(dir, 'rm', '-q', '--cached', '.gitignore');
    await writeFile(path.join(dir, 'untracked.txt'), 'edited\n');
    sh(dir, 'add', 'a.txt');
    sh(dir, 'commit', '-q', '-m', 'agent commit');
    const head = sh(dir, 'rev-parse', 'HEAD').trim();

    await git.restore(dir, zero);

    expect(await readFile(path.join(dir, 'a.txt'), 'utf8')).toBe('one\n');
    expect(existsSync(path.join(dir, 'made.txt'))).toBe(false);
    expect(await readFile(path.join(dir, 'untracked.txt'), 'utf8')).toBe('kept untracked\n');
    expect(await readFile(path.join(dir, '.env'), 'utf8')).toBe('SECRET=1\n');
    expect(sh(dir, 'rev-parse', 'HEAD').trim()).toBe(head);
    // The index is HEAD's again: what the checkpoint held shows as the changes on top of the agent's commit.
    expect(status(dir).split('\n').filter(Boolean).sort()).toEqual([' M a.txt', '?? .gitignore', '?? untracked.txt']);
  });

  it('counts a turn’s own paths only: not what a pull brought in, but its own commits and edits', async () => {
    const origin = path.join(await tempDir('ops-console-checkpoints-'), 'origin.git');
    sh(path.dirname(origin), 'init', '-q', '--bare', '-b', 'main', origin);
    const dir = await makeRepo();
    sh(dir, 'remote', 'add', 'origin', origin);
    sh(dir, 'push', '-q', '-u', 'origin', 'main');
    const other = path.join(path.dirname(origin), 'other');
    sh(path.dirname(origin), 'clone', '-q', origin, other);
    await writeFile(path.join(other, 'theirs.txt'), 'theirs\n');
    sh(other, 'add', '.');
    sh(other, 'commit', '-q', '-m', 'theirs');
    sh(other, 'push', '-q');

    const zero = await git.capture(dir, checkpointRef('s1', 0));
    // HEAD stays put: every changed path is the turn's.
    await writeFile(path.join(dir, 'b.txt'), 'b\n');
    expect(await git.authoredPaths(dir, zero, await git.capture(dir, checkpointRef('s1', 1)))).toBeNull();

    const one = await git.capture(dir, checkpointRef('s1', 1));
    sh(dir, 'pull', '-q', '--ff-only');
    await writeFile(path.join(dir, 'mine.txt'), 'mine\n');
    sh(dir, 'add', 'mine.txt');
    sh(dir, 'commit', '-q', '-m', 'mine');
    await writeFile(path.join(dir, 'a.txt'), 'edited\n');
    const two = await git.capture(dir, checkpointRef('s1', 2));

    const authored = await git.authoredPaths(dir, one, two);
    expect([...(authored ?? [])].sort()).toEqual(['a.txt', 'b.txt', 'mine.txt']);
    expect((await git.changes(dir, one, two)).map((file) => file.path).sort()).toEqual([
      'a.txt',
      'mine.txt',
      'theirs.txt',
    ]);
  });

  it('copies and deletes a Session’s refs', async () => {
    const dir = await makeRepo();
    await git.capture(dir, checkpointRef('s1', 0));
    await git.capture(dir, checkpointRef('s1', 1));
    await git.copyRef(dir, checkpointRef('s1', 1), checkpointRef('s2', 1));
    await git.deleteRefs(dir, checkpointPrefix('s1'));
    expect(sh(dir, 'for-each-ref', '--format=%(refname)', 'refs/ops-console/').trim()).toBe(checkpointRef('s2', 1));
  });
});
