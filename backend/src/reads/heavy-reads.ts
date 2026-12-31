import type {
  AlertOverview,
  AlertPage,
  alertOverviewQuerySchema,
  alertsQuerySchema,
  RunInsightsQuery,
  RunInsightsReport,
  Service,
} from '@ops-console/shared';
import type { z } from 'zod';
import { RunAnalytics } from '../agent/run-analytics';
import { RunStepsLog } from '../agent/run-steps';
import type { Store } from '../db/store';
import { AlertsService } from '../monitor/alerts.service';
import { ServicesService } from '../monitor/services.service';

/** The reads that go through many rows, each by name with the query it takes. They only read. */
export function heavyReads(store: Store) {
  const services = new ServicesService(store);
  const alerts = new AlertsService(store);
  const analytics = new RunAnalytics(store, new RunStepsLog(store));
  return {
    services: (query: { env?: string | undefined }): { data: Service[]; meta: { next_cursor: null } } => ({
      data: services.list(query.env),
      meta: { next_cursor: null },
    }),
    alerts: (query: z.infer<typeof alertsQuerySchema>): AlertPage => alerts.list(query),
    alertOverview: (query: z.infer<typeof alertOverviewQuerySchema>): { data: AlertOverview[] } => ({
      data: alerts.overview(query.codes),
    }),
    insights: (query: RunInsightsQuery): { data: RunInsightsReport } => ({ data: analytics.read(query) }),
  };
}

export type HeavyReads = ReturnType<typeof heavyReads>;
export type ReadName = keyof HeavyReads;
export type ReadQuery<N extends ReadName> = Parameters<HeavyReads[N]>[0];
