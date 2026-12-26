import { z } from 'zod';
import { plainLine } from './plain';

/**
 * Trace files: the daemon appends each Trace span as one JSON line to `traces/daemon.trace.ndjson` in the data folder,
 * and rotates it to `.1` … `.N` at a size. `ops-console trace summary` reads them.
 */
export const TRACE_DIR = 'traces';
export const TRACE_FILE = 'daemon.trace.ndjson';
export const TRACE_MAX_BYTES = 10 * 1024 * 1024;
export const TRACE_MAX_FILES = 10;

export const traceLineSchema = z.object({
  name: z.string(),
  durationMs: z.number(),
  /** Nanoseconds since the epoch, as a string: a number loses the last digits. */
  endTimeUnixNano: z.string(),
  startTimeUnixNano: z.string().optional(),
  kind: z.string().optional(),
  traceId: z.string().optional(),
  spanId: z.string().optional(),
  exit: z.object({ _tag: z.enum(['Success', 'Failure', 'Interrupted']) }).optional(),
  /** OpenTelemetry's codes: 0 unset, 1 ok, 2 error. */
  status: z.object({ code: z.string(), message: z.string().optional() }).optional(),
  attributes: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
});
export type TraceLine = z.infer<typeof traceLineSchema>;

/** The files in reading order, oldest first: `.N` down to `.1`, then the active file. */
export function traceFilesOldestFirst(active: string, maxFiles: number): string[] {
  const rotated = Array.from({ length: maxFiles }, (_, at) => `${active}.${maxFiles - at}`);
  return [...rotated, active];
}

const UNITS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
const WORDS: Record<string, string> = {
  millisecond: 'ms',
  second: 's',
  minute: 'm',
  hour: 'h',
  day: 'd',
  week: 'w',
};

export const INVALID_DURATION = 'Invalid duration. Use values like 5m, 1h, 30d, or 15 minutes.';

/** `30m`, `2h`, `15 minutes`; null when it reads as none of these. */
export function parseDuration(text: string): number | null {
  const short = /^(\d+)(ms|s|m|h|d|w)$/i.exec(text.trim());
  if (short) return Number(short[1]) * (UNITS[(short[2] ?? '').toLowerCase()] ?? 0);
  const long = /^(\d+)\s*(millisecond|second|minute|hour|day|week)s?$/i.exec(text.trim());
  if (long) return Number(long[1]) * (UNITS[WORDS[(long[2] ?? '').toLowerCase()] ?? ''] ?? 0);
  return null;
}

const interrupted = (line: TraceLine) =>
  line.exit?._tag === 'Interrupted' ||
  line.attributes?.['effect.fiber.interrupted'] === true ||
  (line.status?.code === '1' && line.status.message === 'Interrupted');
const failed = (line: TraceLine) => line.exit?._tag === 'Failure' || line.status?.code === '2';

export type TraceSpanRow = {
  name: string;
  count: number;
  perMinute: number | null;
  p50: number;
  p90: number;
  max: number;
  interrupted: number;
  failed: number;
};

export type TraceSummaryText = {
  spans: number;
  skipped: number;
  firstEndMs: number | null;
  lastEndMs: number | null;
  rows: TraceSpanRow[];
  /** Span names past the limit. */
  more: number;
};

/** Nearest rank: the value at `ceil(p·n)`. */
const percentile = (sorted: number[], p: number) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] ?? 0;

/** The busiest span names among lines that ended within `[now - sinceMs, now]`, most spans first. */
export function summarizeTraceLines(
  lines: string[],
  options: { now: number; sinceMs: number | null; limit: number },
): TraceSummaryText {
  const from = options.sinceMs === null ? Number.NEGATIVE_INFINITY : options.now - options.sinceMs;
  const byName = new Map<
    string,
    { durations: number[]; firstEnd: number; lastEnd: number; interrupted: number; failed: number }
  >();
  let skipped = 0;
  let spans = 0;
  let firstEndMs: number | null = null;
  let lastEndMs: number | null = null;
  for (const text of lines) {
    if (text.trim() === '') continue;
    let line: TraceLine;
    try {
      const parsed = traceLineSchema.safeParse(JSON.parse(text));
      if (!parsed.success) {
        skipped += 1;
        continue;
      }
      line = parsed.data;
    } catch {
      skipped += 1;
      continue;
    }
    if (!/^\d+$/.test(line.endTimeUnixNano)) {
      skipped += 1;
      continue;
    }
    const endMs = Number(BigInt(line.endTimeUnixNano) / 1_000_000n);
    if (endMs < from || endMs > options.now + 1) continue;
    spans += 1;
    firstEndMs = firstEndMs === null ? endMs : Math.min(firstEndMs, endMs);
    lastEndMs = lastEndMs === null ? endMs : Math.max(lastEndMs, endMs);
    const entry = byName.get(line.name) ?? {
      durations: [],
      firstEnd: endMs,
      lastEnd: endMs,
      interrupted: 0,
      failed: 0,
    };
    entry.durations.push(line.durationMs);
    entry.firstEnd = Math.min(entry.firstEnd, endMs);
    entry.lastEnd = Math.max(entry.lastEnd, endMs);
    if (interrupted(line)) entry.interrupted += 1;
    else if (failed(line)) entry.failed += 1;
    byName.set(line.name, entry);
  }
  const rows = [...byName.entries()]
    .map(([name, entry]): TraceSpanRow => {
      const sorted = [...entry.durations].sort((a, b) => a - b);
      const minutes = (entry.lastEnd - entry.firstEnd) / 60_000;
      return {
        name,
        count: sorted.length,
        perMinute: minutes > 0 ? sorted.length / minutes : null,
        p50: percentile(sorted, 0.5),
        p90: percentile(sorted, 0.9),
        max: sorted.at(-1) ?? 0,
        interrupted: entry.interrupted,
        failed: entry.failed,
      };
    })
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return {
    spans,
    skipped,
    firstEndMs,
    lastEndMs,
    rows: rows.slice(0, options.limit),
    more: Math.max(0, rows.length - options.limit),
  };
}

/** `12ms` under a second, else seconds with one decimal. */
export function formatSpanTime(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/** The summary as `ops-console trace summary` prints it. */
export function formatTraceSummary(summary: TraceSummaryText): string {
  if (summary.spans === 0) {
    return `No spans ended in that window.${summary.skipped ? ` ${summary.skipped} lines could not be read.` : ''}`;
  }
  const minutes = ((summary.lastEndMs ?? 0) - (summary.firstEndMs ?? 0)) / 60_000;
  const head = `${summary.spans} spans ended from ${new Date(summary.firstEndMs ?? 0).toISOString()} to ${new Date(
    summary.lastEndMs ?? 0,
  ).toISOString()} (${minutes.toFixed(1)} min).`;
  const rate = (value: number | null) => (value === null ? '-' : value < 0.1 ? '<0.1' : value.toFixed(1));
  const table = [
    ['span', 'count', '/min', 'p50', 'p90', 'max', 'interrupted', 'failed'],
    ...summary.rows.map((row) => [
      plainLine(row.name),
      String(row.count),
      rate(row.perMinute),
      formatSpanTime(row.p50),
      formatSpanTime(row.p90),
      formatSpanTime(row.max),
      String(row.interrupted),
      String(row.failed),
    ]),
  ];
  const widths = table[0]?.map((_, column) => Math.max(...table.map((row) => (row[column] ?? '').length))) ?? [];
  const lines = table.map((row) =>
    row
      .map((cell, column) => (column === 0 ? cell.padEnd(widths[0] ?? 0) : cell.padStart(widths[column] ?? 0)))
      .join('  '),
  );
  const tail = [
    ...(summary.more > 0 ? [`${summary.more} more span names. Use --limit to show more.`] : []),
    ...(summary.skipped > 0 ? [`${summary.skipped} lines could not be read.`] : []),
  ];
  return [head, '', ...lines, ...(tail.length ? ['', ...tail] : [])].join('\n');
}
