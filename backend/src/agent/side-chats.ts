import { Inject, Injectable, Logger } from '@nestjs/common';
import { ErrorCode, type Session, SessionKind, SessionState, sideChatCommand } from '@ops-console/shared';
import { ConsoleRelay } from '../accounts/console-relay';
import { ApiError } from '../common/errors';
import { MessageInterceptors } from './message-interceptors';
import { ReachableConnections } from './reachable-connections';
import { RunRegistry } from './runs';
import { AgentRuntime } from './runtime';
import { SessionKinds } from './session-kinds';
import { refuseArchived, type SessionRow, SessionsService } from './sessions.service';
import { SIDE_CHAT_TITLE } from './side-chat-note';
import { Transcripts } from './transcripts';

/** The Sessions a side chat can ask beside: those that work in a folder of their own. */
const WITH_SIDE_CHATS: SessionKind[] = [SessionKind.Repo, SessionKind.Anonymous];

/**
 * Side chats (docs/specs/composer-and-conversation.md): a Session that asks a quick question beside another, with that Session's
 * conversation, folder, model and Access mode, while it keeps working. Its row names the Session it asks beside; it is
 * left out of the inbox, and is deleted or archived with that Session.
 */
@Injectable()
export class SideChats {
  private readonly logger = new Logger('agent');

  constructor(
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(SessionKinds) private readonly kinds: SessionKinds,
    @Inject(Transcripts) private readonly transcripts: Transcripts,
    @Inject(ConsoleRelay) private readonly relay: ConsoleRelay,
    @Inject(ReachableConnections) private readonly reachable: ReachableConnections,
    @Inject(RunRegistry) private readonly runs: RunRegistry,
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
    @Inject(MessageInterceptors) interceptors: MessageInterceptors,
  ) {
    // `/side <question>` and `/btw <question>` start a side chat and send it the question; the Session's run goes on.
    interceptors.register((session, text) => {
      const question = sideChatCommand(text);
      if (question === null) return null;
      const chat = this.start(session.id, question === '' ? undefined : question);
      return { message_id: crypto.randomUUID(), side_chat_id: chat.id };
    });
  }

  /**
   * Makes a side chat of `parentId` and answers it at once. Its conversation is copied from the Session's in the
   * background, then `text`, when given, is sent; a failure there shows as the side chat's own failure.
   */
  start(parentId: string, text?: string): Session {
    const parent = this.sessions.get(parentId);
    if (!WITH_SIDE_CHATS.includes(parent.kind) || this.sessions.round(parentId) || !this.kinds.get(parent.kind)) {
      throw new ApiError(409, ErrorCode.InvalidState, `a ${parent.kind} session has no side chats`);
    }
    refuseArchived(parent, 'changes');
    const row = this.sessions.create({
      kind: parent.kind,
      model: parent.model,
      effort: parent.effort,
      access_mode: parent.accessMode,
      sideChatOf: parent.id,
      ...(parent.kind === SessionKind.Repo && parent.repoId !== null && parent.branch !== null
        ? { repoId: parent.repoId, branch: parent.branch }
        : {}),
    });
    const chat = this.sessions.write(row.id, {
      title: SIDE_CHAT_TITLE,
      harness: parent.harness,
      interactionMode: parent.interactionMode,
      extraRepoIds: parent.extraRepoIds,
      ...(parent.kind === SessionKind.Anonymous ? { branch: parent.branch } : {}),
    });
    void this.carryOver(parent, chat)
      .then(() => {
        if (text !== undefined) this.runtime.send(chat.id, text, undefined, { typed: text });
      })
      .catch((error: unknown) => {
        const why = error instanceof Error ? error.message : String(error);
        this.logger.warn(`side chat ${chat.id} of session ${parent.id} did not start: ${why}`);
        this.sessions.setFailure(chat.id, `The side chat did not start: ${why}`);
        try {
          this.sessions.write(chat.id, { state: SessionState.Failed });
        } catch {
          // Deleted meanwhile.
        }
      });
    return this.sessions.view(chat);
  }

  /**
   * Copies the Session's Claude Code conversation into the side chat, up to its last finished reply. A Session that ran
   * on Codex or Cursor, or has said nothing yet, gives none: the side chat is told to read it with `read_session`.
   */
  private async carryOver(parent: SessionRow, chat: SessionRow): Promise<void> {
    if (
      parent.sdkSessionId === null ||
      parent.accountId === null ||
      parent.codexThreadId !== null ||
      parent.cursorSessionId !== null
    ) {
      return;
    }
    const kind = this.kinds.get(parent.kind);
    if (!kind) return;
    const configDir = this.relay.runDir(parent.accountId);
    const label = (server: string) => this.reachable.label(server);
    const said = await this.transcripts.messages(
      parent.sdkSessionId,
      kind.workingDir(parent),
      configDir,
      undefined,
      label,
    );
    // While the Session works, its last prompt's reply is not finished: the copy ends before that prompt.
    const lastPrompt = said.findLastIndex((message) => message.role === 'user');
    const finished = this.runs.get(parent.id) ? said.slice(0, Math.max(lastPrompt, 0)) : said;
    const reply = finished.findLast((message) => message.role === 'agent');
    if (!reply) return;
    const forked = await this.transcripts.fork(
      parent.sdkSessionId,
      kind.workingDir(parent),
      configDir,
      reply.id,
      label,
    );
    if (forked === null) return;
    this.sessions.write(chat.id, { sdkSessionId: forked, accountId: parent.accountId, agent: parent.agent });
  }
}
