import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, mkdir, readFile, readlink, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  DIFF_COMMIT_LIMIT,
  type DiffCommits,
  type DiffRefs,
  DiffSource,
  GitHost,
  gitHostOf,
  type SessionDiff,
  type SessionDiffFile,
  SessionDiffStatus,
} from '@ops-console/shared';
import { execProgram } from '../common/platform';
import { gitPool } from '../common/spawn-pool';
import { maskedStart } from '../secrets/secret-values';
import { type OutputLine, streamProcess } from './stream-process';

const exec = promisify(execFile);

/** Runs `git` through the shared pool, so a burst of reads cannot start dozens of processes. */
const run = (
  bin: string,
  args: string[],
  options: { maxBuffer?: number; env?: NodeJS.ProcessEnv; timeout?: number; signal?: AbortSignal } = {},
) => gitPool.run(() => exec(bin, args, { ...options, encoding: 'utf8' }));

/**
 * Repository settings that make `git` run a program: a hook or `core.fsmonitor`. The daemon runs `git` in folders an
 * agent run wrote in, so it turns both off on every call; `-c` outranks the repository's own config.
 */
export const NO_PROGRAMS = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];

/** A Git action's commit and push run the Repo's own hooks; `core.fsmonitor` stays off. */
const WITH_HOOKS = ['-c', 'core.fsmonitor=false'];

/** A commit whose hooks run longer is given up. */
const COMMIT_TIMEOUT_MS = 15 * 60_000;
/** A push gets longer: a `pre-push` hook may run a Repo's whole test suite. */
const PUSH_TIMEOUT_MS = 60 * 60_000;

/** The commit hooks git starts on `git commit`, in the order it starts them. */
export const COMMIT_HOOKS = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit'] as const;

/** How a push runs the Repo's `pre-push` hook: the approved digest, its environment and where its lines go. */
export type PushHooks = { digest: string; env: NodeJS.ProcessEnv; onLine?: (line: OutputLine) => void };

/** Lines a file's diff keeps; a lockfile's thousands are cut, with the file marked truncated. */
const DIFF_LINES = 3000;
/** Untracked files read into a diff; past this, a build folder git does not ignore would flood it. */
const UNTRACKED_FILES = 200;
/** An untracked file bigger than this shows as a file without its lines. */
const UNTRACKED_BYTES = 512 * 1024;
/** The hash of git's empty tree: what a diff of a root commit, or of a repository with no commit, starts from. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
/** A commit subject longer than this is cut, as T3 Code cuts it. */
const SUBJECT_CHARS = 300;
/** A fetch that takes longer is given up: a hung `ssh` must not stall a run, which reads the last fetched commit. */
const FETCH_TIMEOUT_MS = 8000;
/** Submodules clone from their own remotes; a large set takes a while, a hung one does not hold the Session forever. */
const SUBMODULE_TIMEOUT_MS = 10 * 60_000;
/** A fetch of the same ref this recent stands for a new one, for callers that do not need the very newest commit. */
const FETCH_REUSE_MS = 30_000;

/** A clone that takes longer is given up. */
const CLONE_TIMEOUT_MS = 10 * 60_000;

export const GIT = Symbol('GIT');

export class GitFailed extends Error {}

/** Refuses a name git would read as an option: a branch on origin can be called `-f` or `-m`. */
function notAnOption(name: string): string {
  if (name.startsWith('-')) throw new GitFailed(`the name ${name} starts with a dash, which git reads as an option`);
  return name;
}

/** The remote branch has commits the push does not. */
export class BranchMoved extends GitFailed {
  constructor(branch: string) {
    super(`${branch} moved on the remote`);
  }
}

/** A Repo hook, or git itself on a Git action's commit or push, refused; the message is its last lines. */
export class HookFailed extends GitFailed {}

/** The `pre-push` hook on disk is not the one the operator approved. */
export class PushHooksChanged extends GitFailed {}

/** The branch moved on the remote and rebasing onto it conflicts. The rebase was aborted and the branch is as it was. */
export class RebaseConflict extends BranchMoved {}

/** Reverting a commit conflicts with what came after it on the branch. The revert was undone. */
export class RevertConflict extends GitFailed {}

/**
 * Where a job reads the code: a branch at a commit. `fetched` is false when origin could not be reached and the
 * Repo's local branch stands in; `error` is then why, and the code may be behind origin.
 */
export type CodeBase = { branch: string; ref: string; sha: string; fetched: boolean; error: string | null };

/** The step a job shows for where its code comes from. */
export function codeBaseStep(base: CodeBase): string {
  const at = `${base.ref} at ${base.sha.slice(0, 7)}`;
  return base.fetched
    ? `Code: ${at}, fetched from origin`
    : `Code: ${at}, local; could not fetch from origin (${base.error ?? 'no reason given'}), so it may be behind`;
}

/** A worktree as `git worktree list` names it; `branch` is null on a detached HEAD. */
export type GitWorktree = { path: string; head: string; branch: string | null };

/** Reads from a local git repository. Tests use real repositories in temporary folders. */
export class Git {
  /** Fetches by repository and ref: callers that ask at once share one process. */
  private readonly fetches = new Map<string, { at: number; running: boolean; done: Promise<void> }>();

  constructor(private readonly bin = 'git') {}

  /** The top folder of the repository holding `dir`, or `null` when it is not inside one or does not exist. */
  async topFolder(dir: string): Promise<string | null> {
    const out = await this.try(dir, ['rev-parse', '--show-toplevel']);
    return out === null ? null : realpath(out.trim());
  }

  /** The current branch; a detached HEAD reads as the short commit. */
  async currentBranch(dir: string): Promise<string | null> {
    const branch = await this.try(dir, ['symbolic-ref', '--short', '-q', 'HEAD']);
    if (branch?.trim()) return branch.trim();
    const sha = await this.try(dir, ['rev-parse', '--short', 'HEAD']);
    return sha?.trim() || null;
  }

  /** The branch checked out; null on a detached HEAD or outside a repository. */
  async branchName(dir: string): Promise<string | null> {
    return (await this.try(dir, ['symbolic-ref', '--short', '-q', 'HEAD']))?.trim() || null;
  }

  /**
   * Everything the worktree `dir` changes against where it forked from its base: its commits, and its staged, unstaged
   * and untracked files (the Diff panel's Changes). The base is `base` when given, else the default branch, on origin
   * when origin has it. `branch` names the changes while `dir` is on a detached HEAD. `fallback` is the default branch
   * when origin names none.
   */
  async changes(
    dir: string,
    fallback: string,
    branch: string | null,
    options: { base?: string | null; ignoreWhitespace?: boolean } = {},
  ): Promise<SessionDiff> {
    const [head, current] = await Promise.all([this.commitOf(dir, 'HEAD'), this.branchName(dir)]);
    let base: string | null;
    if (options.base) {
      if ((await this.commitOf(dir, options.base)) === null) {
        throw new GitFailed(`no ref ${options.base} in this repository`);
      }
      base = options.base;
    } else base = await this.automaticBase(dir, fallback);
    const fork = base && head ? ((await this.try(dir, ['merge-base', base, head]))?.trim() ?? head) : head;
    const files = await this.workingTreeDiff(dir, fork, options.ignoreWhitespace ?? false);
    return diffOf(files, {
      branch: current ?? branch,
      base: fork ? (base ?? branch) : null,
      source: DiffSource.Branch,
    });
  }

  /** The working tree against HEAD, untracked files included (the Diff panel's Uncommitted). */
  async uncommitted(dir: string, options: { ignoreWhitespace?: boolean } = {}): Promise<SessionDiff> {
    const [head, current] = await Promise.all([this.commitOf(dir, 'HEAD'), this.currentBranch(dir)]);
    // A repository with no commit yet compares with the empty tree: every file is new.
    const files = await this.workingTreeDiff(dir, head ?? EMPTY_TREE, options.ignoreWhitespace ?? false);
    return diffOf(files, { branch: current, base: head ? 'HEAD' : null, source: DiffSource.Uncommitted });
  }

  /** One commit against its first parent; a root commit against the empty tree (the Diff panel's Commits). */
  async commitDiff(dir: string, sha: string, options: { ignoreWhitespace?: boolean } = {}): Promise<SessionDiff> {
    const commit = await this.commitOf(dir, sha);
    if (commit === null) throw new GitFailed(`no commit ${sha} in this repository`);
    const [parent, subject, current] = await Promise.all([
      this.commitOf(dir, `${commit}^1`),
      this.read(dir, ['log', '-1', '--no-show-signature', '--format=%s', commit]),
      this.currentBranch(dir),
    ]);
    const diff = await this.read(dir, [
      '-c',
      'core.quotePath=false',
      'diff',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '-M',
      ...(options.ignoreWhitespace ? ['-w'] : []),
      parent ?? EMPTY_TREE,
      commit,
    ]);
    return diffOf(parseDiff(diff), {
      branch: current,
      base: parent ? parent.slice(0, 7) : null,
      source: DiffSource.Commit,
      commit: { sha: commit, subject: subject.trim() },
    });
  }

  /**
   * The branch's own commits since it forked from `base` (the automatic base when null), newest first, at most
   * `DIFF_COMMIT_LIMIT` (T3 Code's `getReviewBranchCommits`).
   */
  async branchCommits(dir: string, fallback: string, base: string | null): Promise<DiffCommits> {
    const head = await this.commitOf(dir, 'HEAD');
    const against = base ?? (await this.automaticBase(dir, fallback));
    if (head === null) return { base: against, commits: [], truncated: false };
    const fork = against ? ((await this.try(dir, ['merge-base', against, head]))?.trim() ?? null) : null;
    const out = await this.read(dir, [
      'log',
      '-z',
      '--no-notes',
      '--no-show-signature',
      '--encoding=UTF-8',
      '--format=%H%x00%s%x00%cI',
      `--max-count=${DIFF_COMMIT_LIMIT + 1}`,
      fork ? `${fork}..HEAD` : 'HEAD',
    ]);
    const fields = out.split('\0');
    const commits: DiffCommits['commits'] = [];
    for (let at = 0; at + 2 < fields.length; at += 3) {
      const sha = (fields[at] ?? '').replace(/^\n/, '');
      if (!/^[0-9a-f]{40,64}$/i.test(sha)) break;
      const subject = fields[at + 1] ?? '';
      commits.push({
        sha,
        subject: subject.length > SUBJECT_CHARS ? `${maskedStart(subject, SUBJECT_CHARS - 1)}…` : subject,
        committed_at: fields[at + 2] ?? '',
      });
    }
    return {
      base: against,
      commits: commits.slice(0, DIFF_COMMIT_LIMIT),
      truncated: commits.length > DIFF_COMMIT_LIMIT,
    };
  }

  /** What Changes can compare with: every local branch and `origin` branch, by name, and the one it picks itself. */
  async baseRefs(dir: string, fallback: string): Promise<DiffRefs> {
    const [out, automatic, head] = await Promise.all([
      this.try(dir, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes/origin']),
      this.automaticBase(dir, fallback),
      this.branchName(dir),
    ]);
    const byLabel = new Map<string, DiffRefs['choices'][number]>();
    for (const ref of (out ?? '').split('\n').filter(Boolean)) {
      const local = ref.startsWith('refs/heads/');
      const label = local ? ref.slice('refs/heads/'.length) : ref.slice('refs/remotes/origin/'.length);
      if (label === 'HEAD') continue;
      const choice = byLabel.get(label) ?? { label, local: null, remote: null };
      if (local) choice.local = label;
      else choice.remote = `origin/${label}`;
      byLabel.set(label, choice);
    }
    const choices = [...byLabel.values()].sort((a, b) => a.label.localeCompare(b.label));
    return { automatic, head, choices };
  }

  /** The default branch on origin when origin has it, else the local one; null when neither has a commit. */
  private async automaticBase(dir: string, fallback: string): Promise<string | null> {
    const named = await this.try(dir, ['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD']);
    const main = named?.trim() ? named.trim().replace(/^origin\//, '') : fallback;
    const [remote, local] = await Promise.all([
      this.commitOf(dir, `refs/remotes/origin/${main}`),
      this.commitOf(dir, `refs/heads/${main}`),
    ]);
    return remote ? `origin/${main}` : local ? main : null;
  }

  /** The working tree, untracked files included, against `from`, sorted by path; with no `from`, untracked files only. */
  private async workingTreeDiff(
    dir: string,
    from: string | null,
    ignoreWhitespace: boolean,
  ): Promise<SessionDiffFile[]> {
    const [diff, untracked] = await Promise.all([
      from
        ? this.try(dir, [
            '-c',
            'core.quotePath=false',
            'diff',
            '--no-color',
            '--no-ext-diff',
            '--no-textconv',
            '-M',
            ...(ignoreWhitespace ? ['-w'] : []),
            from,
          ])
        : Promise.resolve(null),
      this.try(dir, ['-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard', '-z']),
    ]);
    const others = await Promise.all(
      (untracked ?? '')
        .split('\0')
        .filter(Boolean)
        .slice(0, UNTRACKED_FILES)
        .map((name) => untrackedFile(path.join(dir, name), name)),
    );
    const files: SessionDiffFile[] = [...(from ? parseDiff(diff ?? '') : []), ...others];
    return files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  /** `origin/HEAD` when set, else the current branch. */
  async defaultBranch(dir: string): Promise<string | null> {
    const head = await this.try(dir, ['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD']);
    if (head?.trim()) return head.trim().replace(/^origin\//, '');
    return this.currentBranch(dir);
  }

  async originUrl(dir: string): Promise<string | null> {
    const url = await this.try(dir, ['remote', 'get-url', 'origin']);
    return url?.trim() || null;
  }

  /** Whether `dir` has uncommitted changes. Throws when git cannot read the status: a failed read is not a clean tree. */
  async isDirty(dir: string): Promise<boolean> {
    return (await this.status(dir)).dirty;
  }

  /**
   * The checked-out branch (a detached HEAD reads as the short commit) and whether the work tree has changes, in one
   * `git status`. `--no-optional-locks` keeps a read from taking the index lock a run's own `git` may hold. Throws with
   * git's first line when git cannot read it.
   */
  async status(dir: string): Promise<{ branch: string | null; dirty: boolean }> {
    const out = await this.read(dir, ['--no-optional-locks', 'status', '--porcelain=v2', '--branch']);
    let head: string | null = null;
    let oid: string | null = null;
    let dirty = false;
    for (const line of out.split('\n')) {
      if (line.startsWith('# branch.head ')) head = line.slice('# branch.head '.length);
      else if (line.startsWith('# branch.oid ')) oid = line.slice('# branch.oid '.length);
      else if (line !== '' && !line.startsWith('#')) dirty = true;
    }
    const branch = head === '(detached)' ? (oid && oid !== '(initial)' ? oid.slice(0, 7) : null) : head;
    return { branch, dirty };
  }

  /** Local branches by most recent commit. */
  async branches(dir: string): Promise<{ name: string; current: boolean }[]> {
    const out = await this.try(dir, [
      'for-each-ref',
      '--sort=-committerdate',
      '--format=%(HEAD)\t%(refname:short)',
      'refs/heads',
    ]);
    return (out ?? '')
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [head = '', name = ''] = line.split('\t');
        return { name, current: head === '*' };
      });
  }

  /** Branches only origin has, by most recent commit, as last fetched. A branch the Repo also has locally is not listed. */
  async remoteOnlyBranches(dir: string): Promise<string[]> {
    const local = new Set((await this.branches(dir)).map((branch) => branch.name));
    const out = await this.try(dir, [
      'for-each-ref',
      '--sort=-committerdate',
      '--format=%(refname)',
      'refs/remotes/origin',
    ]);
    return (out ?? '')
      .split('\n')
      .map((ref) => ref.replace(/^refs\/remotes\/origin\//, ''))
      .filter((name) => name !== '' && name !== 'HEAD' && !local.has(name));
  }

  /** Fetches every branch of origin and drops the ones it deleted. Never throws; a slow or missing remote is skipped. */
  async refreshRemote(dir: string): Promise<void> {
    try {
      await run(this.bin, [...NO_PROGRAMS, '-C', dir, 'fetch', '--quiet', '--prune', 'origin'], {
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        timeout: 8000,
      });
    } catch {
      // The branches as last fetched stand.
    }
  }

  /** Makes local branch `branch` at `ref`, which may be a remote ref. Throws with git's first line when git refuses. */
  async createBranch(dir: string, branch: string, ref: string): Promise<void> {
    await this.must(dir, ['branch', '--quiet', '--no-track', notAnOption(branch), notAnOption(ref)]);
  }

  /** The files git knows in `dir`: tracked, plus untracked ones no ignore rule hides. Paths are relative to `dir`. */
  async files(dir: string): Promise<string[]> {
    const out = await this.try(dir, [
      '-c',
      'core.quotePath=false',
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '-z',
    ]);
    return [...new Set((out ?? '').split('\0').filter(Boolean))];
  }

  /**
   * The lines of `dir`'s files that hold `pattern`: tracked files and untracked ones no ignore rule hides, binary files
   * left out. Any case unless `caseSensitive`; the text as written unless `regex`, a POSIX extended expression. At
   * most `perFile` lines a file. Empty when nothing matches or git refuses.
   */
  async grep(
    dir: string,
    pattern: string,
    perFile: number,
    options: { caseSensitive?: boolean; wholeWord?: boolean; regex?: boolean } = {},
  ): Promise<{ path: string; line: number; column: number; text: string }[]> {
    const out = await this.try(dir, [
      '-c',
      'core.quotePath=false',
      'grep',
      '-z',
      '-n',
      '--column',
      '-I',
      options.regex ? '-E' : '-F',
      ...(options.caseSensitive ? [] : ['-i']),
      ...(options.wholeWord ? ['-w'] : []),
      '--untracked',
      '--no-color',
      '-m',
      String(perFile),
      '-e',
      pattern,
    ]);
    return (out ?? '').split('\n').flatMap((row) => {
      const [path, line, column, ...text] = row.split('\0');
      if (!path || !line || !column) return [];
      return [{ path, line: Number(line), column: Number(column), text: text.join('\0') }];
    });
  }

  /**
   * The tracked files of `dir` that hold `literal` as written, with tests, specs, docs and lockfiles left out: where
   * a Route's path is served, not where it is called or described. Empty when nothing matches or git refuses.
   */
  async filesHolding(dir: string, literal: string): Promise<string[]> {
    try {
      const { stdout } = await run(
        this.bin,
        [
          ...NO_PROGRAMS,
          '-C',
          dir,
          'grep',
          '-l',
          '-F',
          '-I',
          '--no-color',
          '-e',
          literal,
          '--',
          '.',
          ':(exclude,glob)**/*test*',
          ':(exclude,glob)**/*spec*',
          ':(exclude,glob)**/__tests__/**',
          ':(exclude,glob)**/*.md',
          ':(exclude,glob)**/*.lock',
          ':(exclude,glob)**/package-lock.json',
          ':(exclude,glob)**/node_modules/**',
          ':(exclude,glob)**/dist/**',
        ],
        { maxBuffer: 1024 * 1024, timeout: 10_000 },
      );
      return stdout.split('\n').filter(Boolean);
    } catch {
      return [];
    }
  }

  /**
   * Clones `url` into `dir`, which must be empty or missing, and makes any missing folder above it. Throws with git's
   * first line when it refuses, and with "Cancelled" when `signal` aborts: git then removes the folder it made.
   */
  async clone(
    url: string,
    dir: string,
    signal?: AbortSignal,
    progress?: (phase: string, percent: number) => void,
  ): Promise<void> {
    const done = await streamProcess(this.bin, [...NO_PROGRAMS, 'clone', '--progress', '--', url, dir], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        // No prompt for a password: a clone the operator's git cannot do alone fails instead of hanging.
        GIT_TERMINAL_PROMPT: '0',
        // Nor for an ssh passphrase or an unknown host key, unless the operator set their own ssh command.
        GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes',
      },
      timeout: CLONE_TIMEOUT_MS,
      signal,
      onLine: ({ text }) => {
        const step = /^(?:remote: )?([A-Za-z ]+):\s+(\d{1,3})%/.exec(text);
        if (step && progress) progress(step[1] ?? '', Math.min(100, Number(step[2])));
      },
    });
    if (signal?.aborted) {
      await rm(dir, { recursive: true, force: true });
      throw new GitFailed('Cancelled');
    }
    if (done.code !== 0) {
      const last = done.tail.filter((line) => !/^(?:remote: )?[A-Za-z ]+:\s+\d{1,3}%/.test(line)).at(-1);
      throw new GitFailed(done.timedOut ? 'git clone timed out' : (last ?? ''));
    }
  }

  /** Moves the checkout's branch forward to `ref` when that is a fast-forward. Throws with git's first line. */
  async fastForwardTo(dir: string, ref: string): Promise<void> {
    await this.must(dir, ['merge', '--ff-only', '--quiet', ref]);
  }

  /**
   * Makes `dir` a new repository on `main` holding `files`, in one first commit by the operator's own git identity.
   * Throws with git's first line when it refuses, such as when no identity is set.
   */
  async createRepository(dir: string, files: Record<string, string>): Promise<void> {
    await mkdir(dir, { recursive: true });
    await this.must(dir, ['init', '--quiet', '-b', 'main']);
    for (const [name, text] of Object.entries(files)) await writeFile(path.join(dir, name), text);
    await this.must(dir, ['add', '--', ...Object.keys(files)]);
    await this.must(dir, ['commit', '--quiet', '-m', 'Initial commit']);
  }

  /**
   * Makes a private GitHub repository named `name` for `dir` with the operator's `gh` login, sets it as `origin` and
   * pushes. Throws with `gh`'s last line when it refuses.
   */
  async publishToGithub(dir: string, name: string): Promise<void> {
    try {
      // Through `execProgram`: a `gh` that scoop or npm put on Windows as a `.cmd` starts too.
      await execProgram('gh', ['repo', 'create', name, '--private', '--source', dir, '--remote', 'origin', '--push'], {
        maxBuffer: 10 * 1024 * 1024,
        timeout: CLONE_TIMEOUT_MS,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      });
    } catch (error) {
      const { stderr } = error as { stderr?: unknown };
      throw new GitFailed(typeof stderr === 'string' ? (stderr.trim().split('\n').at(-1) ?? '') : '');
    }
  }

  /** Deletes a local branch, merged or not; its commits stay in the reflog. Throws when git refuses. */
  async deleteBranch(dir: string, branch: string): Promise<void> {
    await this.must(dir, ['branch', '-D', notAnOption(branch)]);
  }

  /** Puts uncommitted changes, untracked files included, on the stash. Throws when git refuses. */
  async stash(dir: string, message: string): Promise<void> {
    await this.must(dir, ['stash', 'push', '--include-untracked', '-m', message]);
  }

  /**
   * Checks out an existing branch, or makes `branch` first: from `from` when given, else from the current one. `shared`
   * takes a branch another worktree has checked out. Throws when git refuses, also a name that is a file and no branch.
   */
  async checkout(dir: string, branch: string, create: boolean, from?: string, shared = false): Promise<void> {
    await this.must(
      dir,
      create
        ? ['checkout', '-b', notAnOption(branch), ...(from ? [notAnOption(from)] : [])]
        : ['checkout', ...(shared ? ['--ignore-other-worktrees'] : []), notAnOption(branch), '--'],
    );
  }

  /**
   * The first of `names` origin has, fetched now. When none can be fetched, the first one the Repo has locally, with
   * the fetch's error. Throws when no name is on origin or in the Repo.
   */
  async codeBase(dir: string, names: string[], reuse = false): Promise<CodeBase> {
    let error: string | null = null;
    for (const branch of names) {
      try {
        await this.fetchOnce(dir, branchKey(branch), [branchSpec(branch)], reuse);
        const sha = await this.commitOf(dir, `refs/remotes/origin/${branch}`);
        if (sha) return { branch, ref: `origin/${branch}`, sha, fetched: true, error: null };
      } catch (failed) {
        error ??= failed instanceof GitFailed && failed.message ? failed.message : 'git fetch failed';
      }
    }
    for (const branch of names) {
      const sha = await this.commitOf(dir, `refs/heads/${branch}`);
      if (sha) return { branch, ref: branch, sha, fetched: false, error };
    }
    throw new GitFailed(`none of ${names.join(', ')} is on origin or in the Repo${error ? ` (${error})` : ''}`);
  }

  /** Like `codeBase`, without asking origin: the first of `names` as last fetched, else the Repo's own branch. */
  async codeBaseKept(dir: string, names: string[]): Promise<CodeBase> {
    for (const branch of names) {
      const sha = await this.commitOf(dir, `refs/remotes/origin/${branch}`);
      if (sha) return { branch, ref: `origin/${branch}`, sha, fetched: false, error: null };
    }
    for (const branch of names) {
      const sha = await this.commitOf(dir, `refs/heads/${branch}`);
      if (sha) return { branch, ref: branch, sha, fetched: false, error: null };
    }
    throw new GitFailed(`none of ${names.join(', ')} is on origin or in the Repo`);
  }

  private async commitOf(dir: string, ref: string): Promise<string | null> {
    return (await this.try(dir, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]))?.trim() || null;
  }

  /** A detached worktree of `repo` at `ref`, in `dir`. Throws with git's first line when it refuses. */
  async addWorktree(repo: string, dir: string, ref: string): Promise<void> {
    await this.must(repo, ['worktree', 'add', '--detach', '--quiet', dir, notAnOption(ref)]);
  }

  /**
   * A worktree of `repo` in `dir` for a Session: `branch` checked out, or, with `branch` null, a detached HEAD at `ref`.
   * `shared` lets it take a branch another worktree has checked out. Throws with git's first line when git refuses.
   */
  async addSessionWorktree(
    repo: string,
    dir: string,
    branch: string | null,
    ref: string,
    shared = false,
    options: { sparsePatterns?: string[] | null } = {},
  ): Promise<void> {
    const sparse = options.sparsePatterns ?? null;
    await this.must(repo, [
      'worktree',
      'add',
      '--quiet',
      ...(sparse === null ? [] : ['--no-checkout']),
      ...(shared ? ['--force'] : []),
      ...(branch === null ? ['--detach', dir, notAnOption(ref)] : [dir, notAnOption(branch)]),
    ]);
    if (sparse === null) return;
    try {
      // The first sparse checkout in a repository turns on `extensions.worktreeConfig`, so the patterns stay this worktree's.
      await this.must(dir, ['sparse-checkout', 'set', '--no-cone', '--', ...sparse]);
      await this.must(dir, ['checkout', '--quiet']);
    } catch (error) {
      // A worktree without its files is no use.
      await this.removeWorktree(dir);
      throw error;
    }
  }

  /** The text of `file` at `ref` in `repo`; null when the ref does not hold it. */
  async showFile(repo: string, ref: string, file: string): Promise<string | null> {
    return this.try(repo, ['cat-file', 'blob', `${ref}:${file}`]);
  }

  /** Whether the worktree's HEAD declares submodules: sparse patterns can leave `.gitmodules` out of the folder. */
  async declaresSubmodules(dir: string): Promise<boolean> {
    return (await this.try(dir, ['cat-file', '-e', 'HEAD:.gitmodules'])) !== null;
  }

  /** Checks out the worktree's submodules, the nested ones too. Throws with git's first line. */
  async updateSubmodules(dir: string): Promise<void> {
    await this.must(
      dir,
      ['submodule', 'update', '--init', '--recursive'],
      { GIT_TERMINAL_PROMPT: '0' },
      SUBMODULE_TIMEOUT_MS,
    );
  }

  /** The repository's shared git folder, as an absolute real path; null when `dir` is no repository. */
  async commonDir(dir: string): Promise<string | null> {
    const common = (await this.try(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']))?.trim();
    return common ? realpath(common).catch(() => common) : null;
  }

  /** The folder of the worktree that has `branch` checked out, the repository's own folder included; null when none has. */
  async worktreeOf(repo: string, branch: string): Promise<string | null> {
    const list = (await this.try(repo, ['worktree', 'list', '--porcelain'])) ?? '';
    for (const block of list.split('\n\n')) {
      const folder = /^worktree (.+)$/m.exec(block)?.[1];
      if (
        folder &&
        new RegExp(`^branch refs/heads/${branch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm').test(block)
      ) {
        return realpath(folder).catch(() => folder);
      }
    }
    return null;
  }

  /** Moves `dir` to `ref` with a detached HEAD, leaving every branch as it is. Throws with git's first line. */
  async checkoutDetached(dir: string, ref: string): Promise<void> {
    await this.must(dir, ['checkout', '--quiet', '--detach', notAnOption(ref)]);
  }

  /** Fetches `branch` from `origin`, and moves a clean `dir` forward to it when that is a fast-forward. Never throws. */
  async pull(dir: string, branch: string, reuse = false): Promise<void> {
    try {
      await this.remoteHead(dir, branch, reuse);
    } catch {
      return;
    }
    const checkedOut = await this.branchName(dir);
    if (checkedOut === null || checkedOut === branch) {
      await this.try(dir, ['merge', '--ff-only', '--quiet', `refs/remotes/origin/${branch}`]);
    }
  }

  /**
   * Checks a scratch copy is still the worktree `addWorktree` made: its `.git` is a file that names a folder under
   * `repo`'s own `worktrees`. A run that rewrote it would point the daemon's `git` at a repository of its own. Throws
   * `GitFailed` when it differs.
   */
  async requireWorktree(dir: string, repo: string): Promise<void> {
    const changed = new GitFailed('the scratch copy was changed outside the console');
    const gitFile = path.join(dir, '.git');
    try {
      if (!(await lstat(gitFile)).isFile()) throw changed;
      const named = /^gitdir:\s*(.+?)\s*$/m.exec(await readFile(gitFile, 'utf8'))?.[1];
      const common = (await this.try(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']))?.trim();
      if (!named || !common) throw changed;
      const admin = await realpath(path.resolve(dir, named));
      const worktrees = path.join(await realpath(common), 'worktrees') + path.sep;
      if (!admin.startsWith(worktrees)) throw changed;
    } catch (error) {
      throw error instanceof GitFailed ? error : changed;
    }
  }

  /**
   * Removes a worktree folder and the record its repository keeps of it. The folder is first renamed aside, so a
   * removal cut short leaves a hidden folder to sweep rather than a half-deleted worktree in place.
   */
  async removeWorktree(dir: string): Promise<void> {
    const common = (await this.try(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']))?.trim();
    const aside = await moveAside(dir);
    if (aside !== null && common) await this.try(common, ['worktree', 'prune']);
    await rm(aside ?? dir, { recursive: true, force: true });
    if (aside === null && common) await this.try(common, ['worktree', 'prune']);
  }

  /** The worktrees `repo` lists, its own folder first. Throws with git's first line. */
  async worktrees(repo: string): Promise<GitWorktree[]> {
    const out = await this.read(repo, ['worktree', 'list', '--porcelain']);
    const found: GitWorktree[] = [];
    for (const block of out.split('\n\n')) {
      const field = (name: string) =>
        block
          .split('\n')
          .find((line) => line.startsWith(`${name} `))
          ?.slice(name.length + 1) ?? null;
      const dir = field('worktree');
      const head = field('HEAD');
      if (dir === null || head === null) continue;
      found.push({ path: dir, head, branch: field('branch')?.replace(/^refs\/heads\//, '') ?? null });
    }
    return found;
  }

  /** Whether `ancestor` is in the history of `ref`; false when either is unknown. */
  async isAncestor(dir: string, ancestor: string, ref: string): Promise<boolean> {
    return (await this.try(dir, ['merge-base', '--is-ancestor', ancestor, ref])) !== null;
  }

  /** Whether a local or remote branch holds `sha`. */
  async branchHolds(dir: string, sha: string): Promise<boolean> {
    const out = await this.try(dir, ['for-each-ref', '--count=1', '--contains', sha, 'refs/heads', 'refs/remotes']);
    return out !== null && out.trim() !== '';
  }

  /** When the worktree last changed, in ms: staging or committing touches the index, so both count. */
  async changedAt(dir: string): Promise<number> {
    const committed = Number((await this.try(dir, ['log', '-1', '--format=%ct', 'HEAD']))?.trim()) * 1000 || 0;
    const index = (await this.try(dir, ['rev-parse', '--path-format=absolute', '--git-path', 'index']))?.trim();
    const indexed = index ? ((await stat(index).catch(() => null))?.mtimeMs ?? 0) : 0;
    return Math.max(committed, indexed);
  }

  /**
   * `git worktree remove` without `--force`: git refuses a worktree with changes, and deletes its ignored files with it.
   * The branch stays. Throws `GitFailed` with git's first line when it refuses.
   */
  async removeCleanWorktree(repo: string, dir: string): Promise<void> {
    await this.must(repo, ['worktree', 'remove', dir]);
  }

  /** Whether `origin` has `branch`: null when origin could not be asked (offline, refused, timed out). */
  async originHasBranch(dir: string, branch: string): Promise<boolean | null> {
    try {
      await run(this.bin, [...NO_PROGRAMS, '-C', dir, 'ls-remote', '--exit-code', '--heads', 'origin', branch], {
        timeout: FETCH_TIMEOUT_MS,
      });
      return true;
    } catch (error) {
      // `--exit-code` exits 2 when origin answered and has no such ref.
      return (error as { code?: unknown }).code === 2 ? false : null;
    }
  }

  /** Fetches `branch` from `origin` and makes it a local branch tracking it. Throws with git's first line. */
  async trackBranch(dir: string, branch: string, reuse = false): Promise<void> {
    await this.fetchOnce(dir, branchKey(branch), [branchSpec(branch)], reuse);
    await this.must(dir, ['branch', '--quiet', '--track', notAnOption(branch), `origin/${branch}`]);
  }

  /** Fetches `branch` from `origin` into `origin/<branch>` and gives the commit it is at. Throws with git's first line. */
  async remoteHead(dir: string, branch: string, reuse = false): Promise<string> {
    await this.fetchOnce(dir, branchKey(branch), [branchSpec(branch)], reuse);
    const sha = (await this.try(dir, ['rev-parse', `refs/remotes/origin/${branch}`]))?.trim();
    if (!sha) throw new GitFailed(`no origin/${branch}`);
    return sha;
  }

  /**
   * Fetches every branch of `branches` from `origin` into `origin/<branch>` in one `git fetch`, and gives each one's
   * commit. Throws with git's first line when any is missing on origin.
   */
  async remoteHeads(dir: string, branches: string[], reuse = false): Promise<Map<string, string>> {
    const unique = [...new Set(branches)];
    await this.fetchOnce(dir, `branches:${[...unique].sort().join('\0')}`, unique.map(branchSpec), reuse);
    const heads = new Map<string, string>();
    for (const branch of unique) {
      const sha = (await this.try(dir, ['rev-parse', `refs/remotes/origin/${branch}`]))?.trim();
      if (!sha) throw new GitFailed(`no origin/${branch}`);
      heads.set(branch, sha);
    }
    return heads;
  }

  /** Fetches `ref` from `origin` into no branch, so its commits are in the repository. Throws with git's first line. */
  async fetchRef(dir: string, ref: string, reuse = false): Promise<void> {
    await this.fetchOnce(dir, `ref:${ref}`, [ref], reuse);
  }

  /**
   * What commit `to` changes against `from`, both in `dir`; `from` null compares with `to`'s first parent (a root commit
   * with the empty tree). For a pull request's one commit, or its head against the commit the operator last reviewed.
   */
  async rangeDiff(
    dir: string,
    from: string | null,
    to: string,
    options: { ignoreWhitespace?: boolean } = {},
  ): Promise<SessionDiffFile[]> {
    const end = await this.commitOf(dir, to);
    if (end === null) throw new GitFailed(`no commit ${to} in this repository`);
    const start =
      from === null ? ((await this.commitOf(dir, `${end}^1`)) ?? EMPTY_TREE) : await this.commitOf(dir, from);
    if (start === null) throw new GitFailed(`no commit ${from} in this repository`);
    const diff = await this.read(dir, [
      '-c',
      'core.quotePath=false',
      'diff',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '-M',
      ...(options.ignoreWhitespace ? ['-w'] : []),
      start,
      end,
    ]);
    return parseDiff(diff);
  }

  /**
   * Commits, in the worktree `dir`, a revert of `sha`: a merge commit against its first parent. A revert that conflicts
   * is undone and throws `RevertConflict`. Returns the new commit.
   */
  async revert(dir: string, sha: string, message: string): Promise<string> {
    const parents = (await this.read(dir, ['rev-list', '--parents', '-n', '1', sha])).trim().split(' ').length - 1;
    const identity = await this.identityArgs(dir);
    try {
      await this.must(dir, [
        ...identity,
        'revert',
        '--no-edit',
        '--no-commit',
        ...(parents > 1 ? ['-m', '1'] : []),
        sha,
      ]);
    } catch (error) {
      await this.try(dir, ['revert', '--abort']);
      if (error instanceof GitFailed && /could not revert|conflict/i.test(error.message))
        throw new RevertConflict(`reverting ${sha.slice(0, 7)} conflicts with later commits`);
      throw error;
    }
    await this.must(dir, [...identity, 'commit', '--quiet', '-m', message]);
    return (await this.read(dir, ['rev-parse', 'HEAD'])).trim();
  }

  /** The full message of every commit `to` has that `from` lacks, oldest first, at most 100; empty when git cannot tell. */
  async messagesBetween(dir: string, from: string, to: string): Promise<string[]> {
    const out = await this.try(dir, ['log', '--reverse', '--max-count=100', '--format=%B%x1e', `${from}..${to}`]);
    return (out ?? '')
      .split('\x1e')
      .map((entry) => entry.trim())
      .filter((entry) => entry !== '');
  }

  /** `-c user.name=… -c user.email=…` when the repository names nobody, so a commit the console makes still lands. */
  private async identityArgs(dir: string): Promise<string[]> {
    const [name, email] = await Promise.all([
      this.try(dir, ['config', 'user.name']),
      this.try(dir, ['config', 'user.email']),
    ]);
    return [
      ...(name?.trim() ? [] : ['-c', 'user.name=Ops Console']),
      ...(email?.trim() ? [] : ['-c', 'user.email=ops-console@localhost']),
    ];
  }

  /** Whether `sha` is a commit the repository has. */
  async hasCommit(dir: string, sha: string): Promise<boolean> {
    return (await this.commitOf(dir, sha)) !== null;
  }

  /**
   * The files that conflict when `head` merges into `base`, empty for a clean merge, worked out by `git merge-tree`
   * without touching a branch or the work tree. Null when git cannot tell: an old git, or a commit it does not have.
   */
  async mergeConflicts(dir: string, base: string, head: string): Promise<string[] | null> {
    try {
      await run(
        this.bin,
        [...NO_PROGRAMS, '-C', dir, 'merge-tree', '--write-tree', '--name-only', '--no-messages', base, head],
        {
          maxBuffer: 10 * 1024 * 1024,
        },
      );
      return [];
    } catch (error) {
      // Exit 1 is a merge with conflicts: the tree on the first line, then one conflicted path per line.
      const { code, stdout } = error as { code?: unknown; stdout?: unknown };
      if (code !== 1 || typeof stdout !== 'string') return null;
      const [, ...paths] = stdout.split('\n');
      return [...new Set(paths.map((path) => path.trim()).filter(Boolean))];
    }
  }

  /** How many commits `to` has that `from` does not: a branch's distance behind its base. Null when git cannot tell. */
  async commitsBetween(dir: string, from: string, to: string): Promise<number | null> {
    const out = await this.try(dir, ['rev-list', '--count', `${from}..${to}`]);
    const count = out === null ? Number.NaN : Number.parseInt(out.trim(), 10);
    return Number.isInteger(count) ? count : null;
  }

  /** Fetches `branch` from `origin`, so its commits are in the repository. Throws with git's first line. */
  async fetchBranch(dir: string, branch: string, reuse = false): Promise<void> {
    await this.fetchOnce(dir, `head:${branch}`, [`refs/heads/${branch}`], reuse);
  }

  /**
   * Commits every change in `dir` with `message`; the new commit, or null when nothing changed. The Repo's git hooks
   * are skipped: a PR Session's commit is the agent's, whose Round already ran the checks.
   */
  async commitAll(dir: string, message: string): Promise<string | null> {
    await this.must(dir, ['add', '--all']);
    if ((await this.try(dir, ['diff', '--cached', '--quiet', '--no-textconv'])) !== null) return null;
    await this.must(dir, ['commit', '--quiet', '--no-verify', '-m', message]);
    return (await this.try(dir, ['rev-parse', 'HEAD']))?.trim() ?? null;
  }

  /**
   * Commits the changes in `dir`, every one or only `paths`, with `message`, running the Repo's own commit hooks with
   * `env`; each line they print goes to `onLine`. The new commit, or null when nothing was staged. Throws `HookFailed`
   * with the last lines when git or a hook refuses: nothing is committed then.
   */
  async commitWithHooks(
    dir: string,
    message: string,
    paths: string[] | null,
    options: { env: NodeJS.ProcessEnv; onLine?: (line: OutputLine) => void },
  ): Promise<string | null> {
    const only = paths === null ? [] : ['--', ...paths];
    await this.must(dir, ['add', '--all', ...only]);
    if ((await this.try(dir, ['diff', '--cached', '--quiet', '--no-textconv', ...only])) !== null) return null;
    const done = await streamProcess(
      this.bin,
      [...WITH_HOOKS, '-C', dir, 'commit', '--quiet', '-m', message, ...only],
      {
        cwd: dir,
        env: { ...options.env, GIT_TERMINAL_PROMPT: '0' },
        onLine: options.onLine,
        timeout: COMMIT_TIMEOUT_MS,
      },
    );
    if (done.code !== 0) {
      throw new HookFailed(done.timedOut ? 'git commit timed out' : lastWords(done.tail, 'git commit failed'));
    }
    return (await this.try(dir, ['rev-parse', 'HEAD']))?.trim() ?? null;
  }

  /** The folder git starts `dir`'s hooks from: `core.hooksPath` when set, else the repository's `hooks`. */
  async hooksFolder(dir: string): Promise<string | null> {
    try {
      const { stdout } = await run(this.bin, [...WITH_HOOKS, '-C', dir, 'rev-parse', '--git-path', 'hooks']);
      const answer = stdout.replace(/\r?\n$/, '');
      return answer === '' ? null : path.resolve(dir, answer);
    } catch {
      return null;
    }
  }

  /** Which of `names` git would start in `dir`: a file in the hooks folder it may execute. */
  async hooksPresent(dir: string, names: readonly string[]): Promise<string[]> {
    const folder = await this.hooksFolder(dir);
    if (folder === null) return [];
    const found = await Promise.all(
      names.map(async (name) => ((await runnable(path.join(folder, name))) ? name : null)),
    );
    return found.filter((name): name is string => name !== null);
  }

  /**
   * What a push from `dir` would run: the `pre-push` hook's files, a husky shim's own script included, with their text
   * and a SHA-256 over their names and text. Names are relative to `dir`, or to the repository's git folder, so every
   * worktree of one Repo gets the same digest. Null when no `pre-push` hook would run.
   */
  async pushHooks(dir: string): Promise<{ digest: string; files: { path: string; text: string }[] } | null> {
    const folder = await this.hooksFolder(dir);
    if (folder === null) return null;
    const hook = path.join(folder, 'pre-push');
    if (!(await runnable(hook))) return null;
    const common = await this.commonDir(dir);
    const top = await realpath(dir).catch(() => dir);
    // Written with `/` on every OS, so the approval dialog reads the same and a Repo's digest does not hang on it.
    const slashed = (relative: string) => relative.split(path.sep).join('/');
    const name = (file: string) => {
      const relative = path.relative(top, file);
      if (!relative.startsWith('..') && !path.isAbsolute(relative)) return slashed(relative);
      if (common) {
        const inGit = path.relative(common, file);
        if (!inGit.startsWith('..') && !path.isAbsolute(inGit)) return `$GIT_DIR/${slashed(inGit)}`;
      }
      return file;
    };
    const files: { path: string; text: string }[] = [];
    // husky 9 starts `.husky/pre-push` through a shim and its `h` runner in `.husky/_`.
    for (const file of [hook, path.join(folder, 'h'), path.join(path.dirname(folder), 'pre-push')]) {
      const real = await realpath(file).catch(() => null);
      if (real === null || files.some((seen) => seen.path === name(real))) continue;
      const text = await readFile(real, 'utf8').catch(() => null);
      if (text !== null) files.push({ path: name(real), text });
    }
    const hash = createHash('sha256');
    for (const file of files) hash.update(`${file.path}\0${createHash('sha256').update(file.text).digest('hex')}\n`);
    return { digest: hash.digest('hex'), files };
  }

  /**
   * How many commits the checkout's HEAD has that `origin/<branch>` lacks, and the other way, as last fetched; null
   * when origin has no such branch fetched.
   */
  async aheadBehind(dir: string, branch: string): Promise<{ ahead: number; behind: number } | null> {
    if ((await this.commitOf(dir, `refs/remotes/origin/${branch}`)) === null) return null;
    const out = await this.try(dir, ['rev-list', '--left-right', '--count', `HEAD...refs/remotes/origin/${branch}`]);
    const [ahead = 0, behind = 0] = (out ?? '').trim().split(/\s+/).map(Number);
    return { ahead: ahead || 0, behind: behind || 0 };
  }

  /**
   * Fetches `branch` from origin and moves the checkout forward to it when that is a fast-forward. Throws with git's
   * first line when origin cannot be read, the branch diverged, or a change in the checkout would be overwritten.
   */
  async pullFastForward(dir: string, branch: string): Promise<{ from: string | null; to: string | null }> {
    await this.remoteHead(dir, branch);
    const from = await this.head(dir);
    await this.must(dir, ['merge', '--ff-only', '--quiet', `refs/remotes/origin/${branch}`]);
    return { from, to: await this.head(dir) };
  }

  /** How many commits `branch` has that `origin/<base>` (the local `base` without it) lacks; 0 when either is missing. */
  async commitsAhead(dir: string, base: string, branch: string): Promise<number> {
    for (const from of [`refs/remotes/origin/${base}`, `refs/heads/${base}`]) {
      const count = await this.try(dir, ['rev-list', '--count', `${from}..refs/heads/${branch}`]);
      if (count !== null) return Number.parseInt(count, 10) || 0;
    }
    return 0;
  }

  /** The commits `branch` has that `origin/<base>` (the local `base` without it) lacks, oldest first; none when either is missing. */
  async commitsSince(dir: string, base: string, branch: string): Promise<{ subject: string; body: string }[]> {
    for (const from of [`refs/remotes/origin/${base}`, `refs/heads/${base}`]) {
      const out = await this.try(dir, [
        'log',
        '--reverse',
        '--max-count=50',
        '--format=%s%x1f%b%x1e',
        `${from}..refs/heads/${branch}`,
      ]);
      if (out === null) continue;
      return out
        .split('\x1e')
        .map((entry) => entry.replace(/^\n/, ''))
        .filter((entry) => entry.trim() !== '')
        .map((entry) => {
          const [subject = '', body = ''] = entry.split('\x1f');
          return { subject: subject.trim(), body: body.trim() };
        });
    }
    return [];
  }

  /** Files with changes not committed yet: staged, unstaged and untracked. */
  async uncommittedFiles(dir: string): Promise<number> {
    return (await this.uncommittedPaths(dir)).length;
  }

  /** The paths of those files, as git lists them; a rename names its new path. */
  async uncommittedPaths(dir: string): Promise<string[]> {
    const out = await this.try(dir, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all']);
    return (out ?? '')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => (line.slice(3).split(' -> ').at(-1) ?? '').replace(/^"|"$/g, ''));
  }

  /** The commit local branch `branch` is at; null when the Repo has no such branch. */
  async branchHead(dir: string, branch: string): Promise<string | null> {
    return this.commitOf(dir, `refs/heads/${branch}`);
  }

  /** The commit `dir` is at. */
  async head(dir: string): Promise<string | null> {
    return (await this.try(dir, ['rev-parse', 'HEAD']))?.trim() || null;
  }

  /**
   * Pushes the commit `dir` is at to `branch` on `origin`, never with force. A branch that moved on the remote throws
   * `BranchMoved`. With `hooks`, the Repo's `pre-push` hook runs with `hooks.env`, each line it prints going to
   * `hooks.onLine`, and a hook that refuses throws `HookFailed`. A hook whose text is not at `hooks.digest`, such as one
   * a rebase just brought in, throws `PushHooksChanged` before anything runs.
   */
  async pushHead(dir: string, branch: string, source = 'HEAD', hooks?: PushHooks): Promise<void> {
    const args = ['-C', dir, 'push', '--quiet', 'origin', `${source}:refs/heads/${branch}`];
    if (hooks) {
      const now = await this.pushHooks(dir);
      if (now !== null && now.digest !== hooks.digest) throw new PushHooksChanged('the pre-push hook changed');
      const done = await streamProcess(this.bin, [...WITH_HOOKS, ...args], {
        cwd: dir,
        env: { ...hooks.env, GIT_TERMINAL_PROMPT: '0' },
        onLine: hooks.onLine,
        timeout: PUSH_TIMEOUT_MS,
      });
      if (done.code === 0) return;
      const text = done.tail.join('\n');
      if (/\[rejected\]|non-fast-forward|fetch first/.test(text)) throw new BranchMoved(branch);
      if (done.timedOut) throw new GitFailed('git push timed out');
      // git says only "failed to push some refs" when the pre-push hook refused.
      if (/failed to push some refs/.test(text) && !/^fatal:/m.test(text)) {
        throw new HookFailed(lastWords(done.tail, 'the pre-push hook failed'));
      }
      throw new GitFailed(
        done.tail.find((line) => /^(fatal|error):/.test(line)) ?? lastWords(done.tail, 'git push failed'),
      );
    }
    try {
      await run(this.bin, [...NO_PROGRAMS, ...args], {
        maxBuffer: 10 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      });
    } catch (error) {
      const { stderr } = error as { stderr?: unknown };
      const text = typeof stderr === 'string' ? stderr.trim() : '';
      if (/\[rejected\]|non-fast-forward|fetch first/.test(text)) throw new BranchMoved(branch);
      throw new GitFailed(text.split('\n')[0] ?? '');
    }
  }

  /**
   * `pushHead`, and when the branch moved on the remote, rebases the commits `dir` is at onto the new tip and pushes
   * again, never with force; up to `tries` times, since the branch can move again. A rebase that conflicts is undone
   * and throws `RebaseConflict`: only a person can settle that.
   */
  async pushHeadRebasing(dir: string, branch: string, tries = 3, hooks?: PushHooks): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        await this.pushHead(dir, branch, 'HEAD', hooks);
        return;
      } catch (error) {
        if (!(error instanceof BranchMoved) || attempt >= tries) throw error;
        try {
          await this.remoteHead(dir, branch);
        } catch {
          throw new BranchMoved(branch);
        }
        try {
          await this.must(dir, ['rebase', '--quiet', `refs/remotes/origin/${branch}`]);
        } catch {
          await this.try(dir, ['rebase', '--abort']);
          throw new RebaseConflict(branch);
        }
      }
    }
  }

  /**
   * One `git fetch` of `specs` from `origin` per repository and `key`: callers that ask while it runs share it, and one
   * that asks within 30 seconds of a fetch that worked shares that too when `reuse` is set. Throws with git's first line.
   */
  private fetchOnce(dir: string, key: string, specs: string[], reuse: boolean): Promise<void> {
    const id = `${dir}\0${key}`;
    const kept = this.fetches.get(id);
    if (kept && (kept.running || (reuse && Date.now() - kept.at < FETCH_REUSE_MS))) return kept.done;
    const entry = { at: Date.now(), running: true, done: Promise.resolve() };
    entry.done = this.must(
      dir,
      ['fetch', '--quiet', 'origin', ...specs],
      { GIT_TERMINAL_PROMPT: '0' },
      FETCH_TIMEOUT_MS,
    ).then(
      () => {
        entry.running = false;
        entry.at = Date.now();
      },
      (error) => {
        if (this.fetches.get(id) === entry) this.fetches.delete(id);
        throw error;
      },
    );
    this.fetches.set(id, entry);
    return entry.done;
  }

  /** The first line of git's own message; it names the problem and holds no secrets. */
  private async must(dir: string, args: string[], env: Record<string, string> = {}, timeout?: number): Promise<void> {
    try {
      await run(this.bin, [...NO_PROGRAMS, '-C', dir, ...args], {
        maxBuffer: 10 * 1024 * 1024,
        env: { ...process.env, ...env },
        timeout,
      });
    } catch (error) {
      const { stderr, killed } = error as { stderr?: unknown; killed?: unknown };
      if (killed === true) throw new GitFailed(`git ${args[0]} timed out`);
      throw new GitFailed(typeof stderr === 'string' ? (stderr.trim().split('\n')[0] ?? '') : '');
    }
  }

  /** Output of a read that must work. Throws with git's first line. */
  private async read(dir: string, args: string[]): Promise<string> {
    try {
      const { stdout } = await run(this.bin, [...NO_PROGRAMS, '-C', dir, ...args], { maxBuffer: 10 * 1024 * 1024 });
      return stdout;
    } catch (error) {
      const { stderr } = error as { stderr?: unknown };
      throw new GitFailed(typeof stderr === 'string' ? (stderr.trim().split('\n')[0] ?? '') : '');
    }
  }

  private async try(dir: string, args: string[]): Promise<string | null> {
    try {
      const { stdout } = await run(this.bin, [...NO_PROGRAMS, '-C', dir, ...args], { maxBuffer: 10 * 1024 * 1024 });
      return stdout;
    } catch {
      return null;
    }
  }
}

/**
 * Renames `dir` to a hidden sibling, `.<name>.removing-<id>`, ready to delete; null when it is not there or cannot be
 * renamed.
 */
export async function moveAside(dir: string): Promise<string | null> {
  const aside = path.join(path.dirname(dir), `.${path.basename(dir)}.removing-${randomUUID().slice(0, 8)}`);
  return rename(dir, aside).then(
    () => aside,
    () => null,
  );
}

/** Whether git would start `file` as a hook: a file it may execute (Windows has no such bit). */
async function runnable(file: string): Promise<boolean> {
  const info = await stat(file).catch(() => null);
  if (info === null || !info.isFile()) return false;
  if (process.platform === 'win32') return true;
  return access(file, constants.X_OK).then(
    () => true,
    () => false,
  );
}

/** The last lines a process printed, as one message; `fallback` when it printed none. */
function lastWords(tail: string[], fallback: string): string {
  const text = tail.slice(-12).join('\n').trim();
  return text === '' ? fallback : text;
}

const branchKey = (branch: string) => `branch:${branch}`;
const branchSpec = (branch: string) => `+refs/heads/${branch}:refs/remotes/origin/${branch}`;

/** A URL git can clone: `github.com/acme/orders` gains `https://` and `.git`; a full or SSH URL is kept. */
export function cloneUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  if (/^(?:[a-z+]+:\/\/|[^@/\s]+@)/i.test(trimmed)) return trimmed;
  return `https://${trimmed.replace(/\.git$/, '')}.git`;
}

const REMOTE_URL = /^(?:[a-z+]+:\/\/(?:[^@/]+@)?|[^@/\s]+@)([^/:]+)[/:](?:\d+\/)?(.+?)(?:\.git)?\/?$/i;

/** The lowercase hostname and `owner/name` an `origin` URL names, in `https://host/path` or `git@host:path` form. */
function splitRemote(url: string | null): { hostname: string | null; slug: string | null } {
  const match = url === null ? null : REMOTE_URL.exec(url.trim());
  return { hostname: match?.[1]?.toLowerCase() ?? null, slug: match?.[2] ?? null };
}

/**
 * Azure DevOps names a repository `organization/project/repository` across its address forms:
 * `dev.azure.com/org/project/_git/name`, `org.visualstudio.com/project/_git/name` and `ssh.dev.azure.com:v3/org/project/name`.
 */
function azureSlug(hostname: string, path: string): string | null {
  const parts = path.split('/').filter((part) => part !== '');
  if (parts[0] === 'v3') parts.shift();
  const git = parts.indexOf('_git');
  if (git >= 0) parts.splice(git, 1);
  if (hostname.endsWith('.visualstudio.com') && !hostname.startsWith('vs-ssh')) {
    parts.unshift(hostname.slice(0, -'.visualstudio.com'.length));
  }
  if (parts.length !== 3) return null;
  return parts.map((part) => decodeURIComponent(part)).join('/');
}

/** The host and `owner/name` an `origin` URL points at; a host other than the public ones is `local`. */
export function parseRemote(url: string | null): { host: GitHost; slug: string | null } {
  if (url === null) return { host: GitHost.Local, slug: null };
  const { hostname, slug } = splitRemote(url);
  const host = hostname === null ? GitHost.Local : gitHostOf(hostname);
  if (host === GitHost.Local || hostname === null || slug === null) return { host: GitHost.Local, slug: null };
  if (host === GitHost.AzureDevops) {
    const azure = azureSlug(hostname, slug);
    return azure === null ? { host: GitHost.Local, slug: null } : { host, slug: azure };
  }
  return { host, slug };
}

/** The files with their totals, as the Diff panel shows them. */
export function diffOf(
  files: SessionDiffFile[],
  rest: Pick<SessionDiff, 'branch' | 'base' | 'source'> &
    Partial<Pick<SessionDiff, 'commit' | 'turn' | 'from_turn' | 'truncated'>>,
): SessionDiff {
  return {
    commit: null,
    turn: null,
    from_turn: null,
    truncated: false,
    ...rest,
    files,
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
  };
}

/** A `git diff` split per file: its status, counts and lines, hunk headers kept for line numbers. */
export function parseDiff(diff: string): SessionDiffFile[] {
  const files: SessionDiffFile[] = [];
  let file: SessionDiffFile | null = null;
  let inHunk = false;
  for (const line of diff.split('\n')) {
    const header = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (header) {
      file = {
        name: header[2] ?? '',
        old_name: null,
        status: SessionDiffStatus.Modified,
        additions: 0,
        deletions: 0,
        binary: false,
        lines: [],
        truncated: false,
      };
      files.push(file);
      inHunk = false;
      continue;
    }
    if (file === null) continue;
    if (!inHunk) {
      if (line.startsWith('new file mode')) file.status = SessionDiffStatus.Added;
      else if (line.startsWith('deleted file mode')) file.status = SessionDiffStatus.Deleted;
      else if (line.startsWith('rename from ')) {
        file.status = SessionDiffStatus.Renamed;
        file.old_name = line.slice('rename from '.length);
      } else if (line.startsWith('rename to ')) file.name = line.slice('rename to '.length);
      else if (line.startsWith('+++ b/')) file.name = line.slice('+++ b/'.length);
      else if (line.startsWith('Binary files ')) file.binary = true;
    }
    if (line.startsWith('@@')) {
      inHunk = true;
      push(file, { sign: ' ', text: line });
      continue;
    }
    if (!inHunk || line === '' || line.startsWith('\\')) continue;
    const sign = line[0] === '+' ? '+' : line[0] === '-' ? '-' : ' ';
    if (sign === '+') file.additions++;
    if (sign === '-') file.deletions++;
    push(file, { sign, text: line.slice(1) });
  }
  return files;
}

function push(file: SessionDiffFile, line: SessionDiffFile['lines'][number]): void {
  if (file.lines.length < DIFF_LINES) file.lines.push(line);
  else file.truncated = true;
}

/**
 * A file git does not track yet, as an added file: every line `+`, none for a big or binary one. A link shows the path
 * it points at, as git shows it, so the text of a file outside the folder never does.
 */
async function untrackedFile(full: string, name: string): Promise<SessionDiffFile> {
  const file: SessionDiffFile = {
    name,
    old_name: null,
    status: SessionDiffStatus.Added,
    additions: 0,
    deletions: 0,
    binary: false,
    lines: [],
    truncated: false,
  };
  const info = await lstat(full).catch(() => null);
  const link = info?.isSymbolicLink() ?? false;
  if (info === null || !(link || info.isFile())) return file;
  if (info.size > UNTRACKED_BYTES) {
    file.truncated = true;
    return file;
  }
  const bytes = await (link ? readlink(full, 'buffer') : readFile(full)).catch(() => null);
  if (bytes === null) return file;
  if (bytes.includes(0)) {
    file.binary = true;
    return file;
  }
  const text = bytes.toString('utf8');
  if (text === '') return file;
  const lines = text.replace(/\n$/, '').split('\n');
  file.additions = lines.length;
  push(file, { sign: ' ', text: `@@ -0,0 +1,${lines.length} @@` });
  for (const line of lines) push(file, { sign: '+', text: line });
  return file;
}
