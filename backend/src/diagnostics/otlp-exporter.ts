import {
  LOG_LEVEL_TEXT,
  LogLevel,
  type LogLine,
  type OtlpCheckResult,
  type OtlpExport,
  type OtlpExportSetting,
  OtlpSignal,
  type OtlpSignalState,
  OtlpSource,
} from '@ops-console/shared';
import type { MetricPoint } from './daemon-metrics';
import { type OtlpEndpoint, type OtlpEnvironment, redactUrl, resolveEndpoint } from './otlp-config';
import { type Span, SpanKind } from './trace-spans';

/** t3code's export interval. */
export const EXPORT_INTERVAL_MS = 10_000;
export const BATCH_SIZE = 512;
/** Items waiting past this drop the oldest. */
export const MAX_WAITING = 2048;
const SEND_TIMEOUT_MS = 10_000;
const CHECK_TIMEOUT_MS = 5000;

type Attribute = { key: string; value: { stringValue: string } | { intValue: string } | { doubleValue: number } };

const attribute = (key: string, value: string | number): Attribute => ({
  key,
  value:
    typeof value === 'string'
      ? { stringValue: value }
      : Number.isInteger(value)
        ? { intValue: String(value) }
        : { doubleValue: value },
});

const nanos = (ms: number) => (BigInt(Math.round(ms)) * 1_000_000n).toString();

/** OTLP's severity numbers: INFO, WARN and ERROR. */
const SEVERITY_NUMBER: Record<LogLevel, number> = { [LogLevel.Info]: 9, [LogLevel.Warn]: 13, [LogLevel.Error]: 17 };
const SPAN_KIND_INTERNAL = 1;
const SPAN_KIND_SERVER = 2;

/** A span as an OTLP/JSON span. */
export function otlpSpan(span: Span) {
  return {
    traceId: span.traceId,
    spanId: span.spanId,
    name: span.name,
    kind: span.kind === SpanKind.Http ? SPAN_KIND_SERVER : SPAN_KIND_INTERNAL,
    startTimeUnixNano: nanos(span.startMs),
    endTimeUnixNano: nanos(span.endMs),
    attributes: Object.entries(span.attributes).map(([key, value]) => attribute(key, value)),
    status: span.failure === null ? { code: 1 } : { code: 2, message: span.failure },
  };
}

/** A log line as an OTLP/JSON log record. */
export function otlpLogRecord(line: LogLine) {
  const at = nanos(Date.parse(line.at));
  return {
    timeUnixNano: at,
    observedTimeUnixNano: at,
    severityNumber: SEVERITY_NUMBER[line.level],
    severityText: LOG_LEVEL_TEXT[line.level],
    body: { stringValue: line.message },
    attributes: [attribute('log.context', line.context)],
  };
}

/** Metrics as OTLP/JSON metrics, one per name, each point a series of it. Sums are cumulative from `startMs`. */
export function otlpMetrics(points: MetricPoint[], startMs: number, atMs: number) {
  const byName = new Map<string, MetricPoint[]>();
  for (const point of points) byName.set(point.name, [...(byName.get(point.name) ?? []), point]);
  return [...byName.values()].map((series) => {
    const first = series[0] as MetricPoint;
    const dataPoints = series.map((point) => ({
      ...(first.type === 'sum' ? { startTimeUnixNano: nanos(startMs) } : {}),
      timeUnixNano: nanos(atMs),
      asDouble: point.value,
      attributes: Object.entries(point.attributes).map(([key, value]) => attribute(key, value)),
    }));
    return {
      name: first.name,
      unit: first.unit,
      description: first.description,
      ...(first.type === 'sum'
        ? { sum: { dataPoints, aggregationTemporality: AGGREGATION_CUMULATIVE, isMonotonic: true } }
        : { gauge: { dataPoints } }),
    };
  });
}

const AGGREGATION_CUMULATIVE = 2;

type Queue = {
  items: unknown[];
  sent: number;
  failed: number;
  dropped: number;
  lastError: string | null;
  lastSentAt: string | null;
};

const emptyQueue = (): Queue => ({ items: [], sent: 0, failed: 0, dropped: 0, lastError: null, lastSentAt: null });

/**
 * Sends spans and log lines to the OTLP endpoints over HTTP as JSON, every 10 seconds. The endpoint is resolved at each
 * send, so a saved URL takes effect on the next one. A failed send is counted and its batch dropped.
 */
export class OtlpExporter {
  private readonly queues: Record<OtlpSignal, Queue> = {
    [OtlpSignal.Traces]: emptyQueue(),
    [OtlpSignal.Logs]: emptyQueue(),
    [OtlpSignal.Metrics]: emptyQueue(),
  };
  private metrics: { collect(): MetricPoint[] } | null = null;
  private readonly startedMs = Date.now();
  private timer: NodeJS.Timeout | undefined;
  private sending = false;

  constructor(
    private readonly env: OtlpEnvironment,
    private readonly saved: () => OtlpExportSetting,
    private readonly version: string,
    private readonly fetcher: typeof fetch = fetch,
    /** Why the Managed policy turns export off; null when it allows it. Off sends nothing and tests nothing. */
    private readonly policyDenied: string | null = null,
  ) {}

  start(intervalMs = EXPORT_INTERVAL_MS): void {
    this.timer = setInterval(() => void this.flush(), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** Where each metrics export reads its points from. */
  useMetrics(source: { collect(): MetricPoint[] }): void {
    this.metrics = source;
  }

  endpoint(signal: OtlpSignal): OtlpEndpoint | null {
    if (this.policyDenied !== null) return null;
    return resolveEndpoint(this.env, signal, savedUrl(this.saved(), signal));
  }

  /** Items each signal failed to send since the start. */
  failures(): Record<OtlpSignal, number> {
    return {
      [OtlpSignal.Traces]: this.queues[OtlpSignal.Traces].failed,
      [OtlpSignal.Logs]: this.queues[OtlpSignal.Logs].failed,
      [OtlpSignal.Metrics]: this.queues[OtlpSignal.Metrics].failed,
    };
  }

  addSpan(span: Span): void {
    this.add(OtlpSignal.Traces, () => otlpSpan(span));
  }

  addLog(line: LogLine): void {
    this.add(OtlpSignal.Logs, () => otlpLogRecord(line));
  }

  private add(signal: OtlpSignal, item: () => unknown): void {
    if (this.endpoint(signal) === null) return;
    const queue = this.queues[signal];
    queue.items.push(item());
    if (queue.items.length > MAX_WAITING) {
      const over = queue.items.length - MAX_WAITING;
      queue.items.splice(0, over);
      queue.dropped += over;
    }
  }

  /** Sends one batch per signal that has a URL and something waiting; one flush at a time, as t3code's exporter. */
  async flush(): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    try {
      for (const signal of [OtlpSignal.Traces, OtlpSignal.Logs, OtlpSignal.Metrics]) {
        const queue = this.queues[signal];
        const endpoint = this.endpoint(signal);
        if (endpoint === null) {
          queue.items = [];
          continue;
        }
        if (signal === OtlpSignal.Metrics && this.metrics)
          queue.items = otlpMetrics(this.metrics.collect(), this.startedMs, Date.now());
        if (queue.items.length === 0) continue;
        const batch = queue.items.splice(0, signal === OtlpSignal.Metrics ? queue.items.length : BATCH_SIZE);
        const failure = await this.post(endpoint, this.body(signal, batch), SEND_TIMEOUT_MS).then(
          (status) => (status >= 200 && status < 300 ? null : `HTTP ${status}`),
          (error: unknown) => (error instanceof Error && error.name === 'TimeoutError' ? 'timed out' : 'unreachable'),
        );
        if (failure === null) {
          queue.sent += batch.length;
          queue.lastSentAt = new Date().toISOString();
        } else {
          queue.failed += batch.length;
          queue.lastError = failure;
        }
      }
    } finally {
      this.sending = false;
    }
  }

  private body(signal: OtlpSignal, items: unknown[]): unknown {
    const resource = {
      attributes: [attribute('service.name', 'ops-console'), attribute('service.version', this.version)],
    };
    const scope = { name: 'ops-console', version: this.version };
    if (signal === OtlpSignal.Traces) return { resourceSpans: [{ resource, scopeSpans: [{ scope, spans: items }] }] };
    if (signal === OtlpSignal.Logs) return { resourceLogs: [{ resource, scopeLogs: [{ scope, logRecords: items }] }] };
    return { resourceMetrics: [{ resource, scopeMetrics: [{ scope, metrics: items }] }] };
  }

  private async post(
    endpoint: Pick<OtlpEndpoint, 'url' | 'headers'>,
    body: unknown,
    timeoutMs: number,
  ): Promise<number> {
    const response = await this.fetcher(endpoint.url, {
      method: 'POST',
      headers: { ...endpoint.headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    await response.body?.cancel();
    return response.status;
  }

  /**
   * Sends an empty export (t3code's Test). Without `url` it tests the URL in use, with its headers; a typed URL goes
   * without any.
   */
  async check(signal: OtlpSignal, url?: string): Promise<OtlpCheckResult> {
    if (this.policyDenied !== null) return { result: 'unreachable', timed_out: false };
    const running = this.endpoint(signal);
    const target = url === undefined ? running : { url, headers: {} };
    if (target === null) return { result: 'unreachable', timed_out: false };
    const started = performance.now();
    try {
      const empty = {
        [OtlpSignal.Traces]: { resourceSpans: [] },
        [OtlpSignal.Logs]: { resourceLogs: [] },
        [OtlpSignal.Metrics]: { resourceMetrics: [] },
      }[signal];
      const status = await this.post(target, empty, CHECK_TIMEOUT_MS);
      if (status < 200 || status >= 300) return { result: 'rejected', status };
      return { result: 'accepted', latency_ms: Math.round(performance.now() - started) };
    } catch (error) {
      return { result: 'unreachable', timed_out: error instanceof Error && error.name === 'TimeoutError' };
    }
  }

  state(): OtlpExport {
    const saved = this.saved();
    const one = (signal: OtlpSignal, savedUrl: string | null): OtlpSignalState => {
      const endpoint = this.endpoint(signal);
      const queue = this.queues[signal];
      return {
        url:
          endpoint === null
            ? null
            : endpoint.source === OtlpSource.Environment
              ? redactUrl(endpoint.url)
              : endpoint.url,
        source: endpoint?.source ?? OtlpSource.Off,
        variable: endpoint?.variable ?? null,
        saved_url: savedUrl,
        header_names: Object.keys(endpoint?.headers ?? {}),
        sent: queue.sent,
        failed: queue.failed,
        dropped: queue.dropped,
        last_error: queue.lastError,
        last_sent_at: queue.lastSentAt,
      };
    };
    return {
      traces: one(OtlpSignal.Traces, saved.traces_url),
      logs: one(OtlpSignal.Logs, saved.logs_url),
      policy_denied: this.policyDenied,
      metrics: one(OtlpSignal.Metrics, saved.metrics_url),
    };
  }
}

function savedUrl(saved: OtlpExportSetting, signal: OtlpSignal): string | null {
  if (signal === OtlpSignal.Traces) return saved.traces_url;
  if (signal === OtlpSignal.Logs) return saved.logs_url;
  return saved.metrics_url;
}
