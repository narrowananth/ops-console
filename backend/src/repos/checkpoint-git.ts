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

/** HEAD's reflog is read for the turn's own commits only while the turn made at most this many. */
const HEAD_MOVES_SCAN_LIMIT = 200;

type ReflogEntry = { commit: string; fetched: boolean; subject: string };

/** A `%H %gD %gs` line: the commit, the reflog selector, the subject. */
function reflogEntry(line: string): ReflogEntry {
  const [commit = '', selector = '', ...subject] = line.split(' ');
  return { commit, fetched: selector.startsWith('refs/remotes/'), subject: subject.join(' ') };
}

/** A reflog entry that made a commit here, not one that only pointed a ref at a commit made elsewhere. */
const createdHere = (entry: ReflogEntry) => !entry.fetched && !REF_MOVE.test(entry.subject);

/** A turn's patch is cut here; the diff panel reads files one at a time past it. */
export const PATCH_BYTES = 1024 * 1024;

/** Where a Session's checkpoints live in its repository. */
export const checkpointPrefix = (sessionId: string) => `refs/ops-console/checkpoints/${sessionId}/`;
export const checkpointRef = (sessionId: string, ordinal: number) => `${checkpointPrefix(sessionId)}${ordinal}`;
/** Where a Session's checkpoints of an Opened Repo live, in that Repo's repository. */
export const repoCheckpointPrefix = (sessionId: string, repoId: string) =>
  `${checkpointPrefix(sessionId)}repos/${repoId}/`;
export const repoCheckpointRef = (sessionId: string, repoId: string, ordinal: number) =>
  `${repoCheckpointPrefix(sessionId, repoId)}${ordinal}`;

export type ChangedFile = { path: string; additions: number; deletions: number };

/**
 * Snapshots of a folder as commits in hidden refs, and putting a folder back from one (T3 Code's `GitVcsDriver`
 * checkpoints). Nothing here moves a branch, HEAD or the index the operator sees. Tests use real repositories.
 */
export class CheckpointGit {
  /** Whether git has remerge diffs, read once. */
  private remerge: Promise<boolean> | undefined;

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
   * those of commits HEAD left behind, and those of the commits made since `from` was taken that no fetch brought in.
   */
  async authoredPaths(dir: string, from: string, to: string): Promise<Set<string> | null> {
    const heads = await this.lines(dir, [
      'log',
      '--no-walk=unsorted',
      '--format=%ct %P',
      `${from}^{commit}`,
      `${to}^{commit}`,
    ]);
    const [since = '', startHead = ''] = (heads[0] ?? '').split(' ');
    const [, endHead = ''] = (heads[1] ?? '').split(' ');
    if (startHead === '' || endHead === '' || startHead === endHead) return null;
    // Remerge diffs keep a merge's conflict fixes and leave out the clean changes it brought in. Older git gets dense
    // combined diffs, which miss a conflict resolved to one side, so it also keeps every path two parents changed.
    const remerge = await this.remergeDiffs(dir);
    const commitPaths = async (args: string[], stdin?: string) =>
      remerge
        ? this.paths(dir, ['log', ...args, '--format=', '--diff-merges=remerge'], stdin)
        : [
            ...(await this.paths(dir, ['log', ...args, '--format=', '--cc'], stdin)),
            ...(await this.mergeSharedPaths(dir, args, stdin)),
          ];
    const [recent, ...lists] = await Promise.all([
      this.lines(dir, ['rev-list', `--max-age=${since}`, `${startHead}..${endHead}`]),
      this.paths(dir, ['diff', startHead, `${from}^{commit}`]),
      this.paths(dir, ['diff', endHead, `${to}^{commit}`]),
      commitPaths([`${endHead}..${startHead}`]),
    ]);
    // A commit HEAD's reflog shows this repository making is the turn's own, whatever a fetch did since.
    const unproven = new Set(recent);
    if (recent.length > 0 && recent.length <= HEAD_MOVES_SCAN_LIMIT) {
      const moves = await this.lines(dir, [
        'log',
        '--walk-reflogs',
        `--max-count=${HEAD_MOVES_SCAN_LIMIT}`,
        'HEAD',
        `--since=@${since}`,
        '--format=%H %gD %gs',
      ]).catch((): string[] => []);
      for (const entry of moves.map(reflogEntry)) if (createdHere(entry)) unproven.delete(entry.commit);
    }
    // Without readable reflogs every recent commit stays the turn's own.
    const imported =
      unproven.size === 0
        ? new Set<string>()
        : await this.imported(dir, unproven, since, startHead).catch(() => new Set<string>());
    const own = recent.filter((commit) => !imported.has(commit));
    const ownPaths =
      own.length === 0 ? [] : await commitPaths(['--no-walk=unsorted', '--stdin'], `${own.join('\n')}\n`);
    return new Set([...lists.flat(), ...ownPaths].filter((one) => one.length > 0));
  }

  /**
   * The `candidates` a fetch delivered since `since` (seconds) and no reflog shows this repository making (T3 Code's
   * `listImportedCommits`). Only refs holding a candidate are read; a push records commits the repository already had,
   * so it does not count as a fetch.
   */
  private async imported(dir: string, candidates: Set<string>, since: string, startHead: string): Promise<Set<string>> {
    const remotes = await this.holding(dir, candidates, 'refs/remotes');
    if (remotes.length === 0) return new Set();
    const tips = new Set(
      (await this.reflogs(dir, [], remotes, since))
        .filter((entry) => entry.fetched && entry.subject !== 'update by push')
        .map((entry) => entry.commit),
    );
    if (tips.size === 0) return tips;
    const fetched = new Set(
      (
        await this.lines(
          dir,
          ['rev-list', `--max-age=${since}`, '--stdin'],
          `${[...tips, `^${startHead}`].join('\n')}\n`,
        )
      ).filter((commit) => candidates.has(commit)),
    );
    if (fetched.size === 0) return fetched;
    // Fetching another branch can bring back a commit made here and pushed: every worktree's HEAD reflog is read too.
    const local = await this.holding(dir, fetched, 'refs/heads');
    const madeHere = new Set(
      (await this.reflogs(dir, ['--exclude=refs/*', '--all'], local, since))
        .filter(createdHere)
        .map((entry) => entry.commit),
    );
    return new Set([...fetched].filter((commit) => !madeHere.has(commit)));
  }

  /** Refs under `namespace` holding any of `commits`; only the oldest are asked about, as a descendant's holder holds them. */
  private async holding(
    dir: string,
    commits: Set<string>,
    namespace: 'refs/remotes' | 'refs/heads',
  ): Promise<string[]> {
    const roots = (
      await this.lines(dir, ['rev-list', '--no-walk=unsorted', '--parents', '--stdin'], `${[...commits].join('\n')}\n`)
    ).flatMap((line) => {
      const [commit = '', ...parents] = line.split(' ');
      return parents.some((parent) => commits.has(parent)) ? [] : [commit];
    });
    const refs = new Set<string>();
    for (let at = 0; at < roots.length; at += 256) {
      const contains = roots.slice(at, at + 256).flatMap((commit) => ['--contains', commit]);
      for (const ref of await this.lines(dir, ['for-each-ref', '--format=%(refname)', ...contains, namespace])) {
        refs.add(ref);
      }
    }
    return [...refs];
  }

  /** The reflog entries of `refs` since `since`; `--max-age` compares each entry's own time. */
  private async reflogs(dir: string, revisions: string[], refs: string[], since: string): Promise<ReflogEntry[]> {
    const args = [
      'log',
      '--walk-reflogs',
      ...revisions,
      `--max-age=${since}`,
      '--format=%H %gD %gs',
      '--ignore-missing',
    ];
    return (await this.lines(dir, [...args, '--stdin'], `${refs.join('\n')}\n`)).map(reflogEntry);
  }

  /** Whether this git has `--diff-merges=remerge` (2.36 and later). */
  private async remergeDiffs(dir: string): Promise<boolean> {
    this.remerge ??= this.read(dir, ['version']).then((out) => {
      const [major = 0, minor = 0] = (/(\d+)\.(\d+)/.exec(out) ?? []).slice(1).map(Number);
      return major > 2 || (major === 2 && minor >= 36);
    });
    return this.remerge.catch(() => false);
  }

  /** For older git: every path more than one parent of a merge in the range changed since their merge base. */
  private async mergeSharedPaths(dir: string, args: string[], stdin?: string): Promise<string[]> {
    const merges = await this.lines(dir, ['rev-list', '--merges', '--parents', ...args], stdin);
    const shared: string[] = [];
    for (const merge of merges) {
      const parents = merge.split(' ').slice(1);
      const [base] = await this.lines(dir, ['merge-base', '--octopus', ...parents]).catch((): string[] => []);
      if (base === undefined) continue;
      const counts = new Map<string, number>();
      for (const parent of parents) {
        for (const one of new Set(await this.paths(dir, ['diff', base, parent]))) {
          if (one !== '') counts.set(one, (counts.get(one) ?? 0) + 1);
        }
      }
      for (const [one, count] of counts) if (count > 1) shared.push(one);
    }
    return shared;
  }

  /** A command's output lines; signatures off, as they would print into it. */
  private async lines(dir: string, args: string[], stdin?: string): Promise<string[]> {
    return (await this.read(dir, ['-c', 'log.showSignature=false', ...args], {}, stdin)).split('\n').filter(Boolean);
  }

  /** The paths a `diff` or `log` lists, NUL-separated, from the top of the repository. */
  private async paths(dir: string, args: string[], stdin?: string): Promise<string[]> {
    const flags = ['--name-only', '-z', '--no-renames', '--no-ext-diff'];
    const config = ['-c', 'diff.relative=false', '-c', 'log.showSignature=false'];
    return (await this.read(dir, [...config, ...args, ...flags], {}, stdin)).split('\0');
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
      '--no-textconv',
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
        // A git that exits before reading its input closes the pipe; its own exit says how it went.
        running.child.stdin?.on('error', () => {});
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
