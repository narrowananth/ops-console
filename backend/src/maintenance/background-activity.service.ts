import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  Optional,
} from '@nestjs/common';
import {
  BACKGROUND_ACTIVITY_DEFAULT,
  BACKGROUND_ACTIVITY_SETTING,
  type BackgroundActivity,
  type BackgroundActivitySetting,
  type BackgroundLease,
  BackgroundProfile,
  backgroundActivitySettingSchema,
  fetchFailureDelay,
  fetchIdleDelay,
  type HostPower,
  isCustomBackground,
  LEASE_DEFAULT_TTL_MS,
  normalizeBackground,
  pauseReasons,
  resolveBackground,
} from '@ops-console/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { AccountsService } from '../accounts/accounts.service';
import { repos } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { ReposService } from '../repos/repos.service';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { WorkspaceSessionsService } from '../workspace/workspace-sessions.service';
import { type HostPowerProbe, MachineHostPower } from './host-power';
import { GitRepoFetcher, type RepoFetcher } from './repo-fetcher';

/** Tests pass fakes for the machine's power and for `git fetch`, and a faster tick. */
export type BackgroundOptions = {
  power?: HostPowerProbe;
  fetcher?: RepoFetcher;
  /** How often due fetches and lapsed leases are looked at; 0 leaves it to the test. */
  tickMs?: number;
};

export const BACKGROUND_OPTIONS = Symbol('BACKGROUND_OPTIONS');

const TICK_MS = 1000;
/** Lapsed leases go at this pace (t3code's sweep). */
const SWEEP_MS = 15_000;

type Lease = { repoIds: string[]; foreground: boolean; lowPower: boolean; expiresAt: number };
type FetchState = { nextAt: number; failures: number; quiet: number; running: boolean };

/**
 * Background activity: reads the machine's lock and power state, pauses background work by the profile's rules, keeps
 * the browser tabs' leases, fetches the Repos they show, and sets how often the agents' sign-ins and usage are read.
 */
@Injectable()
export class BackgroundActivityService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger('background');
  private readonly power: HostPowerProbe;
  private readonly fetcher: RepoFetcher;
  private host: HostPower = { locked: null, low_power: null, on_battery: null, read_at: null };
  private readonly leases = new Map<string, Lease>();
  private readonly fetches = new Map<string, FetchState>();
  private timers: NodeJS.Timeout[] = [];
  private powerTimer: NodeJS.Timeout | null = null;
  private lastSweep = 0;
  private published = '';
  private stopped = false;

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
    @Inject(BACKGROUND_OPTIONS) private readonly options: BackgroundOptions,
    @Optional() @Inject(ReposService) private readonly repos?: ReposService,
    @Optional() @Inject(WorkspaceSessionsService) private readonly workspace?: WorkspaceSessionsService,
  ) {
    this.power = options.power ?? new MachineHostPower();
    this.fetcher = options.fetcher ?? new GitRepoFetcher();
    registry.register({
      key: BACKGROUND_ACTIVITY_SETTING,
      schema: backgroundActivitySettingSchema.transform(normalizeBackground),
      default: BACKGROUND_ACTIVITY_DEFAULT,
      onChange: () => {
        this.applyProviderChecks();
        // A new reading interval takes effect from a reading now.
        void this.readPower();
      },
    });
  }

  onApplicationBootstrap(): void {
    this.applyProviderChecks();
    void this.readPower();
    const tickMs = this.options.tickMs ?? TICK_MS;
    if (tickMs > 0) {
      const timer = setInterval(() => this.tick(), tickMs);
      timer.unref();
      this.timers.push(timer);
    }
  }

  beforeApplicationShutdown(): void {
    this.stopped = true;
    for (const timer of this.timers) clearInterval(timer);
    if (this.powerTimer) clearTimeout(this.powerTimer);
  }

  private setting(): BackgroundActivitySetting {
    return this.settings.get(BACKGROUND_ACTIVITY_SETTING, backgroundActivitySettingSchema);
  }

  private knobs() {
    return resolveBackground(this.setting());
  }

  /** Why background work waits now; empty while it runs. */
  paused() {
    return pauseReasons(this.knobs(), this.host);
  }

  /** An interval of 0 turns the timed checks off; a sign-in or a run still reads an account. */
  private applyProviderChecks(): void {
    const minutes = this.knobs().provider_check_minutes;
    this.accounts.setUsagePolling(minutes === 0 ? null : minutes * 60_000, () => this.paused().length > 0);
  }

  /** Reads the machine once, then again after the profile's interval: the longer one while it is locked. */
  async readPower(): Promise<void> {
    if (this.powerTimer) clearTimeout(this.powerTimer);
    this.powerTimer = null;
    try {
      const reading = await this.power.read();
      this.host = { ...reading, read_at: new Date().toISOString() };
    } catch (error) {
      this.logger.debug(`could not read the machine's power state: ${error instanceof Error ? error.message : error}`);
      this.host = { locked: null, low_power: null, on_battery: null, read_at: new Date().toISOString() };
    }
    this.publish();
    if (this.stopped || (this.options.tickMs ?? TICK_MS) === 0) return;
    this.powerTimer = setTimeout(() => void this.readPower(), this.nextPowerReadSeconds() * 1000);
    this.powerTimer.unref();
  }

  /** Seconds to the next reading of the machine: the locked interval while it is locked. */
  nextPowerReadSeconds(): number {
    const knobs = this.knobs();
    return this.host.locked === true ? knobs.power_idle_seconds : knobs.power_active_seconds;
  }

  /** A tab says it shows these Repos for `ttl_ms`; no Repos ends its lease. */
  lease(clientId: string, lease: BackgroundLease, now = Date.now()): void {
    if (lease.repo_ids.length === 0) this.leases.delete(clientId);
    else {
      this.leases.set(clientId, {
        repoIds: [...new Set(lease.repo_ids)],
        foreground: lease.foreground,
        lowPower: lease.low_power === true,
        expiresAt: now + (lease.ttl_ms ?? LEASE_DEFAULT_TTL_MS),
      });
    }
    this.tick(now);
  }

  /**
   * The Repos fetched now: held by a live lease, from a tab in the foreground unless the profile is Performance, while
   * nothing pauses background work and the interval is not 0. With Pause on browser low power, a lease from a browser
   * low on battery holds nothing.
   */
  fetchingRepoIds(now = Date.now()): string[] {
    const setting = this.setting();
    const knobs = resolveBackground(setting);
    if (knobs.git_fetch_interval_seconds === 0 || pauseReasons(knobs, this.host).length > 0) return [];
    const anyTab = setting.profile === BackgroundProfile.Performance;
    const ids = new Set<string>();
    for (const lease of this.leases.values()) {
      if (lease.expiresAt <= now || !(lease.foreground || anyTab)) continue;
      if (knobs.pause_on_client_low_power && lease.lowPower) continue;
      for (const id of lease.repoIds) ids.add(id);
    }
    return [...ids].sort();
  }

  /** Drops lapsed leases, starts the fetches that are due, and sends an update when what is fetched changed. */
  tick(now = Date.now()): void {
    if (now - this.lastSweep >= SWEEP_MS) {
      this.lastSweep = now;
      for (const [id, lease] of this.leases) if (lease.expiresAt <= now) this.leases.delete(id);
    }
    const ids = this.fetchingRepoIds(now);
    for (const id of this.fetches.keys()) {
      // A Repo no tab shows starts over: the next tab that opens it fetches at once.
      if (!ids.includes(id) && !this.fetches.get(id)?.running) this.fetches.delete(id);
    }
    for (const id of ids) {
      const state = this.fetches.get(id) ?? { nextAt: now, failures: 0, quiet: 0, running: false };
      this.fetches.set(id, state);
      if (!state.running && state.nextAt <= now) void this.fetch(id, state);
    }
    this.publish();
  }

  /** One background fetch of a Repo, and when the next one is due. */
  async fetch(repoId: string, state: FetchState): Promise<void> {
    const row = this.store.db
      .select({ path: repos.path })
      .from(repos)
      .where(and(eq(repos.id, repoId), isNull(repos.removedAt)))
      .get();
    if (!row) return;
    state.running = true;
    const intervalMs = this.knobs().git_fetch_interval_seconds * 1000;
    try {
      const result = await this.fetcher.fetch(row.path);
      state.failures = 0;
      if (result === 'changed') {
        state.quiet = 0;
        state.nextAt = Date.now() + intervalMs;
        this.store.emit('repo.branches_changed', { repo_id: repoId });
        // Auto-pull moves a clean folder forward; the Sessions in the Repo read their counts against origin again.
        await this.repos?.autoPull(row.path);
        this.workspace?.repoFetched(repoId);
      } else {
        state.quiet += 1;
        state.nextAt = Date.now() + fetchIdleDelay(intervalMs, state.quiet);
      }
    } catch (error) {
      state.failures += 1;
      state.nextAt = Date.now() + fetchFailureDelay(intervalMs, state.failures);
      this.logger.debug(`background fetch of ${row.path} failed: ${error instanceof Error ? error.message : error}`);
    } finally {
      state.running = false;
    }
  }

  snapshot(now = Date.now()): BackgroundActivity {
    const setting = this.setting();
    const knobs = resolveBackground(setting);
    return {
      setting,
      knobs,
      custom: isCustomBackground(setting),
      power: this.host,
      detects: this.power.detects,
      paused: pauseReasons(knobs, this.host),
      fetching_repo_ids: this.fetchingRepoIds(now),
    };
  }

  /** `background_activity.changed`, when what a client reads changed; the reading time alone does not count. */
  private publish(): void {
    const snapshot = this.snapshot();
    const key = JSON.stringify({ ...snapshot, power: { ...snapshot.power, read_at: null } });
    if (key === this.published) return;
    this.published = key;
    this.store.emit('background_activity.changed', snapshot);
  }
}
