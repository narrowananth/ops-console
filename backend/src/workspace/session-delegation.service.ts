import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import {
  AccessMode,
  ErrorCode,
  type Part,
  type QuestionRequest,
  SessionState,
  sessionMessageText,
  type WsEvent,
} from '@ops-console/shared';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  DelegatedState,
  type DelegatedStatus,
  type SentToSession,
  type SessionDelegation,
  type WaitResult,
} from '../agent/delegation-tools';
import type { Run } from '../agent/runs';
import { AgentRuntime } from '../agent/runtime';
import { type SessionRow, SessionsService } from '../agent/sessions.service';
import { ApiError } from '../common/errors';
import { WsHub } from '../common/ws-hub';
import { type SpawnRecord, sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';

/** How much of a Spawned Session's reply is kept as its result. */
export const RESULT_LIMIT = 6000;

/** Access modes from least to most allowed: a Session may message only one at or below its own. */
const ACCESS_ORDER = [AccessMode.Supervised, AccessMode.AcceptEdits, AccessMode.Auto, AccessMode.Full];
export const allowsNoMore = (target: AccessMode, sender: AccessMode): boolean =>
  ACCESS_ORDER.indexOf(target) <= ACCESS_ORDER.indexOf(sender);

/**
 * The reply a run ended with: its text after the last tool call, or its last text when it ended on a tool call. Cut to
 * `RESULT_LIMIT`.
 */
export function resultOf(parts: Part[]): string | null {
  let after = parts.length;
  while (after > 0 && (parts[after - 1]?.kind === 'text' || parts[after - 1]?.kind === 'code')) after--;
  const tail = parts
    .slice(after)
    .map((part) =>
      part.kind === 'text' ? part.text : part.kind === 'code' ? `\`\`\`${part.lang}\n${part.text}\n\`\`\`` : '',
    )
    .join('\n')
    .trim();
  const last = [...parts].reverse().find((part): part is Extract<Part, { kind: 'text' }> => part.kind === 'text');
  const text = tail || last?.text.trim() || '';
  if (text === '') return null;
  return text.length > RESULT_LIMIT ? `${text.slice(0, RESULT_LIMIT)}\n[cut: the rest is on the Session's page]` : text;
}

/** The Agent question as the starting Session's agent reads it in a message. */
export function questionText(child: { id: string; title: string }, request: QuestionRequest): string {
  const lines = request.questions.map((question) => {
    const options = question.options.map((option) => option.label).join(' | ');
    const how = question.secret
      ? ' (a secret: only the operator answers it)'
      : question.multi_select
        ? ' (pick any)'
        : '';
    return `- id "${question.id}": ${question.text}${options ? ` Options: ${options}.` : ''}${how}`;
  });
  return [
    `The Session "${child.title}" (${child.id}) you started asks, and waits (request_id ${request.request_id}):`,
    ...lines,
    "Answer with answer_session_question when the answer follows from its task or the operator's instructions; otherwise ask the operator, who can also answer it on that Session's page.",
  ].join('\n');
}

type Waiter = {
  parentId: string;
  ids: string[] | undefined;
  resolve: (timedOut: boolean) => void;
};

/**
 * Carries work between a Session and the Sessions its agent started with `spawn_sessions` (t3code's delegated tasks):
 * each one's result reaches the starting Session as a message when its run ends, and so does a question it asks;
 * waits end on either. Also sends one Session's message to another, only to a Session whose Access mode allows no
 * more than the sender's.
 */
@Injectable()
export class SessionDelegationService implements SessionDelegation, OnModuleDestroy {
  private readonly logger = new Logger(SessionDelegationService.name);
  private readonly waiters = new Set<Waiter>();
  /** Set as the daemon stops: an event heard just before reads nothing from the database it closes. */
  private stopped = false;

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
    @Inject(WsHub) hub: WsHub,
  ) {
    runtime.setSessionDelegation(this);
    runtime.afterRuns((session, _done, run) => this.ended(session, run));
    hub.tap((event) => this.heard(event));
  }

  onModuleDestroy(): void {
    this.stopped = true;
  }

  status(sessionId: string, ids?: string[]): DelegatedStatus[] {
    const read = this.childrenOf(sessionId, ids).map((child) => this.statusOf(child));
    this.delivered(read);
    return read;
  }

  async wait(
    sessionId: string,
    ids: string[] | undefined,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<WaitResult> {
    const named = ids === undefined ? undefined : this.childrenOf(sessionId, ids).map((child) => child.id);
    if (!this.waitOver(sessionId, named)) {
      const timedOut = await new Promise<boolean>((resolve) => {
        const waiter: Waiter = { parentId: sessionId, ids: named, resolve: () => undefined };
        const timer = setTimeout(() => done(true), timeoutMs);
        const aborted = () => done(true);
        const done = (late: boolean) => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', aborted);
          this.waiters.delete(waiter);
          resolve(late);
        };
        waiter.resolve = done;
        signal?.addEventListener('abort', aborted, { once: true });
        this.waiters.add(waiter);
      });
      return { timed_out: timedOut, sessions: this.status(sessionId, named) };
    }
    return { timed_out: false, sessions: this.status(sessionId, named) };
  }

  cancel(sessionId: string, ids: string[]): DelegatedStatus[] {
    for (const child of this.childrenOf(sessionId, ids)) {
      this.sessions.clearQueue(child.id);
      if (this.runtime.busy(child.id)) this.runtime.stop(child.id);
    }
    return this.childrenOf(sessionId, ids).map((child) => this.statusOf(child));
  }

  answer(sessionId: string, childId: string, requestId: string, answers: Record<string, string[]>): void {
    const [child] = this.childrenOf(sessionId, [childId]);
    if (!child) throw new ApiError(404, ErrorCode.NotFound, 'no such Session started from this one');
    const open = this.runtime.questions(child.id).find((request) => request.request_id === requestId);
    if (!open)
      throw new ApiError(404, ErrorCode.NotFound, 'no such question: it was answered, dismissed or its run ended');
    if (open.questions.some((question) => question.secret)) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        'it asks for a secret: only the operator answers it, on its page',
      );
    }
    this.runtime.answerQuestion(child.id, requestId, answers);
  }

  async send(
    sessionId: string,
    input: { session_id: string; text: string; mode: 'auto' | 'queue' },
  ): Promise<SentToSession> {
    const sender = this.sessions.get(sessionId);
    if (input.session_id === sessionId) throw new ApiError(409, ErrorCode.InvalidState, 'that is this Session');
    const target = this.found(input.session_id);
    if (target.archivedAt !== null) throw new ApiError(409, ErrorCode.InvalidState, 'that Session is archived');
    if (!allowsNoMore(target.accessMode, sender.accessMode)) {
      throw new ApiError(
        403,
        ErrorCode.InvalidState,
        `"${target.title}" runs in a wider Access mode than this Session: only the operator can message it`,
      );
    }
    const text = sessionMessageText({ id: sender.id, title: sender.title }, input.text);
    if (input.mode === 'auto' && this.runtime.busy(target.id)) {
      const steered = await this.runtime.steer(target.id, text);
      return { session_id: target.id, title: target.title, how: steered.steered ? 'steered' : 'queued' };
    }
    const busy = this.runtime.busy(target.id);
    this.runtime.queue(target.id, text);
    return { session_id: target.id, title: target.title, how: busy ? 'queued' : 'started' };
  }

  /** A Spawned Session's run ended: its result is kept, and reaches the starting Session unless a wait takes it. */
  private ended(child: SessionRow, run: Run): void {
    if (child.spawnedBySessionId === null) return;
    const result = resultOf(run.parts) ?? (run.failure ? `The run failed: ${run.failure}` : 'It ended with no reply.');
    const at = new Date().toISOString();
    this.record(child.id, { result, resultAt: at, deliveredAt: undefined });
    const parentId = child.spawnedBySessionId;
    const waited = [...this.waiters].some(
      (waiter) => waiter.parentId === parentId && (waiter.ids === undefined || waiter.ids.includes(child.id)),
    );
    this.check(parentId);
    if (waited) return;
    const outcome = run.stopped ? 'was stopped' : run.failure ? 'failed' : 'finished';
    this.tell(
      parentId,
      { id: child.id, title: this.found(child.id).title },
      `The Session you started ${outcome}. Its result:\n\n${result}`,
      () => this.record(child.id, { deliveredAt: new Date().toISOString() }),
    );
  }

  /** Adds to what the console keeps of a Spawned Session's task. */
  private record(id: string, change: Partial<SpawnRecord>): void {
    const spawn = this.sessions.get(id).spawn ?? { callId: null, role: null };
    this.sessions.write(id, { spawn: { ...spawn, ...change } });
  }

  /** A change to a Spawned Session ends a wait on it; a question it asks reaches the starting Session. */
  private heard(event: WsEvent): void {
    const data = event.data as { session_id?: unknown; request_id?: unknown } | undefined;
    if (typeof data?.session_id !== 'string') return;
    const childId = data.session_id;
    if (event.event !== 'session.updated' && event.event !== 'question.asked' && event.event !== 'session.finished')
      return;
    // After the write or the steer that sent the event, never inside it.
    setImmediate(() => {
      if (this.stopped) return;
      const child = this.store.db.select().from(sessions).where(eq(sessions.id, childId)).get();
      if (!child || child.spawnedBySessionId === null) return;
      const parentId = child.spawnedBySessionId;
      const waited = [...this.waiters].some(
        (waiter) => waiter.parentId === parentId && (waiter.ids === undefined || waiter.ids.includes(child.id)),
      );
      this.check(parentId);
      if (event.event !== 'question.asked' || waited) return;
      const request = this.runtime.questions(child.id).find((one) => one.request_id === data.request_id);
      if (request) this.tell(parentId, { id: child.id, title: child.title }, questionText(child, request));
    });
  }

  /** Puts a Spawned Session's report into the starting Session: into its turn when one runs, else it starts one. */
  private tell(parentId: string, from: { id: string; title: string }, text: string, sent?: () => void): void {
    const message = sessionMessageText(from, text);
    const go = this.runtime.busy(parentId)
      ? this.runtime.steer(parentId, message)
      : Promise.resolve(this.runtime.queue(parentId, message));
    void go.then(
      () => sent?.(),
      (error: unknown) =>
        this.logger.warn(
          `Session ${from.id}'s report did not reach Session ${parentId}: ${error instanceof Error ? error.message : String(error)}`,
        ),
    );
  }

  /** Ends each wait of `parentId` that is over. */
  private check(parentId: string): void {
    for (const waiter of [...this.waiters]) {
      if (waiter.parentId === parentId && this.waitOver(parentId, waiter.ids)) waiter.resolve(false);
    }
  }

  /** Every named Spawned Session stopped working, or one asks or needs the operator. None working ends it too. */
  private waitOver(parentId: string, ids: string[] | undefined): boolean {
    const states = this.childrenOf(parentId, ids).map((child) => this.stateOf(child));
    if (states.some((state) => state === DelegatedState.Asks || state === DelegatedState.NeedsOperator)) return true;
    return states.every((state) => state !== DelegatedState.Working);
  }

  private stateOf(child: SessionRow): DelegatedState {
    if (this.runtime.busy(child.id)) {
      if (this.runtime.questions(child.id).length > 0) return DelegatedState.Asks;
      if (child.state === SessionState.WaitingApproval) return DelegatedState.NeedsOperator;
      return DelegatedState.Working;
    }
    const resultAt = child.spawn?.resultAt;
    const fresh = resultAt !== undefined && (child.runFinishedAt === null || resultAt >= child.runFinishedAt);
    if (fresh) return DelegatedState.Finished;
    // A run that just ended has its result written a moment after its state: it works until then.
    return child.runFinishedAt !== null && child.runStartedAt !== null ? DelegatedState.Working : DelegatedState.Idle;
  }

  private statusOf(child: SessionRow): DelegatedStatus {
    const state = this.stateOf(child);
    const question = state === DelegatedState.Asks ? (this.runtime.questions(child.id)[0] ?? null) : null;
    const pull = this.sessions.pullRequestsFor(child.id).at(-1);
    return {
      session_id: child.id,
      title: child.title,
      repo: child.repoId,
      role: child.spawn?.role ?? null,
      state,
      run_outcome: child.runOutcome,
      branch: child.branch,
      pull_request: pull?.url ?? null,
      question: question === null ? null : { request_id: question.request_id, questions: question.questions },
      result: state === DelegatedState.Finished ? (child.spawn?.result ?? null) : null,
    };
  }

  /** Marks the results read as delivered. */
  private delivered(read: DelegatedStatus[]): void {
    const ids = read.filter((one) => one.result !== null).map((one) => one.session_id);
    if (ids.length === 0) return;
    this.store.write((tx) => {
      tx.update(sessions)
        .set({ spawn: sql`json_set(${sessions.spawn}, '$.deliveredAt', ${new Date().toISOString()})` })
        .where(inArray(sessions.id, ids))
        .run();
    });
  }

  /** The Sessions `parentId` started, or those of `ids` it started; one it did not start is refused. */
  private childrenOf(parentId: string, ids?: string[]): SessionRow[] {
    const rows = this.store.db
      .select()
      .from(sessions)
      .where(
        ids === undefined
          ? eq(sessions.spawnedBySessionId, parentId)
          : and(eq(sessions.spawnedBySessionId, parentId), inArray(sessions.id, ids)),
      )
      .orderBy(sessions.createdAt)
      .all();
    const missing = ids?.filter((id) => !rows.some((row) => row.id === id)) ?? [];
    if (missing.length > 0) {
      throw new ApiError(404, ErrorCode.NotFound, `not a Session started from this one: ${missing.join(', ')}`);
    }
    return rows;
  }

  private found(id: string): SessionRow {
    try {
      return this.sessions.get(id);
    } catch {
      throw new ApiError(404, ErrorCode.NotFound, `no Session ${id}`);
    }
  }
}
