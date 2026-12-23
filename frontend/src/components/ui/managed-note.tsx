import { managedByMessage } from '@ops-console/shared';
import { LockIcon } from './icons';

/** The note beside a control the Managed policy locks or limits: "Managed by Example Corp", and why on hover. */
export function ManagedNote({ organization, reason }: { organization: string; reason?: string }) {
  return (
    <span
      data-managed
      title={reason ?? `${organization} manages this on every account of this machine.`}
      className="inline-flex items-center gap-1 text-xs text-neutral-700"
    >
      <span aria-hidden className="inline-flex size-3.5">
        <LockIcon />
      </span>
      {managedByMessage(organization)}
    </span>
  );
}
