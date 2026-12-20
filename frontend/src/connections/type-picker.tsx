import {
  CATEGORY_LABELS,
  CONNECTION_CATALOG,
  ConnectionCategory,
  type ConnectionType,
  importConnectionUrl,
  ServerInstall,
} from '@ops-console/shared';
import { useState } from 'react';
import { BrandIcon, connectionBrand } from '../components/ui/brand-icon';
import { Button } from '../components/ui/button';
import type { Prefill } from './connection-form';
import { matches, toDrafts } from './fields';
import { useConnectionTypes } from './queries';

const BADGES: Record<ServerInstall, { text: string; tone: string }> = {
  [ServerInstall.Installed]: { text: 'Installed', tone: 'text-neutral-700' },
  [ServerInstall.Missing]: { text: 'Install', tone: 'text-accent-700' },
  [ServerInstall.Installing]: { text: 'Installing…', tone: 'text-accent-700' },
  [ServerInstall.Failed]: { text: 'Install failed', tone: 'text-accent-700 font-semibold' },
  [ServerInstall.None]: { text: 'No server', tone: 'text-neutral-700' },
};

type Pick = { type: ConnectionType; prefill?: Prefill };

/**
 * The New Connection picker: Categories with counts on the left, a search, Import from URL, and the grid of types with
 * each one's Server install state.
 */
export function TypePicker({ onPick }: { onPick: (pick: Pick) => void }) {
  const states = useConnectionTypes().data;
  const [category, setCategory] = useState<ConnectionCategory | 'all'>('all');
  const [search, setSearch] = useState('');
  const [url, setUrl] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const needle = search.trim().toLowerCase();
  const found = CONNECTION_CATALOG.filter(
    (entry) =>
      (category === 'all' || entry.category === category) &&
      matches(needle, entry.name, entry.description, CATEGORY_LABELS[entry.category], entry.id),
  );
  const count = (one: ConnectionCategory) => CONNECTION_CATALOG.filter((entry) => entry.category === one).length;

  const importUrl = () => {
    const read = importConnectionUrl(url);
    if ('error' in read) {
      setUrlError(read.error);
      return;
    }
    setUrlError(null);
    onPick({ type: read.type, prefill: { drafts: toDrafts(read.config), secret: read.secret } });
  };

  return (
    <div className="flex min-h-0 flex-1">
      <nav aria-label="Categories" className="flex w-52 flex-none flex-col gap-0.5 border-r border-line p-3">
        {(['all', ...Object.values(ConnectionCategory)] as const).map((one) => (
          <button
            key={one}
            type="button"
            aria-pressed={category === one}
            onClick={() => setCategory(one)}
            className={`flex items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[13px] ${
              category === one ? 'bg-card font-semibold shadow-sm' : 'hover:bg-text/6'
            }`}
          >
            {one === 'all' ? 'All' : CATEGORY_LABELS[one]}
            <span className="font-mono text-[11px] text-neutral-700">
              {one === 'all' ? CONNECTION_CATALOG.length : count(one)}
            </span>
          </button>
        ))}
      </nav>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        <input
          type="search"
          aria-label="Search types"
          placeholder="Search databases"
          className="w-full rounded-md border border-divider bg-card px-2.5 py-1.5 text-[13px]"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <form
          className="flex flex-col gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            importUrl();
          }}
        >
          <label htmlFor="import-url" className="text-xs font-semibold">
            Import from URL
          </label>
          <div className="flex gap-2">
            <input
              id="import-url"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="postgres://user:password@host:5432/database"
              className="min-w-0 flex-1 rounded-md border border-divider bg-card px-2 py-1.5 font-mono text-[13px]"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
            />
            <Button type="submit" className="px-3 py-1.5 text-xs" disabled={url.trim() === ''}>
              Import
            </Button>
          </div>
          {urlError && (
            <p role="alert" className="m-0 text-xs text-accent-700">
              {urlError}
            </p>
          )}
        </form>
        {found.length === 0 ? (
          <p className="m-0 text-[13px] text-neutral-700">
            {category !== 'all' && count(category) === 0
              ? `No ${CATEGORY_LABELS[category]} types yet.`
              : 'No type matches the search.'}
          </p>
        ) : (
          <ul aria-label="Connection types" className="m-0 grid list-none grid-cols-2 gap-2 p-0">
            {found.map((entry) => {
              const install = states?.find((one) => one.id === entry.id)?.install;
              const badge = install ? BADGES[install] : null;
              return (
                <li key={entry.id}>
                  <button
                    type="button"
                    onClick={() => onPick({ type: entry.id })}
                    className="flex w-full items-center gap-2.5 rounded-lg border border-line bg-card px-3 py-2.5 text-left hover:shadow-sm"
                  >
                    <BrandIcon brand={connectionBrand(entry.id)} size="md" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-semibold">{entry.name}</span>
                      <span className="block truncate text-xs text-neutral-700">{entry.description}</span>
                    </span>
                    {badge && <span className={`text-[11px] whitespace-nowrap ${badge.tone}`}>{badge.text}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
