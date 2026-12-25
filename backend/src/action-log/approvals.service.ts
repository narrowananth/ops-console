import { Inject, Injectable } from '@nestjs/common';
import {
  ActionOutcome,
  type Approval,
  type ApprovalKind,
  ApprovalStatus,
  type approvalListQuerySchema,
  ErrorCode,
  type Page,
} from '@ops-console/shared';
import { and, desc, eq, lt, type SQL, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { ApiError } from '../common/errors';
import { afterCursor, toPage } from '../common/pagination';
import { actionLog, approvals, nowIso } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { maskSecrets } from '../secrets/secret-values';
import { ActionLogService } from './action-log.service';
import { redact } from './redact';

const SEQ = sql<number>`"approvals"."rowid"`;

export type Decision = ApprovalStatus.Approved | ApprovalStatus.Denied;

/** One file of an edit: its text before, null for a new file, and after. */
export type FileChange = { path: string; before: string | null; after: string };

/** An edit or a command Claude Code's Access mode asks about. */
export type ApprovalRequest = {
  /** Null for an edit: the Action Log does not record edits. */
  actionLogId: string | null;
  sessionId: string;
  kind: ApprovalKind;
  summary: string;
  /** The files an edit writes, for an agent that shows the change nowhere else. */
  changes?: FileChange[];
  /** The subagent whose tool call asked, when one did. */
  subagentId?: string | null;
};

const HIDDEN_TEXT_WARNING =
  'Part of this is hidden as a secret, and it runs as written. Deny it unless you know what the hidden part is.';

const linesOf = (text: string) => (text === '' ? [] : text.split('\n'));

/**
 * An edit as `-` and `+` lines, masked, without the lines both texts start and end with, whose number it gives. The
 * texts are compared as they are: a changed line that reads the same once masked is shown. Every line is shown when a
 * mask took a line break with it, since the masked lines are then no longer the ones compared.
 */
function changedLines(before: string, after: string, mask: (text: string) => string): string[] {
  const [old, now] = [linesOf(before), linesOf(after)];
  const [shownOld, shownNow] = [linesOf(mask(before)), linesOf(mask(after))];
  let head = 0;
  let tail = 0;
  if (shownOld.length === old.length && shownNow.length === now.length) {
    const shorter = Math.min(old.length, now.length);
    while (head < shorter && old[head] === now[head]) head++;
    while (tail < shorter - head && old.at(-1 - tail) === now.at(-1 - tail)) tail++;
  }
  return [
    ...shownOld.slice(head, shownOld.length - tail).map((line) => `- ${line}`),
    ...shownNow.slice(head, shownNow.length - tail).map((line) => `+ ${line}`),
    ...(head + tail === 0 ? [] : [`Lines that stay the same and are not shown: ${head + tail}`]),
  ];
}

/**
 * The summary and the changes with their secrets masked, before any line is left out. A mask can hide a script inside a
 * secret-looking value: say so.
 */
function shownSummary(summary: string, changes: FileChange[]): string {
  let hidden = false;
  const mask = (text: string) => {
    const shown = redact(maskSecrets(text));
    hidden ||= shown !== text;
    return shown;
  };
  const lines = [
    mask(summary),
    ...changes.flatMap((one) => [mask(one.path), ...changedLines(one.before ?? '', one.after, mask)]),
  ];
  return [...lines, ...(hidden ? [HIDDEN_TEXT_WARNING] : [])].join('\n');
}

@Injectable()
export class ApprovalsService {
  /** The agent's call waits on these until the operator decides. */
  private readonly waiting = new Map<string, (decision: Decision) => void>();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(ActionLogService) private readonly actionLog: ActionLogService,
  ) {}

  /** Creates a `pending` Approval and resolves with the operator's decision. */
  request(request: ApprovalRequest): Promise<Decision> {
    const id = crypto.randomUUID();
    const summary = shownSummary(request.summary, request.changes ?? []);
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

  /** Approving lets the call run; denying sets its Action Log row `denied` and tells the agent no. */
  decide(id: string, decision: Decision): Approval {
    this.store.write((tx, emit) => {
      const row = tx.select().from(approvals).where(eq(approvals.id, id)).get();
      if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such approval');
      if (row.status !== ApprovalStatus.Pending) {
        throw new ApiError(409, ErrorCode.InvalidState, `the approval is already ${row.status}`);
      }
      tx.update(approvals).set({ status: decision, decidedAt: nowIso }).where(eq(approvals.id, id)).run();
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
        },
      }));
  }
}
