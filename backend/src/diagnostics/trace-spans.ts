import { randomBytes } from 'node:crypto';
import type { TraceSummary } from '@ops-console/shared';
import { maskSecrets } from '../secrets/secret-values';

/** Spans kept for the Diagnostics tab. */
export const KEPT_SPANS = 5000;
/** A span this long or longer counts as slow (t3code's threshold). */
export const SLOW_SPAN_MS = 1000;
const TOP_LIMIT = 10;
/** The attribute a span's heap growth is in. */
export const HEAP_DELTA = 'process.heap.delta_bytes';
const RECENT_LIMIT = 20;

export enum SpanKind {
  Http = 'http',
  Run = 'run',
  Scan = 'scan',
  /** Timed in the web client and sent to the daemon. */
  Browser = 'browser',
}

/** One timed piece of the daemon's work. `failure` is the cause when it failed, masked. */
export type Span = {
  name: string;
  kind: SpanKind;
  traceId: string;
  spanId: string;
  startMs: number;
  endMs: number;
  attributes: Record<string, string | number>;
  failure: string | null;
};

export type SpanInput = Omit<Span, 'traceId' | 'spanId'>;

/**
 * The latest spans, in memory, from this start. Listeners (the OTLP trace export) get each span as it is recorded.
 */
export class TraceSpans {
  private readonly spans: Span[] = [];
  private readonly listeners: ((span: Span) => void)[] = [];

  record(input: SpanInput): Span {
    const span: Span = {
      ...input,
      traceId: randomBytes(16).toString('hex'),
      spanId: randomBytes(8).toString('hex'),
      failure: input.failure === null ? null : maskSecrets(input.failure),
    };
    this.spans.push(span);
    if (this.spans.length > KEPT_SPANS * 1.25) this.spans.splice(0, this.spans.length - KEPT_SPANS);
    for (const listener of this.listeners) listener(span);
    return span;
  }

  onSpan(listener: (span: Span) => void): void {
    this.listeners.push(listener);
  }

  all(): Span[] {
    return this.spans.slice(-KEPT_SPANS);
  }
}

const iso = (ms: number) => new Date(ms).toISOString();
const duration = (span: Span) => span.endMs - span.startMs;

/** Counts, the busiest and slowest span names, and the latest and most common failures (t3code's trace summary). */
export function summarize(spans: Span[], now = Date.now()): TraceSummary {
  const byName = new Map<
    string,
    { count: number; failures: number; total: number; max: number; heap: number; heapCount: number }
  >();
  const failures = new Map<string, { name: string; cause: string; count: number; last: number }>();
  let first: number | null = null;
  let last: number | null = null;
  let failureCount = 0;
  let slowCount = 0;
  for (const span of spans) {
    const took = duration(span);
    first = first === null ? span.startMs : Math.min(first, span.startMs);
    last = last === null ? span.endMs : Math.max(last, span.endMs);
    if (took >= SLOW_SPAN_MS) slowCount += 1;
    const entry = byName.get(span.name) ?? { count: 0, failures: 0, total: 0, max: 0, heap: 0, heapCount: 0 };
    const heap = span.attributes[HEAP_DELTA];
    if (typeof heap === 'number') {
      entry.heap += heap;
      entry.heapCount += 1;
    }
    entry.count += 1;
    entry.total += took;
    entry.max = Math.max(entry.max, took);
    if (span.failure !== null) {
      entry.failures += 1;
      failureCount += 1;
      const key = `${span.name}\u0000${span.failure}`;
      const failure = failures.get(key) ?? { name: span.name, cause: span.failure, count: 0, last: 0 };
      failure.count += 1;
      failure.last = Math.max(failure.last, span.endMs);
      failures.set(key, failure);
    }
    byName.set(span.name, entry);
  }
  const ref = (span: Span) => ({ trace_id: span.traceId, span_id: span.spanId });
  return {
    read_at: iso(now),
    file: null,
    span_count: spans.length,
    failure_count: failureCount,
    slow_count: slowCount,
    slow_threshold_ms: SLOW_SPAN_MS,
    first_span_at: first === null ? null : iso(first),
    last_span_at: last === null ? null : iso(last),
    top_spans: [...byName.entries()]
      .map(([name, entry]) => ({
        name,
        count: entry.count,
        failure_count: entry.failures,
        average_ms: entry.total / entry.count,
        max_ms: entry.max,
        average_heap_delta_bytes: entry.heapCount === 0 ? null : entry.heap / entry.heapCount,
      }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, TOP_LIMIT),
    slowest_spans: [...spans]
      .sort((a, b) => duration(b) - duration(a))
      .slice(0, TOP_LIMIT)
      .map((span) => ({ name: span.name, duration_ms: duration(span), ended_at: iso(span.endMs), ...ref(span) })),
    latest_failures: spans
      .filter((span) => span.failure !== null)
      .sort((a, b) => b.endMs - a.endMs)
      .slice(0, RECENT_LIMIT)
      .map((span) => ({
        name: span.name,
        cause: span.failure ?? '',
        duration_ms: duration(span),
        ended_at: iso(span.endMs),
        ...ref(span),
      })),
    common_failures: [...failures.values()]
      .sort((a, b) => b.count - a.count || b.last - a.last)
      .slice(0, TOP_LIMIT)
      .map((failure) => ({
        name: failure.name,
        cause: failure.cause,
        count: failure.count,
        last_seen_at: iso(failure.last),
      })),
  };
}
