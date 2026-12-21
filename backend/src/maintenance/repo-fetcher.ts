import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { asBackground, gitPool } from '../common/spawn-pool';

const run = promisify(execFile);

/** A background fetch that hangs gives up after this. */
const FETCH_TIMEOUT_MS = 5 * 60_000;
/** Hooks and fsmonitor stay off, as on every `git` the daemon runs in a folder an agent may have written. */
const NO_PROGRAMS = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];

/** What one background fetch found: new commits on `origin`, none, or no `origin` to fetch from. */
export type FetchResult = 'changed' | 'unchanged' | 'no-origin';

/** Fetches a Repo's `origin` in the background. Throws with git's first line when the fetch fails. */
export interface RepoFetcher {
  fetch(folder: string): Promise<FetchResult>;
}

/** `git fetch --quiet --no-tags --no-write-fetch-head origin`, behind the operator's own git in the pool. */
export class GitRepoFetcher implements RepoFetcher {
  constructor(private readonly bin = 'git') {}

  private git(folder: string, args: string[], timeout = 30_000): Promise<string> {
    return asBackground(() =>
      gitPool.run(async () => {
        const { stdout } = await run(this.bin, [...NO_PROGRAMS, '-C', folder, ...args], {
          timeout,
          encoding: 'utf8',
          maxBuffer: 10 * 1024 * 1024,
          windowsHide: true,
        });
        return stdout;
      }),
    );
  }

  private refs(folder: string): Promise<string> {
    return this.git(folder, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/remotes/origin']);
  }

  async fetch(folder: string): Promise<FetchResult> {
    const origin = await this.git(folder, ['remote']).catch(() => '');
    if (!origin.split('\n').includes('origin')) return 'no-origin';
    const before = await this.refs(folder);
    try {
      await this.git(folder, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin'], FETCH_TIMEOUT_MS);
    } catch (error) {
      const stderr = (error as { stderr?: unknown }).stderr;
      const first = typeof stderr === 'string' ? stderr.trim().split('\n')[0] : undefined;
      throw new Error(first || (error instanceof Error ? error.message : 'git fetch failed'));
    }
    return (await this.refs(folder)) === before ? 'unchanged' : 'changed';
  }
}
