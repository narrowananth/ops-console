import { Inject, Injectable } from '@nestjs/common';
import {
  type Alert,
  type AlertActor,
  type AlertCounts,
  type AlertDetail,
  type AlertEvent,
  AlertEventKind,
  type AlertListItem,
  type AlertOverview,
  type AlertPage,
  AlertStatus,
  type AlertSummary,
  alertsQuerySchema,
  type CheckInterval,
  ErrorCode,
  LIST_LOG_LINE_MAX,
  LOG_SOURCES,
  type LogSource,
  type Report,
  ScanStatus,
  SEVERITIES,
  type Severity,
} from '@ops-console/shared';
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, ne, notInArray, or, type SQL, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { ApiError } from '../common/errors';
import { afterCursor, toPage } from '../common/pagination';
import {
  alertEvents,
  alertSamples,
  alerts,
  fixes,
  reports,
  reviews,
  routes,
  scans,
  services,
  sessions,
} from '../db/schema';
import { STORE, type Store, type Tx } from '../db/store';
import { awaitingProdCheck, freshnessOf, type ScopedScan, scopedScan } from './freshness';
import { logSourceConfig } from './log-source-config';
import {
  type AlertRow,
  type AlertSamplesRow,
  type RouteRow,
  type ServiceRow,
  samplesOf,
  toAlert,
  toAlertEvent,
  toAlertListItem,
  toFix,
  toReport,
  toReview,
} from './mappers';
import { suspicionOf } from './suspicious';

const CLOSED = [AlertStatus.Resolved, AlertStatus.Dismissed];

const SEQ = sql`"alert_events"."rowid"`;

/** Events that put an Alert in `verified`: the newest one is when it began waiting (ADR 0002). */
const ENTERED_VERIFIED = [AlertEventKind.Verified, AlertEventKind.Undone, AlertEventKind.Abandoned];

type Freshness = ReturnType<typeof freshnessOf>;

/** Where an Alert sits in the list. */
type Placed = { severity: Severity; lastSeenAt: string; id: string };

/** Highest severity first, then the newest sighting. */
function inOrder(a: Placed, b: Placed): number {
  const rank = SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity);
  if (rank !== 0) return rank;
  if (a.lastSeenAt !== b.lastSeenAt) return a.lastSeenAt < b.lastSeenAt ? 1 : -1;
  return a.id === b.id ? 0 : a.id < b.id ? 1 : -1;
}

/** How many Alerts the rows stand for, per severity: one each, or a group's own `count`. */
function countsOf(rows: { severity: Severity; count?: number }[]): AlertCounts {
  const counts: AlertCounts = { high: 0, medium: 0, low: 0 };
  for (const row of rows) counts[row.severity] += row.count ?? 1;
  return counts;
}

function inScope(scope: 'active' | 'closed' | 'all'): SQL | undefined {
  if (scope === 'all') return undefined;
  return scope === 'closed' ? inArray(alerts.status, CLOSED) : notInArray(alerts.status, CLOSED);
}

/** The Alerts of these HTTP status codes; one with no code only while none is named. */
const ofCodes = (codes: number[] | undefined): SQL | undefined =>
  codes?.length ? inArray(alerts.httpStatus, codes) : undefined;

/** Whether the Alert is Suspicious, when asked, and every word sits in what its row shows. */
function holds(
  row: Pick<AlertRow, 'title' | 'status' | 'httpStatus' | 'logLine'> &
    Pick<RouteRow, 'method' | 'path'> & { service: string },
  words: string[],
  suspiciousOnly: boolean,
): boolean {
  const reason = suspicionOf({ path: row.path, message: row.logLine });
  if (suspiciousOnly && reason === null) return false;
  const text = [
    row.method ? `${row.method} ${row.path}` : '',
    row.logLine.slice(0, LIST_LOG_LINE_MAX),
    row.title,
    row.httpStatus ?? '',
    row.service,
    row.status.replace('_', ' '),
    reason === null ? '' : `suspicious ${reason}`,
  ]
    .join('\n')
    .toLowerCase();
  return words.every((word) => text.includes(word));
}

type ScanRead = { scans: ScopedScan[]; intervals: Record<LogSource, CheckInterval> };

@Injectable()
export class AlertsService {
  constructor(@Inject(STORE) private readonly store: Store) {}

  row(id: string): AlertRow {
    const row = this.store.db.select().from(alerts).where(eq(alerts.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such Alert');
    return row;
  }

  /** The Alert's Samples and the query that found them, kept apart from its row because they are most of its bytes. */
  samples(id: string): AlertSamplesRow {
    const row = this.store.db.select().from(alertSamples).where(eq(alertSamples.alertId, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such Alert');
    return row;
  }

  /**
   * A page of Alerts, highest severity first and newest sighting first within one, with the count of each severity
   * under the other filters. Every match is read light first; only the page's own rows are read whole.
   */
  list(query: z.infer<typeof alertsQuerySchema>): AlertPage {
    const words = (query.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const readsText = words.length > 0 || query.suspicious !== undefined;
    const matches = this.store.db
      .select({
        id: alerts.id,
        severity: alerts.severity,
        lastSeenAt: alerts.lastSeenAt,
        status: alerts.status,
        httpStatus: alerts.httpStatus,
        title: alerts.title,
        logLine: readsText ? alerts.logLine : sql<string>`''`,
        method: routes.method,
        path: routes.path,
        service: services.name,
      })
      .from(alerts)
      .innerJoin(routes, eq(routes.id, alerts.routeId))
      .innerJoin(services, eq(services.id, routes.serviceId))
      .where(
        and(
          query.status === undefined ? inScope(query.scope) : eq(alerts.status, query.status),
          query.service_id === undefined ? undefined : eq(routes.serviceId, query.service_id),
          query.connector === undefined ? undefined : eq(alerts.connector, query.connector),
          ofCodes(query.codes),
        ),
      )
      .all()
      .filter((row) => !readsText || holds(row, words, query.suspicious !== undefined));

    const counts = countsOf(matches);
    const after = afterCursor(query.cursor)?.split('|');
    const page = toPage(
      matches
        .filter((row) => query.severity === undefined || query.severity.includes(row.severity))
        .sort(inOrder)
        .filter((row) => {
          if (after === undefined) return true;
          const [rank = '0', lastSeenAt = '', id = ''] = after;
          return inOrder({ severity: SEVERITIES[Number(rank)] as Severity, lastSeenAt, id }, row) < 0;
        })
        .slice(0, query.limit + 1),
      query.limit,
      (row) => `${SEVERITIES.indexOf(row.severity)}|${row.lastSeenAt}|${row.id}`,
    );
    return {
      data: this.listItems(page.data.map((row) => row.id)),
      meta: { next_cursor: page.meta.next_cursor, counts },
    };
  }

  /** The Alerts of these ids as a list shows them, in the order of the ids. */
  private listItems(ids: string[]): AlertListItem[] {
    const read = this.scanRead();
    // Freshness depends on the Service and the status code only, so Alerts that share both share one answer.
    const fresh = new Map<string, Freshness>();
    const found = this.store.db
      .select({ alert: alerts, route: { id: routes.id, method: routes.method, path: routes.path }, service: services })
      .from(alerts)
      .innerJoin(routes, eq(routes.id, alerts.routeId))
      .innerJoin(services, eq(services.id, routes.serviceId))
      .where(inArray(alerts.id, ids))
      .all();
    const sessionOf = this.sessionsOf(ids);
    const items = new Map(
      found.map(({ alert, route, service }) => [
        alert.id,
        toAlertListItem(alert, route, service, this.extra(alert, service, read, sessionOf.get(alert.id), fresh)),
      ]),
    );
    return ids.flatMap((id) => items.get(id) ?? []);
  }

  /** Each log source that holds an open Alert: how many of the codes asked for, and its overdue Services. */
  overview(codes?: number[]): AlertOverview[] {
    const groups = this.store.db
      .select({
        connector: alerts.connector,
        severity: alerts.severity,
        httpStatus: alerts.httpStatus,
        service: services,
        count: count(),
      })
      .from(alerts)
      .innerJoin(routes, eq(routes.id, alerts.routeId))
      .innerJoin(services, eq(services.id, routes.serviceId))
      .where(inScope('active'))
      .groupBy(alerts.connector, alerts.severity, alerts.httpStatus, services.id)
      .all();
    const { scans: ok, intervals } = this.scanRead();
    const picked = (httpStatus: number | null) => !codes?.length || (httpStatus !== null && codes.includes(httpStatus));
    return LOG_SOURCES.flatMap((connector) => {
      const mine = groups.filter((group) => group.connector === connector);
      if (mine.length === 0) return [];
      const counts = countsOf(mine.filter((group) => picked(group.httpStatus)));
      const late = mine.filter(
        (group) => freshnessOf(ok, group, group.service, intervals[group.service.connector]).overdue,
      );
      const overdue = [...new Set(late.map((group) => group.service.name))].sort((a, b) => a.localeCompare(b));
      return [{ connector, counts, overdue }];
    });
  }

  /**
   * The Alerts not yet resolved or dismissed that the Monitor lists with no status code picked: one from before Scans
   * read codes lists only while the operator works on it.
   */
  summary(): AlertSummary {
    const row = this.store.db
      .select({ open: count() })
      .from(alerts)
      .where(
        and(notInArray(alerts.status, CLOSED), or(isNotNull(alerts.httpStatus), ne(alerts.status, AlertStatus.Open))),
      )
      .get();
    return { open: row?.open ?? 0 };
  }

  view(id: string): Alert {
    return this.viewWith(id, this.samples(id));
  }

  private viewWith(id: string, held: AlertSamplesRow): Alert {
    const found = this.store.db
      .select({ alert: alerts, route: routes, service: services })
      .from(alerts)
      .innerJoin(routes, eq(routes.id, alerts.routeId))
      .innerJoin(services, eq(services.id, routes.serviceId))
      .where(eq(alerts.id, id))
      .get();
    if (!found) throw new ApiError(404, ErrorCode.NotFound, 'no such Alert');
    const extra = this.extra(found.alert, found.service, this.scanRead(), this.sessionsOf([id]).get(id));
    return toAlert(found.alert, held, found.route, found.service, extra);
  }

  detail(id: string): AlertDetail {
    const held = this.samples(id);
    const alert = this.viewWith(id, held);
    const latest = this.store.db
      .select()
      .from(reports)
      .where(eq(reports.alertId, id))
      .orderBy(desc(reports.version))
      .get();
    const review = latest
      ? this.store.db
          .select()
          .from(reviews)
          .where(and(eq(reviews.reportId, latest.id), isNull(reviews.undoneAt)))
          .get()
      : undefined;
    const fix = this.fixOf(id);
    return {
      ...alert,
      samples: samplesOf(held),
      latest_report: latest ? toReport(latest) : null,
      review: review ? toReview(review) : null,
      fix: fix ? toFix(fix) : null,
    };
  }

  events(id: string): AlertEvent[] {
    this.row(id);
    return this.store.db
      .select()
      .from(alertEvents)
      .where(eq(alertEvents.alertId, id))
      .orderBy(asc(alertEvents.at), asc(SEQ))
      .all()
      .map(toAlertEvent);
  }

  reports(id: string): Report[] {
    this.row(id);
    return this.store.db
      .select()
      .from(reports)
      .where(eq(reports.alertId, id))
      .orderBy(asc(reports.version))
      .all()
      .map(toReport);
  }

  report(id: string): Report {
    const row = this.store.db.select().from(reports).where(eq(reports.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such Report');
    return toReport(row);
  }

  /** The newest Fix of the Alert's active Review, if any. */
  fixOf(alertId: string) {
    return this.store.db
      .select({ fix: fixes })
      .from(fixes)
      .innerJoin(reviews, eq(reviews.id, fixes.reviewId))
      .innerJoin(reports, eq(reports.id, reviews.reportId))
      .where(eq(reports.alertId, alertId))
      .orderBy(desc(fixes.startedAt))
      .get()?.fix;
  }

  /** Moves the Alert and writes the `alert_events` row in the same transaction (Behavior 25). */
  transition(
    tx: Tx,
    alertId: string,
    status: AlertStatus,
    kind: AlertEventKind,
    actor: AlertActor,
    data: Record<string, unknown> = {},
    extra: Partial<typeof alerts.$inferInsert> = {},
  ): void {
    tx.update(alerts)
      .set({ status, updatedAt: new Date().toISOString(), ...extra })
      .where(eq(alerts.id, alertId))
      .run();
    this.record(tx, alertId, kind, actor, data);
  }

  /** An event that leaves the status as it is. */
  record(tx: Tx, alertId: string, kind: AlertEventKind, actor: AlertActor, data: Record<string, unknown> = {}): void {
    tx.insert(alertEvents)
      .values({ id: crypto.randomUUID(), alertId, kind, actor, data: JSON.stringify(data) })
      .run();
  }

  /** Alerts of this status, for the code that must not act on a stale read. */
  requireStatus(alert: AlertRow, ...allowed: AlertStatus[]): void {
    if (!allowed.includes(alert.status)) {
      throw new ApiError(409, ErrorCode.InvalidState, `the Alert is ${alert.status}`);
    }
  }

  /** The `ok` Scans newest end first, and the interval a Service with none of its own is scanned at, per source. */
  private scanRead(): ScanRead {
    const ok = this.store.db
      .select()
      .from(scans)
      .where(eq(scans.status, ScanStatus.Ok))
      .orderBy(desc(scans.finishedAt))
      .all()
      .map(scopedScan);
    const intervals = Object.fromEntries(
      LOG_SOURCES.map((connector) => [connector, logSourceConfig(this.store.db, connector).default_interval]),
    ) as Record<LogSource, CheckInterval>;
    return { scans: ok, intervals };
  }

  /** The Session of each of these Alerts that has one. */
  private sessionsOf(ids: string[]): Map<string, string> {
    const rows = this.store.db
      .select({ id: sessions.id, alertId: sessions.alertId })
      .from(sessions)
      .where(inArray(sessions.alertId, ids))
      .all();
    const found = new Map<string, string>();
    for (const row of rows) if (row.alertId !== null && !found.has(row.alertId)) found.set(row.alertId, row.id);
    return found;
  }

  private extra(
    alert: AlertRow,
    service: ServiceRow,
    read: ScanRead,
    sessionId: string | undefined,
    memo?: Map<string, Freshness>,
  ) {
    const waiting =
      alert.status === AlertStatus.Verified
        ? this.store.db
            .select({ at: alertEvents.at })
            .from(alertEvents)
            .where(and(eq(alertEvents.alertId, alert.id), inArray(alertEvents.kind, ENTERED_VERIFIED)))
            .orderBy(desc(alertEvents.at), desc(SEQ))
            .get()?.at
        : undefined;
    const key = `${service.id}|${alert.httpStatus}`;
    let fresh = memo?.get(key);
    if (!fresh) {
      fresh = freshnessOf(read.scans, alert, service, read.intervals[service.connector]);
      memo?.set(key, fresh);
    }
    return {
      waitingSince: waiting ?? null,
      sessionId: sessionId ?? null,
      lastScannedAt: fresh.lastScannedAt,
      scanOverdue: fresh.overdue,
      awaitingProdCheck: awaitingProdCheck(alert),
    };
  }
}
