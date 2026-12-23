import { lstat, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, Optional } from '@nestjs/common';
import { STORAGE_CLEANUP_DEFAULT, STORAGE_CLEANUP_SETTING, storageCleanupSettingSchema } from '@ops-console/shared';
import { DATA_DIR } from '../common/data-dir';
import { StartupQueue } from '../common/startup-queue';
import { everyMinutes, Scheduler } from '../scheduler/scheduler';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { WorktreeCleanup } from './worktree-cleanup.service';

const DAY_MS = 86_400_000;
const ROTATED = /\.(?:log|ndjson)\.\d+$/;

/**
 * Storage cleanup: removes rotated logs and unused browser panel data older than their retention, and worktrees by the
 * worktree rules, when the console starts, when a rule changes and every hour. One sweep at a time; requests made while one runs collapse into
 * one more.
 */
@Injectable()
export class StorageCleanupService implements OnApplicationBootstrap {
  private readonly logger = new Logger('storage-cleanup');
  private chain: Promise<unknown> = Promise.resolve();
  private queued = false;

  constructor(
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
    @Inject(Scheduler) scheduler: Scheduler,
    @Inject(WorktreeCleanup) private readonly worktrees: WorktreeCleanup,
    @Optional() @Inject(StartupQueue) private readonly startup?: StartupQueue,
  ) {
    registry.register({
      key: STORAGE_CLEANUP_SETTING,
      schema: storageCleanupSettingSchema,
      default: STORAGE_CLEANUP_DEFAULT,
      onChange: () => this.request(),
    });
    scheduler.register({
      name: 'storage-cleanup',
      nextSlot: everyMinutes(60),
      run: () => this.request(),
      lastRunAt: () => null,
    });
  }

  onApplicationBootstrap(): void {
    if (this.startup) this.startup.add('storage cleanup', () => this.request());
    else this.request();
  }

  /** Asks for a sweep; one already waiting to start covers it. */
  request(): void {
    if (this.queued) return;
    this.queued = true;
    this.chain = this.chain.then(() => {
      this.queued = false;
      return this.sweep().catch((error: unknown) => {
        this.logger.warn(`sweep failed: ${error instanceof Error ? error.message : error}`);
      });
    });
  }

  private retention() {
    return this.settings.get(STORAGE_CLEANUP_SETTING, storageCleanupSettingSchema);
  }

  private async sweep(): Promise<void> {
    const now = Date.now();
    await this.oldLogs(now);
    await this.oldBrowserData(now);
    await this.worktrees.sweep();
  }

  /** Rotated log and trace files older than the retention, by when they were last written. */
  private async oldLogs(now: number): Promise<void> {
    const days = this.retention().logs_after_days;
    if (days === null) return;
    const cutoff = now - days * DAY_MS;
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const target = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          await walk(target);
          continue;
        }
        if (!entry.isFile() || !ROTATED.test(entry.name)) continue;
        const info = await stat(target).catch(() => null);
        if (info === null || info.mtimeMs >= cutoff) continue;
        // The retention may have changed while the walk ran.
        if (this.retention().logs_after_days === null) return;
        await rm(target, { force: true }).catch(() => undefined);
      }
    };
    for (const folder of ['traces', 'logs']) await walk(path.join(this.dataDir, folder));
  }

  /**
   * Browser panel folders (`browser/<session id>`) last written before the retention, newest file first. A folder
   * Chromium holds open (its `SingletonLock`) is in use and stays.
   */
  private async oldBrowserData(now: number): Promise<void> {
    const days = this.retention().browser_after_days;
    if (days === null) return;
    const cutoff = now - days * DAY_MS;
    const root = path.join(this.dataDir, 'browser');
    for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(root, entry.name);
      const names = await readdir(dir).catch(() => [] as string[]);
      if (names.includes('SingletonLock')) continue;
      let newest = (await stat(dir).catch(() => null))?.mtimeMs ?? 0;
      for (const name of names) {
        const info = await lstat(path.join(dir, name)).catch(() => null);
        if (info && info.mtimeMs > newest) newest = info.mtimeMs;
      }
      if (newest >= cutoff) continue;
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
