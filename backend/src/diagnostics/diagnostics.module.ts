import {
  type DynamicModule,
  Inject,
  Injectable,
  Module,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { type OtlpExportSetting, otlpExportSettingSchema } from '@ops-console/shared';
import { SESSION, type Session } from '../common/session';
import { WsHub } from '../common/ws-hub';
import { ManagedPolicy } from '../policy/managed-policy';
import { SessionProcessPids } from '../processes/session-process-pids';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { DaemonLogs } from './daemon-logs';
import { DiagnosticsController } from './diagnostics.controller';
import { OTLP_ENVIRONMENT, type OtlpEnvironment } from './otlp-config';
import { OtlpExporter } from './otlp-exporter';
import { ResourceMonitor } from './resource-monitor';
import { eventSpans } from './span-sources';
import { TraceFile } from './trace-file';
import { TraceSpans } from './trace-spans';

/** What the daemon makes before Nest starts: the logger feeds the log lines, the request middleware the spans. */
export type DiagnosticsParts = {
  logs: DaemonLogs;
  spans: TraceSpans;
  otlpEnv: OtlpEnvironment;
  /** Where each span is written for `ops-console trace summary`. */
  traceFile: TraceFile;
};

export const OTLP_SETTING = 'otlp_export';
const OTLP_DEFAULT: OtlpExportSetting = { traces_url: null, logs_url: null };

/** Starts the resource readings and the OTLP export with the daemon, and feeds them the log, spans and hub events. */
@Injectable()
class DiagnosticsRunner implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(
    @Inject(DaemonLogs) logs: DaemonLogs,
    @Inject(TraceSpans) spans: TraceSpans,
    @Inject(WsHub) hub: WsHub,
    @Inject(OtlpExporter) private readonly exporter: OtlpExporter,
    @Inject(ResourceMonitor) private readonly monitor: ResourceMonitor,
    @Inject(TraceFile) private readonly traceFile: TraceFile,
  ) {
    logs.onLine((line) => exporter.addLog(line));
    spans.onSpan((span) => {
      exporter.addSpan(span);
      traceFile.add(span);
    });
    hub.tap(eventSpans(spans));
  }

  onApplicationBootstrap(): void {
    this.monitor.start();
    this.exporter.start();
  }

  async onModuleDestroy(): Promise<void> {
    this.monitor.stop();
    this.exporter.stop();
    await this.traceFile.flush();
  }
}

/** Settings › Diagnostics: the daemon's log, Trace spans, resources, Child processes and OTLP export. */
@Module({})
export class DiagnosticsModule {
  static forRoot(parts: DiagnosticsParts): DynamicModule {
    return {
      module: DiagnosticsModule,
      global: true,
      controllers: [DiagnosticsController],
      providers: [
        { provide: DaemonLogs, useValue: parts.logs },
        { provide: TraceSpans, useValue: parts.spans },
        { provide: OTLP_ENVIRONMENT, useValue: parts.otlpEnv },
        { provide: TraceFile, useValue: parts.traceFile },
        SessionProcessPids,
        {
          provide: ResourceMonitor,
          inject: [SessionProcessPids],
          useFactory: (pids: SessionProcessPids) => new ResourceMonitor(pids),
        },
        {
          provide: OtlpExporter,
          inject: [OTLP_ENVIRONMENT, SettingsRegistry, SettingsService, SESSION, ManagedPolicy],
          useFactory: (
            env: OtlpEnvironment,
            registry: SettingsRegistry,
            settings: SettingsService,
            session: Session,
            policy: ManagedPolicy,
          ) => {
            registry.register({ key: OTLP_SETTING, schema: otlpExportSettingSchema, default: OTLP_DEFAULT });
            return new OtlpExporter(
              env,
              () => settings.get(OTLP_SETTING, otlpExportSettingSchema),
              session.version,
              fetch,
              policy.denial('otlpExport'),
            );
          },
        },
        DiagnosticsRunner,
      ],
      exports: [SessionProcessPids, ResourceMonitor, OtlpExporter, TraceSpans, DaemonLogs, TraceFile],
    };
  }
}
