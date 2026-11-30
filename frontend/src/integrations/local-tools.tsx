import { FoundSource, type KubeContextProd, type LocalTool, type LocalToolId } from '@ops-console/shared';
import { Link } from 'react-router-dom';
import { BrandIcon, TerminalTile } from '../components/ui/brand-icon';
import type { BrandSlug } from '../components/ui/brands';
import { Button, Spinner } from '../components/ui/button';
import { ProdTag } from '../devtools/connection-row';
import {
  useFoundDatabases,
  useInstallLocalTools,
  useLocalTools,
  useMarkKubeContext,
  useRefreshLocalTools,
} from '../lib/queries';
import { GroupHeader } from './group-header';

/** Each program's own mark; a program with none gets the plain terminal tile. */
const TOOL_BRAND: Record<LocalToolId, BrandSlug | null> = {
  docker: 'docker',
  kubectl: 'kubernetes',
  helm: 'helm',
  terraform: 'terraform',
  tofu: 'opentofu',
  aws: 'aws',
  gcloud: 'googlecloud',
  az: 'azure',
  pup: 'datadog',
  gh: 'github',
  'github-mcp-server': 'github',
  glab: 'gitlab',
  bkt: 'bitbucket',
  slashdocs: 'slashdocs',
  uvx: null,
  npx: null,
  brew: null,
};

function ToolIcon({ tool }: { tool: LocalTool }) {
  const brand = TOOL_BRAND[tool.id];
  return brand ? <BrandIcon brand={brand} size="sm" /> : <TerminalTile size="sm" />;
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

const PROD_CONTEXT_TIP = 'A PROD context: a kubectl or helm command that changes it always asks, even in full access.';

/** A kube context's PROD switch: the red tag when on, a faint one to turn it on when off. */
function ProdToggle({
  context,
  prod,
  onMark,
}: {
  context: string;
  prod: boolean;
  onMark: (change: KubeContextProd) => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={prod}
      aria-label={`${prod ? 'Unmark' : 'Mark'} ${context} as PROD`}
      className="cursor-pointer border-0 bg-transparent p-0"
      onClick={() => onMark({ context, prod: !prod })}
    >
      {prod ? (
        <ProdTag title={PROD_CONTEXT_TIP} />
      ) : (
        <span
          title="Mark this context PROD"
          className="text-xs font-semibold text-neutral-700/60 hover:text-accent-700"
        >
          PROD
        </span>
      )}
    </button>
  );
}

function Status({
  tool,
  busy,
  onInstall,
  onMark,
}: {
  tool: LocalTool;
  busy: boolean;
  onInstall: () => void;
  onMark: (change: KubeContextProd) => void;
}) {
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
        {tool.installable ? (
          <InstallButton tool={tool} disabled={busy} onInstall={onInstall} />
        ) : (
          tool.hint && <span className="basis-full text-xs text-neutral-700">{tool.hint}</span>
        )}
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
              {tool.id === 'kubectl' && <ProdToggle context={item.name} prod={item.prod} onMark={onMark} />}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function ToolTile({
  tool,
  busy,
  onInstall,
  onMark,
}: {
  tool: LocalTool;
  busy: boolean;
  onInstall: () => void;
  onMark: (change: KubeContextProd) => void;
}) {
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
        <Status tool={tool} busy={busy} onInstall={onInstall} onMark={onMark} />
      </div>
      {tool.used_by.length > 0 && <p className="m-0 text-xs text-neutral-700">Used by {tool.used_by.join(', ')}</p>}
    </li>
  );
}

/** Under the tiles: Docker runs and its containers hold databases the Connections page offers to add. */
function DockerFound({ tools }: { tools: LocalTool[] }) {
  const found = useFoundDatabases();
  const docker = tools.find((tool) => tool.id === 'docker');
  const count = (found.data?.data ?? []).filter((one) => one.source === FoundSource.Docker && !one.ignored).length;
  if (!docker?.found || docker.detail || count === 0) return null;
  return (
    <p className="m-0 mt-2.5 rounded-lg bg-neutral-200/60 px-3 py-2 text-xs text-neutral-700">
      Docker is running and <strong className="text-text">{count}</strong> database{count === 1 ? ' was' : 's were'}{' '}
      found in its containers.{' '}
      <Link to="/connections" className="font-semibold text-accent-700">
        Review {count === 1 ? 'it' : 'them'} in Connections
      </Link>
    </p>
  );
}

/** On this Mac: the command line tools the Mac has, each with what it reports, or an Install button when it is missing. */
export function LocalTools() {
  const tools = useLocalTools();
  const refresh = useRefreshLocalTools();
  const install = useInstallLocalTools();
  const mark = useMarkKubeContext();
  const list = tools.data ?? [];
  const localTools = list.filter((tool) => tool.kind === 'tool');
  const programs = list.filter((tool) => tool.kind === 'connector');
  // Only what the console can install: pup, bkt, slashdocs, Node and Homebrew say where to get them instead.
  const missing = list.filter((tool) => !tool.found && tool.installable);
  const busy = install.isPending || list.some((tool) => tool.installing);
  return (
    <section aria-label="On this Mac">
      <GroupHeader title="On this Mac" sub="Programs already on your Mac. Nothing to sign in to.">
        <Button className="px-3 py-1 text-xs" disabled={refresh.isPending} onClick={() => refresh.mutate()}>
          {refresh.isPending && <Spinner />}
          Sync
        </Button>
        {missing.length > 0 && !busy && (
          <Button className="px-3 py-1 text-xs" onClick={() => install.mutate({ ids: missing.map((tool) => tool.id) })}>
            Install {missing.length} missing
          </Button>
        )}
      </GroupHeader>
      {refresh.isError && <p className="m-0 pb-2 text-xs text-warn">Could not sync: {refresh.error.message}</p>}
      {install.isError && <p className="m-0 pb-2 text-xs text-warn">Could not install: {install.error.message}</p>}
      {mark.isError && <p className="m-0 pb-2 text-xs text-warn">Could not mark the context: {mark.error.message}</p>}
      {tools.isPending ? (
        <p className="m-0 text-[13px] text-neutral-700">Reading…</p>
      ) : tools.isError ? (
        <p className="m-0 text-[13px] text-neutral-700">Could not read: {tools.error.message}</p>
      ) : (
        <>
          <ul
            aria-label="On this Mac"
            className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-2.5 p-0"
          >
            {localTools.map((tool) => (
              <ToolTile
                key={tool.id}
                tool={tool}
                busy={busy}
                onInstall={() => install.mutate({ ids: [tool.id] })}
                onMark={mark.mutate}
              />
            ))}
          </ul>
          <DockerFound tools={tools.data} />
          {programs.length > 0 && (
            <div className="mt-6 flex flex-col gap-3">
              <p className="m-0 text-xs text-neutral-700">
                <strong className="text-[13px] text-text">Used by Connectors</strong>
                <span className="ml-2">Programs a Connector runs, or installs with.</span>
              </p>
              <ul
                aria-label="Programs Connectors use"
                className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-2.5 p-0"
              >
                {programs.map((tool) => (
                  <ToolTile
                    key={tool.id}
                    tool={tool}
                    busy={busy}
                    onInstall={() => install.mutate({ ids: [tool.id] })}
                    onMark={mark.mutate}
                  />
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}
