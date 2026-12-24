import {
  backgroundActivitySchema,
  childProcessesSchema,
  collectorHealthSchema,
  type DaemonLogSetting,
  daemonLogSettingSchema,
  heapSnapshotSchema,
  KEPT_LOG_LINES,
  type LogLine,
  logsPageSchema,
  type OtlpCheckBody,
  type OtlpExportSetting,
  otlpCheckResultSchema,
  otlpExportSchema,
  resourceHistorySchema,
  type SignalProcess,
  spansPageSchema,
  type spansQuerySchema,
  systemFootprintSchema,
  traceFileStateSchema,
  traceSummarySchema,
} from '@ops-console/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiSend } from './api';
import { queryKeys } from './queries';

const keys = {
  logs: ['diagnostics', 'logs'] as const,
  spans: (search: SpanSearch) => ['diagnostics', 'spans', search] as const,
  traces: ['diagnostics', 'traces'] as const,
  resources: (windowMs: number) => ['diagnostics', 'resources', windowMs] as const,
  processes: ['diagnostics', 'processes'] as const,
  otlp: ['diagnostics', 'otlp'] as const,
  system: ['diagnostics', 'system'] as const,
  traceFile: ['diagnostics', 'trace-file'] as const,
  logSetting: ['diagnostics', 'daemon-log'] as const,
};

/** What to look for among the spans; what is left out matches all. */
export type SpanSearch = z.input<typeof spansQuerySchema>;

type Tail = { lines: LogLine[]; cursor: string | null; startedAt: string | null };

/**
 * The daemon log, tailed every 2 seconds: each read asks only for lines after the last one held
 * and appends them.
 */
export function useDaemonLog() {
  const client = useQueryClient();
  return useQuery({
    queryKey: keys.logs,
    queryFn: async (): Promise<Tail> => {
      const held = client.getQueryData<Tail>(keys.logs);
      const query = new URLSearchParams({
        limit: String(KEPT_LOG_LINES),
        ...(held?.cursor ? { after: held.cursor } : {}),
      });
      const page = await apiGet(`/diagnostics/logs?${query}`, logsPageSchema);
      // A restarted daemon numbers its lines from 1 again: what this tab holds is from the one before.
      if (held && held.startedAt !== page.meta.started_at) {
        const fresh = await apiGet(`/diagnostics/logs?limit=${KEPT_LOG_LINES}`, logsPageSchema);
        return { lines: fresh.data, cursor: fresh.meta.next_cursor, startedAt: fresh.meta.started_at };
      }
      return {
        lines: [...(held?.lines ?? []), ...page.data].slice(-KEPT_LOG_LINES),
        cursor: page.meta.next_cursor,
        startedAt: page.meta.started_at,
      };
    },
    refetchInterval: 2000,
  });
}

/** The spans a search matches, latest first; the ones shown stay until the next search answers. */
export function useSpans(search: SpanSearch) {
  return useQuery({
    queryKey: keys.spans(search),
    queryFn: () => {
      const query = new URLSearchParams(
        Object.entries(search).flatMap(([name, value]) =>
          value === undefined || value === '' ? [] : [[name, String(value)]],
        ),
      );
      return apiGet(`/diagnostics/spans?${query}`, spansPageSchema);
    },
    refetchInterval: 5000,
    placeholderData: keepPreviousData,
  });
}

export function useTraceSummary() {
  return useQuery({
    queryKey: keys.traces,
    queryFn: () => apiGet('/diagnostics/traces', z.object({ data: traceSummarySchema })).then((body) => body.data),
    refetchInterval: 5000,
  });
}

export function useResourceHistory(windowMs: number) {
  return useQuery({
    queryKey: keys.resources(windowMs),
    queryFn: () =>
      apiGet(`/diagnostics/resources?window_ms=${windowMs}`, z.object({ data: resourceHistorySchema })).then(
        (body) => body.data,
      ),
    refetchInterval: 10_000,
  });
}

export function useChildProcesses() {
  return useQuery({
    queryKey: keys.processes,
    queryFn: () => apiGet('/diagnostics/processes', z.object({ data: childProcessesSchema })).then((body) => body.data),
    refetchInterval: 5000,
  });
}

/** Interrupts or stops one Child process, named by pid and start time. */
export function useSignalProcess() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ pid, ...body }: SignalProcess & { pid: number }) =>
      apiSend('POST', `/diagnostics/processes/${pid}/signals`, body, z.unknown()),
    onSettled: () => void client.invalidateQueries({ queryKey: keys.processes }),
  });
}

export function useOtlpExport() {
  return useQuery({
    queryKey: keys.otlp,
    queryFn: () => apiGet('/diagnostics/otlp', z.object({ data: otlpExportSchema })).then((body) => body.data),
    refetchInterval: 10_000,
  });
}

export function useSaveOtlp() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (setting: OtlpExportSetting) =>
      apiSend('PUT', '/diagnostics/otlp', setting, z.object({ data: otlpExportSchema })).then((body) => body.data),
    onSuccess: (state) => client.setQueryData(keys.otlp, state),
  });
}

export function useCheckOtlp() {
  return useMutation({
    mutationFn: (body: OtlpCheckBody) =>
      apiSend('POST', '/diagnostics/otlp/checks', body, z.object({ data: otlpCheckResultSchema })).then(
        (result) => result.data,
      ),
  });
}

/** The machine, the daemon's share of it and how the readings stand. */
export function useSystemFootprint() {
  return useQuery({
    queryKey: keys.system,
    queryFn: () => apiGet('/diagnostics/system', z.object({ data: systemFootprintSchema })).then((body) => body.data),
    refetchInterval: 10_000,
  });
}

/** The trace file on disk; it is read on Refresh, not on a timer. */
export function useTraceFile() {
  return useQuery({
    queryKey: keys.traceFile,
    queryFn: () =>
      apiGet('/diagnostics/trace-file', z.object({ data: traceFileStateSchema.nullable() })).then((body) => body.data),
  });
}

/** Reads every Diagnostics figure again now. */
export function useRefreshDiagnostics() {
  const client = useQueryClient();
  return () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ['diagnostics'] }),
      client.invalidateQueries({ queryKey: queryKeys.backgroundActivity }),
    ]);
}

/** Retry after a failed reading: the process table and the machine's lock and power, read now. */
export function useRetryReadings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      Promise.all([
        apiSend('POST', '/diagnostics/resources/samples', {}, z.object({ data: collectorHealthSchema })),
        apiSend('POST', '/background-activity/power-readings', {}, z.object({ data: backgroundActivitySchema })),
      ]),
    onSuccess: ([, power]) => {
      client.setQueryData(queryKeys.backgroundActivity, power.data);
      void client.invalidateQueries({ queryKey: ['diagnostics'] });
    },
  });
}

/** Opens the folder of the daemon log and trace files in this machine's file manager. */
export function useOpenLogsFolder() {
  return useMutation({
    mutationFn: () => apiSend('POST', '/diagnostics/logs-folder/open', {}, z.unknown()),
  });
}

/** What the daemon writes to its log: the lowest level kept, and whether each pushed WebSocket event gets a line. */
export function useDaemonLogSetting() {
  return useQuery({
    queryKey: keys.logSetting,
    queryFn: () =>
      apiGet('/diagnostics/daemon-log', z.object({ data: daemonLogSettingSchema })).then((body) => body.data),
  });
}

export function useSaveDaemonLogSetting() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (setting: DaemonLogSetting) =>
      apiSend('PUT', '/diagnostics/daemon-log', setting, z.object({ data: daemonLogSettingSchema })).then(
        (body) => body.data,
      ),
    onSuccess: (setting) => client.setQueryData(keys.logSetting, setting),
  });
}

/** Writes a heap snapshot of the daemon to its logs folder. */
export function useTakeHeapSnapshot() {
  return useMutation({
    mutationFn: () =>
      apiSend('POST', '/diagnostics/heap-snapshots', {}, z.object({ data: heapSnapshotSchema })).then(
        (body) => body.data,
      ),
  });
}
