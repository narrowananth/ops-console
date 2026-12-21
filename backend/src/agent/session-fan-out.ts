import { copyFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  type FanOutResult,
  type ModelId,
  SessionKind,
  type SkillRef,
  splitAttachments,
} from '@ops-console/shared';
import { ApiError } from '../common/errors';
import { Attachments } from './attachments';
import { AgentRuntime } from './runtime';
import { SessionGroups } from './session-groups';
import { SessionKinds } from './session-kinds';
import { SessionsService } from './sessions.service';

/**
 * Send to several models (t3code's multiple-model send): a new Repo Session's first message starts one Session per
 * picked model, each in a worktree of its own on the same branch. The Session the operator wrote in takes the first
 * model; every other model gets a new Session with the same Repo, branch, effort and Access mode, in the same group.
 */
@Injectable()
export class SessionFanOut {
  constructor(
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(SessionKinds) private readonly kinds: SessionKinds,
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
    @Inject(Attachments) private readonly attachments: Attachments,
    @Inject(SessionGroups) private readonly groups: SessionGroups,
  ) {}

  /** Why the Session cannot send to several models, or null when it can. */
  blocked(sessionId: string): string | null {
    const source = this.sessions.get(sessionId);
    const started =
      source.agent !== null ||
      source.sdkSessionId !== null ||
      source.codexThreadId !== null ||
      source.cursorSessionId !== null;
    if (
      source.kind !== SessionKind.Repo ||
      source.repoId === null ||
      source.branch === null ||
      source.prAction !== null ||
      started
    )
      return 'Several models need a new Session in a Repo: each gets its own worktree.';
    return null;
  }

  async send(sessionId: string, models: ModelId[], text: string, skill?: SkillRef): Promise<FanOutResult> {
    const why = this.blocked(sessionId);
    if (why !== null) throw new ApiError(409, ErrorCode.InvalidState, why);
    const source = this.sessions.get(sessionId);
    const create = this.kinds.get(SessionKind.Repo)?.create;
    if (!create) throw new ApiError(409, ErrorCode.InvalidState, 'Repo Sessions cannot be made here');
    const [first, ...rest] = models;
    const started: FanOutResult['started'] = [];
    // Every Session starts at once: one slow worktree does not hold back the others.
    const others = rest.map(async (model) => {
      try {
        const created = await create({
          kind: SessionKind.Repo,
          repo_id: source.repoId,
          branch: source.branch,
          model,
          effort: source.effort,
          access_mode: source.accessMode,
        });
        if (source.groupId !== null) this.groups.join([created.id], { groupId: source.groupId });
        await this.runtime.sendOperator(created.id, await this.withOwnFiles(sessionId, created.id, text), skill);
        return { model, session_id: created.id, error: null };
      } catch (error) {
        return { model, session_id: null, error: error instanceof Error ? error.message : String(error) };
      }
    });
    if (first !== undefined) {
      try {
        this.sessions.update(sessionId, { model: first });
        await this.runtime.sendOperator(sessionId, text, skill);
        started.push({ model: first, session_id: sessionId, error: null });
      } catch (error) {
        started.push({ model: first, session_id: null, error: error instanceof Error ? error.message : String(error) });
      }
    }
    started.push(...(await Promise.all(others)));
    return { started };
  }

  /** The message with each file it lists copied into the new Session's folder, which its run may read. */
  private async withOwnFiles(from: string, to: string, text: string): Promise<string> {
    const { attachments } = splitAttachments(text);
    const folder = this.attachments.folder(from);
    let out = text;
    for (const file of attachments) {
      if (path.dirname(file.path) !== folder) continue;
      const target = path.join(this.attachments.folder(to), path.basename(file.path));
      await mkdir(path.dirname(target), { recursive: true });
      await copyFile(file.path, target);
      out = out.split(file.path).join(target);
    }
    return out;
  }
}
