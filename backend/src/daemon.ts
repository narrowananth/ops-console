import 'reflect-metadata';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { type DynamicModule, type INestApplication, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter, type NestExpressApplication } from '@nestjs/platform-express';
import { AGENT_PAGE_PATH, API_PREFIX, WS_PATH } from '@ops-console/shared';
import type Database from 'better-sqlite3';
import compression from 'compression';
import express, { type NextFunction, type Request, type Response } from 'express';
import { AppModule } from './app.module';
import { holdConsolePort } from './browser/addresses';
import { bundledClaudeBin } from './claude-cli/bundled-claude';
import { DaemonAddress } from './common/daemon-address';
import { lockDataDir, removeLeftoverTokens, writeRuntimeFile } from './common/data-dir';
import { heapSnapshotDir, heapSnapshotOnSignal, watchDefects } from './common/defects';
import { AGENT_PAGE_POLICY, httpGuard, pagePolicy, tuneListener } from './common/http-guard';
import { watchLogSize } from './common/log-rotation';
import { DaemonLogger, type WriteLog } from './common/logger';
import { watchLoopLag } from './common/loop-lag';
import { StartupRecovery } from './common/recovery';
import { Session } from './common/session';
import { timeShutdownHooks } from './common/shutdown-timing';
import { StartupQueue, type StartupTiming } from './common/startup-queue';
import { WsHub } from './common/ws-hub';
import { applyMigrations } from './db/migrate';
import { openSqlite } from './db/open';
import { Store } from './db/store';
import { DaemonLogs } from './diagnostics/daemon-logs';
import { otlpEnvironment } from './diagnostics/otlp-config';
import { requestSpans } from './diagnostics/span-sources';
import { TraceFile, traceFileConfig } from './diagnostics/trace-file';
import { TraceSpans } from './diagnostics/trace-spans';
import { KeychainHandoverTracker } from './keychain/handover-state';
import { type Keychain, LoginKeychain } from './keychain/keychain';
import { KeychainWaitTracker } from './keychain/keychain-wait';
import { MachineHost } from './machine/local-tools';
import { ManagedPolicy } from './policy/managed-policy';
import { InlineReader, ThreadReader } from './reads/reader';
import { Scheduler } from './scheduler/scheduler';
import { findOp } from './secrets/op-bin';
import { resolvingKeychain } from './secrets/secret-references';
import { keepUpdateCopy } from './updates/kept-copy';

const HOST = '127.0.0.1';

export type DaemonOptions = {
  dataDir: string;
  port: number;
  version: string;
  /** Runs the heavy reads on a second thread; off by default, so tests read on the daemon's own. */
  readThread?: boolean;
  /** Built frontend; `null` in development, where Vite serves it. */
  uiDir: string | null;
  migrationsDir: string;
  writeLog: WriteLog;
  modules?: DynamicModule[];
  keychain?: Keychain;
  /** The Keychain calls `keychain` has pending; give the one `keychain` reports to. */
  keychainWait?: KeychainWaitTracker;
  /** Whether the start refused the Keychain handover; give the one the handover reports to. */
  keychainHandover?: KeychainHandoverTracker;
  claudeBin?: string;
  /** Finds 1Password's `op`; tests give a stand-in. */
  findOp?: () => Promise<string | null>;
  /** When background start-up work begins and how it is paced; none by default, so tests run it at once. */
  startup?: StartupTiming;
  /** The environment the OTLP export reads its variables from; the process's by default. */
  otlpEnv?: NodeJS.ProcessEnv;
  /** The environment the trace file's place and limits come from; the process's by default. */
  traceEnv?: NodeJS.ProcessEnv;
  /** The Managed policy; the machine's, read now, by default. One that cannot be enforced stops the start. */
  policy?: ManagedPolicy;
  /** The service log the service manager appends the daemon's output to, rotated by size; none outside a service. */
  logFile?: string | null;
  /** Names `service.env` set that it may not, logged once the logger runs. */
  ignoredServiceEnv?: string[];
};

export type Daemon = {
  url: string;
  port: number;
  token: string;
  app: INestApplication;
  stop(): Promise<void>;
};

export async function startDaemon(options: DaemonOptions): Promise<Daemon> {
  const logs = new DaemonLogs();
  const spans = new TraceSpans();
  const logger = new DaemonLogger(options.writeLog, (level, context, message) => logs.add(level, context, message));
  Logger.overrideLogger(logger);
  const log = new Logger('daemon');
  if (options.ignoredServiceEnv?.length) {
    log.warn(`service.env may not set ${options.ignoredServiceEnv.join(', ')}; those lines are ignored`);
  }
  const cleanups: (() => Promise<void> | void)[] = [];
  /**
   * Runs the cleanups newest first, logging each one that takes a noticeable time. One that throws is logged and the
   * rest still run, so the database closes and the data folder's lock goes; the first error is rethrown at the end.
   */
  const undo = async () => {
    let failure: unknown = null;
    for (const cleanup of cleanups.splice(0).reverse()) {
      const name = cleanup.name || 'a cleanup';
      const started = Date.now();
      try {
        await cleanup();
      } catch (error) {
        log.error(`${name} failed: ${errorText(error)}`);
        failure ??= error;
      }
      const took = Date.now() - started;
      if (took >= 200) log.log(`${name} finished in ${took} ms`);
    }
    if (failure !== null) throw failure;
  };

  cleanups.push(watchDefects((message) => log.error(message)));
  try {
    const policy = options.policy ?? ManagedPolicy.load();
    if (policy.loaded !== null) {
      log.log(`managed policy from ${policy.loaded.source} applies (${policy.loaded.document.organization})`);
    }
    // The operator's alone: `state.db` holds conversations and log lines. A folder made before may be open to others.
    await mkdir(options.dataDir, { recursive: true, mode: 0o700 });
    await chmod(options.dataDir, 0o700).catch((error) =>
      log.warn(`could not close ${options.dataDir} to other users of this computer: ${errorText(error)}`),
    );
    if (options.logFile) cleanups.push(watchLogSize(options.logFile, (message) => log.warn(message)));
    cleanups.push(heapSnapshotOnSignal(heapSnapshotDir(options.dataDir), (message) => log.log(message)));
    cleanups.push(await lockDataDir(options.dataDir));
    // Before this daemon listens, so nothing sends the token of the one before it to a port it no longer has.
    await removeLeftoverTokens(options.dataDir);

    const sqlite: Database.Database = openSqlite(options.dataDir);
    cleanups.push(() => {
      sqlite.close();
    });
    const applied = applyMigrations(sqlite, options.migrationsDir, (message) => log.log(message));
    // Before the daemon answers: the update's watcher deletes its copy at the first answer.
    if (applied > 0) await keepUpdateCopy(options.dataDir, log);

    const session = new Session(options.version);
    const hub = new WsHub(session);
    const store = new Store(sqlite, hub);
    const reader = options.readThread ? new ThreadReader(store.file) : new InlineReader(store);
    // Runs before the database closes: cleanups go newest first.
    cleanups.push(function closeReader() {
      return reader.close();
    });
    const address = new DaemonAddress();
    const startup = new StartupQueue();
    cleanups.push(function stopStartupQueue() {
      startup.stop();
    });
    const keychainWait = options.keychainWait ?? new KeychainWaitTracker();
    const storedKeychain = options.keychain ?? new LoginKeychain(undefined, undefined, { wait: keychainWait });
    const keychainHandover = options.keychainHandover ?? new KeychainHandoverTracker();
    const keychain = resolvingKeychain(storedKeychain, options.findOp ?? loginPathOp());
    cleanups.push(function closeHub() {
      hub.close();
    });
    const expressApp = express();
    const app = await NestFactory.create(
      AppModule.forRoot({
        dataDir: options.dataDir,
        address,
        session,
        store,
        reader,
        hub,
        startup,
        keychain,
        keychainWait,
        keychainHandover,
        // The Claude Code the Agent SDK ships, so signing in needs no Claude Code of the operator's own.
        claudeBin: options.claudeBin ?? bundledClaudeBin() ?? 'claude',
        diagnostics: {
          logs,
          spans,
          logger,
          otlpEnv: otlpEnvironment(options.otlpEnv ?? process.env),
          traceFile: new TraceFile(traceFileConfig(options.dataDir, options.traceEnv ?? process.env), (message) =>
            log.warn(message),
          ),
        },
        policy,
        modules: options.modules ?? [],
      }),
      new ExpressAdapter(expressApp),
      { logger },
    );
    cleanups.push(function closeApp() {
      timeShutdownHooks(app, (text) => log.log(text));
      return app.close();
    });
    app.setGlobalPrefix(API_PREFIX);
    // A message may hold 120,000 characters (MESSAGE_MAX_CHARS), past the parser's 100 kB default.
    (app as NestExpressApplication).useBodyParser('json', { limit: '2mb' });
    app.use(httpGuard());
    app.use(requestSpans(spans));
    app.use(compression());
    if (options.uiDir) serveUi(app, options.uiDir);
    await app.init();

    await app.get(StartupRecovery).runAll();

    const server = app.getHttpServer() as Server;
    tuneListener(server);
    await listen(server, options.port);
    const port = (server.address() as AddressInfo).port;
    address.port = port;
    cleanups.push(holdConsolePort(port));
    hub.attach(server);

    const scheduler = app.get(Scheduler);
    await scheduler.start();
    startup.open(options.startup ?? { delayMs: 0, gapMs: 0 });
    cleanups.push(function stopScheduler() {
      scheduler.stop();
    });
    cleanups.push(watchLoopLag((message) => log.warn(message)));

    cleanups.push(
      await writeRuntimeFile(options.dataDir, {
        pid: process.pid,
        port,
        version: options.version,
        started_at: session.startedAt,
        token: session.token,
      }),
    );
    log.log(`started ${options.version} on ${HOST}:${port}, data folder ${options.dataDir}`);

    return {
      url: `http://${HOST}:${port}`,
      port,
      token: session.token,
      app,
      async stop() {
        await undo();
        log.log('stopped');
      },
    };
  } catch (error) {
    // After the cleanups, so the cause is the last line `ops-console start` prints from the log. A cleanup that throws
    // is logged by `undo`; the start's own error is the one to report.
    await undo().catch(() => {});
    log.error(`failed to start: ${errorText(error)}`);
    throw error;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 1Password's `op` on the operator's login PATH or in its usual places, looked up again at each use. */
function loginPathOp(): () => Promise<string | null> {
  const host = new MachineHost();
  return async () => findOp(await host.loginPath());
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) =>
      reject(error.code === 'EADDRINUSE' ? new Error(`port ${port} is already in use`) : error);
    server.once('error', onError);
    server.listen(port, HOST, () => {
      server.off('error', onError);
      resolve();
    });
  });
}

/** Static files, with unknown client routes falling back to `index.html`. `/api` and `/ws` never fall back. */
function serveUi(app: INestApplication, uiDir: string): void {
  const index = path.join(uiDir, 'index.html');
  if (!existsSync(index)) throw new Error(`no built UI at ${uiDir}`);
  const policy = pagePolicy(readFileSync(index, 'utf8'));
  app.use(
    express.static(uiDir, {
      index: false,
      // Vite names each built file under `assets/` by its content hash, so a cached copy is never stale.
      setHeaders: (response, file) => {
        const immutable = file.startsWith(path.join(uiDir, 'assets') + path.sep);
        response.setHeader('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
        // A disk that ignores case serves these files under other spellings too.
        const name = `/${path.basename(file).toLowerCase()}`;
        if (name === AGENT_PAGE_PATH) response.setHeader('Content-Security-Policy', AGENT_PAGE_POLICY);
        else if (name.endsWith('.html')) response.setHeader('Content-Security-Policy', policy);
      },
    }),
  );
  app.use((request: Request, response: Response, next: NextFunction) => {
    const isClientRoute =
      request.method === 'GET' && !request.path.startsWith(`/${API_PREFIX}/`) && request.path !== WS_PATH;
    // `root` keeps send's dotfile check off the install path, which sits under ~/.ops-console.
    if (isClientRoute)
      response.sendFile('index.html', {
        root: uiDir,
        headers: { 'Cache-Control': 'no-cache', 'Content-Security-Policy': policy },
      });
    else next();
  });
}
