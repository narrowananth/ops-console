import {
  formatBytes,
  type HideChoice,
  hideWarnings,
  type PressureKind,
  type Resources,
  resourceHidesSchema,
  shownWarnings,
} from '@ops-console/shared';
import { useEffect, useState } from 'react';
import { useMaintenance } from '../lib/maintenance-queries';
import { useStored } from '../lib/remember';

/** This browser's hides, kept like its other choices. */
const HIDES_KEY = 'resource-notice-hides';

const TITLES: Record<PressureKind, string> = {
  memory: 'Low on memory',
  disk: 'Almost out of disk space',
  cpu: 'Machine overloaded',
  io: 'Disk I/O waits',
};

function explanation(kind: PressureKind, resources: Resources): string {
  switch (kind) {
    case 'memory':
      return 'Agents keep waiting while the system frees up memory, so they may stop responding. Stopping a run helps the rest.';
    case 'disk':
      return resources.disk_free_bytes === null
        ? 'Agents fail once the disk is full. Remove worktrees you no longer need.'
        : `${formatBytes(resources.disk_free_bytes)} left where Ops Console keeps its data and Session worktrees. Agents fail once it is full. Remove worktrees you no longer need.`;
    case 'cpu':
      return 'Some tasks are waiting for a free CPU.';
    case 'io':
      return 'Some tasks are waiting for disk reads or writes.';
  }
}

const CHOICES: { choice: HideChoice; label: string }[] = [
  { choice: 'untilClear', label: 'Until it clears' },
  { choice: 'hour', label: 'For an hour' },
  { choice: 'tomorrow', label: 'Until tomorrow' },
];

/** A minute is fine enough for an hour's hide to run out. */
function useMinute(): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * The resource notice: the daemon's machine is low on memory, almost out of disk, overloaded or waiting on the disk.
 * Only severe levels show; this browser can hide them. Nothing shows while loading or on an error.
 */
export function ResourceNotice({ collapsed }: { collapsed: boolean }) {
  const resources = useMaintenance().data?.resources;
  const [hides, setHides] = useStored(HIDES_KEY, resourceHidesSchema, []);
  const now = useMinute();
  if (!resources) return null;
  const shown = shownWarnings(hides, resources, now);
  if (shown.length === 0) return null;
  const hide = (choice: HideChoice) => setHides(hideWarnings(hides, shown, resources, choice, Date.now()));
  const titles = shown.map((kind) => TITLES[kind]).join(', ');
  if (collapsed) {
    return (
      <div
        role="status"
        aria-label={titles}
        title={titles}
        className="mx-auto flex size-9 items-center justify-center rounded-md border border-warn/40 bg-warn/10 text-warn"
      >
        <WarningIcon size={18} />
      </div>
    );
  }
  return (
    <section aria-label="Resource notice" className="rounded-md border border-warn/40 bg-warn/10 px-3 py-2.5">
      {shown.map((kind) => (
        <div key={kind} className="mb-1.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-text">
            <span className="flex-none text-warn">
              <WarningIcon />
            </span>
            {TITLES[kind]}
          </div>
          <p className="m-0 mt-0.5 text-xs text-neutral-800">{explanation(kind, resources)}</p>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-neutral-700">
        <span>Hide:</span>
        {CHOICES.map(({ choice, label }) => (
          <button
            key={choice}
            type="button"
            onClick={() => hide(choice)}
            className="cursor-pointer text-neutral-800 underline decoration-neutral-400 underline-offset-2 hover:text-text"
          >
            {label}
          </button>
        ))}
      </div>
    </section>
  );
}

function WarningIcon({ size = 13 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M12 3l10 18H2zM12 10v5M12 18h.01" />
    </svg>
  );
}
