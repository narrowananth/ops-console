import {
  filterLicenses,
  LICENSE_BUNDLE_LABEL,
  THIRD_PARTY_LICENSES_PATH,
  type ThirdPartyLicense,
  thirdPartyLicenseManifestSchema,
} from '@ops-console/shared';
import { useQuery } from '@tanstack/react-query';
import { useDeferredValue, useState } from 'react';
import { Section } from '../app/page';
import { Button } from '../components/ui/button';
import { Empty } from '../components/ui/empty';
import { SearchField } from '../workspace/list-parts';

/** How long the list may take to load before the page says it could not. */
export const LICENSES_TIMEOUT_MS = 10_000;

async function readLicenses() {
  const response = await fetch(THIRD_PARTY_LICENSES_PATH, { signal: AbortSignal.timeout(LICENSES_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`the list answered ${response.status}`);
  return thirdPartyLicenseManifestSchema.parse(await response.json());
}

/**
 * Settings › Open-source licenses: every package the console ships, with its version, license, the parts that ship it,
 * a link to its source and its notice, searchable by name, version or license.
 */
export function LicensesPane() {
  const list = useQuery({
    queryKey: ['third-party-licenses'],
    queryFn: readLicenses,
    retry: false,
    staleTime: Infinity,
  });
  const [q, setQ] = useState('');
  const needle = useDeferredValue(q);
  return (
    <Section
      title="Open-source licenses"
      sub="The open-source packages Ops Console ships, and the notices their licenses ask it to show."
      aside={
        list.isSuccess && (
          <div className="w-60">
            <SearchField
              label="Search licenses"
              value={q}
              placeholder="Search name, version, license"
              onChange={setQ}
            />
          </div>
        )
      }
    >
      {list.isPending ? (
        <Empty>Reading the license list…</Empty>
      ) : list.isError ? (
        <div role="alert" className="flex items-center gap-3 px-1 text-xs text-neutral-700">
          <span className="flex-1">Could not read the license list: {list.error.message}.</span>
          <Button onClick={() => void list.refetch()} disabled={list.isFetching}>
            Try again
          </Button>
        </div>
      ) : (
        <LicenseList entries={list.data.entries} query={needle} />
      )}
    </Section>
  );
}

function LicenseList({ entries, query }: { entries: ThirdPartyLicense[]; query: string }) {
  const shown = filterLicenses(entries, query);
  const needle = query.trim();
  return (
    <>
      <p className="m-0 px-1 pb-2 text-[11px] text-neutral-600" aria-live="polite">
        {needle ? `${shown.length} of ${entries.length}` : entries.length}{' '}
        {entries.length === 1 ? 'package' : 'packages'}
        {needle ? ` matching “${needle}”` : ''}
      </p>
      {shown.length === 0 ? (
        <p className="m-0 px-1 py-2 text-xs text-neutral-700">No package matches “{needle}”.</p>
      ) : (
        <ul
          aria-label="Packages"
          className="m-0 list-none divide-y divide-line rounded-lg border border-line bg-card p-0"
        >
          {shown.map((entry) => (
            <LicenseRow key={`${entry.name}@${entry.version}`} entry={entry} />
          ))}
        </ul>
      )}
    </>
  );
}

function LicenseRow({ entry }: { entry: ThirdPartyLicense }) {
  const [open, setOpen] = useState(false);
  return (
    <li aria-label={entry.name} className="px-4 py-2.5">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="m-0 truncate text-[13px] font-semibold">
            {entry.name} <span className="font-normal text-neutral-700">{entry.version}</span>
          </p>
          <p className="m-0 text-[11px] text-neutral-700">
            {entry.license} · {entry.bundles.map((bundle) => LICENSE_BUNDLE_LABEL[bundle]).join(', ')}
          </p>
        </div>
        {entry.source_url && (
          <a
            className="text-xs font-semibold"
            href={entry.source_url}
            target="_blank"
            rel="noreferrer"
            aria-label={`Source of ${entry.name}`}
          >
            Source
          </a>
        )}
        <Button
          variant="plain"
          className="px-2! py-1! text-xs!"
          aria-expanded={open}
          onClick={() => setOpen((now) => !now)}
        >
          {open ? 'Hide notice' : 'Notice'}
        </Button>
      </div>
      {open && (
        <pre className="mt-2 mb-0 max-h-80 overflow-auto rounded-md bg-surface p-3 text-[11px] whitespace-pre-wrap">
          {entry.notice || `${entry.name} ships no license file. Its package declares ${entry.license}.`}
        </pre>
      )}
    </li>
  );
}
