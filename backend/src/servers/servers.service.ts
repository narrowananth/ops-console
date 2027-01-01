import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  AdminKind,
  CheckTarget,
  type ContainerAction,
  type createServerSchema,
  ErrorCode,
  HealthStatus,
  type Server,
  type ServerAdmin,
  ServerAuth,
  type ServerOverview,
  ServerPlatform,
  ServerRange,
  type ServerSample,
  type ServerWorkloads,
  serverOverviewSchema,
  type UpdateServer,
  type WorkloadAction,
} from '@ops-console/shared';
import { and, eq, gte, lt, sql } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import type { z } from 'zod';
import { ApiError, validationFailed } from '../common/errors';
import { connections, healthChecks, serverSamples, servers } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { KEYCHAIN, type Keychain } from '../keychain/keychain';
import { storedText } from '../secrets/secret-references';
import { asRoot, withSudo } from './administrator';
import { CONTAINER_NAME, type Door, type DoorTarget, doorProblem, openCheckedDoor } from './door';
import { NOTHING, overviewScript, readOverview } from './overview';
import { actionCommand, engineCommand } from './remote-commands';
import { passphraseKey, SSH, type Ssh, type SshSettings, serverAdminKey, serverSecretKey } from './ssh';
import { FailureKind, type Output, SshFailure, withRetries } from './ssh-failure';
import { POWERSHELL, WINDOWS_ADMIN, WINDOWS_RESTART, windowsOverview } from './windows';
import { NO_WORKLOADS, readWorkloads, workloadsScript } from './workloads';

type Row = typeof servers.$inferSelect;

/** A check under way. `scheduled` turns true when the health watch joins it. */
type Check = { scheduled: boolean; done: Promise<void> };

const OVERVIEW_MS = 45_000;
/** What `sudo` says where a person would have been asked. */
const SUDO_ASKS = /^sudo: .*(password|terminal|authentication) is required/im;
/** What it says to a wrong password, after the last try. */
const SUDO_REFUSES = /^sudo: .*incorrect (password|authentication) attempts?/im;
const COMMAND_MS = 60_000;
const WORKLOADS_MS = 90_000;
/** Counting updates makes the package manager work, so a check does it this often. */
const COUNT_UPDATES_MS = 60 * 60_000;
/** A machine that is not back this long after its restart is reported as any other that does not answer. */
const RESTART_MS = 10 * 60_000;
const RESTART_CHECK_MS = 5_000;

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const KEEP_SAMPLES_MS = 30 * DAY_MS;
/** Each range, and how much of it one point of its trends stands for. */
const RANGES: Record<ServerRange, { ms: number; stepS: number }> = {
  [ServerRange.Hour]: { ms: HOUR_MS, stepS: 60 },
  [ServerRange.Day]: { ms: DAY_MS, stepS: 15 * 60 },
  [ServerRange.Week]: { ms: 7 * DAY_MS, stepS: 60 * 60 },
  [ServerRange.Month]: { ms: KEEP_SAMPLES_MS, stepS: 6 * 60 * 60 },
};

/** The kinds the operator fixes by trusting a fingerprint or changing the sign-in. */
const SIGN_IN = new Set([FailureKind.Auth, FailureKind.Key, FailureKind.Untrusted, FailureKind.Changed]);

/** A host key's fingerprint as `ssh` prints it. */
export function fingerprintOf(hostKey: string): string {
  const key = Buffer.from(hostKey.split(' ')[1] ?? '', 'base64');
  return `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
}

const fingerprint = (hostKey: string | null): string | null => (hostKey === null ? null : fingerprintOf(hostKey));

const usesSecret = (auth: ServerAuth): boolean => auth === ServerAuth.Password || auth === ServerAuth.Key;
const usesKey = (auth: ServerAuth): boolean => auth === ServerAuth.KeyFile || auth === ServerAuth.Key;

const settingsOf = (row: Row): SshSettings => ({
  id: row.id,
  address: row.address,
  port: row.port,
  user: row.user,
  auth: row.auth,
  key_path: row.keyPath,
  host_key: row.hostKey,
});

/** Ends with what the machine said when it will not go down; the line that drops with it says that it did. */
const RESTART = `if [ -d /run/systemd/system ]; then exec systemctl reboot; fi
if command -v shutdown >/dev/null 2>&1; then exec shutdown -r now; fi
exec reboot`;

const ROOT_BY = `if [ "$(id -u)" = 0 ]; then echo root
elif ! command -v sudo >/dev/null 2>&1; then echo missing
elif sudo -n true 2>/dev/null; then echo sudo
else echo asks; fi`;

/** A script of the console's own for each kind of machine. */
type Scripts = { posix: string; windows: string };
/** `root` runs it as an administrator; a `read` may run twice. */
type ScriptOptions = { root?: boolean; read?: boolean; timeoutMs?: number };

/** Why `sudo` did not run a command, in the operator's words; null when that is not what went wrong. */
export function sudoProblem({ stderr }: Output): string | null {
  if (SUDO_REFUSES.test(stderr))
    return 'sudo did not take the password the console has. Enter the administrator password again in the Settings tab';
  if (!SUDO_ASKS.test(stderr)) return null;
  return 'sudo asks for a password there. Save it as the administrator password in the Settings tab, or run the command in the Terminal tab, which can answer it';
}

/** A failed call as the API answers it. */
export function serverError(name: string, failure: SshFailure): ApiError {
  const say = (status: number, code: ErrorCode) => new ApiError(status, code, `${name}: ${failure.message}`);
  if (failure.kind === FailureKind.Untrusted) return say(409, ErrorCode.HostKeyUntrusted);
  if (failure.kind === FailureKind.Changed) return say(409, ErrorCode.HostKeyChanged);
  if (failure.kind === FailureKind.Auth || failure.kind === FailureKind.Key)
    return say(502, ErrorCode.ServerAuthFailed);
  return say(502, ErrorCode.ServerUnreachable);
}

/** The machines the console reaches over SSH: their settings, sign-ins, fingerprints, checks and containers. */
@Injectable()
export class ServersService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('servers');
  /**
   * Checks under way: a second one of the same Server waits for the first. One that is no longer here, as its Server
   * was changed, trusted or deleted meanwhile, stores nothing.
   */
  private readonly checks = new Map<string, Check>();
  /** The Keychain keys that hold something, read once; every write goes through this service. */
  private stored: Promise<Set<string>> | null = null;
  private readonly moved: ((id: string) => void)[] = [];
  /** The Servers that were told to restart and are not back yet, and when each was. */
  private readonly restarting = new Map<string, string>();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(KEYCHAIN) private readonly keychain: Keychain,
    @Inject(SSH) private readonly ssh: Ssh,
  ) {}

  async onModuleInit(): Promise<void> {
    for (const row of this.rows()) await this.ssh.write(settingsOf(row));
  }

  async onModuleDestroy(): Promise<void> {
    // A check cut off by the stop says nothing about its Server.
    this.checks.clear();
    this.restarting.clear();
    await this.ssh.close();
  }

  /** Calls `ended` when a Server is deleted, or its address or sign-in changes: what is open on it is over. */
  onMoved(ended: (id: string) => void): void {
    this.moved.push(ended);
  }

  async list(): Promise<Server[]> {
    const stored = await this.storedKeys();
    return this.rows()
      .map((row) => this.view(row, stored))
      .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
  }

  async get(id: string): Promise<Server> {
    return this.view(this.row(id), await this.storedKeys());
  }

  /** The Server with this name; a 404 names the ones there are. */
  async named(name: string): Promise<Server> {
    const all = await this.list();
    const found = all.find((server) => server.name === name);
    if (found) return found;
    const names = all.map((server) => server.name).join(', ');
    throw new ApiError(404, ErrorCode.NotFound, `no Server named ${name}; the Servers are ${names || 'none'}`);
  }

  /** Stores the Server and reads its fingerprint. One that does not answer is stored too, and its status says why. */
  async create(body: z.output<typeof createServerSchema>): Promise<Server> {
    this.checkSignIn(body.auth, { keyPath: body.key_path ?? null, secret: body.secret !== undefined });
    this.checkName(body.name);
    const id = crypto.randomUUID();
    await this.saveSecrets(id, body.auth, body);
    await this.saveAdminPassword(id, body.admin_password);
    this.store.write((tx, emit) => {
      tx.insert(servers)
        .values({
          id,
          name: body.name,
          address: body.address,
          port: body.port ?? null,
          user: body.user ?? null,
          auth: body.auth,
          keyPath: body.auth === ServerAuth.KeyFile ? (body.key_path ?? null) : null,
          access: body.access,
        })
        .run();
      emit('server.changed', { id });
    });
    await this.ssh.write(settingsOf(this.row(id)));
    return this.check(id);
  }

  async update(id: string, body: UpdateServer): Promise<Server> {
    const row = this.row(id);
    const auth = body.auth ?? row.auth;
    const signInChanged = auth !== row.auth;
    const keyPath = auth === ServerAuth.KeyFile ? (body.key_path ?? row.keyPath) : null;
    this.checkSignIn(auth, {
      keyPath,
      secret: body.secret !== undefined || (!signInChanged && (await this.storedKeys()).has(serverSecretKey(id))),
    });
    if (body.name !== undefined && body.name !== row.name) this.checkName(body.name);
    const port = body.port === undefined ? row.port : body.port;
    const user = body.user === undefined ? row.user : body.user;
    const address = body.address ?? row.address;
    const elsewhere = address !== row.address || port !== row.port;
    const reconnect =
      elsewhere ||
      signInChanged ||
      user !== row.user ||
      keyPath !== row.keyPath ||
      body.secret !== undefined ||
      body.passphrase !== undefined;
    if (elsewhere) this.restarting.delete(id);
    if (signInChanged) await this.dropSecrets(id);
    await this.saveSecrets(id, auth, body);
    await this.saveAdminPassword(id, body.admin_password);
    this.store.write((tx, emit) => {
      tx.update(servers)
        .set({
          name: body.name ?? row.name,
          access: body.access ?? row.access,
          address,
          port,
          user,
          auth,
          keyPath,
          ...(elsewhere ? { hostKey: null, seenHostKey: null, overview: null, overviewAt: null } : {}),
        })
        .where(eq(servers.id, id))
        .run();
      if (elsewhere) tx.delete(serverSamples).where(eq(serverSamples.serverId, id)).run();
      emit('server.changed', { id });
    });
    if (!reconnect) return this.get(id);
    await this.ssh.write(settingsOf(this.row(id)));
    for (const ended of this.moved) ended(id);
    return this.checkAnew(id);
  }

  async remove(id: string): Promise<void> {
    const { name } = this.row(id);
    const through = this.connectionsThrough(id).map((connection) => connection.name);
    if (through.length > 0) {
      throw new ApiError(
        409,
        ErrorCode.ServerInUse,
        `${name} was not deleted: the Connections ${through.join(', ')} go through it. Delete them first.`,
      );
    }
    for (const ended of this.moved) ended(id);
    this.checks.delete(id);
    this.restarting.delete(id);
    await this.dropSecrets(id);
    await this.saveAdminPassword(id, null);
    this.store.write((tx, emit) => {
      tx.delete(healthChecks)
        .where(and(eq(healthChecks.target, CheckTarget.Server), eq(healthChecks.targetId, id)))
        .run();
      tx.delete(servers).where(eq(servers.id, id)).run();
      emit('server.removed', { id });
    });
    await this.ssh.remove(id);
  }

  /** Trusts the host key the machine showed, when `print` is its fingerprint, and signs in. */
  async trust(id: string, print: string): Promise<Server> {
    const row = this.row(id);
    if (print === fingerprint(row.hostKey) && row.seenHostKey === null) return this.check(id);
    const shown = fingerprint(row.seenHostKey);
    if (print !== shown) {
      throw new ApiError(
        409,
        ErrorCode.HostKeyChanged,
        shown === null
          ? `${row.name} has shown no fingerprint to trust yet: check it first`
          : `${row.name} shows ${shown}, not ${print}`,
      );
    }
    this.store.write((tx, emit) => {
      tx.update(servers).set({ hostKey: row.seenHostKey, seenHostKey: null }).where(eq(servers.id, id)).run();
      emit('server.changed', { id });
    });
    await this.ssh.write(settingsOf(this.row(id)));
    return this.checkAnew(id);
  }

  /** Checks with the settings as they are now: one under way still reads the old ones. */
  private checkAnew(id: string): Promise<Server> {
    this.checks.delete(id);
    return this.check(id);
  }

  /**
   * Signs in, reads the overview and records how it went. `scheduled` is the health watch, whose every check counts in
   * the history; another one counts when the status changed.
   */
  async check(id: string, options: { scheduled?: boolean } = {}): Promise<Server> {
    const row = this.row(id);
    const scheduled = options.scheduled ?? false;
    let check = this.checks.get(id);
    if (check) check.scheduled ||= scheduled;
    else {
      const started: Check = { scheduled, done: Promise.resolve() };
      this.checks.set(id, started);
      started.done = this.read(row, started).finally(() => {
        if (this.checks.get(id) === started) this.checks.delete(id);
      });
      check = started;
    }
    await check.done;
    return this.get(id);
  }

  private async read(row: Row, check: Check): Promise<void> {
    const started = Date.now();
    try {
      if (row.hostKey === null) {
        await this.noteHostKey(row, check);
        this.record(row, check, { status: HealthStatus.Auth, statusDetail: 'Trust its fingerprint first' });
        return;
      }
      const before = overviewOf(row);
      const count = !before?.updates_at || started - Date.parse(before.updates_at) >= COUNT_UPDATES_MS;
      const { found, ms } = await this.look(row, { count, windows: before?.platform === ServerPlatform.Windows });
      if (this.checks.get(row.id) !== check) return;
      const at = new Date().toISOString();
      // Read again: the Updates tab may have stored its count meanwhile.
      const kept = overviewOf(this.row(row.id)) ?? NOTHING;
      const overview = {
        ...found,
        ...(count ? { updates_at: at } : { updates: kept.updates, updates_at: kept.updates_at }),
      };
      const result = { status: HealthStatus.Ok, statusDetail: null, latencyMs: ms, seenHostKey: null };
      this.record(row, check, { ...result, overview: JSON.stringify(overview), overviewAt: at }, overview);
    } catch (error) {
      if (!(error instanceof SshFailure)) throw error;
      if (error.kind === FailureKind.Changed || error.kind === FailureKind.Untrusted) {
        await this.showNewKey(row, check, error);
      }
      this.record(row, check, {
        status: SIGN_IN.has(error.kind) ? HealthStatus.Auth : HealthStatus.Fail,
        statusDetail: error.message,
      });
    }
  }

  /** Reads the overview. A machine whose shell is not a POSIX one is asked through PowerShell. */
  private async look(
    row: Row,
    { count, windows }: { count: boolean; windows: boolean },
  ): Promise<{ found: ServerOverview; ms: number }> {
    const read = () =>
      this.ssh.run(row.id, {
        ...(windows
          ? { command: POWERSHELL, stdin: windowsOverview(count), raw: true }
          : { command: 'sh -s', stdin: overviewScript(count) }),
        timeoutMs: OVERVIEW_MS,
      });
    // One that was offline already is not waited for: the next check comes soon enough.
    const { stdout, ms } = await (row.status === HealthStatus.Ok ? withRetries(read, { read: true }) : read());
    const found = readOverview(stdout);
    if (found === null && !windows) return this.look(row, { count, windows: true });
    return { found: found ?? NOTHING, ms };
  }

  /** Reads the key the machine shows now and keeps it for the operator to trust. */
  private async noteHostKey(row: Row, check: Check): Promise<string> {
    const seenHostKey = await this.ssh.scan(row.id);
    if (this.checks.get(row.id) === check)
      this.store.db.update(servers).set({ seenHostKey }).where(eq(servers.id, row.id)).run();
    return seenHostKey;
  }

  /** The machine shows a key that is not the trusted one: keeps it, and puts both fingerprints in the failure. */
  private async showNewKey(row: Row, check: Check, failure: SshFailure): Promise<void> {
    try {
      const seen = fingerprintOf(await this.noteHostKey(row, check));
      failure.message = `${failure.message} You trusted ${fingerprint(row.hostKey)}, and it shows ${seen}.`;
    } catch (error) {
      this.logger.warn(`reading the new fingerprint of ${row.name} failed: ${String(error)}`);
    }
  }

  private record(
    row: Row,
    check: Check,
    result: Pick<Row, 'status' | 'statusDetail'> & Partial<Omit<Row, 'id'>>,
    overview?: ServerOverview,
  ): void {
    if (this.checks.get(row.id) !== check) return;
    const { status, statusDetail: detail, latencyMs = null } = result;
    this.store.write((tx, emit) => {
      tx.update(servers)
        .set({ ...result, latencyMs, lastCheckedAt: new Date().toISOString() })
        .where(eq(servers.id, row.id))
        .run();
      if (overview) this.keepSample(tx, row.id, overview);
      const checked = { id: row.id, status, detail, latency_ms: latencyMs };
      emit('server.checked', checked);
      // One that restarts is expected to be away.
      if ((check.scheduled || status !== row.status) && !this.restarting.has(row.id))
        emit('connection.checked', { target: CheckTarget.Server, ...checked });
    });
  }

  /** One a minute: an open Server is checked more often than its trends can show. */
  private keepSample(tx: Pick<Store['db'], 'insert' | 'delete'>, serverId: string, overview: ServerOverview): void {
    const now = Date.now();
    const share = ({ used, total }: { used: number; total: number }) => (100 * used) / total;
    const measured = {
      cpuPercent: overview.cpu_percent,
      memoryPercent: overview.memory && share(overview.memory),
      diskPercent: overview.disks.length > 0 ? Math.max(...overview.disks.map(share)) : null,
      load: overview.load?.[0] ?? null,
      received: overview.network?.received ?? null,
      sent: overview.network?.sent ?? null,
    };
    if (Object.values(measured).every((value) => value === null)) return;
    tx.insert(serverSamples)
      .values({ serverId, at: `${new Date(now).toISOString().slice(0, 16)}:00.000Z`, ...measured })
      .onConflictDoNothing()
      .run();
    tx.delete(serverSamples)
      .where(
        and(eq(serverSamples.serverId, serverId), lt(serverSamples.at, new Date(now - KEEP_SAMPLES_MS).toISOString())),
      )
      .run();
  }

  /** The trends of the range, oldest first. A stretch with no check has no point. */
  history(id: string, range: ServerRange): ServerSample[] {
    this.row(id);
    const { ms, stepS } = RANGES[range];
    const { at, cpuPercent, memoryPercent, diskPercent, load, received, sent } = serverSamples;
    const mean = (column: SQLiteColumn) => sql<number | null>`avg(${column})`;
    return this.store.db
      .select({
        at: sql<string>`max(${at})`,
        cpu_percent: mean(cpuPercent),
        memory_percent: mean(memoryPercent),
        disk_percent: mean(diskPercent),
        load: mean(load),
        received: mean(received),
        sent: mean(sent),
      })
      .from(serverSamples)
      .where(and(eq(serverSamples.serverId, id), gte(at, new Date(Date.now() - ms).toISOString())))
      .groupBy(sql`cast(strftime('%s', ${at}) as integer) / ${sql.raw(String(stepS))}`)
      .orderBy(at)
      .all();
  }

  /** What runs on the Server beside its containers, read now. */
  async workloads(id: string): Promise<ServerWorkloads> {
    const row = this.usable(id);
    if (!hasPosixShell(row)) return NO_WORKLOADS;
    const read = () => this.ssh.run(id, { command: 'sh -s', stdin: workloadsScript(), timeoutMs: WORKLOADS_MS });
    const { stdout } = await this.watched(id, withRetries(read, { read: true })).catch((error: unknown) => {
      throw error instanceof SshFailure ? serverError(row.name, error) : error;
    });
    return readWorkloads(stdout);
  }

  /** Starts, stops or restarts a service, a PM2 app or a Kubernetes workload; a refusal is in the program's own words. */
  async workloadAction(id: string, action: WorkloadAction): Promise<void> {
    await this.command(id, actionCommand(action), { read: false, admin: true });
  }

  /** How the Server's user does what takes an administrator, tried now. */
  async admin(id: string): Promise<ServerAdmin> {
    const said = (await this.script(id, { posix: ROOT_BY, windows: WINDOWS_ADMIN }, { read: true })).trim();
    const none = (detail: string) => ({ kind: AdminKind.None, detail });
    if (said === 'root' || said === 'yes') return { kind: AdminKind.Root, detail: null };
    if (said === 'sudo') return { kind: AdminKind.Sudo, detail: null };
    if (said === 'no') return none('The user is not an administrator of this machine');
    if (said === 'missing') return none('This machine has no sudo. Sign in as root for what takes an administrator');
    if ((await this.adminPassword(this.row(id))) === null)
      return none('sudo asks for a password. Save it here as the administrator password');
    const tried = await this.answered(id, { posix: 'true', windows: '' }, { root: true });
    if (tried.exitCode === 0) return { kind: AdminKind.Password, detail: null };
    return none(sudoProblem(tried) ?? (tried.stderr.trim().slice(0, 1_000) || 'sudo did not run a command'));
  }

  /** Restarts the machine. Its checks tell when it is back; until then no alert is raised about it. */
  async restart(id: string): Promise<Server> {
    const { name } = this.usable(id);
    await this.scriptOutput(id, { posix: RESTART, windows: WINDOWS_RESTART }, { root: true }).then(
      (output) => {
        // Above 128 a signal ended it, or `ssh` itself: the machine was going down.
        if (output.exitCode !== 0 && output.exitCode <= 128) throw commandFailed(name, output);
      },
      (error: unknown) => {
        if (!(error instanceof SshFailure)) throw error;
        if (error.kind !== FailureKind.Dropped) throw serverError(name, error);
      },
    );
    const since = new Date().toISOString();
    this.restarting.set(id, since);
    this.store.emit('server.changed', { id });
    await this.ssh.disconnect(id);
    void this.awaitRestart(id, since).catch((error: unknown) => {
      this.logger.warn(`waiting for ${name} to restart failed: ${String(error)}`);
    });
    return this.get(id);
  }

  /** Restarts the machine and waits until it is back, for at most `waitMs`. */
  async restartAndWait(id: string, waitMs: number): Promise<Server> {
    const until = Date.now() + waitMs;
    let server = await this.restart(id);
    while (server.restarting_since !== null && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, RESTART_CHECK_MS));
      server = await this.get(id);
    }
    return server;
  }

  /** Checks until the machine is up again: it was away meanwhile, or has been up for less than the time since. */
  private async awaitRestart(id: string, since: string): Promise<void> {
    const asked = Date.parse(since);
    const waiting = () => this.restarting.get(id) === since;
    const over = (options: { scheduled: boolean }) => {
      this.restarting.delete(id);
      this.store.emit('server.changed', { id });
      return options.scheduled ? this.check(id, options) : undefined;
    };
    for (let away = false; Date.now() - asked < RESTART_MS; ) {
      await new Promise<void>((resolve) => setTimeout(resolve, RESTART_CHECK_MS).unref());
      if (!waiting()) return;
      const { status, overview } = await this.check(id);
      if (!waiting()) return;
      const up = overview?.uptime_s ?? null;
      if (status !== HealthStatus.Ok) away = true;
      else if (away || (up !== null && up * 1000 < Date.now() - asked)) {
        over({ scheduled: false });
        return;
      }
    }
    await over({ scheduled: true });
  }

  /** What the updates of a Server just said, over what its last check counted. */
  noteUpdates(id: string, found: { updates: number | null; restart_needed: boolean | null }): void {
    const overview = overviewOf(this.row(id));
    if (overview === null) return;
    const noted: ServerOverview = {
      ...overview,
      restart_needed: found.restart_needed ?? overview.restart_needed,
      ...(found.updates === null ? {} : { updates: found.updates, updates_at: new Date().toISOString() }),
    };
    this.store.write((tx, emit) => {
      tx.update(servers)
        .set({ overview: JSON.stringify(noted) })
        .where(eq(servers.id, id))
        .run();
      emit('server.changed', { id });
    });
  }

  /** Runs one of the console's own scripts and answers what it printed; one that exits with an error is thrown. */
  async script(id: string, scripts: Scripts, options: ScriptOptions = {}): Promise<string> {
    const output = await this.answered(id, scripts, options);
    if (output.exitCode !== 0) throw commandFailed(this.row(id).name, output);
    return output.stdout;
  }

  private answered(id: string, scripts: Scripts, options: ScriptOptions): Promise<Output> {
    const { name } = this.row(id);
    return this.scriptOutput(id, scripts, options).catch((error: unknown) => {
      throw error instanceof SshFailure ? serverError(name, error) : error;
    });
  }

  private async scriptOutput(id: string, scripts: Scripts, options: ScriptOptions): Promise<Output> {
    const row = this.usable(id);
    const { root = false, read = false, timeoutMs = COMMAND_MS } = options;
    const posix = async () => (root ? asRoot(scripts.posix, await this.adminPassword(row)) : scripts.posix);
    const input = hasPosixShell(row)
      ? { command: 'sh -s', stdin: await posix(), timeoutMs }
      : { command: POWERSHELL, stdin: scripts.windows, timeoutMs, raw: true };
    return this.watched(
      id,
      withRetries(() => this.ssh.run(id, input), { read }),
    );
  }

  /**
   * Runs a command, after the fingerprint is trusted. Its own exit code is an answer. One that was cut off is not run
   * again, since it may have done its work; a `read` does nothing twice. With `admin`, each `sudo` in it gets the
   * administrator password, when the console has one.
   */
  async run(
    id: string,
    input: { command: string; timeoutMs?: number; read?: boolean; admin?: boolean },
  ): Promise<Output & { ms: number }> {
    const row = this.usable(id);
    const { command, timeoutMs = COMMAND_MS } = input;
    const raw = !hasPosixShell(row);
    const password = input.admin && !raw ? await this.adminPassword(row) : null;
    const run = () =>
      password === null
        ? this.ssh.run(id, { command, timeoutMs, raw })
        : this.ssh.run(id, { command: 'sh -s', stdin: withSudo(command, password), timeoutMs });
    return this.watched(id, withRetries(run, { read: input.read ?? false }));
  }

  /** Work that finds another fingerprint has the Server checked, so its page shows both; the failure names them too. */
  private async watched<T>(id: string, work: Promise<T>): Promise<T> {
    try {
      return await work;
    } catch (error) {
      if (error instanceof SshFailure && error.kind === FailureKind.Changed) {
        const { seen_fingerprint, status_detail } = await this.check(id);
        if (seen_fingerprint !== null && status_detail !== null) error.message = status_detail;
      }
      throw error;
    }
  }

  /** Runs one of the console's own commands; one that exits with an error is thrown in the program's own words. */
  private async command(id: string, command: string, options: { read: boolean; admin?: boolean }): Promise<string> {
    const { name } = this.row(id);
    const output = await this.run(id, { command, ...options }).catch((error: unknown) => {
      throw error instanceof SshFailure ? serverError(name, error) : error;
    });
    if (output.exitCode !== 0) throw commandFailed(name, output);
    return output.stdout;
  }

  /** Runs the container engine on one container. */
  async engine(id: string, args: string, container: string, options: { read: boolean }): Promise<string> {
    const missing = () => new ApiError(404, ErrorCode.NotFound, `${this.nameOf(id)} has no container ${container}`);
    if (!CONTAINER_NAME.test(container)) throw missing();
    return this.command(id, engineCommand(`${args} ${container}`), options).catch((error: Error) => {
      throw /no such (container|object)|no container with name/i.test(error.message) ? missing() : error;
    });
  }

  async containerAction(id: string, container: string, action: ContainerAction): Promise<Server> {
    await this.engine(id, action, container, { read: false });
    // One under way may have read the containers before this.
    await this.checks.get(id)?.done;
    return this.check(id);
  }

  /** The last `lines` of a container's log, both its streams. */
  containerLogs(id: string, container: string, lines: number): Promise<string> {
    // The engine writes the container's stderr to its own.
    return this.engine(id, `2>&1 logs --tail ${lines}`, container, { read: true });
  }

  /** The Server, once its fingerprint is trusted and is still the one the machine shows. */
  usable(id: string): Row {
    const row = this.row(id);
    const seen = fingerprint(row.seenHostKey);
    if (row.hostKey === null) {
      const which = seen === null ? 'Check it to read its fingerprint' : `Trust its fingerprint first: ${seen}`;
      throw new ApiError(409, ErrorCode.HostKeyUntrusted, `${row.name}: ${which}`);
    }
    if (seen !== null) {
      throw new ApiError(
        409,
        ErrorCode.HostKeyChanged,
        `${row.name}: its fingerprint changed. You trusted ${fingerprint(row.hostKey)}, and it shows ${seen}.`,
      );
    }
    return row;
  }

  /** Throws when there is no such Server. */
  nameOf(id: string): string {
    return this.row(id).name;
  }

  /** A Server door for the check of a Connection. */
  async openDoor(target: DoorTarget): Promise<Door> {
    this.usable(target.server);
    return this.watched(target.server, openCheckedDoor(this.ssh, target)).catch((error: unknown) => {
      throw new Error(doorProblem(error));
    });
  }

  /** The Connections that go through the Server. */
  connectionsThrough(id: string): { name: string; container: string | null }[] {
    return this.store.db
      .select({ name: connections.name, container: connections.container })
      .from(connections)
      .where(eq(connections.serverId, id))
      .all();
  }

  private checkSignIn(auth: ServerAuth, has: { keyPath: string | null; secret: boolean }): void {
    if (auth === ServerAuth.KeyFile && has.keyPath === null) throw validationFailed('invalid body: key_path');
    if (usesSecret(auth) && !has.secret) throw validationFailed('invalid body: secret');
  }

  private checkName(name: string): void {
    if (this.rows().some((row) => row.name === name)) {
      throw new ApiError(409, ErrorCode.Duplicate, `${name} is already used`);
    }
  }

  /** Keeps what the sign-in uses and nothing else of what was given. */
  private async saveSecrets(
    id: string,
    auth: ServerAuth,
    given: { secret?: string; passphrase?: string },
  ): Promise<void> {
    const save = async (key: string, value: string) => {
      await this.keychain.set(key, value);
      (await this.storedKeys()).add(key);
    };
    if (given.secret !== undefined && usesSecret(auth)) await save(serverSecretKey(id), given.secret);
    if (given.passphrase !== undefined && usesKey(auth)) await save(passphraseKey(id), given.passphrase);
  }

  private async dropSecrets(id: string): Promise<void> {
    await this.dropKey(serverSecretKey(id));
    await this.dropKey(passphraseKey(id));
  }

  private async dropKey(key: string): Promise<void> {
    await this.keychain.delete(key);
    (await this.storedKeys()).delete(key);
  }

  /** Null forgets the saved one. */
  private async saveAdminPassword(id: string, password: string | null | undefined): Promise<void> {
    if (password === undefined) return;
    const key = serverAdminKey(id);
    if (password === null) return this.dropKey(key);
    await this.keychain.set(key, password);
    (await this.storedKeys()).add(key);
  }

  /** What `sudo` is answered with: the administrator password, else the one the user signs in with. */
  private async adminPassword(row: Row): Promise<string | null> {
    const saved = await this.keychain.get(serverAdminKey(row.id));
    return saved ?? (row.auth === ServerAuth.Password ? this.keychain.get(serverSecretKey(row.id)) : null);
  }

  private storedKeys(): Promise<Set<string>> {
    this.stored ??= Promise.all(
      this.rows()
        .flatMap((row) => [serverSecretKey(row.id), passphraseKey(row.id), serverAdminKey(row.id)])
        .map(async (key) => ((await storedText(this.keychain, key)) === null ? [] : [key])),
    ).then(
      (keys) => new Set(keys.flat()),
      (error: unknown) => {
        this.stored = null;
        throw error;
      },
    );
    return this.stored;
  }

  private view(row: Row, stored: Set<string>): Server {
    return {
      id: row.id,
      name: row.name,
      address: row.address,
      port: row.port,
      user: row.user,
      auth: row.auth,
      key_path: row.keyPath,
      access: row.access,
      status: row.status,
      status_detail: row.statusDetail,
      latency_ms: row.latencyMs,
      last_checked_at: row.lastCheckedAt,
      secret_stored: stored.has(serverSecretKey(row.id)),
      passphrase_stored: stored.has(passphraseKey(row.id)),
      admin_password_stored: stored.has(serverAdminKey(row.id)),
      restarting_since: this.restarting.get(row.id) ?? null,
      fingerprint: fingerprint(row.hostKey),
      seen_fingerprint: fingerprint(row.seenHostKey),
      overview: overviewOf(row),
      overview_at: row.overviewAt,
      created_at: row.createdAt,
    };
  }

  private rows(): Row[] {
    return this.store.db.select().from(servers).all();
  }

  private row(id: string): Row {
    const row = this.store.db.select().from(servers).where(eq(servers.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such Server');
    return row;
  }
}

/** The stored overview; one an earlier version wrote in another shape reads as none. */
function overviewOf(row: Row): ServerOverview | null {
  return row.overview === null ? null : (serverOverviewSchema.safeParse(JSON.parse(row.overview)).data ?? null);
}

/** Whether the machine runs a script for `sh`; one that was never read is taken to. */
function hasPosixShell(row: Row): boolean {
  const overview = overviewOf(row);
  return overview === null || (overview.system !== null && overview.platform !== ServerPlatform.Windows);
}

/** A command that exited with an error, in the program's own words. */
function commandFailed(name: string, output: Output): ApiError {
  const said = sudoProblem(output) ?? (output.stderr.trim() || output.stdout.trim()).slice(0, 1_000);
  return new ApiError(502, ErrorCode.CommandFailed, `${name}: ${said || `exit code ${output.exitCode}`}`);
}
