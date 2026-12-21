import { readFileSync } from 'node:fs';
import {
  feedFileName,
  feedVersion,
  isNightlyVersion,
  managedPolicyPath,
  NIGHTLY_POINTER_URL,
  RELEASE_REPO,
  ReleaseChannel,
  UNMANAGED_UPDATE_POLICY,
  type UpdatePolicy,
  unusablePolicy,
  updatePolicyFrom,
} from '@ops-console/shared';
import { z } from 'zod';
import { PLATFORM } from './paths';

const TIMEOUT_MS = 30_000;

/** The Managed policy's `limits.updates`; `OPS_CONSOLE_POLICY_FILE` names another file, for tests. */
export function readUpdatePolicy(env: NodeJS.ProcessEnv = process.env): UpdatePolicy {
  const file = env.OPS_CONSOLE_POLICY_FILE?.trim() || managedPolicyPath(PLATFORM);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return UNMANAGED_UPDATE_POLICY;
    return unusablePolicy(file, 'the file cannot be read');
  }
  return updatePolicyFrom(text, file);
}

const ua = { 'user-agent': 'ops-console' };

/**
 * The newest version of `channel`: from the policy's mirror when it names one, else GitHub (the latest page for
 * Stable, the nightly job's pointer for Nightly, the API's release list when the pointer is missing).
 */
export async function newestVersion(channel: ReleaseChannel, policy: UpdatePolicy, get = fetch): Promise<string> {
  if (policy.feedUrl) {
    const org = policy.organization ?? 'your organization';
    const file = feedFileName(channel, PLATFORM);
    const response = await get(`${policy.feedUrl.replace(/\/+$/, '')}/${file}`, {
      headers: ua,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch(() => null);
    const found = response?.ok ? feedVersion(await response.text()) : null;
    if (found === null || isNightlyVersion(found) !== (channel === ReleaseChannel.Nightly)) {
      throw new Error(`Could not read ${file} from ${org}'s update mirror.`);
    }
    return found;
  }
  if (channel === ReleaseChannel.Stable) {
    const response = await get(`https://github.com/${RELEASE_REPO}/releases/latest`, {
      method: 'HEAD',
      redirect: 'manual',
      headers: ua,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const tag = /\/releases\/tag\/v?([^/?#]+)$/.exec(response.headers.get('location') ?? '')?.[1];
    if (!tag) throw new Error('No published stable release was found.');
    return decodeURIComponent(tag);
  }
  const pointer = await get(NIGHTLY_POINTER_URL, { headers: ua, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(
    () => null,
  );
  if (pointer?.ok) {
    const parsed = z.object({ tag_name: z.string() }).safeParse(await pointer.json().catch(() => null));
    if (parsed.success && isNightlyVersion(parsed.data.tag_name)) return parsed.data.tag_name.replace(/^v/, '');
  }
  const list = await get(`https://api.github.com/repos/${RELEASE_REPO}/releases?per_page=100`, {
    headers: { ...ua, accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!list.ok) throw new Error('Could not list ops-console releases.');
  const releases = z.array(z.object({ tag_name: z.string(), draft: z.boolean() })).parse(await list.json());
  const nightly = releases.find((one) => !one.draft && isNightlyVersion(one.tag_name));
  if (!nightly) throw new Error('No published nightly release was found.');
  return nightly.tag_name.replace(/^v/, '');
}
