import { stat } from 'node:fs/promises';
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import {
  browserSpansBodySchema,
  type ChildProcesses,
  type DaemonLogSetting,
  daemonLogSettingSchema,
  type HeapSnapshot,
  type LogLine,
  logsQuerySchema,
  type OtlpCheckResult,
  type OtlpExport,
  otlpCheckBodySchema,
  otlpExportSettingSchema,
  type ResourceHistory,
  resourcesQuerySchema,
  Scope,
  signalProcessSchema,
  type TraceSummary,
} from '@ops-console/shared';
import { z } from 'zod';
import { DATA_DIR } from '../common/data-dir';
import { heapSnapshotDir, takeHeapSnapshot } from '../common/defects';
import { parseInput, validationFailed } from '../common/errors';
import { SESSION, type Session } from '../common/session';
import { RequiresScope } from '../remote/route-scope';
import { SettingsService } from '../settings/settings.service';
import { DAEMON_LOG_SETTING, DaemonLogs } from './daemon-logs';
import { OtlpExporter } from './otlp-exporter';
import { ResourceMonitor } from './resource-monitor';
import { SpanKind, summarize, TraceSpans } from './trace-spans';

/** Buckets in a window when the client names no size: about 60, never under a second. */
const BUCKETS = 60;

const PID_PARAMS = z.object({ pid: z.coerce.number().int().positive() });

@RequiresScope(Scope.Settings)
@Controller('diagnostics')
export class DiagnosticsController {
  constructor(
    @Inject(DaemonLogs) private readonly logs: DaemonLogs,
    @Inject(TraceSpans) private readonly spans: TraceSpans,
    @Inject(ResourceMonitor) private readonly monitor: ResourceMonitor,
    @Inject(OtlpExporter) private readonly exporter: OtlpExporter,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SESSION) private readonly session: Session,
    @Inject(DATA_DIR) private readonly dataDir: string,
  ) {}

  /** Writes a heap snapshot of the daemon to the logs folder, for Chrome DevTools' Memory tab. */
  @Post('heap-snapshots')
  @HttpCode(201)
  async heapSnapshot(): Promise<{ data: HeapSnapshot }> {
    const file = await takeHeapSnapshot(heapSnapshotDir(this.dataDir));
    return { data: { path: file, bytes: (await stat(file)).size } };
  }

  @Get('daemon-log')
  daemonLog(): { data: DaemonLogSetting } {
    return { data: this.settings.get(DAEMON_LOG_SETTING, daemonLogSettingSchema) };
  }

  @Put('daemon-log')
  saveDaemonLog(@Body() body: unknown): { data: DaemonLogSetting } {
    const input = parseInput(daemonLogSettingSchema, body, 'body');
    this.settings.update({ [DAEMON_LOG_SETTING]: input });
    return { data: input };
  }

  /**
   * Spans the web client timed, kept with the daemon's own as `browser` spans. Any device that reads the console sends
   * its own; a span from a clock far off is kept with its length, ending now.
   */
  @Post('browser-spans')
  @HttpCode(204)
  @RequiresScope(Scope.Read)
  browserSpans(@Body() body: unknown): void {
    const { spans } = parseInput(browserSpansBodySchema, body, 'body');
    const now = Date.now();
    for (const span of spans) {
      const took = Math.max(0, span.end_ms - span.start_ms);
      const endMs = Math.abs(span.end_ms - now) > 5 * 60_000 ? now : span.end_ms;
      this.spans.record({
        name: span.name,
        kind: SpanKind.Browser,
        startMs: endMs - took,
        endMs,
        attributes: span.attributes,
        failure: span.failure,
      });
    }
  }

  @Get('logs')
  tail(@Query() query: unknown): {
    data: LogLine[];
    meta: { next_cursor: string | null; kept: number; started_at: string };
  } {
    const { level, after, limit } = parseInput(logsQuerySchema, query, 'query');
    const { lines, last, kept } = this.logs.tail(level, after ?? 0, limit);
    return {
      data: lines,
      meta: { next_cursor: last === 0 ? null : String(last), kept, started_at: this.session.startedAt },
    };
  }

  @Get('traces')
  traces(): { data: TraceSummary } {
    return { data: summarize(this.spans.all()) };
  }

  @Get('resources')
  resources(@Query() query: unknown): { data: ResourceHistory } {
    const { window_ms, bucket_ms } = parseInput(resourcesQuerySchema, query, 'query');
    const bucket = Math.min(window_ms, bucket_ms ?? Math.max(1000, Math.round(window_ms / BUCKETS)));
    return { data: this.monitor.history(window_ms, bucket) };
  }

  @Get('processes')
  async processes(): Promise<{ data: ChildProcesses }> {
    return { data: await this.monitor.processes() };
  }

  @Post('processes/:pid/signals')
  @HttpCode(200)
  async signal(@Param() params: unknown, @Body() body: unknown): Promise<{ data: { pid: number; signal: string } }> {
    const { pid } = parseInput(PID_PARAMS, params, 'params');
    const input = parseInput(signalProcessSchema, body, 'body');
    await this.monitor.signal(pid, input.start_time_ms, input.signal);
    return { data: { pid, signal: input.signal } };
  }

  @Get('otlp')
  otlp(): { data: OtlpExport } {
    return { data: this.exporter.state() };
  }

  @Put('otlp')
  saveOtlp(@Body() body: unknown): { data: OtlpExport } {
    const parsed = otlpExportSettingSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('; '));
    }
    this.settings.update({ otlp_export: parsed.data });
    return { data: this.exporter.state() };
  }

  @Post('otlp/checks')
  @HttpCode(200)
  async check(@Body() body: unknown): Promise<{ data: OtlpCheckResult }> {
    const input = parseInput(otlpCheckBodySchema, body, 'body');
    return { data: await this.exporter.check(input.signal, input.url) };
  }
}
