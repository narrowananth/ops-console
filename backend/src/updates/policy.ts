import type { UpdatePolicy, UpdatePolicyView } from '@ops-console/shared';

export const UPDATE_POLICY = Symbol('UPDATE_POLICY');

/** The Managed policy's `limits.updates`, from the policy the daemon started with. */
export type UpdatePolicySource = () => UpdatePolicy;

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
