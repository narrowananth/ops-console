import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import {
  lanFromEnv,
  ManagedPolicyError,
  PlannedRestartReason,
  parseServiceEnv,
  SERVICE_ENV_FILE,
} from '@ops-console/shared';
import { z } from 'zod';
import { SdkUsageSource } from './accounts/usage-source';
import { AgentModule } from './agent/agent.module';
import { ClaudeAgentSdk } from './agent/agent-sdk';
import { quietShadowedPrompt } from './agent/sdk-warnings';
import { BrowserModule } from './browser/browser.module';
import { DaemonStop } from './common/daemon-stop';
import { configureOutboundHttp } from './common/outbound-http';
import { machinePaths } from './common/platform';
import { trustSystemCertificates } from './common/system-certificates';
import { McpConnectionTester } from './connections/connection-tester';
import { ConnectionsModule } from './connections/connections.module';
import { systemClaudeCredentials } from './connectors/claude-credentials';
import { CliConnectorTools } from './connectors/connector-tools';
import { ConnectorsModule } from './connectors/connectors.module';
import { LoopbackGoogleAuth } from './connectors/google-auth';
import { readGoogleClient } from './connectors/google-client';
import { startDaemon } from './daemon';
import { DevicesModule } from './devices/devices.module';
import { DevtoolsModule } from './devtools/devtools.module';
import { EnvironmentsModule } from './environments/environments.module';
import { FeedbackModule } from './feedback/feedback.module';
import { HealthWatchModule } from './health-watch/health-watch.module';
import { IssuesModule } from './issues/issues.module';
import { KeybindingsModule } from './keybindings/keybindings.module';
import { adoptKeychainItems, HandoverRefused, otherVersionApps } from './keychain/handover';
import { HandoverGate } from './keychain/handover-gate';
import { KeychainHandoverTracker } from './keychain/handover-state';
import { LoginKeychain } from './keychain/keychain';
import { KeychainWaitTracker } from './keychain/keychain-wait';
import { pathWithUsualFolders } from './machine/local-tools';
import { MachineModule } from './machine/machine.module';
import { MaintenanceModule } from './maintenance/maintenance.module';
import { defaultLauncher } from './mcp/launcher';
import { McpServersModule } from './mcp/mcp-servers.module';
import { SdkProbe } from './mcp/probe';
import { McpClientsModule } from './mcp-clients/mcp-clients.module';
import { MonitorModule } from './monitor/monitor.module';
import { PrivacyModule } from './privacy/privacy.module';
import { ProcessesModule } from './processes/processes.module';
import { ReposModule } from './repos/repos.module';
import { RestartContinuation } from './settings/restart-continuation';
import { SetupToolsModule } from './setup-tools/setup-tools.module';
import { ThemesModule } from './themes/themes.module';
import { ScriptInstaller } from './updates/installer';
import { GithubReleases } from './updates/releases';
import { FileUpdateSafety } from './updates/update-safety';
import { UpdatesModule } from './updates/updates.module';
import { WelcomeModule } from './welcome/welcome.module';
import { WorkspaceModule } from './workspace/workspace.module';

quietShadowedPrompt();

// Each Keychain call holds one libuv thread while the OS waits for a password; the default pool has four.
process.env.UV_THREADPOOL_SIZE ??= '16';
// Tools the console installs into the user's bin folder run by name in every process the daemon starts.
const toolPath = pathWithUsualFolders(process.platform, process.env);
if (toolPath !== undefined) process.env.PATH = toolPath;

// The data folder comes from the inherited environment, since `service.env` cannot move it.
const dataDir = path.resolve(machinePaths().data);

/**
 * `service.env` in the data folder: its values override what the service manager passed, at each start. Names it may
 * not set are dropped and named in the log once the logger runs.
 */
function loadServiceEnv(): string[] {
  let text: string;
  try {
    text = readFileSync(path.join(dataDir, SERVICE_ENV_FILE), 'utf8');
  } catch {
    return [];
  }
  const { values, ignored } = parseServiceEnv(text);
  Object.assign(process.env, values);
  return ignored;
}
const ignoredServiceEnv = loadServiceEnv();
trustSystemCertificates();
configureOutboundHttp();

const env = z
  .object({
    OPS_CONSOLE_APP_DIR: z.string().optional(),
    OPS_CONSOLE_DATA_DIR: z.string().optional(),
    OPS_CONSOLE_LAUNCHER: z.string().optional(),
    OPS_CONSOLE_GOOGLE_CLIENT_ID: z.string().optional(),
    OPS_CONSOLE_GOOGLE_CLIENT_SECRET: z.string().optional(),
    OPS_CONSOLE_PORT: z.coerce.number().int().min(0).max(65535).default(4545),
  })
  .parse(process.env);
const appDir = path.resolve(env.OPS_CONSOLE_APP_DIR ?? path.dirname(process.argv[1] ?? '.'));
const versionFile = path.join(appDir, '..', 'VERSION');
const uiDir = path.join(appDir, 'public');
const googleClient = readGoogleClient(env, path.join(appDir, 'google-client.json'));
const version = existsSync(versionFile) ? readFileSync(versionFile, 'utf8').trim() : 'dev';
/**
 * An installed daemon with no list of its keys yet asks its own app for them, once, in the background: later handovers
 * then read those keys directly instead of scanning the login keychain. Nothing waits for it.
 */
function listOwnedKeys(holdsItems: boolean): void {
  // After a handover that failed, the previous app still holds items this app cannot list.
  if (!holdsItems || keychain.manifest() !== null) return;
  execFile(
    process.execPath,
    [path.join(appDir, 'keychain-handover.mjs'), 'list', 'ops-console'],
    { encoding: 'utf8', timeout: 5 * 60_000, maxBuffer: 50 * 1024 * 1024 },
    (error, stdout) => {
      if (error) return;
      const keys = z.array(z.string()).safeParse(JSON.parse(stdout));
      if (keys.success) keychain.confirmManifest(keys.data);
    },
  );
}

const keychainWait = new KeychainWaitTracker();
const keychainHandover = new KeychainHandoverTracker();
const handoverGate = new HandoverGate();
const keychain = new LoginKeychain(process.env.OPS_CONSOLE_KEYCHAIN_SERVICE || undefined, handoverGate, {
  wait: keychainWait,
  manifestFile: path.join(dataDir, 'keychain-manifest.json'),
});

/**
 * An installed version takes the Keychain items over from the version before it, in the background so the daemon
 * answers at once; a Keychain call waits only for its own item. `pnpm dev` hands its items over itself. Only macOS ties
 * an item to the app that wrote it: on Linux and Windows the items belong to the user, every version reads them, and
 * the keys this console has written since it first ran are the whole list.
 */
function adoptOnUpdate(handover: KeychainHandoverTracker): Promise<boolean> {
  if (process.platform !== 'darwin') {
    if (keychain.manifest() === null) {
      mkdirSync(dataDir, { recursive: true });
      keychain.confirmManifest();
    }
    return Promise.resolve(false);
  }
  const versionDir = path.dirname(realpathSync(appDir));
  const self = realpathSync(process.execPath);
  if (version === 'dev' || !self.startsWith(`${versionDir}/`)) return Promise.resolve(false);
  const log = (level: string, text: string) =>
    process.stdout.write(`${new Date().toISOString()} ${level} [keychain] ${text}\n`);
  mkdirSync(dataDir, { recursive: true });
  return adoptKeychainItems({
    self,
    previous: otherVersionApps(versionDir, path.relative(versionDir, self)),
    versionsDir: path.dirname(versionDir),
    ownerFile: path.join(dataDir, 'keychain-owner.json'),
    script: path.join(appDir, 'keychain-handover.mjs'),
    service: 'ops-console',
    keychain: {
      set: (key, value) => keychain.moveIn(key, value),
      get: (key) => keychain.get(key),
      delete: (key) => keychain.delete(key),
    },
    gate: handoverGate,
    manifest: { keys: () => keychain.manifest(), confirm: () => keychain.confirmManifest() },
  }).then(
    (moved) => {
      if (moved > 0) log('INFO', `moved ${moved} items to ${version}'s app`);
      return true;
    },
    (error: unknown) => {
      if (error instanceof HandoverRefused) {
        handover.refuse(error.reason);
        log('WARN', `refused the handover, items stay with the previous version's app: ${error.reason}`);
      } else log('WARN', `items stay with the previous version's app: ${(error as Error).message}`);
      return false;
    },
  );
}

keychainHandover.begin();
void adoptOnUpdate(keychainHandover).then((holdsItems) => {
  handoverGate.finish();
  keychainHandover.finish();
  listOwnedKeys(holdsItems);
});

const daemon = await startDaemon({
  dataDir,
  port: env.OPS_CONSOLE_PORT,
  version,
  keychain,
  keychainWait,
  keychainHandover,
  uiDir: existsSync(uiDir) ? uiDir : null,
  migrationsDir: path.join(appDir, 'drizzle'),
  // The page's first requests come before the probes, polls and catch-up scans of a start.
  startup: { delayMs: 3000, gapMs: 1000 },
  writeLog: (line) => process.stdout.write(`${line}\n`),
  lan: lanFromEnv(process.env.OPS_CONSOLE_LAN),
  logFile: process.env.OPS_CONSOLE_LOG_FILE || null,
  ignoredServiceEnv,
  modules: [
    AgentModule.forRoot({
      sdk: new ClaudeAgentSdk(),
      usage: new SdkUsageSource(),
      relay: { upstream: 'https://api.anthropic.com', credentials: systemClaudeCredentials() },
    }),
    ReposModule.forRoot(),
    IssuesModule.forRoot(),
    WorkspaceModule.forRoot(),
    MonitorModule.forRoot(),
    DevtoolsModule.forRoot(),
    MachineModule.forRoot(),
    PrivacyModule.forRoot(),
    WelcomeModule.forRoot(),
    DevicesModule.forRoot(),
    FeedbackModule.forRoot(),
    KeybindingsModule.forRoot(),
    ThemesModule.forRoot(),
    EnvironmentsModule.forRoot(),
    SetupToolsModule.forRoot(),
    BrowserModule.forRoot(),
    ProcessesModule.forRoot(),
    ConnectionsModule.forRoot({ tester: new McpConnectionTester(version), launchDir: path.join(appDir, 'launch') }),
    ConnectorsModule.forRoot({ tools: new CliConnectorTools(), google: new LoopbackGoogleAuth(googleClient) }),
    UpdatesModule.forRoot({
      releases: new GithubReleases(),
      installer: new ScriptInstaller(path.join(appDir, '..')),
      safety: new FileUpdateSafety(dataDir, path.join(appDir, '..')),
    }),
    HealthWatchModule.forRoot(),
    MaintenanceModule.forRoot(),
    McpClientsModule.forRoot(),
    McpServersModule.forRoot({
      probe: new SdkProbe(),
      launcher: defaultLauncher(),
      hosted: {},
      claudeCredentials: systemClaudeCredentials(),
    }),
  ],
  // A policy the daemon cannot enforce exits with EX_CONFIG, so a service manager's log shows a configuration fault.
}).catch((error: unknown) => process.exit(error instanceof ManagedPolicyError ? 78 : 1));

/** A stop that takes longer than this ends the process: an update must not leave the console down for minutes. */
const STOP_DEADLINE_MS = 20_000;

let stopping = false;
/** The graceful stop: a signal or `POST /api/daemon/stop`, which Windows' `ops-console stop` sends. */
function shutdown(reason: PlannedRestartReason = PlannedRestartReason.Stop): void {
  if (stopping) return;
  stopping = true;
  try {
    daemon.app.get(RestartContinuation).markPlanned(reason);
  } catch {
    // The stop goes on; the next start treats the cut runs as after a crash.
  }
  setTimeout(() => process.exit(1), STOP_DEADLINE_MS).unref();
  daemon.stop().then(
    () => process.exit(0),
    () => process.exit(1),
  );
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => shutdown(PlannedRestartReason.Signal));
daemon.app.get(DaemonStop).onStop(() => shutdown(PlannedRestartReason.Stop));
