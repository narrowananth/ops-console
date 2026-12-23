import { type AccessMode, aboveCeiling, ErrorCode } from '@ops-console/shared';
import { ApiError } from '../common/errors';
import type { ManagedPolicy } from '../policy/managed-policy';

/**
 * Refuses an Access mode above the Managed policy's Access ceiling (t3code `maxRuntimeMode`): a Session set to it, and a
 * run of a Session left on it from before the policy. Lowering is always allowed. `run` adds how to carry on.
 */
export function refuseAboveCeiling(policy: ManagedPolicy, mode: AccessMode, run = false): void {
  const ceiling = policy.accessCeiling();
  if (ceiling === null || !aboveCeiling(mode, ceiling.max)) return;
  throw new ApiError(
    409,
    ErrorCode.AccessModeAboveCeiling,
    run ? `${ceiling.message} Switch this Session's Access mode to continue.` : ceiling.message,
  );
}

/** `mode`, lowered to the Access ceiling when it is above it: the defaults a new Session starts with. */
export function withinCeiling(policy: ManagedPolicy, mode: AccessMode): AccessMode {
  const ceiling = policy.accessCeiling();
  return ceiling !== null && aboveCeiling(mode, ceiling.max) ? ceiling.max : mode;
}
