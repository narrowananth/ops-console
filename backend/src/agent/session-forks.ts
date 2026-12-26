import { Inject, Injectable } from '@nestjs/common';
import { ErrorCode, type Session, SessionKind } from '@ops-console/shared';
import { ConsoleRelay } from '../accounts/console-relay';
import { ApiError } from '../common/errors';
import { Attachments } from './attachments';
import { ReachableConnections } from './reachable-connections';
import { SessionKinds } from './session-kinds';
import { SessionsService } from './sessions.service';
import { Transcripts } from './transcripts';
import { TurnCheckpoints } from './turn-checkpoints';

const FORKABLE: SessionKind[] = [SessionKind.Repo, SessionKind.Anonymous];

/**
 * Fork from this response: a new Session of the same kind, Repo, branch and settings, whose conversation is the
 * source's up to the end of one agent response. The source goes on as it was. The fork gets a fresh working folder: a
 * worktree on the same branch (code the source left uncommitted is not carried over), or an empty folder. A Repo
 * Session's fork gets the source's Turn checkpoints up to that response, so it can rewind past the fork, and a copy of
 * the files attached to the source, which its messages name.
 */
@Injectable()
export class SessionForks {
  constructor(
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(SessionKinds) private readonly kinds: SessionKinds,
    @Inject(Transcripts) private readonly transcripts: Transcripts,
    @Inject(ConsoleRelay) private readonly relay: ConsoleRelay,
    @Inject(ReachableConnections) private readonly reachable: ReachableConnections,
    @Inject(TurnCheckpoints) private readonly checkpoints: TurnCheckpoints,
    @Inject(Attachments) private readonly attachments: Attachments,
  ) {}

  async fork(sessionId: string, messageId: string): Promise<Session> {
    const source = this.sessions.get(sessionId);
    const kind = this.kinds.get(source.kind);
    if (!FORKABLE.includes(source.kind) || !kind?.create) {
      throw new ApiError(409, ErrorCode.InvalidState, `a ${source.kind} session cannot be forked`);
    }
    if (source.sdkSessionId === null || source.accountId === null) {
      throw new ApiError(409, ErrorCode.InvalidState, 'this session has no conversation to fork yet');
    }
    // Codex's thread cannot be forked with the Claude Code transcript (docs/specs/composer-and-conversation.md).
    if (source.codexThreadId !== null || source.cursorSessionId !== null) {
      throw new ApiError(409, ErrorCode.InvalidState, 'a Session that has run on Codex or Cursor cannot be forked');
    }
    const configDir = this.relay.runDir(source.accountId);
    const label = (server: string) => this.reachable.label(server);
    const forked = await this.transcripts.fork(
      source.sdkSessionId,
      kind.workingDir(source),
      configDir,
      messageId,
      label,
    );
    if (forked === null) throw new ApiError(404, ErrorCode.NotFound, 'no such response in this session');
    // The prompts the fork keeps: those before the end of the response it is forked from.
    const said = await this.transcripts.messages(
      source.sdkSessionId,
      kind.workingDir(source),
      configDir,
      undefined,
      label,
    );
    const kept = said
      .slice(
        0,
        said.findIndex((message) => message.id === messageId && message.role === 'agent'),
      )
      .filter((message) => message.role === 'user')
      .map((message) => message.id);
    const common = {
      model: source.model,
      effort: source.effort,
      access_mode: source.accessMode,
    };
    const created = await kind.create(
      source.kind === SessionKind.Repo
        ? { kind: SessionKind.Repo, repo_id: source.repoId, branch: source.branch, ...common }
        : { kind: SessionKind.Anonymous, ...common },
      // A fork of a Session on a pull request's code works on that code too, also when a side chat of it is forked.
      this.kinds.owner(source).prNumber ?? undefined,
    );
    try {
      this.sessions.write(created.id, {
        sdkSessionId: forked,
        accountId: source.accountId,
        interactionMode: source.interactionMode,
        title: `${source.title} (fork)`,
      });
      await this.checkpoints.copy(source, created.id, kept);
      // The fork keeps the files attached so far in its own folder, so they outlive the source.
      await this.attachments.copy(sessionId, created.id);
      await this.transcripts.replaceText(
        forked,
        kind.workingDir(source),
        configDir,
        this.attachments.folder(sessionId),
        this.attachments.folder(created.id),
      );
    } catch (error) {
      await this.attachments.remove(created.id);
      this.sessions.remove(created.id);
      throw error;
    }
    return this.sessions.view(this.sessions.get(created.id));
  }
}
