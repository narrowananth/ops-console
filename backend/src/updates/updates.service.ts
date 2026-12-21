import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import {
  channelOfVersion,
  compareVersions,
  ErrorCode,
  type InstallUpdate,
  isNightlyVersion,
  managedNightlyDeniedMessage,
  PlannedRestartReason,
  type Release,
  ReleaseChannel,
  SessionState,
  UpdateMode,
  type UpdatePolicy,
  type UpdateState,
  UpdateStatus,
  type UpdatesSetting,
  UpdateWhen,
  updatesSettingSchema,
} from '@ops-console/shared';
import { count, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { DATA_DIR } from '../common/data-dir';
import { ApiError } from '../common/errors';
import { SESSION, type Session } from '../common/session';
import { sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { RestartContinuation } from '../settings/restart-continuation';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { INSTALLER, type Installer } from './installer';
import { policyView, UPDATE_POLICY, type UpdatePolicySource } from './policy';
import { MIRROR_RELEASES, type MirrorFactory, RELEASES, type ReleaseSource } from './releases';
import { LowDiskError, UPDATE_SAFETY, type UpdateSafety } from './update-safety';

export { compareVersions };

const UPDATES = 'updates';
const FIRST_CHECK_MS = 10_000;
/** A release is found within ten minutes of going out; each check is one small request to GitHub (`GithubReleases`). */
const CHECK_EVERY_MS = 10 * 60_000;
/** How often an update waiting on agent runs looks again. */
const IDLE_POLL_MS = 30_000;
/** The states the Running count shows; a restart cuts each of them. */
const GOING = [SessionState.Working, SessionState.WaitingInput, SessionState.WaitingApproval];

/** `update.json` in the data folder: the version this data last ran on, and the one it came from. */
const versionRecord = z.object({
  version: z.string(),
  previous: z.string().nullable(),
  at: z.string().nullable(),
  automatic: z.boolean(),
  /** An install under way: the version it puts in place, and whether auto-update started it. */
  pending: z.object({ to: z.string(), automatic: z.boolean() }).nullable(),
});
type VersionRecord = z.infer<typeof versionRecord>;

/** One install asked for: the version, where `install.sh` downloads it from, and whether it may be older. */
type Target = { version: string; releaseUrl: string | null; allowDowngrade: boolean };

export function nightlyDenied(policy: UpdatePolicy): string {
  return policy.organization
    ? managedNightlyDeniedMessage(policy.organization)
    : `${policy.message ?? 'Nightly updates are turned off on this machine.'} Switch to the stable track to keep getting updates.`;
}

export function downgradeRefused(target: string, installed: string): string {
  return `ops-console ${target} is older than the installed ${installed}. Pass --allow-downgrade to install it anyway.`;
}

export function schemaRefused(target: string): string {
  return `This database has changes ops-console ${target} does not support yet; it stays on this release.`;
}

/**
 * The console's own version against the newest release of its track (the track of the version it runs, as t3code's
 * server). It checks 10 seconds after start and every 10 minutes, installs a newer release when asked or, with
 * auto-update on, by itself, and waits for agent runs to finish unless the operator says now. Before an install it
 * copies the database; a watcher puts the old version and the copy back if the new one never answers. The Managed
 * policy may turn it all off, keep it on Stable, or point it at a mirror.
 */
@Injectable()
export class UpdatesService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('updates');
  private readonly dev: boolean;
  private readonly channel: ReleaseChannel;
  private readonly tracks: UpdateState['tracks'] = { stable: null, nightly: null };
  private status: UpdateStatus;
  private checkedAt: string | null = null;
  private error: string | null = null;
  private updated: UpdateState['updated'] = null;
  private rolledBack: UpdateState['rolled_back'] = null;
  /** The operator asked to install once no run is going: this target. */
  private waitingTarget: Target | null = null;
  private installing = false;
  /** What the browsers last heard. */
  private announced: string | null = null;
  private readonly timers: ReturnType<typeof setTimeout>[] = [];

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SESSION) private readonly session: Session,
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(RELEASES) private readonly releases: ReleaseSource,
    @Inject(MIRROR_RELEASES) private readonly mirror: MirrorFactory,
    @Inject(INSTALLER) private readonly installer: Installer,
    @Inject(UPDATE_SAFETY) private readonly safety: UpdateSafety,
    @Inject(UPDATE_POLICY) private readonly policy: UpdatePolicySource,
    @Inject(RestartContinuation) private readonly continuation: RestartContinuation,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
  ) {
    this.dev = session.version === 'dev';
    this.channel = channelOfVersion(session.version);
    this.status = this.dev ? UpdateStatus.Dev : UpdateStatus.Unknown;
    registry.register<UpdatesSetting>({
      key: UPDATES,
      schema: updatesSettingSchema,
      default: { auto_update: true },
      onChange: () => {
        this.announce();
        void this.installIfDue();
      },
    });
  }

  onApplicationBootstrap(): void {
    if (this.dev) return;
    this.updated = this.recordVersion();
    this.timers.push(setTimeout(() => void this.check().catch(() => {}), FIRST_CHECK_MS));
    this.timers.push(setInterval(() => void this.check().catch(() => {}), CHECK_EVERY_MS));
    this.timers.push(
      setInterval(() => {
        if (this.status === UpdateStatus.Waiting) void this.installIfDue();
      }, IDLE_POLL_MS),
    );
  }

  onModuleDestroy(): void {
    for (const timer of this.timers.splice(0)) clearTimeout(timer);
  }

  private off(): boolean {
    return this.policy().mode === UpdateMode.Off;
  }

  state(): UpdateState {
    const policy = this.policy();
    return {
      current: this.session.version,
      channel: this.channel,
      latest: this.tracks[this.channel],
      tracks: { ...this.tracks },
      status: !this.dev && policy.mode === UpdateMode.Off ? UpdateStatus.Disabled : this.status,
      checked_at: this.checkedAt,
      error: this.error,
      auto_update: this.autoUpdate(),
      runs_going: this.runsGoing(),
      continue_after_restart: this.continuation.enabled(),
      updated: this.updated,
      rolled_back: this.rolledBack,
      policy: policyView(policy),
    };
  }

  /** The releases to read: the Managed policy's mirror when it names one, else GitHub. */
  private source(): ReleaseSource {
    const policy = this.policy();
    return policy.feedUrl ? this.mirror(policy.feedUrl, policy.organization ?? 'your organization') : this.releases;
  }

  /**
   * Reads the newest release of this version's track, and of `channel` too when asked (Update track's preview); a
   * newer one installs at once when auto-update is on and no run is going.
   */
  async check(channel?: ReleaseChannel): Promise<UpdateState> {
    if (this.dev || this.off()) return this.state();
    const policy = this.policy();
    const source = this.source();
    const wanted = [this.channel, ...(channel && channel !== this.channel ? [channel] : [])].filter(
      (one) => one === ReleaseChannel.Stable || policy.allowNightly,
    );
    try {
      for (const one of wanted) this.tracks[one] = await source.latest(one);
      if (this.error !== null) this.log.log('the release feed is reachable again');
      this.error = null;
    } catch (error) {
      const message = policy.feedUrl ? (error as Error).message : `Could not reach GitHub: ${(error as Error).message}`;
      // A lost connection is logged once, not at every check until it returns.
      if (this.error === null) this.log.warn(message);
      this.error = message;
    }
    this.checkedAt = new Date().toISOString();
    if (!this.installing && this.status !== UpdateStatus.Waiting && this.status !== UpdateStatus.Failed) {
      this.status = this.newer() ? UpdateStatus.Available : UpdateStatus.UpToDate;
    }
    this.announce();
    await this.installIfDue();
    return this.state();
  }

  /**
   * Installs now, stopping the runs going (they carry on after the restart), or once none is going: the track's newest,
   * another track's, or an exact version. An older one needs `allow_downgrade`, and the database must be one it reads.
   */
  async install(asked: InstallUpdate): Promise<UpdateState> {
    if (this.dev) throw new ApiError(409, ErrorCode.InvalidState, 'A development build does not update itself');
    const policy = this.policy();
    if (policy.mode === UpdateMode.Off) {
      throw new ApiError(409, ErrorCode.InvalidState, policy.message ?? 'Updates are turned off on this machine.');
    }
    if (this.installing) return this.state();
    const channel = asked.channel ?? (asked.version ? channelOfVersion(asked.version) : this.channel);
    if (channel === ReleaseChannel.Nightly && !policy.allowNightly) {
      throw new ApiError(409, ErrorCode.InvalidState, nightlyDenied(policy));
    }
    const source = this.source();
    let version = asked.version;
    if (version === undefined) {
      const latest = await source.latest(channel).catch((error: Error) => {
        throw new ApiError(502, ErrorCode.InvalidState, error.message);
      });
      this.tracks[channel] = latest;
      version = latest.version;
    }
    if (isNightlyVersion(version) && !policy.allowNightly) {
      throw new ApiError(409, ErrorCode.InvalidState, nightlyDenied(policy));
    }
    const order = compareVersions(version, this.session.version);
    if (order === 0) throw new ApiError(409, ErrorCode.InvalidState, 'This is the newest version');
    if (order < 0 && !asked.allow_downgrade) {
      throw new ApiError(409, ErrorCode.InvalidState, downgradeRefused(version, this.session.version));
    }
    const target: Target = {
      version,
      releaseUrl: source.releaseUrl?.(version) ?? null,
      allowDowngrade: asked.allow_downgrade === true,
    };
    if (asked.when === UpdateWhen.Now) {
      await this.put(target, false);
    } else {
      this.waitingTarget = target;
      await this.installIfDue();
    }
    return this.state();
  }

  private ownTarget(): Target | null {
    const latest = this.tracks[this.channel];
    if (!latest || !this.newer()) return null;
    return {
      version: latest.version,
      releaseUrl: this.source().releaseUrl?.(latest.version) ?? null,
      allowDowngrade: false,
    };
  }

  private async installIfDue(): Promise<void> {
    if (this.dev || this.installing || this.off()) return;
    const asked = this.waitingTarget;
    const target = asked ?? (this.autoUpdate() ? this.ownTarget() : null);
    if (target === null) return;
    const automatic = asked === null;
    // An automatic install that failed waits for the operator, or the next release, instead of trying every check.
    if (automatic && this.status === UpdateStatus.Failed) return;
    if (this.runsGoing() > 0) {
      if (this.status !== UpdateStatus.Waiting) {
        this.status = UpdateStatus.Waiting;
        this.announce();
      }
      return;
    }
    await this.put(target, automatic);
  }

  /**
   * Copies the database, puts `target` in place and restarts on it; a watcher brings this version and the copy back if
   * the new one never answers. A failure before the restart leaves this version running.
   */
  private async put(target: Target, automatic: boolean): Promise<void> {
    const { version } = target;
    this.installing = true;
    this.status = UpdateStatus.Updating;
    this.error = null;
    this.rolledBack = null;
    this.announce();
    this.log.log(`installing ${version}${automatic ? ' (auto-update)' : ''}`);
    try {
      const snapshot = await this.safety.snapshot(this.store, this.session.version, version);
      this.writeRecord({ ...this.readRecord(), pending: { to: version, automatic } });
      await this.installer.install(version, target.releaseUrl);
      if (compareVersions(version, this.session.version) < 0) await this.checkSchema(version);
      this.log.log(`installed ${version}; restarting on it`);
      this.waitingTarget = null;
      this.continuation.markPlanned(PlannedRestartReason.Update);
      this.safety.watch(snapshot);
      this.installer.restart();
    } catch (error) {
      this.installing = false;
      this.waitingTarget = null;
      this.status = UpdateStatus.Failed;
      this.error =
        error instanceof LowDiskError
          ? error.message
          : `The update to ${version} did not install: ${(error as Error).message}`;
      this.log.warn(this.error);
      this.writeRecord({ ...this.readRecord(), pending: null });
      this.announce();
    }
  }

  /** An older version runs only on a database whose migrations it knows; otherwise `current` goes back. */
  private async checkSchema(version: string): Promise<void> {
    const knows = await this.safety.newestMigration(version);
    const applied = this.store.lastMigrationAt();
    if (knows === null || applied === null || applied <= knows) return;
    await this.safety.pointCurrent(this.session.version);
    throw new Error(schemaRefused(version));
  }

  /** Notes this start's version; the first start on a new one says what it came from. */
  private recordVersion(): UpdateState['updated'] {
    const current = this.session.version;
    const rollback = this.safety.takeRollback();
    if (rollback !== null) {
      this.rolledBack = rollback;
      this.status = UpdateStatus.Failed;
      this.error = `ops-console ${rollback.to} did not start (${rollback.reason}), so the console went back to ${rollback.from} and restored its database from before the update.`;
      this.log.warn(this.error);
    }
    const saved = this.readOptionalRecord();
    if (saved === null) {
      this.writeRecord({ version: current, previous: null, at: null, automatic: false, pending: null });
      return null;
    }
    if (saved.version !== current) {
      const record: VersionRecord = {
        version: current,
        previous: saved.version,
        at: new Date().toISOString(),
        automatic: saved.pending?.to === current && saved.pending.automatic,
        pending: null,
      };
      this.writeRecord(record);
      this.log.log(`updated from ${saved.version} to ${current}${record.automatic ? ' (auto-update)' : ''}`);
    } else if (saved.pending !== null) {
      this.writeRecord({ ...saved, pending: null });
    }
    const record = this.readRecord();
    return record.previous !== null && record.at !== null
      ? { from: record.previous, at: record.at, automatic: record.automatic }
      : null;
  }

  private newer(): boolean {
    const latest = this.tracks[this.channel];
    return latest !== null && compareVersions(latest.version, this.session.version) > 0;
  }

  private autoUpdate(): boolean {
    return this.settings.get(UPDATES, updatesSettingSchema).auto_update;
  }

  private runsGoing(): number {
    const [row] = this.store.db.select({ n: count() }).from(sessions).where(inArray(sessions.state, GOING)).all();
    return row?.n ?? 0;
  }

  /** Tells every browser when what it shows moved; a check that finds the same state, only later, says nothing. */
  private announce(): void {
    const shown = JSON.stringify([this.status, this.tracks, this.error, this.autoUpdate()]);
    if (this.announced === shown) return;
    this.announced = shown;
    this.store.write((_tx, emit) => emit('update.changed', { status: this.status }));
  }

  private get recordFile(): string {
    return path.join(this.dataDir, 'update.json');
  }

  private readOptionalRecord(): VersionRecord | null {
    try {
      return versionRecord.parse(JSON.parse(readFileSync(this.recordFile, 'utf8')));
    } catch {
      return null;
    }
  }

  private readRecord(): VersionRecord {
    return (
      this.readOptionalRecord() ?? {
        version: this.session.version,
        previous: null,
        at: null,
        automatic: false,
        pending: null,
      }
    );
  }

  private writeRecord(record: VersionRecord): void {
    writeFileSync(this.recordFile, `${JSON.stringify(record, null, 2)}\n`);
  }
}
