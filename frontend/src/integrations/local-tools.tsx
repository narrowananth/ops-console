import { FoundSource, type LocalTool, type LocalToolId } from '@ops-console/shared';
import { BrandIcon } from '../components/ui/brand-icon';
import type { BrandSlug } from '../components/ui/brands';
import { Button, Spinner } from '../components/ui/button';
import { CodeBlock } from '../components/ui/code-block';
import { useFoundDatabases, useInstallLocalTools, useLocalTools, useRefreshLocalTools } from '../lib/queries';
import { GroupHeader } from './group-header';

/** Each program's own mark; a program with none gets the plain terminal tile. */
const TOOL_BRAND: Record<LocalToolId, BrandSlug> = {
  docker: 'docker',
  kubectl: 'kubernetes',
  helm: 'helm',
  terraform: 'terraform',
  tofu: 'opentofu',
  aws: 'aws',
  gcloud: 'googlecloud',
  az: 'azure',
  nginx: 'nginx',
  pup: 'datadog',
  gh: 'github',
  'github-mcp-server': 'github',
  glab: 'gitlab',
  bkt: 'bitbucket',
  slashdocs: 'slashdocs',
  uvx: 'uv',
  npx: 'nodejs',
  brew: 'homebrew',
  'cursor-agent': 'cursor',
  tailscale: 'tailscale',
};

function ToolIcon({ tool }: { tool: LocalTool }) {
  return <BrandIcon brand={TOOL_BRAND[tool.id]} size="sm" />;
}

function InstallButton({ tool, disabled, onInstall }: { tool: LocalTool; disabled: boolean; onInstall: () => void }) {
  const retry = tool.install_failed;
  return (
    <Button
      className="ml-auto px-3 py-1 text-xs"
      aria-label={retry ? `Try again to install ${tool.name}` : `Install ${tool.name}`}
      disabled={disabled}
      onClick={onInstall}
    >
      {retry ? 'Try again' : 'Install'}
    </Button>
  );
}

/** The installer's last lines, while it installs the program or after its install failed. */
export function InstallOutput({ tool }: { tool: LocalTool }) {
  if (tool.output.length === 0) return null;
  return (
    <pre
      role="log"
      aria-label={`${tool.name} install output`}
      className="m-0 max-h-32 basis-full overflow-auto rounded bg-neutral-200/60 px-2 py-1 font-mono text-[10.5px] whitespace-pre-wrap break-all text-neutral-700"
    >
      {tool.output.join('\n')}
    </pre>
  );
}

/** The vendor's commands for this OS, each with a Copy button, for the operator to run in a terminal. */
export function Commands({ tool }: { tool: LocalTool }) {
  return (
    <ul aria-label={`Commands that install ${tool.name}`} className="m-0 flex list-none flex-col gap-1.5 p-0">
      {tool.commands.map((one) => (
        <li key={one.label + one.command} className="flex flex-col gap-0.5">
          <span className="text-[11px] text-neutral-700">{one.label}</span>
          <CodeBlock
            text={one.command}
            tone="light"
            className="m-0 max-h-40 overflow-auto rounded bg-neutral-200/60 px-2 py-1 font-mono text-[10.5px] whitespace-pre-wrap break-all text-neutral-800"
          />
        </li>
      ))}
    </ul>
  );
}

/** How to install a missing program by hand: shown open when the console cannot, folded beside its Install button. */
function RunItYourself({ tool }: { tool: LocalTool }) {
  if (tool.commands.length === 0) return null;
  if (!tool.installable) {
    return (
      <div className="basis-full">
        <Commands tool={tool} />
      </div>
    );
  }
  return (
    <details className="basis-full text-xs text-neutral-700">
      <summary className="cursor-pointer">Or run it yourself</summary>
      <div className="pt-1.5">
        <Commands tool={tool} />
      </div>
    </details>
  );
}

function Status({ tool, busy, onInstall }: { tool: LocalTool; busy: boolean; onInstall: () => void }) {
  if (tool.queued) {
    return (
      <Button className="ml-auto px-3 py-1 text-xs" aria-label={`${tool.name} queued to install`} disabled>
        Queued
      </Button>
    );
  }
  if (tool.installing) {
    return (
      <>
        <Button className="ml-auto px-3 py-1 text-xs" aria-label={`Installing ${tool.name}`} disabled>
          <Spinner />
          Installing…
        </Button>
        <InstallOutput tool={tool} />
      </>
    );
  }
  if (!tool.found) {
    return (
      <>
        <span className={`text-xs ${tool.install_failed ? 'text-warn' : 'text-neutral-700'}`}>
          {tool.install_failed ? tool.detail : 'Not installed'}
        </span>
        {tool.installable ? (
          <InstallButton tool={tool} disabled={busy} onInstall={onInstall} />
        ) : (
          tool.hint && <span className="basis-full text-xs text-neutral-700">{tool.hint}</span>
        )}
        <RunItYourself tool={tool} />
        <InstallOutput tool={tool} />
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
              className={`flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs ${
                item.note === 'current'
                  ? 'border-accent/45 bg-accent-100 text-accent-700'
                  : 'border-line bg-neutral-200/60 text-neutral-700'
              }`}
            >
              <span>
                {item.name}
                {item.note && ` (${item.note})`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function ToolTile({ tool, busy, onInstall }: { tool: LocalTool; busy: boolean; onInstall: () => void }) {
  return (
    <li
      // A Connector program has no name of its own for assistive tools: its card on this page is found by a name such as
      // GitHub, which "GitHub CLI" would match as well.
      aria-label={tool.kind === 'tool' ? tool.name : undefined}
      className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-line bg-card px-3 py-2.5"
    >
      <div className="flex items-center gap-2.5">
        <ToolIcon tool={tool} />
        <span className="min-w-0 truncate font-heading text-sm font-semibold text-text">{tool.name}</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <Status tool={tool} busy={busy} onInstall={onInstall} />
      </div>
      {tool.used_by.length > 0 && <p className="m-0 text-xs text-neutral-700">Used by {tool.used_by.join(', ')}</p>}
    </li>
  );
}

/** Under the tiles: Docker runs and its containers hold databases the agent can set up as Connections. */
function DockerFound({ tools }: { tools: LocalTool[] }) {
  const found = useFoundDatabases();
  const docker = tools.find((tool) => tool.id === 'docker');
  const count = (found.data?.data ?? []).filter((one) => one.source === FoundSource.Docker && !one.ignored).length;
  if (!docker?.found || docker.detail || count === 0) return null;
  return (
    <p className="m-0 mt-2.5 rounded-lg bg-neutral-200/60 px-3 py-2 text-xs text-neutral-700">
      Docker is running and <strong className="text-text">{count}</strong> database{count === 1 ? ' was' : 's were'}{' '}
      found in its containers. Ask the agent in any Session to set{' '}
      {count === 1 ? 'it up as a Connection' : 'them up as Connections'}.
    </p>
  );
}

/** Reads, syncs and installs the programs of one group, so the two sections on the page act alike. */
function useProgramGroup(kind: LocalTool['kind']) {
  const tools = useLocalTools();
  const refresh = useRefreshLocalTools();
  const install = useInstallLocalTools();
  const all = tools.data ?? [];
  const group = all.filter((tool) => tool.kind === kind);
  // Only what the console can install on this OS: the rest say where to get them instead.
  const missing = group.filter((tool) => !tool.found && tool.installable && !tool.installing && !tool.queued);
  // A request while an install runs queues behind it, so only the request in flight holds the buttons.
  const busy = install.isPending;
  return { tools, refresh, install, all, group, missing, busy };
}

function SectionButtons({ state }: { state: ReturnType<typeof useProgramGroup> }) {
  const { refresh, install, missing, busy } = state;
  return (
    <>
      <Button className="px-3 py-1 text-xs" disabled={refresh.isPending} onClick={() => refresh.mutate()}>
        {refresh.isPending && <Spinner />}
        Sync
      </Button>
      {missing.length > 0 && !busy && (
        <Button className="px-3 py-1 text-xs" onClick={() => install.mutate({ ids: missing.map((tool) => tool.id) })}>
          Install {missing.length} missing
        </Button>
      )}
    </>
  );
}

function SectionMessages({ state }: { state: ReturnType<typeof useProgramGroup> }) {
  const { refresh, install } = state;
  return (
    <>
      {refresh.isError && <p className="m-0 pb-2 text-xs text-warn">Could not sync: {refresh.error.message}</p>}
      {install.isError && <p className="m-0 pb-2 text-xs text-warn">Could not install: {install.error.message}</p>}
    </>
  );
}

/** On this machine: the command line tools this machine has, each with what it reports, or an Install button when it is missing. */
export function LocalTools() {
  const state = useProgramGroup('tool');
  const { tools, install, group, busy } = state;
  return (
    <section aria-label="On this machine">
      <GroupHeader title="On this machine" sub="Programs already on this machine. Nothing to sign in to.">
        <SectionButtons state={state} />
      </GroupHeader>
      <SectionMessages state={state} />
      {tools.isPending ? (
        <p className="m-0 text-[13px] text-neutral-700">Reading…</p>
      ) : tools.isError ? (
        <p className="m-0 text-[13px] text-neutral-700">Could not read: {tools.error.message}</p>
      ) : (
        <>
          <ul
            aria-label="On this machine"
            className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-2.5 p-0"
          >
            {group.map((tool) => (
              <ToolTile key={tool.id} tool={tool} busy={busy} onInstall={() => install.mutate({ ids: [tool.id] })} />
            ))}
          </ul>
          <DockerFound tools={tools.data} />
        </>
      )}
    </section>
  );
}

/** Used by Connectors: the programs a Connector runs, or installs with, with the Connectors that use each. */
export function ConnectorPrograms() {
  const state = useProgramGroup('connector');
  const { tools, install, group, busy } = state;
  // A daemon from before Connector programs lists none: there is nothing to show.
  if (!tools.isSuccess || group.length === 0) return null;
  return (
    <section aria-label="Used by Connectors">
      <GroupHeader title="Used by Connectors" sub="Programs a Connector runs, or installs with.">
        <SectionButtons state={state} />
      </GroupHeader>
      <SectionMessages state={state} />
      <ul
        aria-label="Programs Connectors use"
        className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-2.5 p-0"
      >
        {group.map((tool) => (
          <ToolTile key={tool.id} tool={tool} busy={busy} onInstall={() => install.mutate({ ids: [tool.id] })} />
        ))}
      </ul>
    </section>
  );
}
