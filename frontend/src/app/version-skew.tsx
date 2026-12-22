import { z } from 'zod';
import { buttonClasses } from '../components/ui/button';
import { useHealth } from '../lib/queries';
import { useStored } from '../lib/remember';

/**
 * The version notice (t3code `versionSkew`): a page built as one version talking to a daemon on another, as a Custom
 * frontend in the desktop app, a page the browser kept from before an update, or a paired device's old tab. The two
 * may not agree on what the API says, so the page says so and names the way to match them.
 */

export type VersionSkew = { page: string; daemon: string; daemonNewer: boolean };

/** Numbers of `1.2.3-beta+build`, the build part and pre-release left out. */
const core = (version: string) =>
  version
    .replace(/[-+].*$/, '')
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0);

/** Whether `a` is a newer release than `b`; equal cores compare as text, so two builds of one version still differ. */
function newer(a: string, b: string): boolean {
  const [x, y] = [core(a), core(b)];
  for (let at = 0; at < Math.max(x.length, y.length); at++) {
    const diff = (x[at] ?? 0) - (y[at] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return a > b;
}

/** `v1.2.3`, or a checkout's `dev` as it is. */
const named = (version: string) => (/^\d/.test(version) ? `v${version}` : version);

/** How the page and the daemon differ; null when they match or one is unknown. */
export function versionSkew(page: string | undefined, daemon: string | undefined): VersionSkew | null {
  const [p, d] = [page?.trim(), daemon?.trim()];
  if (!p || !d || p === d) return null;
  return { page: p, daemon: d, daemonNewer: newer(d, p) };
}

const dismissedSchema = z.array(z.string());
const NONE: string[] = [];

/** Above every page while the page and the daemon run different versions. Closing it hides that pair for good. */
export function VersionSkewNotice() {
  const daemon = useHealth().data?.data.version;
  const skew = versionSkew(__PAGE_VERSION__, daemon);
  const [dismissed, setDismissed] = useStored('version-skew-dismissed', dismissedSchema, NONE);
  if (!skew) return null;
  const pair = `${skew.page}:${skew.daemon}`;
  if (dismissed.includes(pair)) return null;
  return (
    <section
      aria-label="Version mismatch"
      className="flex flex-none items-center gap-2.5 border-accent-300 border-b bg-accent-100 px-6 py-2.5 text-accent-900 text-xs"
    >
      <span aria-hidden className="flex-none">
        ◐
      </span>
      <div className="min-w-0 flex-1">
        <span className="font-semibold">
          This page is {named(skew.page)}; the daemon runs {named(skew.daemon)}.
        </span>{' '}
        {skew.daemonNewer ? (
          'Reload to load the page that matches it.'
        ) : (
          <>
            Update the daemon with <code>ops-console update</code> so both match.
          </>
        )}
      </div>
      {skew.daemonNewer && (
        <button
          type="button"
          onClick={() => window.location.reload()}
          className={buttonClasses({ className: 'flex-none px-3 py-1.25 text-xs text-text' })}
        >
          Reload
        </button>
      )}
      <button
        type="button"
        aria-label="Close"
        title="Hides it for these two versions"
        className="cursor-pointer border-0 bg-transparent p-0 text-sm leading-none text-accent-900"
        onClick={() => setDismissed([...dismissed, pair])}
      >
        ×
      </button>
    </section>
  );
}
