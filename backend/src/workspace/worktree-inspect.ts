import { execFile } from 'node:child_process';
import { lstat, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { KeepWhen } from '@ops-console/shared';
import { gitPool } from '../common/spawn-pool';
import { NO_PROGRAMS } from '../repos/git';

const exec = promisify(execFile);

/** A status longer than this is not read in full, and keeps the worktree (t3code's limit). */
export const STATUS_LIMIT_BYTES = 64 * 1024;
/** Files git hides from its status that are checked by content, at most. */
const HIDDEN_LIMIT = 10_000;
/** Entries a folder walk reads, at most. */
const WALK_LIMIT = 2_000_000;

export class GitReadFailed extends Error {}

/** Runs `git -C dir …` and gives its output; throws `GitReadFailed` with git's first line. */
export async function gitRead(dir: string, args: string[], maxBuffer = 10 * 1024 * 1024): Promise<string> {
  try {
    const { stdout } = await gitPool.run(() =>
      exec('git', [...NO_PROGRAMS, '-C', dir, ...args], { encoding: 'utf8', maxBuffer, timeout: 60_000 }),
    );
    return stdout;
  } catch (error) {
    const { stderr, code } = error as { stderr?: unknown; code?: unknown };
    if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new GitReadFailed('output too large');
    const first = typeof stderr === 'string' ? stderr.trim().split('\n')[0] : '';
    throw new GitReadFailed(first || (error instanceof Error ? error.message : 'git failed'));
  }
}

/** Whether `git … ` exits 0. */
export async function gitOk(dir: string, args: string[]): Promise<boolean> {
  return gitRead(dir, args).then(
    () => true,
    () => false,
  );
}

export async function headSha(dir: string): Promise<string | null> {
  return (await gitRead(dir, ['rev-parse', '--verify', '-q', 'HEAD']).catch(() => '')).trim() || null;
}

export async function checkedOutBranch(dir: string): Promise<string | null> {
  return (await gitRead(dir, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '')).trim() || null;
}

/** A rebase, merge, cherry-pick or bisect left half done in the worktree. */
export async function operationInProgress(dir: string): Promise<boolean> {
  const gitDir = (await gitRead(dir, ['rev-parse', '--path-format=absolute', '--git-dir']).catch(() => '')).trim();
  if (!gitDir) return true;
  const marks = ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'BISECT_LOG', 'REVERT_HEAD'];
  for (const mark of marks) {
    if (
      await stat(path.join(gitDir, mark)).then(
        () => true,
        () => false,
      )
    )
      return true;
  }
  return false;
}

/** Whether a local branch or a remote-tracking ref holds `sha`. */
export async function reachable(dir: string, sha: string): Promise<boolean> {
  const out = await gitRead(dir, [
    'for-each-ref',
    '--count=1',
    '--contains',
    sha,
    '--format=%(refname)',
    'refs/heads',
    'refs/remotes',
  ]).catch(() => '');
  return out.trim() !== '';
}

/**
 * Whether every commit of HEAD is on `base`: HEAD is an ancestor of it, or each commit beyond it has a
 * patch-equivalent commit on it (a rebase or cherry-pick).
 */
export async function integrated(dir: string, base: string): Promise<boolean> {
  if (await gitOk(dir, ['merge-base', '--is-ancestor', 'HEAD', base])) return true;
  const ahead = await gitRead(dir, [
    'rev-list',
    '--cherry-pick',
    '--right-only',
    '--no-merges',
    `${base}...HEAD`,
  ]).catch(() => null);
  return ahead !== null && ahead.trim() === '';
}

export type LocalChanges = { kept: false } | { kept: true; reason: string };

const KEEP_CHANGES: LocalChanges = { kept: true, reason: 'local changes' };

/**
 * Whether the worktree holds work `keep_when` protects: tracked edits always; untracked files unless
 * `tracked_changes`; ignored files other than `node_modules` with `any_local_files`. Files git hides from its status
 * (`assume-unchanged`, `skip-worktree`) whose contents changed count as tracked edits. A status git cannot read, or
 * one past 64 KB, keeps it.
 */
export async function localChanges(dir: string, keepWhen: KeepWhen): Promise<LocalChanges> {
  let status: string;
  try {
    status = await gitRead(
      dir,
      [
        '--no-optional-locks',
        'status',
        '--porcelain=v1',
        '-z',
        '--ignore-submodules=none',
        keepWhen === KeepWhen.TrackedChanges ? '--untracked-files=no' : '--untracked-files=normal',
      ],
      STATUS_LIMIT_BYTES,
    );
  } catch (error) {
    if (error instanceof GitReadFailed && error.message === 'output too large') {
      return { kept: true, reason: 'local changes exceed the inspection limit' };
    }
    return { kept: true, reason: 'could not read local changes' };
  }
  if (status.length > 0) return KEEP_CHANGES;
  if (await hiddenChanged(dir)) return KEEP_CHANGES;
  if (keepWhen === KeepWhen.AnyLocalFiles) {
    const ignored = await gitRead(dir, [
      'ls-files',
      '--others',
      '--ignored',
      '--exclude-standard',
      '--directory',
      '-z',
    ]).catch(() => null);
    if (ignored === null) return { kept: true, reason: 'could not read local changes' };
    const files = ignored.split('\0').filter((name) => name !== '' && !/(^|\/)node_modules\/?$/.test(name));
    if (files.length > 0) return { kept: true, reason: 'ignored local files' };
  }
  return { kept: false };
}

/** A file marked `assume-unchanged` or `skip-worktree` whose contents differ from the index. */
async function hiddenChanged(dir: string): Promise<boolean> {
  const listed = await gitRead(dir, ['ls-files', '-v', '-z']).catch(() => null);
  if (listed === null) return true;
  const hidden = listed
    .split('\0')
    .filter((entry) => /^[a-zS] /.test(entry))
    .map((entry) => entry.slice(2));
  if (hidden.length === 0) return false;
  if (hidden.length > HIDDEN_LIMIT) return true;
  const staged = await gitRead(dir, ['ls-files', '-s', '-z', '--', ...hidden]).catch(() => null);
  if (staged === null) return true;
  for (const entry of staged.split('\0').filter(Boolean)) {
    const match = /^\d+ ([0-9a-f]+) \d+\t(.+)$/.exec(entry);
    if (!match) continue;
    const [, indexSha, name] = match;
    const onDisk = await gitRead(dir, ['hash-object', '--', name ?? '']).catch(() => null);
    if (onDisk === null || onDisk.trim() !== indexSha) return true;
  }
  return false;
}

/** The bytes and files under a folder, links not followed, within a walk limit; null past it. */
export async function folderSize(dir: string): Promise<{ bytes: number; files: number } | null> {
  let bytes = 0;
  let files = 0;
  let seen = 0;
  const walk = async (target: string): Promise<boolean> => {
    const info = await lstat(target).catch(() => null);
    if (info === null) return true;
    if (++seen > WALK_LIMIT) return false;
    if (!info.isDirectory()) {
      bytes += info.size;
      files += 1;
      return true;
    }
    for (const entry of await readdir(target).catch(() => []))
      if (!(await walk(path.join(target, entry)))) return false;
    return true;
  };
  return (await walk(dir)) ? { bytes, files } : null;
}

/** Whether a folder holds a git repository anywhere inside it (a `.git` file or folder), within the walk limit. */
export async function holdsGitRepo(dir: string): Promise<boolean> {
  let seen = 0;
  const walk = async (target: string): Promise<boolean> => {
    for (const entry of await readdir(target, { withFileTypes: true }).catch(() => [])) {
      if (++seen > WALK_LIMIT) return true;
      if (entry.name === '.git') return true;
      if (entry.isDirectory() && !entry.isSymbolicLink() && (await walk(path.join(target, entry.name)))) return true;
    }
    return false;
  };
  return walk(dir);
}

/** Whether a folder holds any file other than inside `node_modules`. */
export async function holdsFiles(dir: string): Promise<boolean> {
  const entries = await readdir(dir).catch(() => []);
  return entries.some((name) => name !== 'node_modules');
}

/** Whether `dir` is a git worktree: its `.git` is a file. */
export async function isWorktreeFolder(dir: string): Promise<boolean> {
  return lstat(path.join(dir, '.git')).then(
    (info) => info.isFile(),
    () => false,
  );
}
