import { execFile } from 'node:child_process';
import { lstat, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AlertStatus,
  type CleanedLeftovers,
  type CompactedMonitor,
  type DeletedSessions,
  PRIVACY_SETTING,
  PRIVACY_SETTING_DEFAULT,
  type PrivacySetting,
  privacySettingSchema,
  type StorageItem,
  type StorageKind,
  type StorageReport,
} from '@ops-console/shared';
import { and, eq, lt, ne, sql } from 'drizzle-orm';
import { AccountsService } from '../accounts/accounts.service';
import { Attachments } from '../agent/attachments';
import { OutputFiles } from '../agent/output-files';
import { RunRegistry } from '../agent/runs';
import { AgentRuntime } from '../agent/runtime';
import { SessionsService } from '../agent/sessions.service';
import { DATA_DIR } from '../common/data-dir';
import { alerts, sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { everyMinutes, Scheduler } from '../scheduler/scheduler';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';

const run = promisify(execFile);

const DAY_MS = 86_400_000;
/** The folders the console keeps one of per Session, by the Session's id. */
const PER_SESSION = ['attachments', 'anonymous', 'outputs'] as const;
type PerSession = (typeof PER_SESSION)[number];
/** A Session id, so a folder name that is not one is never read as a Session's. */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** How long a stopped run is given to end before its Session is left alone. */
const STOP_WAIT_MS = 10_000;
const POLL_MS = 50;
/** Alerts per statement: the driver is synchronous, so a statement holds the daemon while it runs. */
const ALERT_BATCH = 200;

const LABELS: Record<StorageKind, string> = {
  database: 'Database',
  session_worktrees: 'Session worktrees',
  transcripts: 'Agent transcripts',
  attachments: 'Attached files',
  anonymous: 'Sessions without a Repo',
  outputs: 'Files the agent made',
  browser: 'Browser data',
  packages: 'MCP packages',
};

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The sizes of the files under a path, added up, for Windows, which has no `du`; links are not followed. */
async function fileSizes(target: string): Promise<number> {
  const info = await lstat(target).catch(() => null);
  if (info === null) return 0;
  if (!info.isDirectory()) return info.size;
  const entries = await readdir(target).catch(() => []);
  let total = 0;
  for (const entry of entries) total += await fileSizes(path.join(target, entry));
  return total;
}

/** The bytes a path holds, as `du` counts them; 0 when it is not there. */
async function diskUse(target: string): Promise<number> {
  if (process.platform === 'win32') return fileSizes(target);
  try {
    const { stdout } = await run('du', ['-sk', target], { timeout: 60_000 });
    return Number(stdout.split(/\s/, 1)[0]) * 1024 || 0;
  } catch {
    return 0;
  }
}

const fileBytes = (file: string) =>
  stat(file).then(
    (info) => info.size,
    () => 0,
  );

/**
 * What the Privacy tab shows and does: how much the console keeps on this machine, deleting Sessions with everything saved
 * for them, clearing what no Session holds any more, and trimming the Monitor's Alerts. Only paths built from a Session's id
 * inside the data folder are ever deleted.
 */
@Injectable()
export class PrivacyService {
  private readonly logger = new Logger('privacy');

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(SessionsService) private readonly sessionsService: SessionsService,
    @Inject(RunRegistry) private readonly runs: RunRegistry,
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
    @Inject(Attachments) private readonly attachments: Attachments,
    @Inject(OutputFiles) private readonly outputs: OutputFiles,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SettingsRegistry) settingsRegistry: SettingsRegistry,
    @Inject(Scheduler) scheduler: Scheduler,
  ) {
    settingsRegistry.register({
      key: PRIVACY_SETTING,
      schema: privacySettingSchema,
      default: PRIVACY_SETTING_DEFAULT,
    });
    scheduler.register({
      name: 'privacy-cleanup',
      nextSlot: everyMinutes(24 * 60),
      run: () => this.cleanUp(),
      lastRunAt: () => null,
    });
  }

  private folder(...parts: string[]): string {
    return path.join(this.dataDir, ...parts);
  }

  private sessionIds(): Set<string> {
    return new Set(
      this.store.db
        .select({ id: sessions.id })
        .from(sessions)
        .all()
        .map((row) => row.id),
    );
  }

  /** Folders of `kind` named by an id no Session has, as folders and never as links. */
  private async leftovers(kind: PerSession): Promise<{ folder: string; id: string }[]> {
    const root = this.folder(kind);
    const held = this.sessionIds();
    const found: { folder: string; id: string }[] = [];
    for (const name of await readdir(root).catch(() => [])) {
      if (!SESSION_ID.test(name) || held.has(name)) continue;
      const folder = path.join(root, name);
      const info = await lstat(folder).catch(() => null);
      if (info?.isDirectory() && !info.isSymbolicLink()) found.push({ folder, id: name });
    }
    return found;
  }

  /** How much of each kind the console keeps, how much of it belongs to no Session, and what the database could give back. */
  async storage(): Promise<StorageReport> {
    const databaseBytes = async () =>
      (await fileBytes(this.store.file)) +
      (await fileBytes(`${this.store.file}-wal`)) +
      (await fileBytes(`${this.store.file}-shm`));
    const transcriptBytes = async () => {
      const each = await Promise.all(
        this.accounts.all().map((account) => diskUse(path.join(account.configDir, 'projects'))),
      );
      return each.reduce((sum, bytes) => sum + bytes, 0);
    };
    const perSession = async (kind: PerSession) => {
      const sizes = await Promise.all((await this.leftovers(kind)).map(({ folder }) => diskUse(folder)));
      return sizes.reduce((sum, bytes) => sum + bytes, 0);
    };
    const [database, worktrees, transcripts, attached, anonymous, outputs, browser, packages] = await Promise.all([
      databaseBytes(),
      diskUse(this.folder('session-worktrees')),
      transcriptBytes(),
      diskUse(this.folder('attachments')),
      diskUse(this.folder('anonymous')),
      diskUse(this.folder('outputs')),
      diskUse(this.folder('browser')),
      diskUse(this.folder('mcp-packages')),
    ]);
    const [attachedLeft, anonymousLeft, outputsLeft] = await Promise.all([
      perSession('attachments'),
      perSession('anonymous'),
      perSession('outputs'),
    ]);
    const item = (id: StorageKind, bytes: number, leftover: number | null): StorageItem => ({
      id,
      label: LABELS[id],
      bytes,
      leftover_bytes: leftover,
    });
    const items = [
      item('session_worktrees', worktrees, null),
      item('transcripts', transcripts, null),
      item('attachments', attached, attachedLeft),
      item('anonymous', anonymous, anonymousLeft),
      item('outputs', outputs, outputsLeft),
      item('database', database, null),
      item('browser', browser, null),
      item('packages', packages, null),
    ];
    const sampled = this.store.db
      .select({
        count: sql<number>`count(*)`,
        bytes: sql<number>`coalesce(sum(length(${alerts.samples})), 0)`,
      })
      .from(alerts)
      .where(and(eq(alerts.status, AlertStatus.Resolved), ne(alerts.samples, '[]')))
      .get();
    return {
      items,
      total_bytes: items.reduce((sum, one) => sum + one.bytes, 0),
      sessions: { total: this.sessionIds().size, running: this.runs.sessionIds().length },
      alerts: { resolved_with_samples: sampled?.count ?? 0, resolved_sample_bytes: sampled?.bytes ?? 0 },
    };
  }

  /** A stopped run ends a moment later; false when it has not ended by then. */
  private async runEnded(id: string): Promise<boolean> {
    for (let waited = 0; waited < STOP_WAIT_MS; waited += POLL_MS) {
      if (!this.runs.get(id)) return true;
      await pause(POLL_MS);
    }
    return !this.runs.get(id);
  }

  /** The Session, its worktree, conversation, attached files, files the agent made and browser tabs go. Returns the bytes its folders held. */
  private async deleteOne(id: string): Promise<number> {
    const folders = [
      this.folder('attachments', id),
      this.folder('outputs', id),
      this.folder('anonymous', id),
      this.folder('session-worktrees', id),
    ];
    const held = (await Promise.all(folders.map(diskUse))).reduce((sum, bytes) => sum + bytes, 0);
    this.sessionsService.remove(id);
    await Promise.all([this.outputs.remove(id), this.attachments.remove(id)]);
    return held;
  }

  /**
   * Deletes Sessions. `ended` leaves every Session with a run going. `all` stops those runs first and waits for them; a
   * run that will not end is left, and counted as skipped.
   */
  async deleteSessions(scope: 'ended' | 'all'): Promise<DeletedSessions> {
    return this.deleteWhere(scope, () => true);
  }

  private async deleteWhere(
    scope: 'ended' | 'all',
    wanted: (row: { id: string; lastActiveAt: string }) => boolean,
  ): Promise<DeletedSessions> {
    const rows = this.store.db.select({ id: sessions.id, lastActiveAt: sessions.lastActiveAt }).from(sessions).all();
    let deleted = 0;
    let skipped = 0;
    let freed = 0;
    for (const row of rows.filter(wanted)) {
      if (this.runs.get(row.id)) {
        if (scope === 'ended') continue;
        this.runtime.stop(row.id);
        if (!(await this.runEnded(row.id))) {
          skipped++;
          continue;
        }
      }
      try {
        freed += await this.deleteOne(row.id);
        deleted++;
      } catch (error) {
        skipped++;
        this.logger.warn(`session ${row.id} not deleted: ${error instanceof Error ? error.message : error}`);
      }
    }
    return { deleted, skipped, freed_bytes: freed };
  }

  /** Deletes the attached files, agent files and Session folders that belong to no Session. */
  async cleanLeftovers(): Promise<CleanedLeftovers> {
    let folders = 0;
    let freed = 0;
    for (const kind of PER_SESSION) {
      for (const { folder } of await this.leftovers(kind)) {
        freed += await diskUse(folder);
        await rm(folder, { recursive: true, force: true });
        folders++;
      }
    }
    return { folders, freed_bytes: freed };
  }

  /**
   * Clears the sample log lines of resolved Alerts last seen over `days` days ago, a small batch at a time, then rebuilds the
   * database file. The Alert, its counts and its history stay; only the saved lines go. Open Alerts keep theirs.
   */
  async compactMonitor(days: number, now = new Date()): Promise<CompactedMonitor> {
    const before = await this.databaseBytes();
    const cutoff = new Date(now.getTime() - days * DAY_MS).toISOString();
    let cleared = 0;
    for (;;) {
      const batch = this.store.write((tx) => {
        const ids = tx
          .select({ id: alerts.id })
          .from(alerts)
          .where(and(eq(alerts.status, AlertStatus.Resolved), ne(alerts.samples, '[]'), lt(alerts.lastSeenAt, cutoff)))
          .limit(ALERT_BATCH)
          .all();
        for (const { id } of ids) tx.update(alerts).set({ samples: '[]' }).where(eq(alerts.id, id)).run();
        return ids.length;
      });
      cleared += batch;
      if (batch < ALERT_BATCH) break;
      await pause(25);
    }
    if (cleared > 0) this.store.compact();
    return { alerts: cleared, freed_bytes: Math.max(0, before - (await this.databaseBytes())) };
  }

  private async databaseBytes(): Promise<number> {
    return (
      (await fileBytes(this.store.file)) +
      (await fileBytes(`${this.store.file}-wal`)) +
      (await fileBytes(`${this.store.file}-shm`))
    );
  }

  /** The daily pass: what the operator turned on in the `privacy` setting, and nothing when both are off. */
  async cleanUp(now = new Date()): Promise<void> {
    const setting: PrivacySetting = this.settings.get(PRIVACY_SETTING, privacySettingSchema);
    const days = setting.delete_ended_sessions_after_days;
    if (days !== null) {
      const cutoff = new Date(now.getTime() - days * DAY_MS).toISOString();
      const result = await this.deleteWhere('ended', (row) => row.lastActiveAt < cutoff);
      if (result.deleted > 0) this.logger.log(`deleted ${result.deleted} Sessions idle for over ${days} days`);
    }
    if (setting.clear_resolved_alert_samples_after_days !== null) {
      const result = await this.compactMonitor(setting.clear_resolved_alert_samples_after_days, now);
      if (result.alerts > 0) this.logger.log(`cleared the samples of ${result.alerts} resolved Alerts`);
    }
  }
}
