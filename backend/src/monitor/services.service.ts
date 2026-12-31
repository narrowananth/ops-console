import { Inject, Injectable } from '@nestjs/common';
import {
  AlertStatus,
  ErrorCode,
  type patchRouteSchema,
  type patchServiceSchema,
  type RouteState,
  type RouteView,
  type Service,
} from '@ops-console/shared';
import { and, asc, count, eq, isNull, notInArray, type SQL, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { ApiError } from '../common/errors';
import { groupBy } from '../common/group-by';
import { alerts, repos, routes, scanRouteResults, scans, services } from '../db/schema';
import { STORE, type Store } from '../db/store';
import type { RouteRow, ServiceRow } from './mappers';

/** Scans a Route's trend covers. */
const TREND = 7;

/** One of a Route's newest results: its state, its error count and its Scan. */
type Result = [state: RouteState, errors: number, scanId: string];
type RouteRead = { route: RouteRow; recent: Result[] };

/** Reads the results of many Routes: most are healthy and read by the same Scans, so few of the texts differ. */
function resultsReader(): (json: string) => Result[] {
  const read = new Map<string, Result[]>();
  return (json) => {
    let results = read.get(json);
    if (!results) {
      results = JSON.parse(json) as Result[];
      read.set(json, results);
    }
    return results;
  };
}

/**
 * A Route's newest results, newest first, as one value of its row. Each Route is a short read of its own few results, so
 * the read does not grow with the Scans the console keeps, as a window or a join over every result does.
 */
const RECENT = sql<string>`(select json_group_array(json_array(state, error_count, scan_id)) from (
  select ${scanRouteResults.state} state, ${scanRouteResults.errorCount} error_count, ${scanRouteResults.scanId} scan_id
  from ${scanRouteResults} where ${scanRouteResults.routeId} = ${routes.id}
  order by ${scanRouteResults.scannedAt} desc limit ${TREND}))`;

/** A Route with its newest results: its state is the newest one's, its trend the counts oldest first. */
function routeView(route: RouteRow, recent: Result[]): RouteView {
  return {
    id: route.id,
    method: route.method,
    path: route.path,
    ignored: route.ignored,
    note: route.note,
    state: recent[0]?.[0] ?? null,
    trend: recent.map(([, errors]) => errors).reverse(),
  };
}

@Injectable()
export class ServicesService {
  constructor(@Inject(STORE) private readonly store: Store) {}

  list(env?: string): Service[] {
    const rows = this.store.db
      .select()
      .from(services)
      .where(env === undefined ? undefined : eq(services.env, env))
      .orderBy(asc(services.name), asc(services.env), asc(services.connector))
      .all();
    return this.views(rows, env === undefined ? undefined : eq(services.env, env));
  }

  patch(id: string, body: z.infer<typeof patchServiceSchema>): Service {
    this.row(id);
    if (body.repo_id) {
      const repo = this.store.db
        .select({ id: repos.id })
        .from(repos)
        .where(and(eq(repos.id, body.repo_id), isNull(repos.removedAt)))
        .get();
      if (!repo) throw new ApiError(404, ErrorCode.NotFound, 'no such Repo');
    }
    const values: Partial<typeof services.$inferInsert> = {
      ...(body.repo_id === undefined ? {} : { repoId: body.repo_id }),
      ...(body.repo_url === undefined ? {} : { repoUrl: body.repo_url }),
      ...(body.check_interval === undefined ? {} : { checkInterval: body.check_interval }),
    };
    if (Object.keys(values).length > 0) {
      this.store.write((tx) => tx.update(services).set(values).where(eq(services.id, id)).run());
    }
    return this.view(this.row(id));
  }

  patchRoute(id: string, body: z.infer<typeof patchRouteSchema>): RouteView {
    const found = this.store.db.select().from(routes).where(eq(routes.id, id)).get();
    if (!found) throw new ApiError(404, ErrorCode.NotFound, 'no such Route');
    const values: Partial<typeof routes.$inferInsert> = {
      ...(body.ignored === undefined ? {} : { ignored: body.ignored }),
      ...(body.note === undefined ? {} : { note: body.note?.trim() || null }),
    };
    if (Object.keys(values).length > 0) {
      this.store.write((tx) => tx.update(routes).set(values).where(eq(routes.id, id)).run());
    }
    const { route, recent } = this.routesOf(eq(routes.id, id))[0] as RouteRead;
    return routeView(route, recent);
  }

  get(id: string): Service {
    return this.view(this.row(id));
  }

  private view(row: ServiceRow): Service {
    return this.views([row], eq(services.id, row.id))[0] as Service;
  }

  private row(id: string): ServiceRow {
    const row = this.store.db.select().from(services).where(eq(services.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such Service');
    return row;
  }

  /**
   * The Services of `scope` (every one when undefined) as the API shows them, from one read each of their Routes with
   * their newest results, their open Alerts and the Scans, not a few reads per Service.
   */
  private views(rows: ServiceRow[], scope: SQL | undefined): Service[] {
    const db = this.store.db;
    const openCounts = new Map(
      db
        .select({ serviceId: routes.serviceId, open: count() })
        .from(alerts)
        .innerJoin(routes, eq(routes.id, alerts.routeId))
        .innerJoin(services, eq(services.id, routes.serviceId))
        .where(and(scope, notInArray(alerts.status, [AlertStatus.Resolved, AlertStatus.Dismissed])))
        .groupBy(routes.serviceId)
        .all()
        .map((found) => [found.serviceId, found.open]),
    );
    const ends = new Map(
      db
        .select({ id: scans.id, finishedAt: scans.finishedAt })
        .from(scans)
        .all()
        .map((scan) => [scan.id, scan.finishedAt]),
    );
    const byService = groupBy(this.routesOf(scope), ({ route }) => route.serviceId);
    return rows.map((row) => ({
      id: row.id,
      connector: row.connector,
      name: row.name,
      env: row.env,
      repo_id: row.repoId,
      repo_url: row.repoUrl,
      check_interval: row.checkInterval,
      created_at: row.createdAt,
      // Logs with no request hang on a blank Route; it is no Route to the operator.
      routes: (byService.get(row.id) ?? [])
        .filter(({ route }) => route.method !== '')
        .map(({ route, recent }) => routeView(route, recent)),
      open_alert_count: openCounts.get(row.id) ?? 0,
      last_scan_at: lastEnd(byService.get(row.id) ?? [], ends),
    }));
  }

  private routesOf(scope: SQL | undefined): RouteRead[] {
    const resultsOf = resultsReader();
    return this.store.db
      .select({ route: routes, recent: RECENT })
      .from(routes)
      .innerJoin(services, eq(services.id, routes.serviceId))
      .where(scope)
      .orderBy(asc(routes.path), asc(routes.method))
      .all()
      .map(({ route, recent }) => ({ route, recent: resultsOf(recent) }));
  }
}

/** When the last of the Scans behind these Routes' newest results ended; null when none has. */
function lastEnd(read: RouteRead[], ends: Map<string, string | null>): string | null {
  let last: string | null = null;
  for (const recent of new Set(read.map((one) => one.recent))) {
    for (const [, , scanId] of recent) {
      const end = ends.get(scanId) ?? null;
      if (end !== null && (last === null || end > last)) last = end;
    }
  }
  return last;
}
