export const RELEASES_URL = 'https://github.com/narrowananth/ops-console/releases';

/** The first background check waits for the window to settle; later ones come every hour, as t3code's do. */
export const FIRST_CHECK_MS = 15_000;
export const CHECK_EVERY_MS = 60 * 60_000;

export type UpdateEnvironment = {
  /** A packaged build; `pnpm desktop` runs Electron on the source and never updates. */
  packaged: boolean;
  platform: NodeJS.Platform;
  /** `OPS_CONSOLE_DISABLE_AUTO_UPDATE` set to anything but empty. */
  disabledByEnv: boolean;
  /** The AppImage file a Linux build runs from; unset for an unpacked copy. */
  appImage: string | undefined;
  /** Whether the build was signed. macOS refuses to let an unsigned app replace itself. */
  signed: boolean;
};

/** Why this copy of the desktop app cannot update itself, or `null` when it can. */
export function updateBlocker(env: UpdateEnvironment): string | null {
  if (!env.packaged) return 'A development run does not update itself.';
  if (env.disabledByEnv) return 'Updates are turned off by OPS_CONSOLE_DISABLE_AUTO_UPDATE.';
  if (env.platform === 'linux' && !env.appImage) {
    return 'Only the AppImage updates itself. Download the new AppImage from the releases page.';
  }
  if (env.platform === 'darwin' && !env.signed) {
    return 'This build is not signed, so macOS will not let it replace itself. Download the new version from the releases page.';
  }
  return null;
}

/** The parts of electron-updater's `autoUpdater` the app uses. */
export type Updater = {
  checkForUpdates: () => Promise<{ isUpdateAvailable: boolean; updateInfo: { version: string } } | null>;
  downloadUpdate: () => Promise<unknown>;
  quitAndInstall: () => void;
};

/** A native message box: resolves with the index of the button pressed. */
export type Ask = (message: string, detail: string, buttons: string[]) => Promise<number>;

export type UpdateDeps = {
  updater: Updater;
  ask: Ask;
  openReleases: () => void;
  currentVersion: string;
  log: (line: string) => void;
};

/**
 * The desktop app's own updates, from GitHub Releases. The operator decides each step: a found update asks before it
 * downloads, and a downloaded one asks before the app restarts; Later on a download installs it when the app quits.
 * A background check that the operator answered Later on does not ask again for that version until the next launch.
 */
export function updateFlow(blocker: string | null, deps: UpdateDeps) {
  const declined = new Set<string>();
  let busy = false;

  async function check(byOperator: boolean): Promise<void> {
    if (blocker !== null) {
      if (!byOperator) return;
      const pressed = await deps.ask('Ops Console cannot update itself here', blocker, ['Open Releases', 'OK']);
      if (pressed === 0) deps.openReleases();
      return;
    }
    if (busy) return;
    busy = true;
    try {
      const result = await deps.updater.checkForUpdates();
      const version = result?.isUpdateAvailable ? result.updateInfo.version : null;
      if (version === null) {
        if (byOperator) {
          await deps.ask("You're up to date", `Ops Console ${deps.currentVersion} is the latest version.`, ['OK']);
        }
        return;
      }
      if (!byOperator && declined.has(version)) return;
      const download = await deps.ask(
        `Ops Console ${version} is available`,
        `You have ${deps.currentVersion}. Download it now? The daemon updates on its own; this updates the desktop app.`,
        ['Download', 'Later'],
      );
      if (download !== 0) {
        declined.add(version);
        return;
      }
      await deps.updater.downloadUpdate();
      const restart = await deps.ask(
        `Ops Console ${version} is ready`,
        'Restart now to use it, or it installs the next time you quit.',
        ['Restart', 'Later'],
      );
      if (restart === 0) deps.updater.quitAndInstall();
      else declined.add(version);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.log(`desktop update check failed: ${message}`);
      if (byOperator) await deps.ask('Could not check for updates', message, ['OK']);
    } finally {
      busy = false;
    }
  }

  return { check };
}
