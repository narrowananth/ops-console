import {
  consolePlatform,
  feedFileName,
  feedReleaseFolder,
  feedVersion,
  isNightlyVersion,
  NIGHTLY_POINTER_URL,
  RELEASE_REPO,
  type Release,
  ReleaseChannel,
} from '@ops-console/shared';
import { z } from 'zod';

export const RELEASES = Symbol('RELEASES');
export const MIRROR_RELEASES = Symbol('MIRROR_RELEASES');

/** Makes the release source for a Managed policy's mirror. */
export type MirrorFactory = (feedUrl: string, organization: string) => ReleaseSource;

/** Where new versions of the console come from. */
export interface ReleaseSource {
  /** The newest published release of `channel`. */
  latest(channel?: ReleaseChannel): Promise<Release>;
  /** The folder `install.sh` downloads `version` from, when it is not GitHub's; null for GitHub. */
  releaseUrl?(version: string): string | null;
}

/** The repository `install.sh` downloads from. */
const REPO = RELEASE_REPO;
const TIMEOUT_MS = 15_000;
/** A request that fails on the network is tried once more after this long: a Wi-Fi switch or a wake from sleep passes. */
const RETRY_AFTER_MS = 3000;

const githubRelease = z.object({
  tag_name: z.string(),
  published_at: z.string().nullable(),
  html_url: z.string(),
  body: z.string().nullable(),
});

/**
 * GitHub's latest release, read without signing in. The page `releases/latest` redirects to the newest tag: asking for
 * it without following the redirect costs a few hundred bytes and no API quota, so it can run every minute. The API,
 * which allows 60 requests an hour, is asked only for a tag not seen yet, for its date and notes.
 */
export class GithubReleases implements ReleaseSource {
  private known: Release | null = null;

  constructor(
    private readonly get: typeof fetch = fetch,
    private readonly retryAfterMs = RETRY_AFTER_MS,
  ) {}

  async latest(channel: ReleaseChannel = ReleaseChannel.Stable): Promise<Release> {
    const tag = channel === ReleaseChannel.Nightly ? await this.newestNightlyTag() : await this.newestTag();
    if (this.known && this.known.version === version(tag)) return this.known;
    const release = await this.release(tag);
    // Without its notes the release is asked for again at the next check.
    if (release.notes !== null || release.published_at !== null) this.known = release;
    return release;
  }

  private async newestTag(): Promise<string> {
    const ask = () =>
      this.get(`https://github.com/${REPO}/releases/latest`, {
        method: 'HEAD',
        redirect: 'manual',
        headers: { 'user-agent': 'ops-console' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    const response = await ask().catch(async () => {
      await new Promise((resolve) => setTimeout(resolve, this.retryAfterMs));
      return ask();
    });
    const tag = /\/releases\/tag\/([^/?#]+)$/.exec(response.headers.get('location') ?? '')?.[1];
    if (!tag) throw new Error(`GitHub answered ${response.status} without the newest release`);
    return decodeURIComponent(tag);
  }

  /**
   * The newest nightly's tag: the pointer the nightly job keeps beside the releases, a download with no API quota. When
   * it is missing, the newest of the last releases the API lists.
   */
  private async newestNightlyTag(): Promise<string> {
    const pointer = await this.get(NIGHTLY_POINTER_URL, {
      headers: { 'user-agent': 'ops-console' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch(() => null);
    if (pointer?.ok) {
      const parsed = z.object({ tag_name: z.string() }).safeParse(await pointer.json().catch(() => null));
      if (parsed.success && isNightlyVersion(parsed.data.tag_name)) return parsed.data.tag_name;
    }
    const response = await this.get(`https://api.github.com/repos/${REPO}/releases?per_page=30`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'ops-console' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`GitHub answered ${response.status} listing the releases`);
    const list = z.array(z.object({ tag_name: z.string(), draft: z.boolean() })).parse(await response.json());
    const nightly = list.find((release) => !release.draft && isNightlyVersion(release.tag_name));
    if (!nightly) throw new Error('No published nightly release was found.');
    return nightly.tag_name;
  }

  /** The tag's date and notes; when the API turns the console away, the version alone is enough to update. */
  private async release(tag: string): Promise<Release> {
    const page = `https://github.com/${REPO}/releases/tag/${encodeURIComponent(tag)}`;
    const response = await this.get(`https://api.github.com/repos/${REPO}/releases/tags/${encodeURIComponent(tag)}`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'ops-console' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch(() => null);
    const parsed = response?.ok ? githubRelease.safeParse(await response.json()) : null;
    if (!parsed?.success) return { version: version(tag), published_at: null, url: page, notes: null };
    const release = parsed.data;
    return {
      version: version(release.tag_name),
      published_at: release.published_at,
      url: release.html_url,
      notes: release.body?.trim() || null,
    };
  }
}

const version = (tag: string) => tag.replace(/^v/, '');

/**
 * A mirror the Managed policy names (`limits.updates.feedUrl`), in GitHub's release layout: each track's
 * `latest*.yml` or `nightly*.yml` at its root names the newest version, whose archives and `checksums.txt` sit under
 * `v<version>/`.
 */
export class MirrorReleases implements ReleaseSource {
  constructor(
    private readonly feedUrl: string,
    private readonly organization: string,
    private readonly get: typeof fetch = fetch,
    private readonly platform = consolePlatform(process.platform) ?? 'linux',
  ) {}

  async latest(channel: ReleaseChannel = ReleaseChannel.Stable): Promise<Release> {
    const file = feedFileName(channel, this.platform);
    const response = await this.get(`${this.feedUrl.replace(/\/+$/, '')}/${file}`, {
      headers: { 'user-agent': 'ops-console' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch(() => null);
    const found = response?.ok ? feedVersion(await response.text()) : null;
    if (found === null) throw new Error(`Could not read ${file} from ${this.organization}'s update mirror.`);
    if ((channel === ReleaseChannel.Nightly) !== isNightlyVersion(found)) {
      throw new Error(`${this.organization}'s update mirror names ${found} for the ${channel} track.`);
    }
    return { version: found, published_at: null, url: this.releaseUrl(found), notes: null };
  }

  releaseUrl(version: string): string {
    return feedReleaseFolder(this.feedUrl, version);
  }
}
