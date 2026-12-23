import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  FEEDBACK_PER_HOUR,
  FEEDBACK_PER_SESSION_HOUR,
  FEEDBACK_SETTING_DEFAULT,
  type FeedbackInput,
  FeedbackMode,
  type FeedbackReport,
  type FeedbackSetting,
  FeedbackSource,
  type FeedbackTraceEntry,
  feedbackIssueUrl,
  feedbackSettingSchema,
  feedbackTraceEntrySchema,
} from '@ops-console/shared';
import { and, count, desc, eq, gte } from 'drizzle-orm';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { SESSION, type Session } from '../common/session';
import { feedbackReports } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { scrubFeedbackText } from './scrub';
import { feedbackTrace } from './trace';

export const FEEDBACK_SETTING = 'feedback';
const HOUR_MS = 60 * 60 * 1000;
/** Most reports the list keeps; the oldest go first. */
const KEPT_REPORTS = 200;

type Row = typeof feedbackReports.$inferSelect;
const traceSchema = z.array(feedbackTraceEntrySchema);

/** Who files a report and about what: the Session it is about, and how many of its latest turns the trace covers. */
export type FeedbackFrom = { source: FeedbackSource; sessionId: string | null; turns: number };

/**
 * Feedback reports: kept on this machine, never sent (PRIVACY.md). Each is scrubbed before it is stored, carries a
 * content-free trace of its Session's latest turns, and opens as a pre-filled GitHub issue the operator may file.
 */
@Injectable()
export class FeedbackReports {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SESSION) private readonly session: Session,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
  ) {
    registry.register({ key: FEEDBACK_SETTING, schema: feedbackSettingSchema, default: FEEDBACK_SETTING_DEFAULT });
  }

  setting(): FeedbackSetting {
    return this.settings.get(FEEDBACK_SETTING, feedbackSettingSchema);
  }

  saveSetting(setting: FeedbackSetting): FeedbackSetting {
    this.settings.update({ [FEEDBACK_SETTING]: setting });
    return setting;
  }

  /**
   * Keeps a report. An agent's report needs the mode on (or, in When I ask, the operator's request) and is held to
   * {@link FEEDBACK_PER_SESSION_HOUR} an hour per Session; every report to {@link FEEDBACK_PER_HOUR} an hour.
   */
  record(input: FeedbackInput, from: FeedbackFrom, operatorAsked = true): FeedbackReport {
    if (from.source === FeedbackSource.Agent) {
      const { mode } = this.setting();
      if (mode === FeedbackMode.Off) {
        throw new ApiError(409, ErrorCode.InvalidState, 'Feedback reports are off in Settings › Diagnostics.');
      }
      if (mode === FeedbackMode.OnRequest && !operatorAsked) {
        throw new ApiError(
          409,
          ErrorCode.InvalidState,
          'Feedback reports are filed only when the operator asks for one. Tell the operator instead.',
        );
      }
    }
    const since = new Date(Date.now() - HOUR_MS).toISOString();
    const db = this.store.db;
    const lastHour = (sessionId?: string) =>
      db
        .select({ n: count() })
        .from(feedbackReports)
        .where(
          and(
            gte(feedbackReports.createdAt, since),
            sessionId === undefined ? undefined : eq(feedbackReports.sessionId, sessionId),
          ),
        )
        .get()?.n ?? 0;
    if (
      from.source === FeedbackSource.Agent &&
      from.sessionId !== null &&
      lastHour(from.sessionId) >= FEEDBACK_PER_SESSION_HOUR
    ) {
      throw new ApiError(
        429,
        ErrorCode.RateLimited,
        `This Session filed ${FEEDBACK_PER_SESSION_HOUR} reports in the last hour; no more until it has passed.`,
      );
    }
    if (lastHour() >= FEEDBACK_PER_HOUR) {
      throw new ApiError(
        429,
        ErrorCode.RateLimited,
        `${FEEDBACK_PER_HOUR} reports were filed in the last hour; no more until it has passed.`,
      );
    }
    const trace = from.sessionId === null ? [] : feedbackTrace(db, from.sessionId, from.turns);
    const row: Row = {
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      source: from.source,
      sessionId: from.sessionId,
      kind: input.kind,
      subject: scrubFeedbackText(input.subject).slice(0, 100),
      expected: scrubFeedbackText(input.expected),
      actual: scrubFeedbackText(input.actual),
      workaround: scrubFeedbackText(input.workaround ?? ''),
      version: this.session.version,
      platform: `${process.platform} ${os.release()} ${process.arch}`,
      trace: JSON.stringify(trace),
    };
    this.store.write((tx) => {
      tx.insert(feedbackReports).values(row).run();
      const old = tx
        .select({ id: feedbackReports.id })
        .from(feedbackReports)
        .orderBy(desc(feedbackReports.createdAt))
        .all()
        .slice(KEPT_REPORTS);
      for (const one of old) tx.delete(feedbackReports).where(eq(feedbackReports.id, one.id)).run();
    });
    return view(row);
  }

  /** Every report kept, newest first. */
  list(): FeedbackReport[] {
    return this.store.db.select().from(feedbackReports).orderBy(desc(feedbackReports.createdAt)).all().map(view);
  }

  remove(id: string): void {
    const gone = this.store.write((tx) => tx.delete(feedbackReports).where(eq(feedbackReports.id, id)).run());
    if (gone.changes === 0) throw new ApiError(404, ErrorCode.NotFound, 'No feedback report with that id.');
  }
}

function view(row: Row): FeedbackReport {
  const parsed = traceSchema.safeParse(JSON.parse(row.trace));
  const trace: FeedbackTraceEntry[] = parsed.success ? parsed.data : [];
  const report = {
    id: row.id,
    created_at: row.createdAt,
    source: row.source,
    session_id: row.sessionId,
    kind: row.kind,
    subject: row.subject,
    expected: row.expected,
    actual: row.actual,
    workaround: row.workaround,
    version: row.version,
    platform: row.platform,
    trace,
  };
  return { ...report, issue_url: feedbackIssueUrl(report) };
}
