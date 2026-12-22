/**
 * The Update track an install follows. Stable takes tagged releases; Nightly takes the prereleases a scheduled build
 * publishes, `<major>.<minor>.<patch + 1>-nightly.<yyyymmdd>.<run>`, as t3code's nightlies are named. A daemon follows
 * the track of the version it runs; the Desktop app keeps its own choice.
 */
export enum ReleaseChannel {
  Stable = 'stable',
  Nightly = 'nightly',
}

/** The repository every release, nightly or stable, is published in. */
export const RELEASE_REPO = 'narrowananth/ops-console';

/** Triage an issue: the title of the Session with no Repo the palette and `ops-console triage` start. */
export const TRIAGE_TITLE = 'Triage an Ops Console problem';

/** Its first message: the agent looks into a problem with Ops Console itself and drafts an issue. */
export const TRIAGE_PROMPT = `Something in Ops Console is not working and I want to file an issue at https://github.com/${RELEASE_REPO}/issues.

Ask me what I did and what I saw. Read the console's own log with \`ops-console logs\`, check \`ops-console status\`, and try to make it happen again. Then draft the issue: what I did, what happened, what should have happened, the version, and the log lines that show it. Leave out secrets, hostnames and anything private, and show me the draft before anything is filed.`;

/**
 * The newest nightly's pointer, `{ tag_name, name, body }`, which the nightly job keeps in the `update-feed` release:
 * a download that costs no API quota, as t3code's `nightly.json`.
 */
export const NIGHTLY_POINTER_URL = `https://github.com/${RELEASE_REPO}/releases/download/update-feed/nightly.json`;

/** A nightly build's version: the next patch, then `-nightly.<yyyymmdd>.<run>`. */
const NIGHTLY_VERSION = /^\d+\.\d+\.\d+-nightly\.\d{8}\.\d+$/;

export function isNightlyVersion(version: string): boolean {
  return NIGHTLY_VERSION.test(version.replace(/^v/, ''));
}

/** The track a build belongs to, read from its version. A dry run, a test or a dev build counts as Stable. */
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
 * Orders two versions as semver does for the tracks: `1.2.10` after `1.2.9`, and a nightly before the release it
 * leads to, so `2.2.1-nightly.20261221.4` sorts after `2.2.0` and before `2.2.1`. Nightlies compare by date, then run.
 * A leading `v` and build metadata (`+…`) are ignored, and so is any other suffix (`-dryrun.<run>`, `-test`): such a
 * build counts as the version it previews, so a release smoke's daemon never updates itself.
 */
export function compareVersions(a: string, b: string): number {
  const split = (version: string) => {
    const [core = '', pre] = version.replace(/^v/, '').split('+')[0]?.split(/-(.*)/s) ?? [];
    const nightly = pre?.startsWith('nightly.') ? pre.split('.').slice(1).map(Number) : null;
    return { core: core.split('.').map((part) => Number.parseInt(part, 10) || 0), nightly };
  };
  const [left, right] = [split(a), split(b)];
  for (let i = 0; i < Math.max(left.core.length, right.core.length); i++) {
    const diff = (left.core[i] ?? 0) - (right.core[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (left.nightly === null || right.nightly === null) {
    if (left.nightly === right.nightly) return 0;
    return left.nightly === null ? 1 : -1;
  }
  for (let i = 0; i < Math.max(left.nightly.length, right.nightly.length); i++) {
    const diff = (left.nightly[i] || 0) - (right.nightly[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * The update feed's file electron-updater reads for the Desktop app on `platform`, which also names the newest version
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
 * t3code's managed `feedUrl` takes. The Desktop installers and `latest*.yml` sit at the feed's root.
 */
export function feedReleaseFolder(feedUrl: string, version: string): string {
  return `${feedUrl.replace(/\/+$/, '')}/v${version}`;
}
