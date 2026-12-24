import { z } from 'zod';

/** A daemon log line's level; a filter shows its level and above. */
export enum LogLevel {
  Info = 'info',
  Warn = 'warn',
  Error = 'error',
}

export const LOG_LEVEL_RANK: Record<LogLevel, number> = { [LogLevel.Info]: 0, [LogLevel.Warn]: 1, [LogLevel.Error]: 2 };

/** How a level reads in the log file, on the Diagnostics tab and as an OTLP severity text. */
export const LOG_LEVEL_TEXT: Record<LogLevel, string> = {
  [LogLevel.Info]: 'INFO',
  [LogLevel.Warn]: 'WARN',
  [LogLevel.Error]: 'ERROR',
};

/** Lines the daemon keeps for the Diagnostics tab; the log file keeps them all. */
export const KEPT_LOG_LINES = 2000;

export const logLineSchema = z.object({
  seq: z.number().int(),
  at: z.string(),
  level: z.enum(LogLevel),
  context: z.string(),
  message: z.string(),
});
export type LogLine = z.infer<typeof logLineSchema>;

export const logsQuerySchema = z.object({
  level: z.enum(LogLevel).default(LogLevel.Info),
  after: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(KEPT_LOG_LINES).default(500),
});

export const logsPageSchema = z.object({
  data: z.array(logLineSchema),
  meta: z.object({
    next_cursor: z.string().nullable(),
    kept: z.number().int(),
    /** When this daemon started: a new value means a restart, and the sequence numbers began again. */
    started_at: z.string(),
  }),
});

const spanRef = { trace_id: z.string(), span_id: z.string() };

/** The trace file on disk, as `ops-console trace summary` reads it: lines that are no span count as parse errors. */
export const traceFileStateSchema = z.object({
  path: z.string(),
  /** The active file and the rotated ones that exist. */
  files: z.number().int(),
  bytes: z.number().int(),
  spans: z.number().int(),
  parse_errors: z.number().int(),
});
export type TraceFileState = z.infer<typeof traceFileStateSchema>;

export const traceSummarySchema = z.object({
  read_at: z.string(),
  /** Null when no trace file is written yet, or it could not be read. */
  file: traceFileStateSchema.nullable().default(null),
  span_count: z.number().int(),
  failure_count: z.number().int(),
  slow_count: z.number().int(),
  slow_threshold_ms: z.number(),
  first_span_at: z.string().nullable(),
  last_span_at: z.string().nullable(),
  top_spans: z.array(
    z.object({
      name: z.string(),
      count: z.number().int(),
      failure_count: z.number().int(),
      average_ms: z.number(),
      max_ms: z.number(),
      /** Mean heap growth while one ran, from the spans that measure it (API requests); null when none does. */
      average_heap_delta_bytes: z.number().nullable().default(null),
    }),
  ),
  slowest_spans: z.array(z.object({ name: z.string(), duration_ms: z.number(), ended_at: z.string(), ...spanRef })),
  latest_failures: z.array(
    z.object({ name: z.string(), cause: z.string(), duration_ms: z.number(), ended_at: z.string(), ...spanRef }),
  ),
  common_failures: z.array(
    z.object({ name: z.string(), cause: z.string(), count: z.number().int(), last_seen_at: z.string() }),
  ),
});
export type TraceSummary = z.infer<typeof traceSummarySchema>;

/** What a Trace span timed. */
export enum SpanKind {
  Http = 'http',
  Run = 'run',
  Scan = 'scan',
  /** Timed in the web client and sent to the daemon. */
  Browser = 'browser',
}

/** Which spans a search returns: `slow` took the slow threshold or longer. */
export enum SpanStatus {
  Any = 'any',
  Failed = 'failed',
  Slow = 'slow',
}

export const spansQuerySchema = z.object({
  /** Matched in the name, cause, trace id and attribute values, in any case. */
  q: z.string().trim().max(200).default(''),
  kind: z.enum(SpanKind).optional(),
  status: z.enum(SpanStatus).default(SpanStatus.Any),
  /** One failure's own spans: the exact name and cause. */
  name: z.string().max(500).optional(),
  cause: z.string().max(2000).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export const spanRowSchema = z.object({
  ...spanRef,
  name: z.string(),
  kind: z.enum(SpanKind),
  started_at: z.string(),
  ended_at: z.string(),
  duration_ms: z.number(),
  /** Why it failed; null when it did not. */
  cause: z.string().nullable(),
  attributes: z.record(z.string(), z.union([z.string(), z.number()])),
});
export type SpanRow = z.infer<typeof spanRowSchema>;

export const spansPageSchema = z.object({
  data: z.array(spanRowSchema),
  meta: z.object({ matched: z.number().int(), kept: z.number().int() }),
});
export type SpansPage = z.infer<typeof spansPageSchema>;

/** What a Child process is, from where it sits under the daemon and what it runs. */
export enum ProcessKind {
  Daemon = 'daemon',
  Agent = 'agent',
  McpServer = 'mcp_server',
  Terminal = 'terminal',
  Other = 'other',
}

/** The windows the Resources section offers, as t3code's: 5, 15, 30 and 60 minutes. */
export const RESOURCE_WINDOWS_MS = [5 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000] as const;

export const RESOURCE_WINDOW_MAX_MS = 60 * 60_000;

export const resourcesQuerySchema = z.object({
  window_ms: z.coerce
    .number()
    .int()
    .min(1000)
    .max(RESOURCE_WINDOW_MAX_MS)
    .default(15 * 60_000),
  bucket_ms: z.coerce.number().int().min(1000).optional(),
});

export const resourceHistorySchema = z.object({
  read_at: z.string(),
  window_ms: z.number().int(),
  bucket_ms: z.number().int(),
  sample_interval_ms: z.number().int(),
  buckets: z.array(
    z.object({
      started_at: z.string(),
      ended_at: z.string(),
      avg_cpu_percent: z.number(),
      max_cpu_percent: z.number(),
      max_rss_bytes: z.number(),
      max_process_count: z.number().int(),
      /** Bytes read and written a second, all processes together; null where this OS gives no I/O counts. */
      read_bytes_per_s: z.number().nullable().default(null),
      write_bytes_per_s: z.number().nullable().default(null),
    }),
  ),
  /** Across the whole window. */
  stats: z
    .object({
      samples: z.number().int(),
      avg_cpu_percent: z.number(),
      max_cpu_percent: z.number(),
      avg_rss_bytes: z.number(),
      max_rss_bytes: z.number(),
      max_process_count: z.number().int(),
      read_bytes: z.number().nullable(),
      write_bytes: z.number().nullable(),
    })
    .nullable()
    .default(null),
  /** CPU, memory and I/O per kind of process: what the agents, MCP servers and terminals each cost. */
  by_kind: z
    .array(
      z.object({
        kind: z.enum(ProcessKind),
        avg_cpu_percent: z.number(),
        current_rss_bytes: z.number(),
        read_bytes: z.number().nullable(),
        write_bytes: z.number().nullable(),
      }),
    )
    .default([]),
  /** This OS reports bytes read and written per process: Linux and Windows do, macOS does not without privileges. */
  io_supported: z.boolean().default(false),
  top_processes: z.array(
    z.object({
      process_key: z.string(),
      pid: z.number().int(),
      name: z.string(),
      kind: z.enum(ProcessKind),
      avg_cpu_percent: z.number(),
      max_cpu_percent: z.number(),
      current_rss_bytes: z.number(),
      max_rss_bytes: z.number(),
      sample_count: z.number().int(),
      read_bytes: z.number().nullable().default(null),
      write_bytes: z.number().nullable().default(null),
    }),
  ),
  error: z.string().nullable(),
});
export type ResourceHistory = z.infer<typeof resourceHistorySchema>;

/** Where the resource readings stand: how often they run, the last one, and the last error. */
export const collectorHealthSchema = z.object({
  interval_ms: z.number().int(),
  last_sample_at: z.string().nullable(),
  samples: z.number().int(),
  error: z.string().nullable(),
});
export type CollectorHealth = z.infer<typeof collectorHealthSchema>;

/** `GET /diagnostics/system`: the machine the daemon runs on, and what the daemon itself takes of it. */
export const systemFootprintSchema = z.object({
  read_at: z.string(),
  platform: z.string(),
  arch: z.string(),
  cpus: z.number().int(),
  /** Cores the daemon may use when a cgroup caps it (containers, systemd); null with no cap. */
  cpu_limit: z.number().nullable(),
  /** 1, 5 and 15 minute load averages; null on Windows, which has none. */
  load_average: z.tuple([z.number(), z.number(), z.number()]).nullable(),
  total_memory_bytes: z.number(),
  free_memory_bytes: z.number(),
  /** A cgroup memory cap; null with none. */
  memory_limit_bytes: z.number().nullable(),
  data_folder: z.string(),
  disk_free_bytes: z.number().nullable(),
  disk_total_bytes: z.number().nullable(),
  daemon: z.object({
    pid: z.number().int(),
    uptime_seconds: z.number(),
    rss_bytes: z.number(),
    heap_used_bytes: z.number(),
    heap_total_bytes: z.number(),
  }),
  collector: collectorHealthSchema,
  /** Where the daemon log and trace files are. */
  logs_folder: z.string(),
});
export type SystemFootprint = z.infer<typeof systemFootprintSchema>;

export enum ProcessSignal {
  Interrupt = 'SIGINT',
  Kill = 'SIGKILL',
}

export const childProcessSchema = z.object({
  pid: z.number().int(),
  ppid: z.number().int(),
  start_time_ms: z.number(),
  name: z.string(),
  kind: z.enum(ProcessKind),
  /** A Session process's name; null for the rest. */
  label: z.string().nullable(),
  /** The command line's shape: program, flag names and a script's file name, every value hidden as `…`. */
  command: z.string().nullable().default(null),
  status: z.string(),
  cpu_percent: z.number(),
  rss_bytes: z.number(),
  elapsed: z.string(),
  depth: z.number().int(),
});
export type ChildProcess = z.infer<typeof childProcessSchema>;

export const childProcessesSchema = z.object({
  daemon_pid: z.number().int(),
  read_at: z.string(),
  /** The signals the daemon can send on this OS: Windows has no interrupt, only SIGKILL. */
  signals: z.array(z.enum(ProcessSignal)),
  total_cpu_percent: z.number(),
  total_rss_bytes: z.number(),
  processes: z.array(childProcessSchema),
  error: z.string().nullable(),
});
export type ChildProcesses = z.infer<typeof childProcessesSchema>;

export const signalProcessSchema = z.object({
  signal: z.enum(ProcessSignal),
  start_time_ms: z.number(),
});
export type SignalProcess = z.infer<typeof signalProcessSchema>;

export enum OtlpSignal {
  Traces = 'traces',
  Logs = 'logs',
  Metrics = 'metrics',
}

export enum OtlpSource {
  Environment = 'environment',
  Settings = 'settings',
  Off = 'off',
}

const httpUrlSchema = z.url({ protocol: /^https?$/, error: 'must be an http or https URL' });

/** A saved OTLP URL: http(s), and nothing in it that could be a credential; headers come from the environment only. */
export const savedOtlpUrlSchema = z
  .string()
  .trim()
  .pipe(httpUrlSchema)
  .refine(
    (text) => !/^[a-z]+:\/\/[^/?#]*@/i.test(text) && !text.includes('?'),
    'must not hold a user name, password or query: put credentials in OPS_CONSOLE_OTLP_HEADERS',
  );

export const otlpExportSettingSchema = z.object({
  traces_url: savedOtlpUrlSchema.nullable(),
  logs_url: savedOtlpUrlSchema.nullable(),
  /** Off until the operator sets it: the console sends no metrics anywhere on its own. */
  metrics_url: savedOtlpUrlSchema.nullable().default(null),
});
export type OtlpExportSetting = z.infer<typeof otlpExportSettingSchema>;

export const otlpSignalStateSchema = z.object({
  /** The URL in use, credentials and query values redacted; null when the signal is off. */
  url: z.string().nullable(),
  source: z.enum(OtlpSource),
  /** The environment variable that set the URL. */
  variable: z.string().nullable(),
  saved_url: z.string().nullable(),
  header_names: z.array(z.string()),
  sent: z.number().int(),
  failed: z.number().int(),
  dropped: z.number().int(),
  last_error: z.string().nullable(),
  last_sent_at: z.string().nullable(),
});
export type OtlpSignalState = z.infer<typeof otlpSignalStateSchema>;

export const otlpExportSchema = z.object({
  traces: otlpSignalStateSchema,
  logs: otlpSignalStateSchema,
  /** Why the Managed policy keeps export off, whatever the settings or environment say; null when it allows it. */
  policy_denied: z.string().nullable(),
  metrics: otlpSignalStateSchema,
});
export type OtlpExport = z.infer<typeof otlpExportSchema>;

export const otlpCheckBodySchema = z.object({
  signal: z.enum(OtlpSignal),
  url: z.string().trim().pipe(httpUrlSchema).optional(),
});
export type OtlpCheckBody = z.infer<typeof otlpCheckBodySchema>;

export const otlpCheckResultSchema = z.discriminatedUnion('result', [
  z.object({ result: z.literal('accepted'), latency_ms: z.number() }),
  z.object({ result: z.literal('rejected'), status: z.number().int() }),
  z.object({ result: z.literal('unreachable'), timed_out: z.boolean() }),
]);
export type OtlpCheckResult = z.infer<typeof otlpCheckResultSchema>;

/** A heap snapshot the daemon wrote: where, and how big. */
export const heapSnapshotSchema = z.object({ path: z.string(), bytes: z.number().int() });
export type HeapSnapshot = z.infer<typeof heapSnapshotSchema>;

/** What the daemon writes to its log: lines below `level` are left out; `websocket_events` adds a line per pushed event. */
export const daemonLogSettingSchema = z.object({
  level: z.enum(LogLevel),
  websocket_events: z.boolean(),
});
export type DaemonLogSetting = z.infer<typeof daemonLogSettingSchema>;
export const DAEMON_LOG_DEFAULT: DaemonLogSetting = { level: LogLevel.Info, websocket_events: false };

/** Most spans one `POST /diagnostics/browser-spans` carries. */
export const BROWSER_SPAN_BATCH = 100;

/** A span the web client timed: a page view or a request as the browser saw it. Names never hold ids. */
export const browserSpanSchema = z.object({
  name: z.string().min(1).max(200),
  start_ms: z.number().nonnegative(),
  end_ms: z.number().nonnegative(),
  attributes: z.record(z.string().max(100), z.union([z.string().max(500), z.number()])).default({}),
  failure: z.string().max(500).nullable().default(null),
});
export type BrowserSpan = z.infer<typeof browserSpanSchema>;
export const browserSpansBodySchema = z.object({ spans: z.array(browserSpanSchema).max(BROWSER_SPAN_BATCH) });
export type BrowserSpansBody = z.infer<typeof browserSpansBodySchema>;
