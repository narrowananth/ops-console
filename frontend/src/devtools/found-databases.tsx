import type { FoundDatabase } from '@ops-console/shared';
import { FoundSource } from '@ops-console/shared';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { BrandIcon, CONNECTION_BRAND } from '../components/ui/brand-icon';
import { Button } from '../components/ui/button';
import { useNow } from '../components/ui/elapsed';
import { CloseIcon, RestartIcon } from '../components/ui/icons';
import { ago } from '../health/health-parts';
import { useIgnoreFound, useScanFoundDatabases } from '../lib/queries';
import { ascending } from '../lib/sort';
import { TYPE_LABELS } from './fields';

/** A badge for where something runs. */
export function PlaceBadge({ children, tone = 'plain' }: { children: ReactNode; tone?: 'plain' | 'docker' | 'warn' }) {
  const look = {
    plain: 'bg-neutral-200 text-neutral-800',
    docker: 'bg-info/10 text-info',
    warn: 'bg-warn/10 text-warn',
  };
  return (
    <span className={`rounded-full px-2 py-px text-xs font-semibold whitespace-nowrap ${look[tone]}`}>{children}</span>
  );
}

const badgeOf = (found: FoundDatabase) =>
  found.source === FoundSource.Docker ? (
    <PlaceBadge tone="docker">Docker</PlaceBadge>
  ) : (
    <PlaceBadge>Installed</PlaceBadge>
  );

const iconButton =
  'flex size-7 flex-none cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-neutral-700 transition-colors hover:bg-neutral-200 hover:text-text disabled:cursor-default disabled:opacity-50';

/** When the last scan ran, and a small Rescan button. */
export function ScanBar({ scannedAt }: { scannedAt: string | undefined }) {
  const scan = useScanFoundDatabases();
  const now = useNow(scannedAt !== undefined, 30_000);
  return (
    <div className="flex items-center gap-2">
      {scan.isError && (
        <span role="alert" className="text-xs text-accent-700">
          {scan.error.message}
        </span>
      )}
      {scannedAt && (
        <span className="text-xs whitespace-nowrap text-neutral-700">
          Scanned {now - Date.parse(scannedAt) < 10_000 ? 'just now' : ago(now - Date.parse(scannedAt))}
        </span>
      )}
      <button
        type="button"
        aria-label="Rescan this Mac"
        title="Rescan this Mac"
        disabled={scan.isPending}
        onClick={() => scan.mutate()}
        className={iconButton}
      >
        <span className={scan.isPending ? 'flex animate-spin' : 'flex'}>
          <RestartIcon />
        </span>
      </button>
    </div>
  );
}

/** A found database in the Connections grid, beside the Connections: dimmed, with Set up and ✕ Ignore. */
export function FoundCard({ found, onSetUp }: { found: FoundDatabase; onSetUp: () => void }) {
  const { ignore } = useIgnoreFound();
  return (
    <li aria-label={found.name} className="flex flex-col gap-2 rounded-xl border border-line bg-card p-3 shadow-sm">
      <div className="flex items-start gap-3">
        <span className="flex opacity-50">
          <BrandIcon brand={CONNECTION_BRAND[found.type]} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate font-mono text-[13px] font-semibold">{found.name}</div>
          <div className="truncate font-mono text-xs text-neutral-700" title={found.detail}>
            {TYPE_LABELS[found.type]} · {found.host}:{found.port}
          </div>
        </div>
        {badgeOf(found)}
      </div>
      <div className="flex items-center gap-2 text-xs">
        <span className="text-neutral-700">Found · needs a login</span>
        <span className="flex-1" />
        <Button variant="primary" className="px-2.5 py-1 text-xs" onClick={onSetUp}>
          Set up
        </Button>
        <button
          type="button"
          aria-label={`Ignore ${found.name}`}
          title="Ignore"
          disabled={ignore.isPending}
          onClick={() => ignore.mutate(found.key)}
          className={iconButton}
        >
          <CloseIcon />
        </button>
      </div>
      {ignore.error && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          {ignore.error.message}
        </p>
      )}
    </li>
  );
}

/** The end of On this Mac: a quiet "Show N ignored" link that lists them dimmed with Stop ignoring. */
export function IgnoredPart({ ignored }: { ignored: FoundDatabase[] }) {
  const { unignore } = useIgnoreFound();
  const [open, setOpen] = useState(false);
  if (ignored.length === 0) return null;
  return (
    <div className="mt-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="cursor-pointer border-0 bg-transparent p-0 text-xs text-neutral-700 hover:text-accent hover:underline"
      >
        {open ? 'Hide ignored' : `Show ${ignored.length} ignored`}
      </button>
      {open && (
        <ul
          aria-label="Ignored databases"
          className="m-0 mt-2 grid list-none grid-cols-[repeat(auto-fill,minmax(380px,1fr))] gap-3 p-0"
        >
          {ascending(ignored, (item) => item.name).map((item) => (
            <li
              key={item.key}
              aria-label={item.name}
              className="flex items-center gap-3 rounded-xl border border-line bg-card p-3 opacity-60"
            >
              <BrandIcon brand={CONNECTION_BRAND[item.type]} />
              <div className="min-w-0 flex-1">
                <div className="truncate font-mono text-[13px] font-semibold">{item.name}</div>
                <div className="truncate font-mono text-xs text-neutral-700">
                  {TYPE_LABELS[item.type]} · {item.host}:{item.port}
                </div>
              </div>
              {badgeOf(item)}
              <Button
                className="px-2.5 py-1 text-xs"
                disabled={unignore.isPending}
                onClick={() => unignore.mutate(item.key)}
              >
                Stop ignoring
              </Button>
            </li>
          ))}
        </ul>
      )}
      {unignore.error && (
        <p role="alert" className="m-0 mt-2 text-xs text-accent-700">
          {unignore.error.message}
        </p>
      )}
    </div>
  );
}
