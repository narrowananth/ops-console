import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CheckpointGit } from '../src/repos/checkpoint-git';
import { Git, GitFailed } from '../src/repos/git';
import { tempDir } from './helpers';

const sh = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    stdio: 'pipe',
  });

async function makeRepo(): Promise<string> {
  const dir = path.join(await tempDir('ops-console-git-safety-'), 'repo');
  await mkdir(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  // The operator's git identity, which a fresh CI machine has none of: the console commits as the operator.
  sh(dir, 'config', 'user.name', 'Test');
  sh(dir, 'config', 'user.email', 'test@example.com');
  await writeFile(path.join(dir, 'a.txt'), 'one\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'first');
  return dir;
}

/** A hook and an fsmonitor program a run could have planted, each leaving a marker file when git starts it. */
async function plant(repo: string): Promise<{ hook: string; monitor: string }> {
  const hook = path.join(path.dirname(repo), 'hook-ran');
  const monitor = path.join(path.dirname(repo), 'monitor-ran');
  const post = path.join(repo, '.git', 'hooks', 'post-commit');
  await writeFile(post, `#!/bin/sh\ntouch '${hook}'\n`);
  await chmod(post, 0o755);
  const program = path.join(path.dirname(repo), 'monitor.sh');
  await writeFile(program, `#!/bin/sh\ntouch '${monitor}'\nexit 1\n`);
  await chmod(program, 0o755);
  // Git runs the value as a shell command, where a Windows path's backslashes would be read as escapes.
  sh(repo, 'config', 'core.fsmonitor', program.replaceAll('\\', '/'));
  return { hook, monitor };
}

describe('the daemon’s git, in folders an agent run wrote in', () => {
  it('runs no hook and no fsmonitor program from the repository’s own config', async () => {
    const repo = await makeRepo();
    const { hook, monitor } = await plant(repo);
    const git = new Git();
    await writeFile(path.join(repo, 'b.txt'), 'two\n');

    expect(await git.isDirty(repo)).toBe(true);
    expect(await git.commitAll(repo, 'second')).toMatch(/^[0-9a-f]{40}$/);

    expect(existsSync(hook)).toBe(false);
    expect(existsSync(monitor)).toBe(false);

    // The same repository does run them for plain git, so the checks above prove something.
    await writeFile(path.join(repo, 'c.txt'), 'three\n');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'third');
    expect(existsSync(hook)).toBe(true);
    expect(existsSync(monitor)).toBe(true);
  });

  it('puts `--` before a clone URL, so a URL that starts with a dash is no option', async () => {
    const dir = path.join(await tempDir('ops-console-git-safety-'), 'clone');
    await expect(new Git().clone('--upload-pack=touch /tmp/never', dir)).rejects.toThrow(GitFailed);
    expect(existsSync('/tmp/never')).toBe(false);
  });

  it('shows an untracked link as the path it points at, not the text of the file there', async () => {
    const repo = await makeRepo();
    const outside = path.join(path.dirname(repo), 'outside.txt');
    await writeFile(outside, 'text of a file outside the Repo\n');
    await symlink(outside, path.join(repo, 'notes.txt'));

    const [file] = (await new Git().uncommitted(repo)).files;

    expect(file).toMatchObject({ name: 'notes.txt', status: 'added', additions: 1 });
    expect(file?.lines.map((line) => line.text)).toEqual(['@@ -0,0 +1,1 @@', outside]);
  });

  it('runs no textconv program for a diff or a commit', async () => {
    const repo = await makeRepo();
    const ran = path.join(path.dirname(repo), 'textconv-ran');
    const program = path.join(path.dirname(repo), 'textconv.sh');
    await writeFile(program, `#!/bin/sh\ntouch '${ran}'\ncat "$1"\n`);
    await chmod(program, 0o755);
    sh(repo, 'config', 'diff.planted.textconv', program.replaceAll('\\', '/'));
    await writeFile(path.join(repo, '.gitattributes'), '*.txt diff=planted\n');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'second');
    const git = new Git();
    const checkpoints = new CheckpointGit();
    const last = sh(repo, 'rev-parse', 'HEAD').toString().trim();
    await writeFile(path.join(repo, 'a.txt'), 'two\n');

    const uncommitted = await git.uncommitted(repo);
    expect(uncommitted.files.map((file) => file.name)).toEqual(['a.txt']);
    expect(await git.commitAll(repo, 'third')).toMatch(/^[0-9a-f]{40}$/);
    await writeFile(path.join(repo, 'a.txt'), 'three\n');
    expect(await git.commitWithHooks(repo, 'fourth', null, { env: process.env })).toMatch(/^[0-9a-f]{40}$/);
    expect((await git.commitDiff(repo, 'HEAD')).files).toHaveLength(1);
    expect(await git.rangeDiff(repo, last, 'HEAD')).toHaveLength(1);
    expect((await checkpoints.patch(repo, last, 'HEAD')).patch).toContain('+three');
    expect(existsSync(ran)).toBe(false);

    // Plain git does run it, so the check above proves something.
    sh(repo, 'diff', last, 'HEAD');
    expect(existsSync(ran)).toBe(true);
  });
});

describe('a branch whose name git would read as an option or a file', () => {
  /** A Repo whose origin holds a branch called `name`, which only the plumbing makes. */
  async function withOriginBranch(name: string): Promise<string> {
    const repo = await makeRepo();
    const origin = path.join(path.dirname(repo), 'origin.git');
    sh(path.dirname(origin), 'init', '-q', '--bare', '-b', 'main', origin);
    sh(repo, 'remote', 'add', 'origin', origin);
    sh(repo, 'push', '-q', 'origin', 'main', `main:refs/heads/${name}`);
    return repo;
  }
  const branches = (repo: string) =>
    sh(repo, 'for-each-ref', '--format=%(refname)', 'refs/heads').toString().trim().split('\n');

  it('refuses to track `-m`, which would rename the branch checked out', async () => {
    const repo = await withOriginBranch('-m');
    await expect(new Git().trackBranch(repo, '-m')).rejects.toThrow('starts with a dash');
    expect(branches(repo)).toEqual(['refs/heads/main']);
  });

  it('refuses to check out `-f`, which would drop uncommitted changes', async () => {
    const repo = await withOriginBranch('-f');
    await writeFile(path.join(repo, 'a.txt'), 'edited\n');
    const git = new Git();
    await expect(git.checkout(repo, '-f', false)).rejects.toThrow('starts with a dash');
    await expect(git.checkoutDetached(repo, '-f')).rejects.toThrow('starts with a dash');
    expect(await readFile(path.join(repo, 'a.txt'), 'utf8')).toBe('edited\n');
  });

  it('refuses to make or delete a branch, or to make one from a ref, that starts with a dash', async () => {
    const repo = await withOriginBranch('-f');
    const git = new Git();
    for (const refused of [
      () => git.createBranch(repo, '-f', 'HEAD'),
      () => git.createBranch(repo, 'main', '-f'),
      () => git.deleteBranch(repo, '-r'),
      () => git.checkout(repo, '-f', true),
      () => git.checkout(repo, 'topic', true, '-f'),
    ])
      await expect(refused()).rejects.toThrow('starts with a dash');
    expect(branches(repo)).toEqual(['refs/heads/main']);
  });

  it('refuses a worktree on `-f`, which would make a branch named after the folder', async () => {
    const repo = await withOriginBranch('-f');
    const dir = path.join(path.dirname(repo), 'session');
    const git = new Git();
    await expect(git.addSessionWorktree(repo, dir, '-f', 'HEAD')).rejects.toThrow('starts with a dash');
    await expect(git.addWorktree(repo, dir, '-f')).rejects.toThrow('starts with a dash');
    expect(existsSync(dir)).toBe(false);
    expect(branches(repo)).toEqual(['refs/heads/main']);
  });

  it('refuses a branch that is only a file, and leaves the file’s changes', async () => {
    const repo = await withOriginBranch('topic');
    sh(repo, 'fetch', '-q', 'origin');
    await writeFile(path.join(repo, 'a.txt'), 'edited\n');
    const git = new Git();
    await expect(git.checkout(repo, 'a.txt', false)).rejects.toThrow(GitFailed);
    expect(await readFile(path.join(repo, 'a.txt'), 'utf8')).toBe('edited\n');
    // A branch only origin has still becomes a local one.
    await git.checkout(repo, 'topic', false);
    expect(await git.branchName(repo)).toBe('topic');
  });
});

describe('a scratch copy the daemon’s git runs in', () => {
  /** Puts `text` in the worktree's `.git` file as a run would. Git for Windows hides that file, and Windows refuses to
   * open a hidden file for a rewrite, so it is replaced. */
  const rewrite = async (dir: string, text: string) => {
    await rm(path.join(dir, '.git'), { force: true });
    await writeFile(path.join(dir, '.git'), text);
  };

  async function scratch() {
    const repo = await makeRepo();
    const git = new Git();
    const dir = path.join(path.dirname(repo), 'scratch');
    await git.addWorktree(repo, dir, 'HEAD');
    return { repo, dir, git };
  }

  it('is accepted while its .git is the worktree the console made', async () => {
    const { repo, dir, git } = await scratch();
    await expect(git.requireWorktree(dir, repo)).resolves.toBeUndefined();
  });

  it('is refused when a run points its .git at a repository of its own', async () => {
    const { repo, dir, git } = await scratch();
    const other = path.join(path.dirname(repo), 'other');
    await mkdir(other);
    sh(other, 'init', '-q');
    await rewrite(dir, `gitdir: ${path.join(other, '.git')}\n`);
    await expect(git.requireWorktree(dir, repo)).rejects.toThrow('changed outside the console');
  });

  it('is refused when .git is no longer a file, or names nothing', async () => {
    const { repo, dir, git } = await scratch();
    await rewrite(dir, 'not a gitfile\n');
    await expect(git.requireWorktree(dir, repo)).rejects.toThrow(GitFailed);
    await rm(path.join(dir, '.git'));
    await mkdir(path.join(dir, '.git'));
    await expect(git.requireWorktree(dir, repo)).rejects.toThrow(GitFailed);
  });
});

describe('the daemon’s git reads and fetches', () => {
  it('reads a status git cannot give as a failure, not as a clean tree', async () => {
    const git = new Git();
    const folder = await tempDir('ops-console-not-a-repo-');
    await expect(git.isDirty(folder)).rejects.toBeInstanceOf(GitFailed);
  });

  it('shares one fetch between callers that ask at once, and fetches several branches in one go', async () => {
    const repo = await makeRepo();
    const origin = path.join(await tempDir('ops-console-origin-'), 'origin.git');
    sh(path.dirname(origin), 'init', '-q', '--bare', '-b', 'main', origin);
    sh(repo, 'remote', 'add', 'origin', origin);
    sh(repo, 'push', '-q', 'origin', 'main');
    const git = new Git();
    const [first, second] = await Promise.all([git.remoteHead(repo, 'main'), git.remoteHead(repo, 'main')]);
    expect(first).toBe(second);
    expect(first).toMatch(/^[0-9a-f]{40}$/);
    // A branch pushed after a fetch shows only to a caller that does not accept the last fetch.
    sh(repo, 'switch', '-q', '-c', 'topic');
    await writeFile(path.join(repo, 'b.txt'), 'two\n');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'second');
    sh(repo, 'push', '-q', 'origin', 'topic');
    const heads = await git.remoteHeads(repo, ['main', 'topic']);
    expect([...heads.keys()]).toEqual(['main', 'topic']);
    expect(heads.get('topic')).toBe(sh(repo, 'rev-parse', 'topic').toString().trim());
    await expect(git.remoteHeads(repo, ['main', 'missing'])).rejects.toBeInstanceOf(GitFailed);
  });
});
