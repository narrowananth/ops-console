import { readFileSync } from 'node:fs';
import {
  type AccessCeiling,
  accessCeilingFrom,
  consolePlatform,
  managedPolicyPath,
  UNMANAGED_UPDATE_POLICY,
  type UpdatePolicy,
  type UpdatePolicyView,
  unusablePolicy,
  updatePolicyFrom,
} from '@ops-console/shared';

export const UPDATE_POLICY = Symbol('UPDATE_POLICY');

/** Reads the Managed policy's `limits.updates` at each use, so a policy deployed while the daemon runs applies. */
export type UpdatePolicySource = () => UpdatePolicy;

/**
 * The policy file this machine's administrator deploys; `OPS_CONSOLE_POLICY_FILE` names another, for tests. No file is
 * unmanaged; a file that cannot be read turns updates off, as t3code's desktop does.
 */
export function policyFile(env: NodeJS.ProcessEnv = process.env): string | null {
  const named = env.OPS_CONSOLE_POLICY_FILE?.trim();
  if (named) return named;
  const platform = consolePlatform(process.platform);
  return platform ? managedPolicyPath(platform) : null;
}

export function readUpdatePolicy(file: string | null = policyFile()): UpdatePolicy {
  if (file === null) return UNMANAGED_UPDATE_POLICY;
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return UNMANAGED_UPDATE_POLICY;
    return unusablePolicy(file, 'the file cannot be read');
  }
  return updatePolicyFrom(text, file);
}

/**
 * The Access ceiling, read at each use like the Update policy, so a policy deployed while the daemon runs caps the next
 * run. A file that cannot be read caps at Supervised.
 */
export function readAccessCeiling(file: string | null = policyFile()): AccessCeiling {
  if (file === null) return null;
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return accessCeilingFrom('{', file);
  }
  return accessCeilingFrom(text, file);
}

export function policyView(policy: UpdatePolicy): UpdatePolicyView {
  return {
    managed: policy.message !== null,
    mode: policy.mode,
    allow_nightly: policy.allowNightly,
    feed_url: policy.feedUrl,
    message: policy.message,
    organization: policy.organization,
    support_url: policy.supportUrl,
  };
}
