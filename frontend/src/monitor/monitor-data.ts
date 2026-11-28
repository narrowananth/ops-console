import { ConnectorId, type LogSource, type StatusCodeCount } from '@ops-console/shared';
import { useStatusCodes } from '../lib/queries';
import { type SourceFilter, sourceNames } from './log-source';

/** Counts of the same status code from several sources add up. */
function mergeCodes(lists: StatusCodeCount[][]): StatusCodeCount[] {
  const counts = new Map<number, number>();
  for (const entry of lists.flat()) counts.set(entry.code, (counts.get(entry.code) ?? 0) + entry.count);
  return [...counts].map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count);
}

/**
 * What the Monitor reads from the log sources in view: the HTTP status codes there are in the range. The hooks run for
 * all five sources every time, so the count of hooks never changes; a source out of view asks nothing.
 */
export function useMonitorData(
  connected: LogSource[],
  source: SourceFilter,
  range: Parameters<typeof useStatusCodes>[1],
) {
  const inView = connected.filter((one) => source === 'all' || one === source);
  const on = (one: LogSource) => inView.includes(one);
  const reads = [
    {
      source: ConnectorId.Datadog as LogSource,
      codes: useStatusCodes(ConnectorId.Datadog, range, on(ConnectorId.Datadog)),
    },
    {
      source: ConnectorId.OtelLogs as LogSource,
      codes: useStatusCodes(ConnectorId.OtelLogs, range, on(ConnectorId.OtelLogs)),
    },
    {
      source: ConnectorId.CloudWatchLogs as LogSource,
      codes: useStatusCodes(ConnectorId.CloudWatchLogs, range, on(ConnectorId.CloudWatchLogs)),
    },
    {
      source: ConnectorId.LokiLogs as LogSource,
      codes: useStatusCodes(ConnectorId.LokiLogs, range, on(ConnectorId.LokiLogs)),
    },
    {
      source: ConnectorId.NewRelicLogs as LogSource,
      codes: useStatusCodes(ConnectorId.NewRelicLogs, range, on(ConnectorId.NewRelicLogs)),
    },
  ].filter((read) => on(read.source));
  const known =
    reads.length > 0 && reads.every((read) => read.codes.data)
      ? mergeCodes(reads.map((read) => read.codes.data ?? []))
      : null;
  return {
    inView,
    names: inView.length > 0 ? sourceNames(inView) : 'a log source',
    known,
    codesError: reads.find((read) => read.codes.isError)?.codes.error,
  };
}

export type MonitorData = ReturnType<typeof useMonitorData>;
