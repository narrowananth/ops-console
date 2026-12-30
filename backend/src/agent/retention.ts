import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Agent } from '@ops-console/shared';
import { type SQL, sql } from 'drizzle-orm';
import { AccountsService } from '../accounts/accounts.service';
import { ConsoleRelay } from '../accounts/console-relay';
import { DATA_DIR } from '../common/data-dir';
import { StartupQueue } from '../common/startup-queue';
import { clearedConversations, sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { reclaimSpaceProblem } from '../maintenance/reclaim-space';
import { sweepKeptCopies } from '../updates/kept-copy';
import { sweepCodexThreads } from './codex-threads';
import { sweepCursorSessions } from './cursor-sessions';
import { AgentDrivers } from './drivers/agent-drivers';
import { RunRegistry } from './runs';
import { skillRunsDir } from './skill-plugin';
import { Transcripts } from './transcripts';

/**
 * How long the console keeps the run detail: the steps, subagents, usage and Run outcome of each run. The Usage history
 * (`usage_daily`, `run_daily`) is kept forever and is never pruned.
 */
export const KEEP_DAYS = 90;
const DAY_MS = 86_400_000;

/**
 * Rows deleted per statement. The database driver is synchronous, so a statement holds the whole daemon while it runs.
 * Measured on 720,000 step rows: a single delete of the 360,000 past the keep time held the daemon for 1.2 s, batches
 * of 1,000 for up to 150 ms each, batches of 250 for about 20 ms.
 */
export const BATCH_ROWS = 250;
/** A pause between batches, so requests, the socket and runs go first. */
const PAUSE_MS = 25;
const CHECK_EVERY_MS = DAY_MS;

/**
 * A pass that finds this share of the file's pages free, or this many bytes, rebuilds the file. The file has no
 * auto-vacuum, so deleted rows and the tables a migration rebuilt leave free pages in it until then.
 */
const COMPACT_SHARE = 0.05;
const COMPACT_BYTES = 20 * 1024 * 1024;
/** A rebuild that found a run going looks again this much later. */
const REBUILD_RETRY_MS = 10 * 60_000;

/** A transcript no Session holds is deleted after this long without a write. */
export const ORPHAN_TRANSCRIPT_DAYS = 14;
/** A run's Skill folder is deleted by the start-up sweep once it is this old: a run that old is long over. */
const SKILL_FOLDER_HOURS = 24;
const FIRST_CHECK_MS = 60_000;

/** A table that keeps the history of runs, and what says how old a row is, written as its index has it. */
type Retained = { table: string; age: SQL };

const RETAINED: Retained[] = [
  { table: 'run_steps', age: sql`started_at` },
  { table: 'run_agents', age: sql`started_at` },
  // After its steps and subagents, so a run's delete has few of them left to take along.
  { table: 'runs', age: sql`coalesce(ended_at, finished_at, started_at)` },
  { table: 'health_checks', age: sql`checked_at` },
];

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Deletes what is older than the keep time, oldest first, a small batch at a time, each batch in its own short
 * transaction. It runs once after start and then daily, never at the start of a run, and never as one bulk delete.
 */
@Injectable()
export class Retention implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('retention');
  private timers: NodeJS.Timeout[] = [];
  private rebuildRetry: NodeJS.Timeout | undefined;
  private running: Promise<number> | null = null;

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(Transcripts) private readonly transcripts: Transcripts,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(StartupQueue) private readonly startup: StartupQueue,
    @Inject(RunRegistry) private readonly runs: RunRegistry,
    @Inject(ConsoleRelay) private readonly relay: ConsoleRelay,
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(AgentDrivers) private readonly drivers: AgentDrivers,
  ) {}

  onApplicationBootstrap(): void {
    this.startup.add('sweep of Skill folders', () => this.sweepSkillFolders().catch(this.failed));
    const sweep = () =>
      void Promise.all([this.run(), this.sweepTranscripts(), sweepKeptCopies(this.dataDir)]).catch(this.failed);
    const first = setTimeout(sweep, FIRST_CHECK_MS);
    const daily = setInterval(sweep, CHECK_EVERY_MS);
    first.unref();
    daily.unref();
    this.timers = [first, daily];
  }

  onModuleDestroy(): void {
    for (const timer of this.timers) clearTimeout(timer);
    clearTimeout(this.rebuildRetry);
  }

  private readonly failed = (error: unknown): void =>
    this.logger.warn(`pruning failed: ${error instanceof Error ? error.message : error}`);

  /**
   * Deletes the transcripts of conversations no Session holds any more, such as one a first-message edit replaced, from
   * the Console relay's home and every account folder, the Codex threads from the Codex homes and Codex's own database,
   * and the Cursor conversations from the Cursor accounts' folders.
   */
  async sweepTranscripts(): Promise<number> {
    const held = new Set(
      this.store.db
        .select({ id: sessions.sdkSessionId })
        .from(sessions)
        .all()
        .flatMap((row) => (row.id === null ? [] : [row.id])),
    );
    const removed = await this.transcripts.sweep(
      [this.relay.home, ...this.accounts.all().map((account) => account.configDir)],
      held,
      ORPHAN_TRANSCRIPT_DAYS * DAY_MS,
    );
    const threads = [sessions, clearedConversations].flatMap((table) =>
      this.store.db
        .select({ id: table.codexThreadId })
        .from(table)
        .all()
        .flatMap((row) => (row.id === null ? [] : [row.id])),
    );
    const onCursor = this.store.db
      .select({ id: sessions.cursorSessionId })
      .from(sessions)
      .all()
      .flatMap((row) => (row.id === null ? [] : [row.id]));
    const total =
      removed +
      (await sweepCodexThreads(
        this.accounts.codexHomes(),
        new Set(threads),
        ORPHAN_TRANSCRIPT_DAYS * DAY_MS,
        async (ids) => this.drivers.of(Agent.Codex).deleteThreads?.(ids),
      )) +
      (await sweepCursorSessions(this.accounts.cursorHomes(), new Set(onCursor), ORPHAN_TRANSCRIPT_DAYS * DAY_MS));
    if (total > 0) this.logger.log(`deleted ${total} transcripts no Session holds`);
    return total;
  }

  /** Deletes what crashed runs left of their Skill folders. */
  async sweepSkillFolders(): Promise<void> {
    const root = skillRunsDir(this.dataDir);
    const before = Date.now() - SKILL_FOLDER_HOURS * 3_600_000;
    for (const name of await readdir(root).catch(() => [])) {
      const folder = path.join(root, name);
      const info = await stat(folder).catch(() => null);
      if (info !== null && info.mtimeMs < before) await rm(folder, { recursive: true, force: true });
    }
  }

  /** Prunes every retained table; a second call while one runs waits for it. Returns the rows deleted. */
  run(options: { now?: Date; batch?: number; pauseMs?: number } = {}): Promise<number> {
    this.running ??= this.prune(options).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async prune({ now = new Date(), batch = BATCH_ROWS, pauseMs = PAUSE_MS }): Promise<number> {
    const before = new Date(now.getTime() - KEEP_DAYS * DAY_MS).toISOString();
    let total = 0;
    for (const { table, age } of RETAINED) {
      for (;;) {
        const deleted = this.deleteBatch(table, age, before, batch);
        total += deleted;
        if (deleted < batch) break;
        await pause(pauseMs);
      }
    }
    if (total > 0) this.logger.log(`pruned ${total} rows older than ${KEEP_DAYS} days`);
    await this.reclaim();
    return total;
  }

  /**
   * Gives free pages back to the disk. The rebuild holds the daemon (about a second for 200 MB), so it waits for the
   * agent runs going to end.
   */
  private async reclaim(): Promise<void> {
    clearTimeout(this.rebuildRetry);
    const { total, free, size } = this.store.pages();
    const enough = free >= total * COMPACT_SHARE || free * size >= COMPACT_BYTES;
    const problem = enough ? await reclaimSpaceProblem(this.store.file, (total - free) * size) : null;
    if (problem !== null) this.logger.warn(`the database was not rebuilt: ${problem}`);
    const busy = this.runs.sessionIds().length > 0;
    if (!enough || problem !== null || busy) {
      // Keeps the write-ahead log from holding the deleted pages.
      this.store.checkpoint();
      if (enough && problem === null)
        this.rebuildRetry = setTimeout(() => void this.reclaim().catch(this.failed), REBUILD_RETRY_MS).unref();
      return;
    }
    this.store.compact({ tempOnDisk: true });
    const after = this.store.pages();
    const freed = Math.max(0, total * size - after.total * after.size);
    this.logger.log(`rebuilt the database: ${(freed / 1024 / 1024).toFixed(1)} MB freed`);
  }

  /** The oldest `batch` rows past `before`, by the age's index; table and age come from `RETAINED` only. */
  private deleteBatch(table: string, age: SQL, before: string, batch: number): number {
    return this.store.write((tx) => {
      const from = sql.identifier(table);
      const result = tx.run(
        sql`delete from ${from} where rowid in (select rowid from ${from} where ${age} < ${before} order by ${age} limit ${batch})`,
      );
      return result.changes;
    });
  }
}
