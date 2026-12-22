import { randomBytes } from 'node:crypto';
import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import {
  ACCESS_LIMIT_HEADER,
  type AccessMode,
  type DelegatedTask,
  DelegatedTaskState,
  delegationSchema,
  EnvironmentCapability,
  EnvironmentTool,
  type EnvironmentToolCall,
  ErrorCode,
  environmentSessionSchema,
  LinkKind,
  type LinkRequest,
  LinkRequestState,
  LinkState,
  SessionState,
} from '@ops-console/shared';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { SessionsService } from '../agent/sessions.service';
import { ApiError } from '../common/errors';
import { WsHub } from '../common/ws-hub';
import { delegatedTasks, linkRequests } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { EnvironmentIdentity } from './environment-identity';
import { LinkedEnvironments } from './linked-environments';

type TaskRow = typeof delegatedTasks.$inferSelect;
type RequestRow = typeof linkRequests.$inferSelect;

/** How often a Delegated task still going is read from its environment. */
const FOLLOW_EVERY_MS = 5000;
/** The longest a `delegated_tasks` call waits for a change. */
export const WAIT_MAX_MS = 10 * 60_000;

const ENDED = new Set([DelegatedTaskState.Done, DelegatedTaskState.Failed, DelegatedTaskState.Lost]);

/** A Delegated task's state from its Session's state there. */
export function taskStateOf(state: string): DelegatedTaskState {
  switch (state) {
    case SessionState.Working:
      return DelegatedTaskState.Working;
    case SessionState.WaitingInput:
    case SessionState.WaitingApproval:
      return DelegatedTaskState.Waiting;
    case SessionState.Failed:
      return DelegatedTaskState.Failed;
    default:
      return DelegatedTaskState.Done;
  }
}

/**
 * Delegated tasks and Link requests: the work an agent here hands to a Linked environment, followed until it ends, and
 * the cards an agent raises to ask the operator for a link. Their changes reach the Session's page as they happen; an
 * agent waits on them through its tools.
 */
@Injectable()
export class DelegatedTasks implements OnApplicationBootstrap, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private following = false;
  private readonly waiters = new Set<() => void>();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(WsHub) private readonly hub: WsHub,
    @Inject(LinkedEnvironments) private readonly links: LinkedEnvironments,
    @Inject(EnvironmentIdentity) private readonly identity: EnvironmentIdentity,
    @Inject(SessionsService) private readonly sessions: SessionsService,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.follow(), FOLLOW_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    for (const wake of this.waiters) wake();
  }

  list(sessionId: string): DelegatedTask[] {
    return this.store.db
      .select()
      .from(delegatedTasks)
      .where(eq(delegatedTasks.sessionId, sessionId))
      .all()
      .map((row) => this.view(row));
  }

  /** Starts `task` in `repo` on the environment `environment` names, at no more than `access`. */
  async delegate(
    sessionId: string,
    input: { environment: string; repo: string; task: string },
    access: AccessMode,
  ): Promise<DelegatedTask> {
    const link = this.links.resolve(input.environment);
    if (link.state === LinkState.Connected && !link.capabilities.includes(EnvironmentCapability.Delegation)) {
      throw new ApiError(409, ErrorCode.InvalidState, `${link.label} runs a console too old to take Delegated tasks`);
    }
    const session = this.sessions.get(sessionId);
    const made = await this.links.call(
      link.id,
      'POST',
      '/delegations',
      delegationSchema,
      {
        repo: input.repo,
        task: input.task,
        from: { environment: this.identity.describeNow().label, session: session.title },
      },
      { [ACCESS_LIMIT_HEADER]: access },
    );
    const id = `dtk_${randomBytes(9).toString('base64url')}`;
    const row = this.store.write((tx) =>
      tx
        .insert(delegatedTasks)
        .values({
          id,
          sessionId,
          environmentId: link.id,
          remoteSessionId: made.session_id,
          repo: made.repo,
          task: input.task,
          state: DelegatedTaskState.Working,
        })
        .returning()
        .get(),
    );
    this.changed(row);
    return this.view(row);
  }

  /**
   * The Session's Delegated tasks; with `waitMs`, first waits until one of them changes or ends, or the time is up, so an
   * agent can follow them without calling again and again.
   */
  async status(sessionId: string, waitMs: number, signal?: AbortSignal): Promise<DelegatedTask[]> {
    const before = this.list(sessionId);
    const going = before.filter((task) => !ENDED.has(task.state));
    if (waitMs <= 0 || going.length === 0) return before;
    const key = (tasks: DelegatedTask[]) => tasks.map((task) => `${task.id}:${task.state}`).join(',');
    const was = key(before);
    const until = Date.now() + Math.min(waitMs, WAIT_MAX_MS);
    while (Date.now() < until && !signal?.aborted) {
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          this.waiters.delete(wake);
          signal?.removeEventListener('abort', wake);
          resolve();
        };
        const timer = setTimeout(wake, Math.max(0, until - Date.now()));
        this.waiters.add(wake);
        signal?.addEventListener('abort', wake);
      });
      const now = this.list(sessionId);
      if (key(now) !== was) return now;
    }
    return this.list(sessionId);
  }

  /** Stops the task's Session there; the task ends as failed. */
  async cancel(id: string): Promise<DelegatedTask> {
    const row = this.row(id);
    await this.forward(row, EnvironmentTool.StopSession, { session_id: row.remoteSessionId });
    return this.update(row, {
      state: DelegatedTaskState.Failed,
      question: null,
      lastReply: row.lastReply ?? 'Cancelled.',
    });
  }

  /** Sends a message to the task's Session there: an answer to its question, or more to do. */
  async reply(id: string, text: string): Promise<DelegatedTask> {
    const row = this.row(id);
    await this.forward(row, EnvironmentTool.SendMessage, { session_id: row.remoteSessionId, text });
    return this.update(row, { state: DelegatedTaskState.Working, question: null });
  }

  /** An Environment tool forwarded to a Linked environment for a Session here running at `access`. */
  async forwardTool(
    environment: string,
    tool: EnvironmentTool,
    input: EnvironmentToolCall,
    access: AccessMode,
  ): Promise<unknown> {
    const link = this.links.resolve(environment);
    return this.links.call(link.id, 'POST', `/environment-tools/${tool}`, z.unknown(), input, {
      [ACCESS_LIMIT_HEADER]: access,
    });
  }

  // Link requests.

  requests(sessionId: string): LinkRequest[] {
    return this.store.db
      .select()
      .from(linkRequests)
      .where(eq(linkRequests.sessionId, sessionId))
      .all()
      .map((row) => requestView(row));
  }

  /** The agent asks the operator to link a machine; the card waits in the Session for the answer. */
  ask(
    sessionId: string,
    input: { reason: string; kind?: LinkKind | undefined; host?: string | undefined },
  ): LinkRequest {
    this.sessions.get(sessionId);
    const row = this.store.write((tx) =>
      tx
        .insert(linkRequests)
        .values({
          id: `lrq_${randomBytes(9).toString('base64url')}`,
          sessionId,
          reason: input.reason,
          kind: input.kind ?? null,
          host: input.host ?? null,
          state: LinkRequestState.Asked,
        })
        .returning()
        .get(),
    );
    this.requestChanged(row);
    return requestView(row);
  }

  /** The operator's answer: the environment linked for it, or null to decline. */
  answer(id: string, environmentId: string | null): LinkRequest {
    const row = this.store.db.select().from(linkRequests).where(eq(linkRequests.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'No such Link request');
    if (row.state !== LinkRequestState.Asked)
      throw new ApiError(409, ErrorCode.InvalidState, 'That Link request was answered');
    if (environmentId !== null) this.links.get(environmentId);
    const next = this.store.write((tx) =>
      tx
        .update(linkRequests)
        .set({
          state: environmentId === null ? LinkRequestState.Declined : LinkRequestState.Linked,
          environmentId,
        })
        .where(eq(linkRequests.id, id))
        .returning()
        .get(),
    );
    this.requestChanged(next);
    return requestView(next);
  }

  /** Waits for the operator to answer a Link request, at most `waitMs`. */
  async awaitAnswer(id: string, waitMs: number, signal?: AbortSignal): Promise<LinkRequest> {
    const until = Date.now() + waitMs;
    for (;;) {
      const row = this.store.db.select().from(linkRequests).where(eq(linkRequests.id, id)).get();
      if (!row) throw new ApiError(404, ErrorCode.NotFound, 'No such Link request');
      if (row.state !== LinkRequestState.Asked || Date.now() >= until || signal?.aborted) return requestView(row);
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          this.waiters.delete(wake);
          signal?.removeEventListener('abort', wake);
          resolve();
        };
        const timer = setTimeout(wake, Math.max(0, until - Date.now()));
        this.waiters.add(wake);
        signal?.addEventListener('abort', wake);
      });
    }
  }

  /** Reads each task still going from its environment, and records what changed. */
  async follow(): Promise<void> {
    if (this.following) return;
    this.following = true;
    try {
      const going = this.store.db
        .select()
        .from(delegatedTasks)
        .where(inArray(delegatedTasks.state, [DelegatedTaskState.Working, DelegatedTaskState.Waiting]))
        .all();
      for (const row of going) await this.followOne(row);
    } finally {
      this.following = false;
    }
  }

  private async followOne(row: TaskRow): Promise<void> {
    let link: ReturnType<LinkedEnvironments['get']>;
    try {
      link = this.links.get(row.environmentId);
    } catch {
      this.update(row, { state: DelegatedTaskState.Lost });
      return;
    }
    if (link.state !== LinkState.Connected) return;
    try {
      const view = await this.links.call(
        link.id,
        'POST',
        `/environment-tools/${EnvironmentTool.ReadSession}`,
        environmentSessionSchema,
        { session_id: row.remoteSessionId, limit: 1 },
      );
      const state = taskStateOf(view.state);
      const lastReply = view.replies.at(-1) ?? row.lastReply;
      if (state !== row.state || lastReply !== row.lastReply || view.question !== row.question) {
        this.update(row, { state, lastReply, question: view.question });
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) this.update(row, { state: DelegatedTaskState.Lost });
    }
  }

  private async forward(row: TaskRow, tool: EnvironmentTool, input: EnvironmentToolCall): Promise<void> {
    const session = this.sessions.get(row.sessionId);
    await this.links.call(row.environmentId, 'POST', `/environment-tools/${tool}`, z.unknown(), input, {
      [ACCESS_LIMIT_HEADER]: session.accessMode,
    });
  }

  private update(row: TaskRow, patch: Partial<Pick<TaskRow, 'state' | 'lastReply' | 'question'>>): DelegatedTask {
    const next = this.store.write((tx) =>
      tx
        .update(delegatedTasks)
        .set({ ...patch, updatedAt: new Date().toISOString() })
        .where(and(eq(delegatedTasks.id, row.id)))
        .returning()
        .get(),
    );
    this.changed(next);
    return this.view(next);
  }

  private row(id: string): TaskRow {
    const row = this.store.db.select().from(delegatedTasks).where(eq(delegatedTasks.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'No such Delegated task');
    return row;
  }

  private view(row: TaskRow): DelegatedTask {
    let label = row.environmentId;
    try {
      label = this.links.get(row.environmentId).label;
    } catch {
      // Unlinked since: the id stands in.
    }
    return {
      id: row.id,
      session_id: row.sessionId,
      environment_id: row.environmentId,
      environment_label: label,
      remote_session_id: row.remoteSessionId,
      repo: row.repo,
      task: row.task,
      state: row.state,
      last_reply: row.lastReply,
      question: row.question,
      created_at: row.createdAt,
      updated_at: row.updatedAt,
    };
  }

  private changed(row: TaskRow): void {
    this.hub.publish({
      event: 'delegated_task.changed',
      at: new Date().toISOString(),
      data: { id: row.id, session_id: row.sessionId, state: row.state },
    });
    this.wake();
  }

  private requestChanged(row: RequestRow): void {
    this.hub.publish({
      event: 'link_request.changed',
      at: new Date().toISOString(),
      data: { id: row.id, session_id: row.sessionId, state: row.state },
    });
    this.wake();
  }

  private wake(): void {
    for (const wake of [...this.waiters]) wake();
  }
}

function requestView(row: RequestRow): LinkRequest {
  return {
    id: row.id,
    session_id: row.sessionId,
    reason: row.reason,
    kind: row.kind,
    host: row.host,
    state: row.state,
    environment_id: row.environmentId,
    created_at: row.createdAt,
  };
}
