import { z } from 'zod';

/**
 * The Update track an install follows. Stable takes tagged releases; Nightly takes the prereleases a scheduled build
 * publishes, `<major>.<minor>.<patch + 1>-nightly.<yyyymmdd>.<run>`, as t3code's nightlies are named.
 */
export enum ReleaseChannel {
  Stable = 'stable',
  Nightly = 'nightly',
}

/** A nightly build's version: the next patch, then `-nightly.<yyyymmdd>.<run>`. */
const NIGHTLY_VERSION = /^\d+\.\d+\.\d+-nightly\.\d{8}\.\d+$/;

export function isNightlyVersion(version: string): boolean {
  return NIGHTLY_VERSION.test(version.replace(/^v/, ''));
}

/** The track a build belongs to, read from its version. A dry run or a dev build counts as Stable. */
export function channelOfVersion(version: string): ReleaseChannel {
  return isNightlyVersion(version) ? ReleaseChannel.Nightly : ReleaseChannel.Stable;
}

/** The nightly version built from `base` (the last stable release's version) on `date` (`yyyymmdd`) in run `run`. */
export function nightlyVersion(base: string, date: string, run: number): string {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(base);
  if (!match) throw new Error(`not a version: ${base}`);
  const [, major, minor, patch] = match;
  return `${major}.${minor}.${Number(patch) + 1}-nightly.${date}.${run}`;
}

/**
 * Orders two versions as semver does: `1.2.10` after `1.2.9`, and a prerelease before its release, so
 * `2.2.1-nightly.20261221.4` sorts after `2.2.0` and before `2.2.1`. Prerelease parts compare as numbers when both are
 * numbers, else as text. A leading `v` and build metadata (`+…`) are ignored, and so is a release dry run's
 * `-dryrun.<run>`: a dry run counts as the version it previews, so the smoke's daemon never updates itself.
 */
export function compareVersions(a: string, b: string): number {
  const split = (version: string) => {
    const [core = '', pre] = version.replace(/^v/, '').split('+')[0]?.split(/-(.*)/s) ?? [];
    return {
      core: core.split('.').map((part) => Number.parseInt(part, 10) || 0),
      pre: pre === undefined || pre === '' || pre.startsWith('dryrun.') ? null : pre.split('.'),
    };
  };
  const [left, right] = [split(a), split(b)];
  for (let i = 0; i < Math.max(left.core.length, right.core.length); i++) {
    const diff = (left.core[i] ?? 0) - (right.core[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (left.pre === null || right.pre === null) {
    if (left.pre === right.pre) return 0;
    return left.pre === null ? 1 : -1;
  }
  for (let i = 0; i < Math.max(left.pre.length, right.pre.length); i++) {
    const [x, y] = [left.pre[i], right.pre[i]];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const [nx, ny] = [/^\d+$/.test(x) ? Number(x) : null, /^\d+$/.test(y) ? Number(y) : null];
    if (nx !== null && ny !== null) {
      if (nx !== ny) return nx - ny;
    } else if (nx !== null) {
      return -1;
    } else if (ny !== null) {
      return 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

/** `release-channel.json` in the data folder: the daemon's and the CLI's Update track. */
export const RELEASE_CHANNEL_FILE = 'release-channel.json';
export const releaseChannelFileSchema = z.object({ channel: z.enum(ReleaseChannel) });
export type ReleaseChannelFile = z.infer<typeof releaseChannelFileSchema>;

/**
 * The update feed's file electron-updater reads for the desktop app on `platform`, which also names the newest version
 * of the track: `latest-mac.yml`, `latest.yml` (Windows), `latest-linux.yml`, or `nightly…` for Nightly.
 */
export function feedFileName(channel: ReleaseChannel, platform: 'darwin' | 'linux' | 'win32'): string {
  const name = channel === ReleaseChannel.Nightly ? 'nightly' : 'latest';
  return platform === 'darwin' ? `${name}-mac.yml` : platform === 'win32' ? `${name}.yml` : `${name}-linux.yml`;
}

/** The `version:` line of an electron-updater feed file; null when it has none. */
export function feedVersion(yaml: string): string | null {
  const match = /^version:\s*['"]?([^\s'"]+)['"]?\s*$/m.exec(yaml);
  return match?.[1] ?? null;
}

/**
 * Where a mirror keeps one release's daemon archives and `checksums.txt`: `v<version>/` under the feed, the layout
 * t3code's managed `feedUrl` takes. The desktop installers and `latest*.yml` sit at the feed's root.
 */
export function feedReleaseFolder(feedUrl: string, version: string): string {
  return `${feedUrl.replace(/\/+$/, '')}/v${version}`;
}
