import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { ErrorCode, RunOutcome, SessionKind, SessionState, SpawnRole, withAttachments } from '@ops-console/shared';
import { eq, isNull } from 'drizzle-orm';
import { Attachments } from '../agent/attachments';
import { OutputFiles } from '../agent/output-files';
import {
  type SessionSpawner,
  SPAWN_LIMIT,
  type SpawnedEntry,
  type SpawnSessionsInput,
} from '../agent/pull-request-tool';
import { AgentRuntime } from '../agent/runtime';
import { SessionGroups } from '../agent/session-groups';
import { SessionsService } from '../agent/sessions.service';
import { ApiError } from '../common/errors';
import { repos, sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { matchRepos, type RepoFacts } from './repo-join.service';

const BATCH = (parentTitle: string) =>
  `You are one of several Sessions started at once, each in its own Repo, from the Session "${parentTitle}". Work only in this Repo: the other Repos' tasks belong to other Sessions, so leave them alone.`;

/** What each started Session is told after its task: it is one of a batch, and what its role hands back. */
export function batchNote(parentTitle: string, role: SpawnRole): string {
  const back =
    'When you are done, end your turn with a short report: your final reply goes back to the starting Session as your result. To ask that Session something mid-task, use send_to_session.';
  if (role === SpawnRole.Implementation) {
    return `${BATCH(parentTitle)} Do the work on a new branch, not on the default branch: make one with git switch -c, commit the change (the repo's commit hooks run and must pass), and when the work is done call the open_pull_request tool. The console pushes the branch and opens the pull request at once. If that tool is not in your tool list, the Repo has no Git host the console can open on: say so, and leave the commit on its branch. ${back}`;
  }
  const what = {
    [SpawnRole.Research]:
      'Your role is research: read, search and run read-only commands, and report what you found with file paths. Change nothing.',
    [SpawnRole.Review]:
      'Your role is review: read the code the task names and report findings, most serious first, each with its file and line. Change nothing.',
    [SpawnRole.Test]:
      'Your role is test: run the tests the task names, or write the ones it asks for, and report what passed and what failed with the failing output. Commit nothing unless the task says to.',
    [SpawnRole.General]: 'Do the task as it says.',
  }[role];
  return `${BATCH(parentTitle)} ${what} ${back}`;
}

/**
 * Starts a Session in each of several imported Repos when the agent asks. Each Session is a `repo` Session like any
 * other: its own worktree, branch and pull request, in the parent's model, effort and Access mode. It cannot spawn in
 * turn.
 */
@Injectable()
export class SessionSpawnService implements SessionSpawner {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
    @Inject(SessionGroups) private readonly groups: SessionGroups,
    @Inject(Attachments) private readonly attachments: Attachments,
    @Inject(OutputFiles) private readonly outputs: OutputFiles,
  ) {
    runtime.setSessionSpawner(this);
  }

  /** A chat in an Anonymous or `repo` Session that no Alert made and no other Session spawned. */
  offers(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    return (
      (session.kind === SessionKind.Anonymous || session.kind === SessionKind.Repo) &&
      session.alertId === null &&
      session.spawnedBySessionId === null
    );
  }

  async spawn(sessionId: string, input: SpawnSessionsInput, callId: string): Promise<SpawnedEntry[]> {
    const found = this.resolve(sessionId, input);
    const parent = this.sessions.get(sessionId);
    const working = this.store.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.spawnedBySessionId, sessionId))
      .all()
      .filter((child) => this.runtime.busy(child.id)).length;
    if (working + found.length > SPAWN_LIMIT) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        `at most ${SPAWN_LIMIT} started Sessions work at once, and ${working} still do: wait for some to finish, or start fewer`,
      );
    }
    const started: SpawnedEntry[] = [];
    for (const { repo, task, model, role, files } of found) {
      try {
        const child = this.sessions.create({
          kind: SessionKind.Repo,
          repoId: repo.id,
          branch: repo.defaultBranch,
          model: model ?? parent.model,
          effort: parent.effort,
          access_mode: parent.accessMode,
          spawnedBy: { sessionId, callId, role },
        });
        started.push({ repo: repo.name, sessionId: child.id, error: null });
        try {
          // Each file is copied into the new Session's own folder, which its run may read.
          const attached = await Promise.all(files.map((file) => this.attachments.adopt(child.id, file)));
          // The task leads, so the Session is named for it.
          const text = withAttachments(`${task}\n\n${batchNote(parent.title, role)}`, attached);
          this.runtime.send(child.id, text, undefined, { spawned: true });
        } catch (error) {
          // The Session stays, failed, with the reason on its own page.
          const why = error instanceof Error ? error.message : 'the run did not start';
          this.sessions.setFailure(child.id, why);
          this.sessions.write(child.id, { state: SessionState.Failed, runOutcome: RunOutcome.Failed });
        }
      } catch (error) {
        started.push({
          repo: repo.name,
          sessionId: null,
          error: error instanceof Error ? error.message : 'the Session did not start',
        });
      }
    }
    // The Sessions it started join its group, or a new group named after it (docs/specs/session-groups.md).
    this.groups.adopt(
      sessionId,
      started.flatMap((entry) => (entry.sessionId === null ? [] : [entry.sessionId])),
    );
    return started;
  }

  /** Every entry's Repo, or the reason the whole list is refused. */
  private resolve(
    sessionId: string,
    input: SpawnSessionsInput,
  ): {
    repo: RepoFacts;
    task: string;
    model: SpawnSessionsInput['sessions'][number]['model'];
    role: SpawnRole;
    files: string[];
  }[] {
    if (!this.offers(sessionId)) {
      throw new ApiError(409, ErrorCode.InvalidState, 'This Session cannot start other Sessions');
    }
    const own = this.sessions.get(sessionId).repoId;
    const rows = this.store.db.select().from(repos).where(isNull(repos.removedAt)).all();
    const seen = new Set<string>();
    return input.sessions.map(({ repo: query, task, model, role, files = [] }) => {
      const found = matchRepos(query, rows);
      if (found.length === 0) {
        throw new ApiError(404, ErrorCode.NotFound, `no imported Repo matches "${query}"`);
      }
      if (found.length > 1) {
        throw new ApiError(
          409,
          ErrorCode.InvalidState,
          `"${query}" matches ${found.length} imported Repos: ${found.map((row) => `${row.name} (${row.path})`).join(', ')}. Ask the operator which one, then call again with its path`,
        );
      }
      const repo = found[0] as RepoFacts;
      if (repo.id === own) {
        throw new ApiError(409, ErrorCode.InvalidState, `${repo.name} is this Session's own Repo: do that task here`);
      }
      if (seen.has(repo.id)) {
        throw new ApiError(409, ErrorCode.InvalidState, `${repo.name} is listed twice: give each Repo one task`);
      }
      seen.add(repo.id);
      return {
        repo,
        task,
        model,
        role: role ?? SpawnRole.Implementation,
        files: files.map((file) => this.sendable(sessionId, file)),
      };
    });
  }

  /**
   * The real path of a file the agent hands a new Session: a plain file attached to this Session or in its output
   * folder. Anything else is refused, so a spawn never carries a file the operator did not attach or see written.
   */
  private sendable(sessionId: string, file: string): string {
    const refuse = (why: string) => new ApiError(409, ErrorCode.InvalidState, `${file} ${why}`);
    if (!path.isAbsolute(file)) throw refuse('is not an absolute path');
    let real: string;
    try {
      real = realpathSync(file);
    } catch {
      throw refuse('does not exist');
    }
    if (!statSync(real).isFile()) throw refuse('is not a file');
    const within = (folder: string) => {
      try {
        const root = realpathSync(folder);
        return real.startsWith(root + path.sep);
      } catch {
        return false;
      }
    };
    if (!within(this.attachments.folder(sessionId)) && !within(this.outputs.folder(sessionId))) {
      throw refuse('is not attached to this Session or in its output folder: copy it to the output folder first');
    }
    return real;
  }
}
