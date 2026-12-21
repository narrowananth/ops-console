import { constants } from 'node:fs';
import { access, readFile, stat, statfs } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { diskLevel, formatBytes, PressureLevel, RECLAIM_OFFER_BYTES, type Runtime } from '@ops-console/shared';
import {
  type DatabaseReport,
  inspectDatabase,
  type ReclaimStep,
  RepairError,
  reclaimDatabase,
  reclaimSpaceProblem,
} from './database';
import type { ServiceDiagnosis, ServiceManager } from './service';
import { alive } from './service';

export type CheckState = 'ok' | 'warn' | 'fail';
export type Check = { name: string; state: CheckState; text: string };

type RepairId = 'reclaim' | 'service';
type Repair = { id: RepairId; title: string; description: string; recommended: boolean };

/** What the doctor reaches outside itself; tests pass a temp data folder and a fake Service manager. */
export type DoctorHost = {
  dataDir: string;
  port: number;
  service: ServiceManager;
  runningDaemon(): Promise<Runtime | null>;
  out(line: string): void;
  /** Asks yes or no in a terminal; null when there is none. */
  ask: ((question: string, yes: boolean) => Promise<boolean>) | null;
  /** Names in `service.env` the daemon leaves out: ones the console sets itself, or not variable names. */
  serviceEnvIgnored?: string[];
  /** How long a stopped daemon gets to let go of `daemon.lock`. */
  lockWaitMs?: number;
};

const STEP_LABELS: Record<ReclaimStep, string> = {
  lock: 'Taking the database for itself',
  vacuum: 'Rewriting the database file',
  checkpoint: 'Flushing the write-ahead log',
};

/** `m:ss` since `startedAt`. */
const elapsed = (startedAt: number) => {
  const seconds = Math.floor((Date.now() - startedAt) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

const SERVICE_REPAIRS = new Set<ServiceDiagnosis['state']>([
  'not-installed',
  'service-disabled',
  'service-stopped',
  'restart-pending',
]);

/** Whether this machine can listen on the port now. */
function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

async function dataCheck(dir: string): Promise<Check> {
  const info = await stat(dir).catch(() => null);
  if (info === null)
    return { name: 'Data', state: 'warn', text: `${dir} does not exist yet; ops-console start makes it` };
  if (!info.isDirectory()) return { name: 'Data', state: 'fail', text: `${dir} is not a folder` };
  const writable = await access(dir, constants.W_OK).then(
    () => true,
    () => false,
  );
  return writable
    ? { name: 'Data', state: 'ok', text: `${dir} (writable)` }
    : { name: 'Data', state: 'fail', text: `${dir} is not writable by this user` };
}

function databaseCheck(report: DatabaseReport | null, file: string): Check {
  if (report === null) return { name: 'Database', state: 'warn', text: `no ${file} yet; the daemon makes it at start` };
  const sizes = `${formatBytes(report.bytes)}, ${formatBytes(report.reclaimableBytes)} reclaimable`;
  return report.integrity === 'ok'
    ? { name: 'Database', state: 'ok', text: `${sizes}, integrity ok` }
    : { name: 'Database', state: 'fail', text: `${sizes}, damaged: ${report.integrity}` };
}

async function diskCheck(dir: string, report: DatabaseReport | null): Promise<{ check: Check; reclaimFits: boolean }> {
  // A data folder not made yet sits on its parent's volume.
  let at = dir;
  while (!(await stat(at).catch(() => null)) && path.dirname(at) !== at) at = path.dirname(at);
  const fs = await statfs(at);
  const free = fs.bavail * fs.bsize;
  const level = diskLevel(PressureLevel.None, free, fs.blocks * fs.bsize);
  const text = `${formatBytes(free)} free on the data folder's volume`;
  let check: Check =
    level === PressureLevel.Severe
      ? { name: 'Disk', state: 'fail', text: `${text}: almost out of disk space` }
      : level === PressureLevel.Elevated
        ? { name: 'Disk', state: 'warn', text: `${text}: running low` }
        : { name: 'Disk', state: 'ok', text };
  if (report === null || report.reclaimableBytes === 0) return { check, reclaimFits: false };
  const problem = await reclaimSpaceProblem(path.join(dir, 'state.db'), report.bytes - report.reclaimableBytes);
  if (problem !== null) check = { name: 'Disk', state: 'fail', text: `${text}. ${problem}` };
  return { check, reclaimFits: problem === null };
}

async function portCheck(host: DoctorHost, running: Runtime | null): Promise<Check> {
  if (running && running.port === host.port) {
    return {
      name: 'Port',
      state: 'ok',
      text: `${host.port} answers: ops-console ${running.version} (pid ${running.pid})`,
    };
  }
  if (await portFree(host.port)) return { name: 'Port', state: 'ok', text: `${host.port} is free` };
  return {
    name: 'Port',
    state: 'fail',
    text: `port ${host.port} is in use by another program, so ops-console start will fail`,
  };
}

function envCheck(ignored: string[]): Check {
  return {
    name: 'Env',
    state: 'warn',
    text: `service.env ignores ${ignored.join(', ')}: the console sets these itself, or they are not variable names`,
  };
}

/** The live pid in `daemon.lock`, or null once no daemon holds the data folder. */
async function lockHolder(dataDir: string): Promise<number | null> {
  const pid = Number.parseInt(await readFile(path.join(dataDir, 'daemon.lock'), 'utf8').catch(() => ''), 10);
  return Number.isInteger(pid) && pid > 0 && alive(pid) ? pid : null;
}

async function waitForLock(dataDir: string, ms: number): Promise<number | null> {
  const deadline = Date.now() + ms;
  for (;;) {
    const holder = await lockHolder(dataDir);
    if (holder === null || Date.now() >= deadline) return holder;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/**
 * Stops the daemon the Service manager runs, rebuilds the file and starts the daemon again, worked or not. A daemon the
 * Service manager did not start is left alone, and the reclaim stops.
 */
async function reclaim(host: DoctorHost, report: DatabaseReport): Promise<void> {
  const file = path.join(host.dataDir, 'state.db');
  const problem = await reclaimSpaceProblem(file, report.bytes - report.reclaimableBytes);
  if (problem !== null) throw new RepairError(problem);
  const wasRunning = (await host.runningDaemon()) !== null;
  if (wasRunning) {
    host.out('  Stopping the daemon for the reclaim.');
    await host.service.unload();
  }
  try {
    const holder = await waitForLock(host.dataDir, host.lockWaitMs ?? 20_000);
    if (holder !== null) {
      throw new RepairError(
        `Stop Ops Console process ${holder}, which the service manager did not start, before repairing the database.`,
      );
    }
    host.out('\nReclaiming database space. Each step is shown as it starts.');
    const startedAt = Date.now();
    const result = await reclaimDatabase(file, report, (step) =>
      host.out(`  [${elapsed(startedAt)}] ${STEP_LABELS[step]}`),
    );
    host.out(`Done in ${elapsed(startedAt)}: ${formatBytes(result.beforeBytes)} -> ${formatBytes(result.afterBytes)}.`);
  } finally {
    if (wasRunning) {
      host.out('  Starting the daemon again.');
      const started = await host.service.load();
      if (!started.ok) host.out(`  ${host.service.loadFailure}: ${started.output}`);
    }
  }
}

/**
 * `ops-console doctor`: checks the Service manager, the data folder, the database, the disk and the port, then runs
 * the repairs chosen. Exits 0 when no check failed once the repairs ran, else 1.
 */
export async function runDoctor(host: DoctorHost, flags: { dryRun: boolean; fix: boolean }): Promise<number> {
  const file = path.join(host.dataDir, 'state.db');
  const [service, running, report] = await Promise.all([
    host.service.diagnose(),
    host.runningDaemon(),
    inspectDatabase(file).catch((error: unknown): DatabaseReport => {
      return { bytes: 0, reclaimableBytes: 0, integrity: `could not open it: ${String(error)}`, dev: 0, ino: 0 };
    }),
  ]);
  const disk = await diskCheck(host.dataDir, report?.integrity === 'ok' ? report : null);
  const checks: Check[] = [
    {
      name: 'Service',
      state: service.state === 'ok' ? 'ok' : 'warn',
      text: service.state === 'ok' ? service.detail : `${service.state}: ${service.detail}`,
    },
    await dataCheck(host.dataDir),
    databaseCheck(report, file),
    disk.check,
    await portCheck(host, running),
    ...(host.serviceEnvIgnored?.length ? [envCheck(host.serviceEnvIgnored)] : []),
  ];
  for (const check of checks) host.out(`${check.name.padEnd(10)} ${check.state.padEnd(5)}  ${check.text}`);

  const repairs: Repair[] = [];
  if (report !== null && report.integrity === 'ok' && report.reclaimableBytes > 0 && disk.reclaimFits) {
    repairs.push({
      id: 'reclaim',
      title: 'Reclaim database space',
      description: `Returns ${formatBytes(report.reclaimableBytes)} of unused space to disk.\n  Rewrites the whole ${formatBytes(report.bytes)} database, which can take a while on a large database or slow disk.\n  Stops the daemon while it runs, and starts it again after.`,
      recommended: report.reclaimableBytes >= RECLAIM_OFFER_BYTES,
    });
  }
  if (SERVICE_REPAIRS.has(service.state)) {
    repairs.push({
      id: 'service',
      title: 'Start the service again',
      description: 'Registers the daemon with the service manager as ops-console start does, and starts it.',
      recommended: service.state === 'restart-pending',
    });
  }
  let failed = checks.some((check) => check.state === 'fail');
  if (repairs.length === 0) {
    host.out('\nNothing to repair.');
    return failed ? 1 : 0;
  }
  for (const repair of repairs) {
    host.out(`\n${repair.title}${repair.recommended ? ' (recommended)' : ''}\n  ${repair.description}`);
  }
  if (flags.dryRun) {
    host.out('\nDry run: nothing changed.');
    return failed ? 1 : 0;
  }
  if (!flags.fix && host.ask === null) {
    host.out('\nRun in a terminal to choose repairs, or pass --fix for the recommended ones.');
    return failed ? 1 : 0;
  }
  const chosen: Repair[] = [];
  for (const repair of repairs) {
    if (flags.fix ? repair.recommended : await host.ask?.(`${repair.title}?`, repair.recommended)) chosen.push(repair);
  }
  if (chosen.length === 0) {
    host.out(flags.fix ? '\nNo recommended repairs; nothing changed.' : '\nNo repairs chosen; nothing changed.');
    return failed ? 1 : 0;
  }
  for (const repair of chosen) {
    try {
      if (repair.id === 'reclaim' && report !== null) await reclaim(host, report);
      if (repair.id === 'service') {
        const started = await host.service.load();
        host.out(
          started.ok ? '\nThe service is registered and started.' : `\n${host.service.loadFailure}: ${started.output}`,
        );
        if (!started.ok) failed = true;
      }
    } catch (error) {
      if (!(error instanceof RepairError)) throw error;
      host.out(`\n${error.message}`);
      failed = true;
    }
  }
  return failed ? 1 : 0;
}
