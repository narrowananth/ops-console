import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { gitPool } from '../common/spawn-pool';
import { GitFailed } from './git';

const exec = promisify(execFile);

/** As every daemon `git` call: no hook and no fsmonitor program runs in a folder an agent wrote in. */
const NO_PROGRAMS = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false'];

/** Who the checkpoint commits name, so a repository with no `user.email` can still take them. */
const IDENTITY = {
  GIT_AUTHOR_NAME: 'Ops Console',
  GIT_AUTHOR_EMAIL: 'checkpoints@ops-console.invalid',
  GIT_COMMITTER_NAME: 'Ops Console',
  GIT_COMMITTER_EMAIL: 'checkpoints@ops-console.invalid',
};

/** A status that refreshes the index would take the lock a git command of the operator's needs. */
const NO_LOCKS = { GIT_OPTIONAL_LOCKS: '0' };

/**
 * A HEAD reflog entry that moved HEAD to a commit made elsewhere, not one this repository made (T3 Code's
 * `REF_MOVE_REFLOG_SUBJECT`).
 */
const REF_MOVE =
  /^(?:$|(?:checkout|reset|branch|clone|fetch)\b|[^:]*\((?:start|finish|abort|reset)\): |(?:merge|pull|rebase|cherry-pick)\b[^()]*: fast-forward$)/i;

/** A turn's patch is cut here; the diff panel reads files one at a time past it. */
export const PATCH_BYTES = 1024 * 1024;

/** Where a Session's checkpoints live in its repository. */
export const checkpointPrefix = (sessionId: string) => `refs/ops-console/checkpoints/${sessionId}/`;
export const checkpointRef = (sessionId: string, ordinal: number) => `${checkpointPrefix(sessionId)}${ordinal}`;

export type ChangedFile = { path: string; additions: number; deletions: number };

/**
 * Snapshots of a folder as commits in hidden refs, and putting a folder back from one (T3 Code's `GitVcsDriver`
 * checkpoints). Nothing here moves a branch, HEAD or the index the operator sees. Tests use real repositories.
 */
export class CheckpointGit {
  constructor(private readonly bin = 'git') {}

  /** True when `dir` is the top folder of a git repository: a checkpoint saves the whole of it. */
  async isRoot(dir: string): Promise<boolean> {
    const top = await this.try(dir, ['rev-parse', '--show-toplevel']);
    if (top === null) return false;
    const [a, b] = await Promise.all([realpath(top.trim()), realpath(dir)]).catch(() => [null, null]);
    return a !== null && a === b;
  }

  /** Saves `dir` as a commit with HEAD as its parent under `ref`, and gives the commit. */
  async capture(dir: string, ref: string): Promise<string> {
    const head = (await this.try(dir, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']))?.trim() || null;
    const parents = head === null ? [] : ['-p', head];
    const message = ['-m', `ops-console checkpoint ${ref}`];
    // A folder that matches HEAD exactly reuses HEAD's tree: no file is staged.
    const clean =
      head !== null && (await this.read(dir, ['status', '--porcelain', '--untracked-files=all'], NO_LOCKS)) === '';
    const tree = clean ? `${head}^{tree}` : await this.snapshotTree(dir, head);
    const commit = (await this.read(dir, ['commit-tree', tree, ...parents, ...message], IDENTITY)).trim();
    await this.read(dir, ['update-ref', ref, commit]);
    return commit;
  }

  /** The tree of `dir` as it is now, tracked and untracked files but not ignored ones, written through a spare index. */
  async snapshotTree(dir: string, head?: string | null): Promise<string> {
    const base =
      head === undefined ? (await this.try(dir, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']))?.trim() : head;
    const scratch = await mkdtemp(path.join(tmpdir(), 'ops-console-index-'));
    const env = { GIT_INDEX_FILE: path.join(scratch, 'index') };
    try {
      if (base) await this.read(dir, ['read-tree', base], env);
      await this.read(dir, ['add', '-A', '--', '.'], env);
      return (await this.read(dir, ['write-tree'], env)).trim();
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }

  /** The commit `ref` points at, or null when there is none. */
  async commitOf(dir: string, ref: string): Promise<string | null> {
    return (await this.try(dir, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]))?.trim() || null;
  }

  /** Lines added and removed per file from `from` to `to`, two commits or trees. */
  async changes(dir: string, from: string, to: string): Promise<ChangedFile[]> {
    const out = await this.read(dir, ['diff', '--numstat', '-z', '--no-renames', from, to]);
    return out
      .split('\0')
      .filter(Boolean)
      .map((line) => {
        const [added = '0', removed = '0', ...rest] = line.split('\t');
        // A binary file counts no lines.
        return { path: rest.join('\t'), additions: Number(added) || 0, deletions: Number(removed) || 0 };
      });
  }

  /**
   * The paths the turn from checkpoint `from` to checkpoint `to` wrote itself, or null when HEAD did not move in the
   * turn and every changed path counts (T3 Code's `listAuthoredPaths`). When HEAD moved, a pull, merge or rebase can
   * bring in thousands of files the turn never touched: the turn's own paths are those uncommitted at its start or end,
   * those of commits HEAD left behind, and those of commits made in the turn that no fetch brought in. A commit counts
   * as fetched when an `origin` branch holds it and HEAD's reflog since `since` (seconds) shows no local creation of it.
   */
  async authoredPaths(dir: string, from: string, to: string, since: number): Promise<Set<string> | null> {
    const [startHead, endHead] = await Promise.all([this.commitOf(dir, `${from}^1`), this.commitOf(dir, `${to}^1`)]);
    if (startHead === null || endHead === null || startHead === endHead) return null;
    const names = async (args: string[], stdin?: string) =>
      (await this.read(dir, [...args, '--name-only', '-z', '--no-renames', '--no-ext-diff'], {}, stdin)).split('\0');
    const commitPaths = (args: string[], stdin?: string) =>
      names(['-c', 'log.showSignature=false', 'log', ...args, '--format=', '--diff-merges=remerge'], stdin);
    const [recent, ...lists] = await Promise.all([
      this.read(dir, ['rev-list', `--max-age=${since}`, `${startHead}..${endHead}`]).then((out) =>
        out.split('\n').filter(Boolean),
      ),
      names(['diff', startHead, from]),
      names(['diff', endHead, to]),
      commitPaths([`${endHead}..${startHead}`]),
    ]);
    const created = new Set(
      (await this.read(dir, ['log', '--walk-reflogs', 'HEAD', `--since=@${since}`, '--format=%H %gs']).catch(() => ''))
        .split('\n')
        .filter(Boolean)
        .flatMap((line) => {
          const [commit = '', ...subject] = line.split(' ');
          return REF_MOVE.test(subject.join(' ')) ? [] : [commit];
        }),
    );
    const unproven = recent.filter((commit) => !created.has(commit));
    const fetched = new Set<string>();
    for (const commit of unproven) {
      const holders = await this.read(dir, [
        'for-each-ref',
        '--format=%(refname)',
        '--contains',
        commit,
        'refs/remotes',
      ]).catch(() => '');
      if (holders.trim() !== '') fetched.add(commit);
    }
    const own = recent.filter((commit) => !fetched.has(commit));
    const ownPaths = own.length === 0 ? [] : await commitPaths(['--no-walk=unsorted', '--stdin'], `${own.join('\n')}\n`);
    return new Set([...lists.flat(), ...ownPaths].filter((one) => one.length > 0));
  }

  /** The time a checkpoint was taken, in seconds: its commit's committer time. */
  async takenAt(dir: string, commit: string): Promise<number | null> {
    const out = await this.try(dir, ['log', '-1', '--no-show-signature', '--format=%ct', commit]);
    const seconds = Number(out?.trim());
    return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
  }

  /** The patch from `from` to `to`, cut at `PATCH_BYTES`; with `ignoreWhitespace`, whitespace-only edits left out. */
  async patch(
    dir: string,
    from: string,
    to: string,
    ignoreWhitespace = false,
  ): Promise<{ patch: string; truncated: boolean }> {
    const out = await this.read(dir, [
      'diff',
      '--no-color',
      '--no-ext-diff',
      '--no-renames',
      ...(ignoreWhitespace ? ['-w'] : []),
      from,
      to,
    ]);
    if (Buffer.byteLength(out) <= PATCH_BYTES) return { patch: out, truncated: false };
    return { patch: Buffer.from(out).subarray(0, PATCH_BYTES).toString('utf8'), truncated: true };
  }

  /**
   * Puts `dir` back as `commit` holds it: changed and deleted files back, files made since removed, ignored files
   * left. The index goes back to HEAD, so files untracked then are untracked again. HEAD does not move.
   */
  async restore(dir: string, commit: string): Promise<void> {
    const files = await this.read(dir, ['ls-tree', '-r', '--name-only', commit]);
    // An empty checkpoint has nothing for the pathspec to match; the clean alone puts the folder back.
    if (files !== '') await this.read(dir, ['restore', `--source=${commit}`, '--worktree', '--staged', '--', '.']);
    else await this.read(dir, ['read-tree', '--empty']);
    await this.read(dir, ['clean', '-fd', '--', '.']);
    const head = await this.commitOf(dir, 'HEAD');
    if (head === null) await this.read(dir, ['read-tree', '--empty']);
    else await this.read(dir, ['reset', '--quiet', '--', '.']);
  }

  /** Points `to` at the commit `from` points at. */
  async copyRef(dir: string, from: string, to: string): Promise<void> {
    const commit = await this.commitOf(dir, from);
    if (commit !== null) await this.read(dir, ['update-ref', to, commit]);
  }

  async deleteRef(dir: string, ref: string): Promise<void> {
    await this.read(dir, ['update-ref', '-d', ref]);
  }

  /** Deletes every ref under `prefix`. */
  async deleteRefs(dir: string, prefix: string): Promise<void> {
    const refs = (await this.read(dir, ['for-each-ref', '--format=%(refname)', prefix])).split('\n').filter(Boolean);
    for (const ref of refs) await this.read(dir, ['update-ref', '-d', ref]);
  }

  /** Output of a command that must work. Throws with git's first line. */
  private async read(dir: string, args: string[], env: Record<string, string> = {}, stdin?: string): Promise<string> {
    try {
      const { stdout } = await gitPool.run(() => {
        const running = exec(this.bin, [...NO_PROGRAMS, '-C', dir, ...args], {
          encoding: 'utf8',
          maxBuffer: 64 * 1024 * 1024,
          env: { ...process.env, ...env },
        });
        running.child.stdin?.end(stdin ?? '');
        return running;
      });
      return stdout;
    } catch (error) {
      const { stderr } = error as { stderr?: unknown };
      throw new GitFailed(
        typeof stderr === 'string' && stderr.trim() ? (stderr.trim().split('\n')[0] ?? '') : `git ${args[0]} failed`,
      );
    }
  }

  private async try(dir: string, args: string[]): Promise<string | null> {
    return this.read(dir, args).catch(() => null);
  }
}
