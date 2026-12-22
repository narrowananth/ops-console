import { type DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ActionLogService } from './action-log/action-log.service';
import { AuthModule } from './auth/auth.module';
import { ScopeGuard } from './auth/scope.guard';
import { ClaudeCliModule } from './claude-cli/claude-cli.module';
import { DAEMON_ADDRESS, type DaemonAddress } from './common/daemon-address';
import { DaemonStop, DaemonStopController } from './common/daemon-stop';
import { DATA_DIR } from './common/data-dir';
import { ErrorFilter } from './common/error.filter';
import { HealthController } from './common/health.controller';
import { StartupRecovery } from './common/recovery';
import { RootRoutes } from './common/root-routes';
import { SESSION, type Session } from './common/session';
import { StartupQueue } from './common/startup-queue';
import { WsHub } from './common/ws-hub';
import { STORE, type Store } from './db/store';
import { DesktopAppModule } from './desktop-app/desktop-app.module';
import { DiagnosticsModule, type DiagnosticsParts } from './diagnostics/diagnostics.module';
import type { KeychainHandoverTracker } from './keychain/handover-state';
import type { Keychain } from './keychain/keychain';
import { KeychainModule } from './keychain/keychain.module';
import type { KeychainWaitTracker } from './keychain/keychain-wait';
import { ManagedPolicy } from './policy/managed-policy';
import { PolicyController } from './policy/policy.controller';
import { RemoteModule } from './remote/remote.module';
import type { Tailscale } from './remote/tailscale';
import { SchedulerModule } from './scheduler/scheduler.module';
import { MaskSecretsInterceptor } from './secrets/mask-secrets.interceptor';
import type { SecretParts } from './secrets/secret-parts';
import { SecretsModule } from './secrets/secrets.module';
import { SettingsModule } from './settings/settings.module';

export type AppParts = {
  dataDir: string;
  address: DaemonAddress;
  session: Session;
  store: Store;
  hub: WsHub;
  startup: StartupQueue;
  keychain: Keychain;
  keychainWait: KeychainWaitTracker;
  keychainHandover: KeychainHandoverTracker;
  /** The Keychain with Secret references read through (`keychain` is it) and 1Password. */
  secrets: SecretParts;
  claudeBin: string;
  tailscale: Tailscale;
  /** `OPS_CONSOLE_LAN` from `service.env`; null when unset. */
  lan: boolean | null;
  /** The daemon's kept log lines and Trace spans, and the OTLP variables it started with. */
  diagnostics: DiagnosticsParts;
  /** The Managed policy the daemon started with. */
  policy: ManagedPolicy;
  /** Feature modules; each later spec adds its own. */
  modules: DynamicModule[];
};

@Module({})
export class AppModule {
  static forRoot(parts: AppParts): DynamicModule {
    return {
      module: AppModule,
      global: true,
      imports: [
        RemoteModule.forRoot(parts.tailscale, parts.lan),
        AuthModule,
        SettingsModule,
        DesktopAppModule,
        DiagnosticsModule.forRoot(parts.diagnostics),
        SchedulerModule,
        KeychainModule.forRoot(parts.keychain, parts.keychainWait, parts.keychainHandover),
        SecretsModule.forRoot(parts.secrets),
        ClaudeCliModule.forRoot(parts.claudeBin),
        ...parts.modules,
      ],
      controllers: [HealthController, DaemonStopController, PolicyController],
      providers: [
        { provide: DATA_DIR, useValue: parts.dataDir },
        { provide: ManagedPolicy, useValue: parts.policy },
        { provide: DAEMON_ADDRESS, useValue: parts.address },
        { provide: SESSION, useValue: parts.session },
        { provide: STORE, useValue: parts.store },
        { provide: WsHub, useValue: parts.hub },
        StartupRecovery,
        DaemonStop,
        ActionLogService,
        RootRoutes,
        { provide: StartupQueue, useValue: parts.startup },
        { provide: APP_FILTER, useClass: ErrorFilter },
        { provide: APP_GUARD, useClass: ScopeGuard },
        { provide: APP_INTERCEPTOR, useClass: MaskSecretsInterceptor },
      ],
      exports: [
        ManagedPolicy,
        DATA_DIR,
        DAEMON_ADDRESS,
        SESSION,
        STORE,
        WsHub,
        StartupRecovery,
        StartupQueue,
        DaemonStop,
        RootRoutes,
      ],
    };
  }
}
