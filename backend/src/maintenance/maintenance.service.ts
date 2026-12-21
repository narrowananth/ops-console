import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import {
  ErrorCode,
  formatBytes,
  KEEP_AWAKE_SETTING,
  type Maintenance,
  RECLAIM_OFFER_BYTES,
  type ReclaimResult,
} from '@ops-console/shared';
import { z } from 'zod';
import { RunRegistry } from '../agent/runs';
import { AgentRuntime } from '../agent/runtime';
import { DATA_DIR } from '../common/data-dir';
import { ApiError } from '../common/errors';
import { WsHub } from '../common/ws-hub';
import { STORE, type Store } from '../db/store';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { KeepAwake, ProcessSleepInhibitor, RELEASE_GRACE_MS, type SleepInhibitor } from './keep-awake';
import { reclaimSpaceProblem } from './reclaim-space';
import { MachineResourceProbes, ResourceLevels, type ResourceProbes } from './resources';

/** Tests pass fakes for what reads and holds the machine, and a lower offer. */
export type MaintenanceOptions = {
  probes?: ResourceProbes;
  inhibitor?: SleepInhibitor;
  readEveryMs?: number;
  keepAwakeGraceMs?: number;
  reclaimOfferBytes?: number;
};

export const MAINTENANCE_OPTIONS = Symbol('MAINTENANCE_OPTIONS');

const READ_EVERY_MS = 5_000;
/** How long a reclaim waits for the runs it paused to wind down before it rebuilds anyway. */
const PAUSE_WAIT_MS = 30_000;
export const RECLAIM_HOLD_MESSAGE = 'The database is being reclaimed; try again when it is done';

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The machine under the daemon: resource levels, Keep awake, and Reclaim of the database file. */
@Injectable()
export class MaintenanceService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger('maintenance');
  private readonly levels = new ResourceLevels();
  private readonly probes: ResourceProbes;
  private readonly inhibitor: SleepInhibitor;
  private readonly keepAwake: KeepAwake;
  private readonly offerBytes: number;
  private timer: NodeJS.Timeout | null = null;
  private reclaiming = false;
  private last: ReclaimResult | null = null;

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(RunRegistry) private readonly runs: RunRegistry,
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
    @Inject(WsHub) hub: WsHub,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
    @Inject(DATA_DIR) dataDir: string,
    @Inject(MAINTENANCE_OPTIONS) private readonly options: MaintenanceOptions,
  ) {
    this.probes = options.probes ?? new MachineResourceProbes(dataDir);
    this.inhibitor = options.inhibitor ?? new ProcessSleepInhibitor();
    this.offerBytes = options.reclaimOfferBytes ?? RECLAIM_OFFER_BYTES;
    this.keepAwake = new KeepAwake(this.inhibitor, () => this.publish(), options.keepAwakeGraceMs ?? RELEASE_GRACE_MS);
    registry.register({
      key: KEEP_AWAKE_SETTING,
      schema: z.boolean(),
      default: true,
      onChange: () => {
        this.updateKeepAwake();
        this.publish();
      },
    });
    // A run starting, waiting on the operator or ending sends an event; each one reads the runs again.
    hub.tap((event) => {
      if (event.event !== 'session.output' && event.event !== 'maintenance.changed') this.updateKeepAwake();
    });
  }

  onApplicationBootstrap(): void {
    void this.read();
    this.timer = setInterval(() => void this.read(), this.options.readEveryMs ?? READ_EVERY_MS);
    this.timer.unref();
  }

  /**
   * Here, not in `onModuleDestroy`, which logs a timing line per service and would push a failed start's cause out of
   * the log tail `start` prints.
   */
  beforeApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.keepAwake.releaseNow();
  }

  /** Reads the machine once and sends `maintenance.changed` when a level or episode changed. */
  async read(): Promise<void> {
    try {
      if (this.levels.apply(await this.probes.sample(), Date.now())) this.publish();
    } catch (error) {
      this.logger.warn(`could not read the machine's resources: ${error instanceof Error ? error.message : error}`);
    }
  }

  snapshot(): Maintenance {
    const { total, free, size } = this.store.pages();
    const reclaimable = free * size;
    return {
      resources: this.levels.current(),
      keep_awake: {
        on: this.keepAwakeOn(),
        supported: this.inhibitor.supported,
        holding: this.keepAwake.holding,
      },
      database: {
        bytes: total * size,
        reclaimable_bytes: reclaimable,
        offered: reclaimable >= this.offerBytes,
        reclaiming: this.reclaiming,
        last: this.last,
      },
    };
  }

  /**
   * Starts a reclaim: holds new runs, pauses the ones going, rebuilds the file, then lets runs start and plays the
   * paused ones again. Answers once it has started.
   */
  async startReclaim(): Promise<Maintenance> {
    if (this.reclaiming) throw new ApiError(409, ErrorCode.InvalidState, 'a reclaim is already running');
    const { database } = this.snapshot();
    if (!database.offered) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        `less than ${formatBytes(this.offerBytes)} is reclaimable: ${formatBytes(database.reclaimable_bytes)}`,
      );
    }
    this.reclaiming = true;
    const problem = await reclaimSpaceProblem(this.store.file, database.bytes - database.reclaimable_bytes).catch(
      (error: unknown) => `Could not check free disk space: ${error instanceof Error ? error.message : error}`,
    );
    if (problem !== null) {
      this.reclaiming = false;
      throw new ApiError(409, ErrorCode.InvalidState, problem);
    }
    this.runtime.holdRuns(RECLAIM_HOLD_MESSAGE);
    this.publish();
    void this.reclaim(database.bytes);
    return this.snapshot();
  }

  private async reclaim(beforeBytes: number): Promise<void> {
    const paused: string[] = [];
    let error: string | null = null;
    try {
      for (const run of this.runs.all()) {
        this.runtime.stop(run.sessionId, true);
        paused.push(run.sessionId);
      }
      const deadline = Date.now() + PAUSE_WAIT_MS;
      while (this.runs.all().length > 0 && Date.now() < deadline) await pause(100);
      // The `reclaiming` event goes out before the rebuild holds the daemon's one thread.
      await pause(100);
      const started = Date.now();
      this.store.compact({ tempOnDisk: true });
      this.logger.log(`reclaimed the database in ${Date.now() - started} ms`);
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
      this.logger.warn(`reclaim failed: ${error}`);
    }
    const { total, size } = this.store.pages();
    this.last = {
      finished_at: new Date().toISOString(),
      before_bytes: beforeBytes,
      after_bytes: total * size,
      error,
    };
    this.reclaiming = false;
    this.runtime.holdRuns(null);
    for (const sessionId of paused) {
      await this.runtime.resumeRun(sessionId).catch((failure: unknown) => {
        this.logger.warn(
          `session ${sessionId} did not play again after the reclaim: ${failure instanceof Error ? failure.message : failure}`,
        );
      });
    }
    this.publish();
  }

  private keepAwakeOn(): boolean {
    return this.settings.get(KEEP_AWAKE_SETTING, z.boolean());
  }

  /** An agent is working when a run is going that waits on no Approval and no Agent question. */
  private updateKeepAwake(): void {
    if (!this.keepAwakeOn()) {
      this.keepAwake.releaseNow();
      return;
    }
    this.keepAwake.want(this.runs.all().some((run) => run.waitingSince === null));
  }

  private publish(): void {
    this.store.emit('maintenance.changed', this.snapshot());
  }
}
