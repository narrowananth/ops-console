import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  type GitAction,
  type GitActionPhase,
  type GitActionProgress,
  GitActionProgressKind,
  GitActionPhase as Phase,
} from '@ops-console/shared';
import { defaultShell } from '../common/platform';
import { STORE, type Store } from '../db/store';
import { LoginEnv } from '../processes/login-env';
import { COMMIT_HOOKS, GIT, Git, HookFailed } from '../repos/git';
import { hookPackagesNeeded } from '../repos/hook-packages';
import { type OutputLine, streamProcess } from '../repos/stream-process';
import { maskSecrets } from '../secrets/secret-values';

/** A package install that takes longer is given up. */
const INSTALL_TIMEOUT_MS = 15 * 60_000;

/** One Git action as it runs: the Session page its progress goes to. */
export type GitRun = {
  sessionId: string;
  actionId: string;
  repoId: string | null;
  action: GitAction;
};

/** Runs a step and keeps an Action Log row for it, given by the caller. */
export type Logged = <T>(command: string, work: () => Promise<T>) => Promise<T>;

/**
 * The console's commits with the Repo's own hooks (docs/specs/git-and-diffs.md): the operator's login environment, the
 * packages the hooks need installed first, and every line they print sent to the Session's page as
 * `git_action.progressed`. Git actions and a PR Session's Address comments commit both commit through it.
 */
@Injectable()
export class HookCommits {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(GIT) private readonly git: Git,
    @Optional() @Inject(LoginEnv) private readonly loginEnv?: LoginEnv,
  ) {}

  /**
   * Installs the packages the checkout's hooks need, when it has none yet, then commits every change, or only `paths`,
   * running the hooks. The new commit, or null when nothing was staged. Throws `HookFailed` when the install or a hook
   * refuses.
   */
  async commit(
    run: GitRun,
    dir: string,
    message: string,
    paths: string[] | null,
    logged: Logged,
  ): Promise<string | null> {
    const env = await this.env(dir);
    const install = await hookPackagesNeeded(dir);
    if (install) {
      const line = install.command.join(' ');
      this.phase(run, Phase.Install, `Installing packages for the hooks: ${line}`);
      await logged(line, async () => {
        const [bin = 'npm', ...args] = install.command;
        const done = await streamProcess(bin, args, {
          cwd: dir,
          env: { ...env, CI: '1' },
          onLine: (output) => this.output(run, output),
          timeout: INSTALL_TIMEOUT_MS,
        });
        if (done.code !== 0) {
          throw new HookFailed(
            `${line} ${done.timedOut ? 'timed out' : 'failed'}: ${done.tail.slice(-8).join('\n') || 'no output'}`,
          );
        }
      });
    }
    const hooks = await this.git.hooksPresent(dir, COMMIT_HOOKS);
    this.phase(run, Phase.Commit, hooks.length > 0 ? `Committing, running ${hooks.join(', ')}` : 'Committing');
    return logged(`git commit -m ${JSON.stringify(message.split('\n')[0])}`, () =>
      this.git.commitWithHooks(dir, message, paths, { env, onLine: (output) => this.output(run, output) }),
    );
  }

  /** The operator's login environment in `dir`, as a Session process gets it, so hooks find `node` and the rest. */
  async env(dir: string): Promise<NodeJS.ProcessEnv> {
    const env = this.loginEnv ? await this.loginEnv.ready(defaultShell(), dir) : { ...process.env };
    return { ...env, NO_COLOR: '1', FORCE_COLOR: '0' };
  }

  phase(run: GitRun, phase: GitActionPhase, label: string): void {
    this.progress(run, GitActionProgressKind.Phase, { phase, label });
  }

  output(run: GitRun, line: OutputLine): void {
    this.progress(run, GitActionProgressKind.Output, { stream: line.stream, text: maskSecrets(line.text) });
  }

  progress(run: GitRun, kind: GitActionProgressKind, fields: Partial<GitActionProgress>): void {
    this.store.emit('git_action.progressed', {
      session_id: run.sessionId,
      action_id: run.actionId,
      repo_id: run.repoId,
      action: run.action,
      kind,
      phase: null,
      label: null,
      stream: null,
      text: null,
      result: null,
      ...fields,
    });
  }
}
