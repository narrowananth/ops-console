import type { LocalTool } from '@ops-console/shared';
import { Button, Spinner } from '../components/ui/button';
import { useLocalTools, useRefreshLocalTools } from '../lib/queries';

function ToolRow({ tool }: { tool: LocalTool }) {
  // The current item first.
  const items = [...tool.items].sort((a, b) => Number(b.note === 'current') - Number(a.note === 'current'));
  return (
    <li
      aria-label={tool.name}
      className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg px-3 py-2.5 ${tool.found ? '' : 'opacity-60'}`}
    >
      <span className="min-w-24 font-heading text-sm font-semibold text-text">{tool.name}</span>
      <span className="text-xs text-neutral-700">{tool.found ? (tool.version ?? 'version unknown') : 'not found'}</span>
      {tool.found && tool.detail && <span className="text-xs text-neutral-700">{tool.detail}</span>}
      {tool.found && items.length > 0 && (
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
    </li>
  );
}

/** On this Mac: the command line tools the Mac already has set up, with what each one reports. */
export function LocalTools() {
  const tools = useLocalTools();
  const refresh = useRefreshLocalTools();
  return (
    <section aria-label="On this Mac" className="mt-4 overflow-hidden rounded-xl border border-line bg-card shadow-sm">
      <div className="flex items-center gap-3 px-4 pt-3.5 pb-1">
        <h2 className="m-0 font-heading text-sm font-semibold text-text">On this Mac</h2>
        <Button className="px-3 py-1 text-xs" disabled={refresh.isPending} onClick={() => refresh.mutate()}>
          {refresh.isPending && <Spinner />}
          Refresh
        </Button>
        {refresh.isError && <span className="text-xs text-accent-700">Could not refresh: {refresh.error.message}</span>}
      </div>
      {tools.isPending ? (
        <p className="m-0 px-4 py-3 text-[13px] text-neutral-700">Reading…</p>
      ) : tools.isError ? (
        <p className="m-0 px-4 py-3 text-[13px] text-neutral-700">Could not read: {tools.error.message}</p>
      ) : (
        <ul aria-label="On this Mac" className="m-0 flex list-none flex-col gap-0.5 p-1.5">
          {tools.data.map((tool) => (
            <ToolRow key={tool.id} tool={tool} />
          ))}
        </ul>
      )}
    </section>
  );
}
