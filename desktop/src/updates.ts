import {
  channelOfVersion,
  compareVersions,
  type DesktopUpdateState,
  managedNightlyDeniedMessage,
  ReleaseChannel,
  UpdateMode,
  type UpdatePolicy,
} from '@ops-console/shared';

export const RELEASES_URL = 'https://github.com/narrowananth/ops-console/releases';

/** t3code's cadence: the first check waits for the window to settle, then one an hour. */
export const FIRST_CHECK_MS = 15_000;
export const CHECK_EVERY_MS = 60 * 60_000;
/** A failed check is tried once more after this long. */
export const RETRY_CHECK_MS = 2 * 60_000;
/** After the machine wakes, a check this long after. */
export const WAKE_CHECK_MS = 15_000;
/** A failed background download waits this long, once; after a second failure only the operator's Download retries. */
export const DOWNLOAD_RETRY_MS = 24 * 60 * 60_000;
/** What Settings › About says of an update a background check found on a metered connection. */
export const METERED_PAUSE = 'Paused on a metered connection: Download fetches it now.';
/** An install that has not taken this long after its restart did not apply. */
export const INSTALL_APPLY_GRACE_MS = 5 * 60_000;

type Installer = {
  quitAndInstall(silent: boolean, runAfter: boolean): void;
  on(event: 'error', listener: (error: Error) => void): unknown;
  off(event: 'error', listener: (error: Error) => void): unknown;
};

/**
 * Restarts on the downloaded build. electron-updater reports an install that failed, such as one whose password prompt
 * was cancelled, as an `error` event and returns, so this throws it.
 */
export function quitAndInstall(updater: Installer): void {
  const errors: Error[] = [];
  const note = (error: Error) => errors.push(error);
  updater.on('error', note);
  try {
    updater.quitAndInstall(true, true);
  } finally {
    updater.off('error', note);
  }
  if (errors[0]) throw errors[0];
}

export type UpdateEnvironment = {
  /** A packaged build; `pnpm desktop` runs Electron on the source and never updates. */
  packaged: boolean;
  platform: NodeJS.Platform;
  /** `OPS_CONSOLE_DISABLE_AUTO_UPDATE` set to anything but empty. */
  disabledByEnv: boolean;
  /** The AppImage file a Linux build runs from; unset for an installed deb or an unpacked copy. */
  appImage: string | undefined;
  /** Whether a Linux build was installed from the deb, which electron-builder marks in the app's resources. */
  deb: boolean;
  /** Whether the build was signed. macOS refuses to let an unsigned app replace itself. */
  signed: boolean;
  /** The Managed policy's `limits.updates`. */
  policy: UpdatePolicy;
};

/** Why this copy of the Desktop app cannot update itself, or `null` when it can; in t3code's order. */
export function updateBlocker(env: UpdateEnvironment): string | null {
  if (env.policy.mode === UpdateMode.Off) return env.policy.message ?? 'Updates are turned off on this machine.';
  if (!env.packaged)
    return 'Automatic updates are only available in packaged builds; a development run does not update itself.';
  if (env.disabledByEnv) return 'Automatic updates are turned off by OPS_CONSOLE_DISABLE_AUTO_UPDATE.';
  if (env.platform === 'linux' && !env.appImage && !env.deb) {
    return 'Only the .deb package and the AppImage update themselves. If you extracted it, point your shortcut at the original AppImage, or download the new one from the releases page.';
  }
  if (env.platform === 'darwin' && !env.signed) {
    return 'This build is not signed, so macOS will not let it replace itself. Download the new version from the releases page.';
  }
  return null;
}

export function nightlyBlocked(policy: UpdatePolicy): string {
  return policy.organization
    ? managedNightlyDeniedMessage(policy.organization)
    : `${policy.message ?? 'Nightly updates are turned off on this machine.'} Switch to the stable track to keep getting updates.`;
}

/** What the app asks of electron-updater. */
export type UpdaterPort = {
  /** Sets the feed and track before a check: the track's `latest*.yml` or `nightly*.yml`, at GitHub or a mirror. */
  configure: (options: { channel: ReleaseChannel; allowDowngrade: boolean; feedUrl: string | null }) => void;
  /** The newer version the feed offers, with its notes; null when there is none. */
  check: () => Promise<{ version: string; notes: string | null } | null>;
  download: (onProgress: (percent: number) => void) => Promise<void>;
  /** Quits, installs silently and opens the app again on the new version. */
  install: () => void;
};

/** `desktop-update-install.json`: the install under way, to tell on the next launch whether it took. */
export type InstallRecord = { from: string; to: string; started_at: number };
/** `desktop-update-download.json`: a background download that failed, and when it may run again. */
export type DownloadRecord = { version: string; retry_at: number | null };

export type UpdateDeps = {
  updater: UpdaterPort;
  version: string;
  blocker: string | null;
  policy: UpdatePolicy;
  channel: { get: () => ReleaseChannel; set: (channel: ReleaseChannel) => void };
  records: {
    install: { read: () => InstallRecord | null; write: (record: InstallRecord | null) => void };
    download: { read: () => DownloadRecord | null; write: (record: DownloadRecord | null) => void };
  };
  now: () => number;
  setTimer: (run: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
  /** Whether the connection is metered now; a background download waits for the operator there. */
  metered: () => Promise<boolean>;
  onState: (state: DesktopUpdateState) => void;
  log: (line: string) => void;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The Desktop app's own updates, as t3code's: checks on a cadence, downloads a newer build of its track in the
 * background, and installs when the operator says Restart. Stable or Nightly, chosen per device; the Managed policy may
 * turn it off, keep it on Stable or name a mirror.
 */
export class DesktopUpdates {
  private state: DesktopUpdateState;
  private checking: Promise<DesktopUpdateState> | null = null;
  private downloading: Promise<void> | null = null;
  private timers: unknown[] = [];
  private retryTimer: unknown = null;

  constructor(private readonly deps: UpdateDeps) {
    const blocked = deps.blocker;
    this.state = {
      version: deps.version,
      channel: deps.channel.get(),
      status: blocked ? 'disabled' : 'idle',
      available_version: null,
      progress: null,
      blocker: blocked,
      error: null,
      error_context: null,
      managed: deps.policy.message,
      allow_nightly: deps.policy.allowNightly,
      not_applied_version: null,
      release_notes: null,
    };
  }

  current(): DesktopUpdateState {
    return { ...this.state };
  }

  private set(patch: Partial<DesktopUpdateState>): void {
    this.state = { ...this.state, ...patch };
    this.deps.onState(this.current());
  }

  /** Starts the cadence, and tells whether the last install took. */
  start(): void {
    this.readInstall();
    if (this.state.blocker !== null) return;
    this.configure(false);
    this.timers.push(this.deps.setTimer(() => void this.check(false), FIRST_CHECK_MS));
    const hourly = () => {
      this.timers.push(
        this.deps.setTimer(() => {
          void this.check(false);
          hourly();
        }, CHECK_EVERY_MS),
      );
    };
    hourly();
  }

  stop(): void {
    for (const timer of this.timers.splice(0)) this.deps.clearTimer(timer);
    if (this.retryTimer !== null) this.deps.clearTimer(this.retryTimer);
  }

  /** The machine woke: check again shortly, as a long sleep may have missed releases. */
  wake(): void {
    if (this.state.blocker !== null) return;
    this.timers.push(this.deps.setTimer(() => void this.check(false), WAKE_CHECK_MS));
  }

  private readInstall(): void {
    const record = this.deps.records.install.read();
    if (record === null) return;
    if (record.from !== this.deps.version) {
      this.deps.records.install.write(null);
      return;
    }
    const flag = () => this.set({ not_applied_version: record.to });
    const left = record.started_at + INSTALL_APPLY_GRACE_MS - this.deps.now();
    if (left <= 0) flag();
    else this.timers.push(this.deps.setTimer(flag, left));
  }

  private configure(allowDowngrade: boolean): void {
    this.deps.updater.configure({
      channel: this.state.channel,
      allowDowngrade,
      feedUrl: this.deps.policy.feedUrl,
    });
  }

  /**
   * Asks the feed for a newer build of the track; one check at a time. A background check that finds one starts the
   * download; a failed background check is tried once more two minutes later.
   */
  check(byOperator: boolean): Promise<DesktopUpdateState> {
    if (this.state.blocker !== null) return Promise.resolve(this.current());
    this.checking ??= this.runCheck(byOperator).finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  private async runCheck(byOperator: boolean): Promise<DesktopUpdateState> {
    const before = this.state.status;
    if (before !== 'downloading' && before !== 'downloaded') this.set({ status: 'checking' });
    // A build of the other track moves only with a guarded downgrade, as a channel change asks for.
    const crossing = this.state.channel !== channelOfVersion(this.deps.version);
    try {
      this.configure(crossing);
      const offered = await this.deps.updater.check();
      if (crossing) this.configure(false);
      const keep = before === 'downloading' || before === 'downloaded';
      if (offered === null || (!crossing && compareVersions(offered.version, this.deps.version) <= 0)) {
        if (!keep) this.set({ status: 'up_to_date', error: null, error_context: null, available_version: null });
        return this.current();
      }
      // An older build than one already downloaded is ignored.
      if (keep && this.state.available_version && compareVersions(offered.version, this.state.available_version) <= 0) {
        return this.current();
      }
      this.set({
        status: 'available',
        available_version: offered.version,
        release_notes: offered.notes,
        error: null,
        error_context: null,
      });
      if (byOperator) void this.download(true);
      else if (this.mayDownloadInBackground(offered.version)) {
        if (await this.deps.metered()) this.set({ error: METERED_PAUSE, error_context: null });
        else void this.download(false);
      }
      return this.current();
    } catch (error) {
      if (crossing) this.configure(false);
      this.deps.log(`desktop update check failed: ${message(error)}`);
      // A failed check keeps an offer it already had.
      const keep = before === 'available' || before === 'downloading' || before === 'downloaded';
      this.set({ status: keep ? before : 'error', error: message(error), error_context: 'check' });
      if (!byOperator && this.retryTimer === null) {
        this.retryTimer = this.deps.setTimer(() => {
          this.retryTimer = null;
          void this.check(false);
        }, RETRY_CHECK_MS);
      }
      return this.current();
    }
  }

  private mayDownloadInBackground(version: string): boolean {
    const record = this.deps.records.download.read();
    if (record === null || record.version !== version) return true;
    return record.retry_at !== null && this.deps.now() >= record.retry_at;
  }

  /** Downloads the offered build; progress goes out in 10% steps. A failure keeps the offer. */
  download(byOperator = true): Promise<void> {
    const version = this.state.available_version;
    if (version === null || this.state.status === 'downloaded') return Promise.resolve();
    this.downloading ??= (async () => {
      this.set({ status: 'downloading', progress: 0, error: null, error_context: null });
      let shown = 0;
      try {
        await this.deps.updater.download((percent) => {
          const step = Math.min(100, Math.floor(percent / 10) * 10);
          if (step > shown) {
            shown = step;
            this.set({ progress: step });
          }
        });
        this.deps.records.download.write(null);
        this.set({ status: 'downloaded', progress: 100 });
      } catch (error) {
        this.deps.log(`desktop update download failed: ${message(error)}`);
        if (!byOperator) {
          const earlier = this.deps.records.download.read();
          const again = earlier?.version === version;
          this.deps.records.download.write({ version, retry_at: again ? null : this.deps.now() + DOWNLOAD_RETRY_MS });
        }
        this.set({ status: 'available', progress: null, error: message(error), error_context: 'download' });
      }
    })().finally(() => {
      this.downloading = null;
    });
    return this.downloading;
  }

  /** Restarts on the downloaded build; the next launch tells whether it took. */
  install(): void {
    const to = this.state.available_version;
    if (this.state.status !== 'downloaded' || to === null) return;
    this.deps.records.install.write({ from: this.deps.version, to, started_at: this.deps.now() });
    try {
      this.deps.updater.install();
    } catch (error) {
      this.deps.records.install.write(null);
      this.set({ status: 'downloaded', error: message(error), error_context: 'install' });
    }
  }

  /**
   * Moves the app to another track and checks it at once. Nightly is refused when the policy keeps the machine on
   * Stable; a change waits for no download, so one under way refuses it.
   */
  async setChannel(channel: ReleaseChannel): Promise<DesktopUpdateState> {
    if (channel === ReleaseChannel.Nightly && !this.deps.policy.allowNightly) {
      throw new Error(`${nightlyBlocked(this.deps.policy)} The nightly track is not available.`);
    }
    if (this.downloading !== null) {
      throw new Error(`Cannot change the update track to ${channel} while an update is downloading.`);
    }
    if (this.checking !== null) await this.checking.catch(() => undefined);
    this.deps.channel.set(channel);
    this.set({
      channel,
      status: this.state.blocker ? 'disabled' : 'idle',
      available_version: null,
      progress: null,
      error: null,
      error_context: null,
      release_notes: null,
    });
    return this.check(true);
  }
}
