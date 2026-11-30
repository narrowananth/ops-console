import { existsSync, mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import {
  ActionActor,
  ActionKind,
  ActionOutcome,
  type CreateAnonymousSession,
  createAnonymousSessionSchema,
  ErrorCode,
  type Session,
  SessionKind,
} from '@ops-console/shared';
import { ActionLogService } from '../action-log/action-log.service';
import { ConnectionScopes, scopedConnections } from '../agent/connection-scopes';
import { SessionKinds } from '../agent/session-kinds';
import { type SessionRow, SessionsService } from '../agent/sessions.service';
import { DATA_DIR } from '../common/data-dir';
import { ApiError, parseInput } from '../common/errors';
import { GIT, Git, GitFailed } from '../repos/git';

/**
 * What an Anonymous Session's agent is told about Repos. The folder it works in is empty and belongs to no Repo, so
 * work on a Repo the operator names happens only after the Session moves into it.
 */
const ANONYMOUS_INSTRUCTIONS = `This Session has no Repo: you work in an empty folder of its own. When the operator names a repository, a service or a folder on this machine, or describes an issue in one, call the join_repo tool first with the Repo's name, its path or its Git URL. The operator approves, the Session moves into their checkout on a branch, and your next turn starts there with the conversation so far. If the tool says no imported Repo matches, clone the repository into this folder if it is on a Git host, work there, and tell the operator to import the Repo in the console to get branches and pull requests. Do not edit a Repo's files through its path from this folder unless the operator opened that Repo to this Session.`;

/** Sessions with no imported Repo. Each works in its own folder under the data directory, and may clone into it. */
@Injectable()
export class AnonymousSessionsService {
  constructor(
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(GIT) private readonly git: Git,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(ActionLogService) private readonly actionLog: ActionLogService,
    @Inject(ConnectionScopes) private readonly scopes: ConnectionScopes,
    @Inject(SessionKinds) kinds: SessionKinds,
  ) {
    kinds.register(SessionKind.Anonymous, {
      workingDir: (session) => this.folder(session.id),
      acceptsMessages: true,
      // A clone in the folder gets its default branch fetched here: the run's sandbox has no git keys to fetch it.
      refresh: async (session) => {
        const dir = this.folder(session.id);
        if (!existsSync(path.join(dir, '.git'))) return;
        const branch = await this.git.defaultBranch(dir).catch(() => null);
        if (branch) await this.git.remoteHead(dir, branch).catch(() => undefined);
      },
      create: (body) => this.create(parseInput(createAnonymousSessionSchema, body, 'body')),
      // The folder, and any clone in it, goes with the Session; it was left in the data folder before.
      removed: async (session) => {
        await rm(path.join(this.dataDir, 'anonymous', session.id), { recursive: true, force: true });
      },
      instructions: ANONYMOUS_INSTRUCTIONS,
      ...scopedConnections(scopes, 'none'),
    });
  }

  create(input: Omit<CreateAnonymousSession, 'kind'>): Session {
    const ids = [...new Set(input.connection_ids)];
    this.scopes.check(ids);
    const row = this.sessions.create({
      kind: SessionKind.Anonymous,
      model: input.model,
      effort: input.effort,
      access_mode: input.access_mode,
    });
    this.folder(row.id);
    this.scopes.set(row.id, ids);
    return this.sessions.view(input.title ? this.sessions.write(row.id, { title: input.title }) : row);
  }

  /** The Session's folder, made when missing so a run always has somewhere to work. */
  folder(sessionId: string): string {
    const dir = path.join(this.dataDir, 'anonymous', sessionId);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  /** Clones `url` into the Session's empty folder and records the branch it landed on. */
  async clone(sessionId: string, url: string): Promise<SessionRow> {
    const dir = this.folder(sessionId);
    // A password in the URL stays out of the Action Log.
    const shown = url.replace(/\/\/[^@/]+@/, '//');
    await this.logged(sessionId, dir, `git clone ${shown}`, () => this.git.clone(url, dir));
    return this.sessions.write(sessionId, { branch: await this.git.currentBranch(dir) });
  }

  /** Checks out `branch` in the Session's clone, making it from the current one when it does not exist. */
  async checkout(sessionId: string, branch: string, from?: string): Promise<SessionRow> {
    const dir = this.folder(sessionId);
    const exists = (await this.git.branches(dir)).some((candidate) => candidate.name === branch);
    await this.logged(
      sessionId,
      dir,
      `git checkout ${exists ? '' : '-b '}${branch}${!exists && from ? ` ${from}` : ''}`,
      () => this.git.checkout(dir, branch, !exists, from),
    );
    return this.sessions.write(sessionId, { branch });
  }

  /** The Action Log row exists before git runs; a refusal from git becomes `upstream_failed`. */
  private async logged(sessionId: string, dir: string, command: string, action: () => Promise<void>): Promise<void> {
    const row = this.actionLog.start({
      sessionId,
      kind: ActionKind.Git,
      target: dir,
      command,
      isProd: false,
      actor: ActionActor.Operator,
    });
    try {
      await action();
      this.actionLog.finish(row, ActionOutcome.Ok);
    } catch (error) {
      const message = error instanceof GitFailed && error.message ? error.message : 'git failed';
      this.actionLog.finish(row, ActionOutcome.Failed, message);
      throw new ApiError(502, ErrorCode.UpstreamFailed, `${command}: ${message}`);
    }
  }
}
