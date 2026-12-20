import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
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
