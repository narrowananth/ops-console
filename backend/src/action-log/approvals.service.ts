import { Inject, Injectable } from '@nestjs/common';
import {
  ActionOutcome,
  APPROVAL_REMEMBERS,
  type Approval,
  type ApprovalGrant,
  ApprovalKind,
  ApprovalRemember,
  ApprovalStatus,
  type approvalListQuerySchema,
  ErrorCode,
  type Page,
} from '@ops-console/shared';
import { and, desc, eq, isNull, lt, or, type SQL, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { ApiError } from '../common/errors';
import { afterCursor, toPage } from '../common/pagination';
import { actionLog, approvalGrants, approvals, nowIso, sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { ActionLogService } from './action-log.service';
import { redact } from './redact';

const SEQ = sql<number>`"approvals"."rowid"`;

export type Decision = ApprovalStatus.Approved | ApprovalStatus.Denied;

/** The operator's answer: yes or no, how long a yes lasts. */
export type DecisionInput = { decision: Decision; remember?: ApprovalRemember };

/** What an Approval grant matches: every file edit, or the exact command or write the Approval showed. */
const grantMatch = (kind: ApprovalKind, summary: string): string => (kind === ApprovalKind.Edit ? '*' : summary);

/** An edit or a command Claude Code's Access mode asks about. */
export type ApprovalRequest = {
  /** Null for an edit: the Action Log does not record edits. */
  actionLogId: string | null;
  sessionId: string;
  kind: ApprovalKind;
  summary: string;
  /** The subagent whose tool call asked, when one did. */
  subagentId?: string | null;
};

@Injectable()
export class ApprovalsService {
  /** The agent's call waits on these until the operator decides. */
  private readonly waiting = new Map<string, (decision: Decision) => void>();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(ActionLogService) private readonly actionLog: ActionLogService,
  ) {}

  /** Whether a remembered yes covers `request`: one for its Session, or one for every Session. */
  granted(request: ApprovalRequest): boolean {
    if (!APPROVAL_REMEMBERS[request.kind].includes(ApprovalRemember.Session)) return false;
    const match = grantMatch(request.kind, redact(request.summary));
    return (
      this.store.db
        .select({ id: approvalGrants.id })
        .from(approvalGrants)
        .where(
          and(
            eq(approvalGrants.kind, request.kind),
            eq(approvalGrants.match, match),
            or(isNull(approvalGrants.sessionId), eq(approvalGrants.sessionId, request.sessionId)),
          ),
        )
        .get() !== undefined
    );
  }

  /** The remembered yeses, newest first, with the title of the Session each one covers. */
  grants(): ApprovalGrant[] {
    return this.store.db
      .select({ grant: approvalGrants, title: sessions.title })
      .from(approvalGrants)
      .leftJoin(sessions, eq(approvalGrants.sessionId, sessions.id))
      .orderBy(desc(approvalGrants.createdAt), desc(approvalGrants.id))
      .all()
      .map(({ grant, title }) => ({
        id: grant.id,
        session_id: grant.sessionId,
        session_title: title,
        kind: grant.kind,
        match: grant.match,
        created_at: grant.createdAt,
      }));
  }

  /** Forgets a remembered yes: the next such request asks again. One already gone is no error. */
  removeGrant(id: string): void {
    this.store.write((tx, emit) => {
      tx.delete(approvalGrants).where(eq(approvalGrants.id, id)).run();
      emit('settings.updated', { keys: ['approval_grants'] });
    });
  }

  /** Creates a `pending` Approval and resolves with the operator's decision. */
  request(request: ApprovalRequest): Promise<Decision> {
    const id = crypto.randomUUID();
    const summary = redact(request.summary);
    const decision = new Promise<Decision>((resolve) => this.waiting.set(id, resolve));
    this.store.write((tx, emit) => {
      tx.insert(approvals)
        .values({
          id,
          actionLogId: request.actionLogId,
          sessionId: request.sessionId,
          kind: request.kind,
          summary,
          subagentId: request.subagentId ?? null,
        })
        .run();
      emit('approval.requested', {
        approval_id: id,
        session_id: request.sessionId,
        kind: request.kind,
        summary,
      });
    });
    return decision;
  }

  /**
   * Approving lets the call run; denying sets its Action Log row `denied` and tells the agent no. A yes remembered for
   * the Session or always adds an Approval grant, where the Approval's kind allows it (`APPROVAL_REMEMBERS`).
   */
  decide(id: string, { decision, remember = ApprovalRemember.Once }: DecisionInput): Approval {
    this.store.write((tx, emit) => {
      const row = tx.select().from(approvals).where(eq(approvals.id, id)).get();
      if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such approval');
      if (row.status !== ApprovalStatus.Pending) {
        throw new ApiError(409, ErrorCode.InvalidState, `the approval is already ${row.status}`);
      }
      if (!APPROVAL_REMEMBERS[row.kind].includes(remember)) {
        throw new ApiError(409, ErrorCode.InvalidState, `this approval cannot be remembered for ${remember}`);
      }
      const kept = decision === ApprovalStatus.Approved && remember !== ApprovalRemember.Once ? remember : null;
      tx.update(approvals)
        .set({ status: decision, decidedAt: nowIso, remember: kept })
        .where(eq(approvals.id, id))
        .run();
      if (kept !== null && (kept === ApprovalRemember.Always || row.sessionId !== null)) {
        tx.insert(approvalGrants)
          .values({
            id: crypto.randomUUID(),
            sessionId: kept === ApprovalRemember.Always ? null : row.sessionId,
            kind: row.kind,
            match: grantMatch(row.kind, row.summary),
          })
          .run();
      }
      if (decision === ApprovalStatus.Denied && row.actionLogId !== null) {
        this.actionLog.close(tx, emit, row.actionLogId, ActionOutcome.Denied, null);
      }
      emit('approval.decided', { approval_id: id, decision });
    });
    this.waiting.get(id)?.(decision);
    this.waiting.delete(id);
    return this.get(id);
  }

  /**
   * Start-up recovery, or one Session's run stopped: nothing waits on its `pending` Approvals any more. A call still
   * waiting on one is told no.
   */
  expirePending(sessionId?: string): void {
    const pending = eq(approvals.status, ApprovalStatus.Pending);
    const expired = this.store.write((tx, emit) => {
      const rows = tx
        .update(approvals)
        .set({ status: ApprovalStatus.Expired, decidedAt: nowIso })
        .where(sessionId === undefined ? pending : and(pending, eq(approvals.sessionId, sessionId)))
        .returning()
        .all();
      for (const row of rows) {
        if (row.actionLogId !== null)
          this.actionLog.close(tx, emit, row.actionLogId, ActionOutcome.Failed, 'interrupted');
        emit('approval.decided', { approval_id: row.id, decision: ApprovalStatus.Expired });
      }
      return rows;
    });
    for (const row of expired) {
      this.waiting.get(row.id)?.(ApprovalStatus.Denied);
      this.waiting.delete(row.id);
    }
  }

  get(id: string): Approval {
    const approval = this.select(eq(approvals.id, id), 1)[0]?.approval;
    if (!approval) throw new ApiError(404, ErrorCode.NotFound, 'no such approval');
    return approval;
  }

  list(query: z.infer<typeof approvalListQuerySchema>): Page<Approval> {
    const filters: (SQL | undefined)[] = [query.status === undefined ? undefined : eq(approvals.status, query.status)];
    const after = afterCursor(query.cursor);
    if (after !== undefined) filters.push(lt(SEQ, Number(after)));
    const page = toPage(this.select(and(...filters), query.limit + 1), query.limit, ({ seq }) => String(seq));
    return { data: page.data.map(({ approval }) => approval), meta: page.meta };
  }

  /** Newest first, in insertion order. */
  private select(where: SQL | undefined, limit: number): { approval: Approval; seq: number }[] {
    return this.store.db
      .select({
        approval: approvals,
        seq: SEQ,
        target: actionLog.target,
        command: actionLog.command,
      })
      .from(approvals)
      .leftJoin(actionLog, eq(approvals.actionLogId, actionLog.id))
      .where(where)
      .orderBy(desc(SEQ))
      .limit(limit)
      .all()
      .map(({ approval, seq, target, command }) => ({
        seq,
        approval: {
          id: approval.id,
          action_log_id: approval.actionLogId,
          session_id: approval.sessionId,
          kind: approval.kind,
          summary: approval.summary,
          status: approval.status,
          requested_at: approval.requestedAt,
          decided_at: approval.decidedAt,
          target,
          command,
          subagent_id: approval.subagentId,
          trust_cli: approval.trustCli,
          remember: approval.remember,
        },
      }));
  }
}
