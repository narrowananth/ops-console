import { mkdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Body, Controller, Get, HttpCode, Inject, Optional, Param, Post, Put, Query } from '@nestjs/common';
import {
  browserSpansBodySchema,
  type ChildProcesses,
  type CollectorHealth,
  consolePaths,
  consolePlatform,
  type DaemonLogSetting,
  daemonLogSettingSchema,
  FolderTarget,
  type HeapSnapshot,
  type LogLine,
  logsQuerySchema,
  type OtlpCheckResult,
  type OtlpExport,
  otlpCheckBodySchema,
  otlpExportSettingSchema,
  type ResourceHistory,
  resourcesQuerySchema,
  type SpansPage,
  type SystemFootprint,
  signalProcessSchema,
  spansQuerySchema,
  type TraceFileState,
  type TraceSummary,
} from '@ops-console/shared';
import { z } from 'zod';
import { DATA_DIR } from '../common/data-dir';
import { heapSnapshotDir, takeHeapSnapshot } from '../common/defects';
import { parseInput, validationFailed } from '../common/errors';
import { SESSION, type Session } from '../common/session';
import { ManagedPolicy } from '../policy/managed-policy';
import { SettingsService } from '../settings/settings.service';
import { FOLDER_OPENER, type FolderOpener, openFolder } from '../workspace/folder-opener';
import { DAEMON_LOG_SETTING, DaemonLogs } from './daemon-logs';
import { OtlpExporter } from './otlp-exporter';
import { ResourceMonitor } from './resource-monitor';
import { readFootprint } from './system-footprint';
import { TraceFile } from './trace-file';
import { findSpans, SpanKind, summarize, TraceSpans } from './trace-spans';

/** Buckets in a window when the client names no size: about 60, never under a second. */
const BUCKETS = 60;

const PID_PARAMS = z.object({ pid: z.coerce.number().int().positive() });

@Controller('diagnostics')
export class DiagnosticsController {
  constructor(
    @Inject(DaemonLogs) private readonly logs: DaemonLogs,
    @Inject(TraceSpans) private readonly spans: TraceSpans,
    @Inject(ResourceMonitor) private readonly monitor: ResourceMonitor,
    @Inject(OtlpExporter) private readonly exporter: OtlpExporter,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SESSION) private readonly session: Session,
    @Inject(ManagedPolicy) private readonly policy: ManagedPolicy,
    @Inject(TraceFile) private readonly traceFile: TraceFile,
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Optional() @Inject(FOLDER_OPENER) private readonly opener: FolderOpener = openFolder,
  ) {}

  /**
   * The folder an installed daemon writes `daemon.log` to; a daemon run from the repository logs to its terminal, so
   * there it is the trace files' folder.
   */
  private async logsFolder(): Promise<string> {
    const platform = consolePlatform(process.platform);
    const installed = platform === null ? null : consolePaths(platform, os.homedir(), process.env).logs;
    if (installed !== null && (await stat(installed).catch(() => null))?.isDirectory()) return installed;
    return path.dirname(this.traceFile.path);
  }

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

  /** The spans kept, searched: how the tab goes from a failure to each time it happened. */
  @Get('spans')
  searchSpans(@Query() query: unknown): SpansPage {
    return findSpans(this.spans.all(), parseInput(spansQuerySchema, query, 'query'));
  }

  @Get('resources')
  resources(@Query() query: unknown): { data: ResourceHistory } {
    const { window_ms, bucket_ms } = parseInput(resourcesQuerySchema, query, 'query');
    const bucket = Math.min(window_ms, bucket_ms ?? Math.max(1000, Math.round(window_ms / BUCKETS)));
    return { data: this.monitor.history(window_ms, bucket) };
  }

  /** The trace file on disk with its parse errors; read when asked, not on the tab's timer. */
  @Get('trace-file')
  async traceFileState(): Promise<{ data: TraceFileState | null }> {
    return { data: await this.traceFile.state() };
  }

  /** The machine, the daemon's own share of it, how the readings stand, and where the logs are. */
  @Get('system')
  async system(): Promise<{ data: SystemFootprint }> {
    const machine = await readFootprint(this.dataDir);
    const memory = process.memoryUsage();
    return {
      data: {
        read_at: new Date().toISOString(),
        platform: machine.platform,
        arch: machine.arch,
        cpus: machine.cpus,
        cpu_limit: machine.cpuLimit,
        load_average: machine.loadAverage,
        total_memory_bytes: machine.totalMemory,
        free_memory_bytes: machine.freeMemory,
        memory_limit_bytes: machine.memoryLimit,
        data_folder: this.dataDir,
        disk_free_bytes: machine.diskFree,
        disk_total_bytes: machine.diskTotal,
        daemon: {
          pid: process.pid,
          uptime_seconds: process.uptime(),
          rss_bytes: memory.rss,
          heap_used_bytes: memory.heapUsed,
          heap_total_bytes: memory.heapTotal,
        },
        collector: this.monitor.health(),
        logs_folder: await this.logsFolder(),
      },
    };
  }

  /** Reads the process table now: the Retry after a failed reading. */
  @Post('resources/samples')
  @HttpCode(200)
  async sample(): Promise<{ data: CollectorHealth }> {
    await this.monitor.sample().catch(() => {});
    return { data: this.monitor.health() };
  }

  /** Opens the logs folder in this machine's file manager. */
  @Post('logs-folder/open')
  @HttpCode(204)
  async openLogs(): Promise<void> {
    const folder = await this.logsFolder();
    await mkdir(folder, { recursive: true });
    await this.opener(folder, FolderTarget.Folder);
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
    this.policy.refuse('otlpExport');
    this.settings.update({ otlp_export: parsed.data });
    return { data: this.exporter.state() };
  }

  @Post('otlp/checks')
  @HttpCode(200)
  async check(@Body() body: unknown): Promise<{ data: OtlpCheckResult }> {
    const input = parseInput(otlpCheckBodySchema, body, 'body');
    this.policy.refuse('otlpExport');
    return { data: await this.exporter.check(input.signal, input.url) };
  }
}
