import { isLockedSetting } from '@ops-console/shared';
import type { ReactNode } from 'react';
import { ManagedNote } from '../components/ui/managed-note';
import { usePolicy } from '../lib/queries';

/**
 * A setting's control, locked when the Managed policy locks `path` (a Settings key or dot path): "Managed by
 * <organization>" beside it and every input inside disabled. Unlocked, the control as it is.
 */
export function ManagedSetting({
  path,
  block = false,
  children,
}: {
  path: string;
  /** A whole section's rows: the note on its own line above them. */
  block?: boolean;
  children: ReactNode;
}) {
  const policy = usePolicy().data;
  const organization = policy?.organization;
  if (!organization || !isLockedSetting(policy.locked_settings, path)) return children;
  if (block) {
    return (
      <div data-locked-setting={path}>
        <div className="px-5 pt-3">
          <ManagedNote organization={organization} />
        </div>
        <fieldset disabled className="m-0 min-w-0 border-0 p-0">
          {children}
        </fieldset>
      </div>
    );
  }
  return (
    <div data-locked-setting={path} className="flex flex-wrap items-center justify-end gap-3">
      <ManagedNote organization={organization} />
      <fieldset disabled className="m-0 min-w-0 border-0 p-0">
        {children}
      </fieldset>
    </div>
  );
}

/** Above Settings on a managed machine: who manages it and where to get help. */
export function ManagedBanner() {
  const policy = usePolicy().data;
  if (!policy?.managed || !policy.organization) return null;
  const locked = policy.locked_settings.length;
  return (
    <p data-managed-banner className="m-0 mb-4 flex flex-wrap items-center gap-2 text-xs text-neutral-700">
      <ManagedNote organization={policy.organization} />
      <span>
        {locked === 0
          ? 'Its policy limits what this console may do.'
          : `Its policy locks ${locked === 1 ? 'one setting' : `${locked} settings`}; they show Managed by beside them.`}
      </span>
      {policy.support_url && (
        <a href={policy.support_url} target="_blank" rel="noreferrer">
          Get help
        </a>
      )}
    </p>
  );
}
