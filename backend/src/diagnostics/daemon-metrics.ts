import { type EventLoopUtilization, monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { ProcessKind } from '@ops-console/shared';
import type { Sample } from './resource-monitor';
import { type Span, SpanKind } from './trace-spans';

/** One reading of one metric, with the labels that tell its series apart. */
export type MetricPoint = {
  name: string;
  unit: string;
  description: string;
  /** A gauge is the value now; a sum counts up from the daemon's start. */
  type: 'gauge' | 'sum';
  value: number;
  attributes: Record<string, string>;
};

const sum = (name: string, unit: string, description: string, value: number, attributes: Record<string, string> = {}) =>
  ({ name, unit, description, type: 'sum', value, attributes }) satisfies MetricPoint;
const gauge = (
  name: string,
  unit: string,
  description: string,
  value: number,
  attributes: Record<string, string> = {},
) => ({ name, unit, description, type: 'gauge', value, attributes }) satisfies MetricPoint;

/**
 * The daemon's own counters and gauges, read at each OTLP metrics export: memory, CPU, the event loop's delay and
 * utilization, requests and runs by outcome, the process groups under the daemon, and failed exports per signal.
 * No names, paths or ids go in a label: only methods, status classes, kinds and signals.
 */
export class DaemonMetrics {
  private readonly requests = new Map<string, number>();
  private readonly runs = new Map<string, number>();
  private readonly delay = monitorEventLoopDelay({ resolution: 20 });
  private lastElu: EventLoopUtilization = performance.eventLoopUtilization();
  private lastCpu = process.cpuUsage();
  private lastAt = performance.now();

  constructor(
    private readonly latestSample: () => Sample | undefined,
    private readonly exportFailures: () => Record<string, number>,
  ) {
    this.delay.enable();
  }

  stop(): void {
    this.delay.disable();
  }

  /** Fed every span the daemon records. */
  onSpan(span: Span): void {
    if (span.kind === SpanKind.Http) {
      const status = Number(span.attributes['http.response.status_code'] ?? 0);
      const key = `${span.attributes['http.request.method'] ?? 'GET'} ${Math.floor(status / 100)}xx`;
      this.requests.set(key, (this.requests.get(key) ?? 0) + 1);
    } else if (span.kind === SpanKind.Run) {
      const key = span.failure === null ? 'ok' : 'failed';
      this.runs.set(key, (this.runs.get(key) ?? 0) + 1);
    }
  }

  /** Reads every metric and starts the next window for the ones measured over one. */
  collect(): MetricPoint[] {
    const now = performance.now();
    const elapsedMs = Math.max(1, now - this.lastAt);
    const cpu = process.cpuUsage(this.lastCpu);
    const elu = performance.eventLoopUtilization(this.lastElu);
    this.lastElu = performance.eventLoopUtilization();
    this.lastCpu = process.cpuUsage();
    this.lastAt = now;
    const memory = process.memoryUsage();
    const points: MetricPoint[] = [
      gauge('process.memory.rss', 'By', 'Resident memory of the daemon', memory.rss),
      gauge('process.memory.heap_used', 'By', "V8 heap the daemon's objects use", memory.heapUsed),
      gauge(
        'process.cpu.utilization',
        '1',
        'Share of one core the daemon used since the last export',
        (cpu.user + cpu.system) / 1000 / elapsedMs,
      ),
      gauge('nodejs.eventloop.utilization', '1', 'Share of time the event loop was busy', elu.utilization),
      gauge('nodejs.eventloop.delay.p99', 'ms', 'Event loop delay, 99th percentile', this.delay.percentile(99) / 1e6),
      gauge('nodejs.eventloop.delay.max', 'ms', 'Longest event loop delay', this.delay.max / 1e6),
    ];
    this.delay.reset();
    for (const [key, count] of this.requests) {
      const [method = '', status = ''] = key.split(' ');
      points.push(
        sum('http.server.requests', '{request}', 'API requests answered', count, {
          'http.request.method': method,
          'http.response.status_class': status,
        }),
      );
    }
    for (const [outcome, count] of this.runs) {
      points.push(sum('ops_console.runs', '{run}', 'Agent runs finished', count, { outcome }));
    }
    const sample = this.latestSample();
    if (sample) {
      const groups = new Map<ProcessKind, { count: number; rss: number; cpu: number }>();
      for (const kind of Object.values(ProcessKind)) groups.set(kind, { count: 0, rss: 0, cpu: 0 });
      for (const process of sample.processes) {
        const group = groups.get(process.kind);
        if (!group) continue;
        group.count += 1;
        group.rss += process.rssBytes;
        group.cpu += process.cpuPercent;
      }
      for (const [kind, group] of groups) {
        const attributes = { 'process.group': kind };
        points.push(
          gauge('ops_console.process_group.count', '{process}', 'Processes by group', group.count, attributes),
        );
        points.push(
          gauge('ops_console.process_group.memory.rss', 'By', 'Resident memory by group', group.rss, attributes),
        );
        points.push(gauge('ops_console.process_group.cpu', '%', 'CPU by group', group.cpu, attributes));
      }
    }
    for (const [signal, failed] of Object.entries(this.exportFailures())) {
      points.push(
        sum('ops_console.otlp.export.failures', '{item}', 'Items an OTLP export failed to send', failed, { signal }),
      );
    }
    return points;
  }
}
