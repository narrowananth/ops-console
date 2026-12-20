import { Inject, Injectable } from '@nestjs/common';
import { AccessMode, ApprovalStatus, InteractionMode, SessionState } from '@ops-console/shared';
import { type ApprovalRequest, ApprovalsService, type Decision } from '../../action-log/approvals.service';
import { RunStepsLog } from '../run-steps';
import type { Run } from '../runs';
import { SessionsService } from '../sessions.service';

/** What a run waits on the operator for, the same for every agent: an Approval, or the answer to the agent's question. */
@Injectable()
export class OperatorWaits {
  constructor(
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(ApprovalsService) private readonly approvals: ApprovalsService,
    @Inject(RunStepsLog) private readonly steps: RunStepsLog,
  ) {}

  /** The Session waits for the operator's next message, which answers the question (Behavior 8). */
  async question(run: Run, stepId: string): Promise<string> {
    const since = Date.now();
    run.waitingSince ??= since;
    const answer = new Promise<string>((resolve) => {
      run.answer = (text) => {
        run.answer = null;
        resolve(text);
      };
    });
    this.sessions.setState(run.sessionId, SessionState.WaitingInput);
    const text = await answer;
    this.steps.waited(stepId, Date.now() - since);
    this.resume(run);
    return text;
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
    const decision = await this.approvals.request({
      ...request,
      subagentId: request.subagentId ?? run.toolAgents.get(stepId) ?? null,
    });
    run.waits--;
    this.steps.waited(stepId, Date.now() - since);
    this.resume(run);
    return decision;
  }

  /** Back to `working` once nothing is left to wait on. */
  private resume(run: Run): void {
    if (run.waits === 0 && run.answer === null) {
      run.waitingSince = null;
      this.sessions.setState(run.sessionId, SessionState.Working);
    }
  }
}
