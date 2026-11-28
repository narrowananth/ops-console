import type { LocalTool, LocalToolId } from '@ops-console/shared';
import { BrandIcon } from '../components/ui/brand-icon';
import type { BrandSlug } from '../components/ui/brands';
import { Button, Spinner } from '../components/ui/button';
import { useInstallLocalTools, useLocalTools, useRefreshLocalTools } from '../lib/queries';

/** Tools with a brand mark; the rest get the neutral terminal tile. */
const TOOL_BRAND: Partial<Record<LocalToolId, BrandSlug>> = {
  docker: 'docker',
  kubectl: 'kubernetes',
  gcloud: 'googlecloud',
};

function ToolIcon({ tool }: { tool: LocalTool }) {
  const brand = TOOL_BRAND[tool.id];
  if (brand) return <BrandIcon brand={brand} size="sm" />;
  return (
    <span className="inline-flex size-6 flex-none items-center justify-center rounded-md bg-neutral-200 p-1 text-neutral-700">
      <svg viewBox="0 0 24 24" className="size-full" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
        <path d="m5 8 5 4-5 4M13 17h6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

function InstallButton({ tool, disabled, onInstall }: { tool: LocalTool; disabled: boolean; onInstall: () => void }) {
  return (
    <Button
      className="ml-auto px-3 py-1 text-xs"
      aria-label={`Install ${tool.name}`}
      disabled={disabled}
      onClick={onInstall}
    >
      Install
    </Button>
  );
}

function Status({ tool, busy, onInstall }: { tool: LocalTool; busy: boolean; onInstall: () => void }) {
  if (tool.installing) {
    return (
      <>
        <span className="flex items-center gap-1.5 text-xs text-neutral-700">
          <Spinner />
          Installing…
        </span>
        <InstallButton tool={tool} disabled onInstall={onInstall} />
      </>
    );
  }
  if (!tool.found) {
    const failed = tool.detail?.startsWith('install failed') ?? false;
    return (
      <>
        <span className={`text-xs ${failed ? 'text-warn' : 'text-neutral-700'}`}>
          {failed ? tool.detail : 'Not installed'}
        </span>
        <InstallButton tool={tool} disabled={busy} onInstall={onInstall} />
      </>
    );
  }
  // The current item first.
  const items = [...tool.items].sort((a, b) => Number(b.note === 'current') - Number(a.note === 'current'));
  return (
    <>
      <span className="text-xs text-neutral-700">{tool.version ?? 'version unknown'}</span>
      {tool.detail && <span className="text-xs text-neutral-700">{tool.detail}</span>}
      {items.length > 0 && (
        <ul aria-label={`${tool.name} items`} className="m-0 flex list-none flex-wrap gap-1.5 p-0">
          {items.map((item) => (
            <li
              key={item.name}
              className={`rounded-full border px-2 py-0.5 text-xs ${
                item.note === 'current'
                  ? 'border-accent/45 bg-accent-100 text-accent-700'
                  : 'border-line bg-neutral-200/60 text-neutral-700'
              }`}
            >
              {item.name}
              {item.note && ` (${item.note})`}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function ToolRow({ tool, busy, onInstall }: { tool: LocalTool; busy: boolean; onInstall: () => void }) {
  return (
    <li aria-label={tool.name} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg px-3 py-2.5">
      <ToolIcon tool={tool} />
      <span className="min-w-24 font-heading text-sm font-semibold text-text">{tool.name}</span>
      <Status tool={tool} busy={busy} onInstall={onInstall} />
    </li>
  );
}

/** On this Mac: the command line tools the Mac has, each with what it reports, or an Install button when it is missing. */
export function LocalTools() {
  const tools = useLocalTools();
  const refresh = useRefreshLocalTools();
  const install = useInstallLocalTools();
  const list = tools.data ?? [];
  const missing = list.filter((tool) => !tool.found);
  const busy = install.isPending || list.some((tool) => tool.installing);
  return (
    <section aria-label="On this Mac" className="mt-4 overflow-hidden rounded-xl border border-line bg-card shadow-sm">
      <div className="flex flex-wrap items-center gap-3 px-4 pt-3.5 pb-1">
        <h2 className="m-0 font-heading text-sm font-semibold text-text">On this Mac</h2>
        <Button className="px-3 py-1 text-xs" disabled={refresh.isPending} onClick={() => refresh.mutate()}>
          {refresh.isPending && <Spinner />}
          Sync
        </Button>
        {missing.length > 0 && !busy && (
          <Button className="px-3 py-1 text-xs" onClick={() => install.mutate({ ids: missing.map((tool) => tool.id) })}>
            Install {missing.length} missing
          </Button>
        )}
      </div>
      {refresh.isError && <p className="m-0 px-4 pt-1 text-xs text-warn">Could not sync: {refresh.error.message}</p>}
      {install.isError && <p className="m-0 px-4 pt-1 text-xs text-warn">Could not install: {install.error.message}</p>}
      {tools.isPending ? (
        <p className="m-0 px-4 py-3 text-[13px] text-neutral-700">Reading…</p>
      ) : tools.isError ? (
        <p className="m-0 px-4 py-3 text-[13px] text-neutral-700">Could not read: {tools.error.message}</p>
      ) : (
        <ul aria-label="On this Mac" className="m-0 flex list-none flex-col gap-0.5 p-1.5">
          {tools.data.map((tool) => (
            <ToolRow key={tool.id} tool={tool} busy={busy} onInstall={() => install.mutate({ ids: [tool.id] })} />
          ))}
        </ul>
      )}
    </section>
  );
}
