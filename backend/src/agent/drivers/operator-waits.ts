import { Inject, Injectable } from '@nestjs/common';
import {
  AccessMode,
  type AgentQuestion,
  ApprovalStatus,
  InteractionMode,
  type QuestionAnswers,
  SessionState,
} from '@ops-console/shared';
import { type ApprovalRequest, ApprovalsService, type Decision } from '../../action-log/approvals.service';
import { STORE, type Store } from '../../db/store';
import { RunStepsLog } from '../run-steps';
import type { Run } from '../runs';
import { SessionsService } from '../sessions.service';

/** What a run waits on the operator for, the same for every agent: an Approval, or the answers to an Agent question. */
@Injectable()
export class OperatorWaits {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(ApprovalsService) private readonly approvals: ApprovalsService,
    @Inject(RunStepsLog) private readonly steps: RunStepsLog,
  ) {}

  /**
   * The Session waits on an Agent question until the operator answers it in its panel, in every Access mode. Resolves
   * with one answer per question id, or null when the operator dismissed it or the run ended.
   */
  async question(run: Run, requestId: string, questions: AgentQuestion[]): Promise<QuestionAnswers | null> {
    if (run.abort.signal.aborted) return null;
    const since = Date.now();
    run.waitingSince ??= since;
    const sessionId = run.sessionId;
    const answers = new Promise<QuestionAnswers | null>((resolve) => {
      const settle = (reply: QuestionAnswers | null) => {
        if (!run.questions.delete(requestId)) return;
        run.abort.signal.removeEventListener('abort', ended);
        this.store.emit('question.settled', { session_id: sessionId, request_id: requestId });
        resolve(reply);
      };
      const ended = () => settle(null);
      run.questions.set(requestId, {
        request: { request_id: requestId, questions, asked_at: new Date(since).toISOString() },
        settle,
      });
      run.abort.signal.addEventListener('abort', ended, { once: true });
    });
    this.store.emit('question.asked', { session_id: sessionId, request_id: requestId });
    this.sessions.setState(sessionId, SessionState.WaitingInput);
    const reply = await answers;
    this.steps.waited(requestId, Date.now() - since);
    this.resume(run);
    return reply;
  }

  /**
   * An Approval for an edit or a command the Session's Access mode asks about. Full access asks about nothing, except in
   * plan mode, where whatever the agent asks about reaches the operator (ADR 0006).
   */
  async ask(run: Run, request: ApprovalRequest, stepId: string): Promise<Decision> {
    if (run.accessMode === AccessMode.Full && run.interactionMode !== InteractionMode.Plan)
      return ApprovalStatus.Approved;
    const since = Date.now();
    run.waitingSince ??= since;
    run.waits++;
    this.sessions.setState(run.sessionId, SessionState.WaitingApproval);
    try {
      const decision = await this.approvals.request({
        ...request,
        subagentId: request.subagentId ?? run.toolAgents.get(stepId) ?? null,
      });
      // A declined `spawn_sessions` call never takes its id, which the next one would then take in its place.
      if (decision !== ApprovalStatus.Approved) run.spawnCallIds = run.spawnCallIds.filter((id) => id !== stepId);
      this.steps.waited(stepId, Date.now() - since);
      return decision;
    } finally {
      run.waits--;
      this.resume(run);
    }
  }

  /** Back to `working` once nothing is left to wait on. */
  private resume(run: Run): void {
    if (run.waits === 0 && run.questions.size === 0) {
      run.waitingSince = null;
      this.sessions.setState(run.sessionId, SessionState.Working);
    }
  }
}
