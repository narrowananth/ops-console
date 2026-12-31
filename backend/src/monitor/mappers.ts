import {
  type Alert,
  type AlertEvent,
  type AlertListItem,
  AlertStatus,
  type Fix,
  type JobSkill,
  LIST_LOG_LINE_MAX,
  type Report,
  type Review,
  type Sample,
} from '@ops-console/shared';
import { alertEvents, alertSamples, alerts, fixes, reports, reviews, routes, services } from '../db/schema';
import { parseCopiedSkill } from '../triggers/triggers.service';
import { suspicionOf } from './suspicious';

export type AlertRow = typeof alerts.$inferSelect;
/** An Alert's Samples and their source query. */
export type AlertSamplesRow = typeof alertSamples.$inferSelect;
export type ReportRow = typeof reports.$inferSelect;
export type ReviewRow = typeof reviews.$inferSelect;
export type FixRow = typeof fixes.$inferSelect;
export type RouteRow = typeof routes.$inferSelect;
export type ServiceRow = typeof services.$inferSelect;

export const parseJson = <T>(text: string | null, fallback: T): T =>
  text === null ? fallback : (JSON.parse(text) as T);

/** The Trigger skill a job copied at its start; null on a job from before Trigger skills. */
function followed(json: string | null): JobSkill | null {
  const copied = parseCopiedSkill(json);
  return copied && { name: copied.name, source: copied.source };
}

export function toReport(row: ReportRow): Report {
  return {
    id: row.id,
    alert_id: row.alertId,
    version: row.version,
    status: row.status,
    kind: row.kind,
    slug: row.slug,
    steps: parseJson(row.steps, []),
    replay: parseJson(row.replay, null),
    root_cause: row.rootCause,
    proposed_fix: row.proposedFix,
    diff: parseJson(row.diff, null),
    markdown: row.markdown,
    markdown_path: row.markdownPath,
    error_message: row.errorMessage,
    created_at: row.createdAt,
    started_at: row.startedAt ?? row.createdAt,
    finished_at: row.finishedAt,
    skill: followed(row.skill),
  };
}

export function toReview(row: ReviewRow): Review {
  return {
    id: row.id,
    report_id: row.reportId,
    decision: row.decision,
    kind: row.kind,
    decided_at: row.decidedAt,
    undone_at: row.undoneAt,
  };
}

export function toFix(row: FixRow): Fix {
  return {
    id: row.id,
    review_id: row.reviewId,
    session_id: row.sessionId,
    stage: row.stage,
    status: row.status,
    branch: row.branch,
    pr_number: row.prNumber,
    pr_url: row.prUrl,
    error_message: row.errorMessage,
    started_at: row.startedAt,
    finished_at: row.finishedAt,
    skill: followed(row.skill),
  };
}

export function toAlertEvent(row: typeof alertEvents.$inferSelect): AlertEvent {
  return {
    id: row.id,
    alert_id: row.alertId,
    kind: row.kind,
    actor: row.actor,
    data: parseJson(row.data, {}),
    at: row.at,
  };
}

/** What an Alert shows of its Route. */
type AlertRoute = Pick<RouteRow, 'id' | 'method' | 'path'>;

type AlertExtra = {
  waitingSince: string | null;
  sessionId: string | null;
  lastScannedAt: string | null;
  scanOverdue: boolean;
  awaitingProdCheck: boolean;
};

function alertFields(
  row: AlertRow,
  route: AlertRoute,
  service: ServiceRow,
  extra: AlertExtra,
): Omit<Alert, 'source_query'> {
  return {
    id: row.id,
    route: route.method ? { id: route.id, method: route.method, path: route.path } : null,
    service: {
      id: service.id,
      name: service.name,
      env: service.env,
      repo_id: service.repoId,
      repo_url: service.repoUrl,
    },
    connector: row.connector,
    fingerprint: row.fingerprint,
    http_status: row.httpStatus,
    source: row.source,
    severity: row.severity,
    status: row.status,
    title: row.title,
    log_line: row.logLine,
    event_count: row.eventCount,
    first_seen_at: row.firstSeenAt,
    last_seen_at: row.lastSeenAt,
    resolved_at: row.resolvedAt,
    regression_count: row.regressionCount,
    waiting_since: row.status === AlertStatus.Verified ? extra.waitingSince : null,
    session_id: extra.sessionId,
    last_scanned_at: extra.lastScannedAt,
    scan_overdue: extra.scanOverdue,
    awaiting_prod_check: extra.awaitingProdCheck,
    suspicious: suspicionOf({ method: route.method, path: route.path, message: row.logLine }),
  };
}

export const toAlert = (
  row: AlertRow,
  held: AlertSamplesRow,
  route: AlertRoute,
  service: ServiceRow,
  extra: AlertExtra,
): Alert => ({ ...alertFields(row, route, service, extra), source_query: held.sourceQuery });

/** An Alert for a list: no source query, and the log line cut to what a row shows. */
export function toAlertListItem(
  row: AlertRow,
  route: AlertRoute,
  service: ServiceRow,
  extra: AlertExtra,
): AlertListItem {
  const alert = alertFields(row, route, service, extra);
  return { ...alert, log_line: alert.log_line.slice(0, LIST_LOG_LINE_MAX) };
}

export const samplesOf = (held: AlertSamplesRow): Sample[] => parseJson(held.samples, []);
