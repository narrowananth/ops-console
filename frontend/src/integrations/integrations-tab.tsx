import {
  CheckTarget,
  CONNECTOR_SERVERS,
  type Connector,
  type ConnectorId,
  HealthArea,
  type HealthItem,
  HealthStatus,
  isFailing,
  type McpServer,
  Scope,
} from '@ops-console/shared';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { Button } from '../components/ui/button';
import { Empty } from '../components/ui/empty';
import { HealthBar, useAreaHealth } from '../health/health-parts';
import { useConnectors, useLocalTools, useMcpServers, useSignedInChecks } from '../lib/queries';
import { useAddress } from '../lib/remember';
import { useScopes } from '../lib/remote-queries';
import { ascending } from '../lib/sort';
import { accountsToSignIn } from '../mcp/sign-in-section';
import { ConnectorAction, ConnectorDrawer, ConnectorRow } from './connector';
import { GroupHeader } from './group-header';
import { groupOf, SERVICE_GROUPS } from './groups';
import { ConnectorPrograms, LocalTools } from './local-tools';
import { McpDetail, RowAction, ServerRow } from './mcp-server';

type Open = { kind: 'connector'; id: ConnectorId } | { kind: 'mcp'; name: string } | null;

function parseOpen(value: string | null): Open {
  if (value?.startsWith('connector:'))
    return { kind: 'connector', id: value.slice('connector:'.length) as ConnectorId };
  if (value?.startsWith('mcp:')) return { kind: 'mcp', name: value.slice('mcp:'.length) };
  return null;
}

const ATTENTION = 'attention';
const MAC = 'mac';
const PROGRAMS = 'programs';
const MCP = 'mcp';

const needsAuthOrFailed = (status: HealthStatus) => status === HealthStatus.Auth || status === HealthStatus.Fail;

function Cards({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(340px,1fr))] gap-2.5 p-0">
      {children}
    </ul>
  );
}

function Category({
  label,
  count,
  alert,
  active,
  onPick,
}: {
  label: string;
  count: number | null;
  alert?: boolean;
  active: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={active ? 'true' : undefined}
      onClick={onPick}
      className={`flex w-full cursor-pointer items-center gap-2 border-0 px-2.5 py-1.5 text-left text-[13px] ${
        active ? 'bg-neutral-200 font-semibold text-text' : 'bg-transparent text-neutral-700 hover:bg-neutral-200/70'
      }`}
    >
      <span className="flex-1 truncate">{label}</span>
      {alert && <span aria-hidden className="size-1.5 flex-none rounded-full bg-accent" />}
      {count !== null && <span className="font-mono text-xs text-neutral-700">{count}</span>}
    </button>
  );
}

const categoryLabel = 'mt-3 mb-1 px-2.5 text-xs font-semibold tracking-[0.06em] text-neutral-700 uppercase';

/** Integrations: Connectors grouped by purpose, the Mac's own tools, then every MCP Server no Connector stands for; the picked one opens beside the list. */
export function IntegrationsTab() {
  const connectors = useConnectors();
  const servers = useMcpServers();
  const tools = useLocalTools();
  // Opening the page checks the hosted sign-ins whose last check is over two minutes old.
  const { mutate: checkSignIns } = useSignedInChecks();
  useEffect(() => checkSignIns(), [checkSignIns]);
  // The open Connector or MCP Server lives in the address: `connector:<id>` or `mcp:<name>`; the picked category in `group`.
  const [address, setAddress] = useAddress('open', 'group');
  const open = parseOpen(address.open);
  const setOpen = (next: Open) =>
    setAddress({
      open: next === null ? null : next.kind === 'connector' ? `connector:${next.id}` : `mcp:${next.name}`,
    });
  const back = () => setOpen(null);
  // A Paired device without `connections` reads an Integration but changes nothing.
  const manages = useScopes().holds(Scope.Connections);
  // The Connector whose row's Delete… opened the pane: its confirm shows at once.
  const [deleting, setDeleting] = useState<ConnectorId | null>(null);
  const deleteShown = useCallback(() => setDeleting(null), []);
  const { items } = useAreaHealth(HealthArea.Integrations);
  const healthOf = (target: CheckTarget, key: string) =>
    items.find((item) => item.target === target && (target === CheckTarget.McpServer ? item.name : item.id) === key);

  if (connectors.isPending || servers.isPending) return <Empty>Loading integrations…</Empty>;
  if (connectors.isError) return <Empty>Could not read Connectors: {connectors.error.message}</Empty>;
  if (servers.isError) return <Empty>Could not read MCP servers: {servers.error.message}</Empty>;

  const connectorList = connectors.data.data;
  const { data: serverList } = servers.data;
  const connector = open?.kind === 'connector' ? connectorList.find((item) => item.id === open.id) : undefined;
  const server = open?.kind === 'mcp' ? serverList.find((item) => item.name === open.name) : undefined;
  // A Connector's card stands for its server, connected or not.
  const shown = serverList.filter((item) => item.used_by === null);

  const connectorHealth = (item: Connector) => healthOf(CheckTarget.Connector, item.id);
  const serverHealth = (item: McpServer) => healthOf(CheckTarget.McpServer, item.name);
  const failing = (health: HealthItem | undefined) => health !== undefined && isFailing(health.status);
  const hostedOf = (item: Connector) => serverList.find((one) => one.name === CONNECTOR_SERVERS[item.id]?.name);
  const connectorNeeds = (item: Connector) =>
    needsAuthOrFailed(item.status) || failing(connectorHealth(item)) || accountsToSignIn(hostedOf(item)).length > 0;
  const serverNeeds = (item: McpServer) =>
    (item.registered && needsAuthOrFailed(item.status)) ||
    failing(serverHealth(item)) ||
    accountsToSignIn(item).length > 0;

  const services = SERVICE_GROUPS.map((group) => ({
    ...group,
    connectors: ascending(
      connectorList.filter((item) => groupOf(item.id) === group.id),
      (item) => item.name,
    ),
  })).filter((group) => group.connectors.length > 0);
  const attention = connectorList.filter(connectorNeeds).length + shown.filter(serverNeeds).length;
  const macTools = (tools.data ?? []).filter((tool) => tool.kind === 'tool').length;
  const connectorPrograms = (tools.data ?? []).filter((tool) => tool.kind === 'connector').length;
  const visible = [
    ATTENTION,
    ...services.map((group) => group.id),
    MAC,
    ...(connectorPrograms > 0 ? [PROGRAMS] : []),
    ...(shown.length > 0 ? [MCP] : []),
  ];
  const picked = address.group !== null && visible.includes(address.group) ? address.group : null;
  const pick = (next: string | null) => setAddress({ group: next });
  const showing = (id: string) => picked === null || picked === id;

  const connectorCard = (item: Connector) => (
    <ConnectorRow
      key={item.id}
      connector={item}
      hosted={hostedOf(item)}
      health={connectorHealth(item)}
      selected={connector?.id === item.id}
      onOpen={() => {
        setDeleting(null);
        setOpen({ kind: 'connector', id: item.id });
      }}
      onDelete={() => {
        setDeleting(item.id);
        setOpen({ kind: 'connector', id: item.id });
      }}
    />
  );
  const serverCard = (item: McpServer) => (
    <ServerRow
      key={item.name}
      server={item}
      health={serverHealth(item)}
      selected={server?.name === item.name}
      onOpen={() => setOpen({ kind: 'mcp', name: item.name })}
    />
  );
  const sortedServers = ascending(shown, (item) => item.name);

  return (
    <>
      <div className="min-w-0 flex-1 overflow-auto">
        <HealthBar
          area={HealthArea.Integrations}
          action={(item: HealthItem) => {
            const own =
              item.target === CheckTarget.Connector
                ? connectorList.find((one) => one.id === item.id)
                : serverList.find((one) => one.name === item.name);
            if (!own || !manages) return null;
            return 'via' in own ? (
              <ConnectorAction connector={own} onOpen={() => setOpen({ kind: 'connector', id: own.id })} />
            ) : (
              <RowAction server={own} onManage={() => setOpen({ kind: 'mcp', name: own.name })} />
            );
          }}
        />
        <div className="flex items-start gap-6 px-5 py-5">
          <nav aria-label="Categories" className="sticky top-5 w-44 flex-none">
            <Category label="All" count={null} active={picked === null} onPick={() => pick(null)} />
            <Category
              label="Needs attention"
              count={attention}
              alert={attention > 0}
              active={picked === ATTENTION}
              onPick={() => pick(ATTENTION)}
            />
            <div className={categoryLabel}>Services</div>
            {services.map((group) => (
              <Category
                key={group.id}
                label={group.title}
                count={group.connectors.length}
                active={picked === group.id}
                onPick={() => pick(group.id)}
              />
            ))}
            <div className={categoryLabel}>Programs</div>
            <Category
              label="On this machine"
              count={tools.data ? macTools : null}
              active={picked === MAC}
              onPick={() => pick(MAC)}
            />
            {connectorPrograms > 0 && (
              <Category
                label="Used by Connectors"
                count={connectorPrograms}
                active={picked === PROGRAMS}
                onPick={() => pick(PROGRAMS)}
              />
            )}
            {shown.length > 0 && (
              <Category
                label="Other MCP servers"
                count={shown.length}
                active={picked === MCP}
                onPick={() => pick(MCP)}
              />
            )}
          </nav>
          <div className="flex min-w-0 flex-1 flex-col gap-7">
            {picked === ATTENTION ? (
              <section>
                <GroupHeader title="Needs attention" sub="Signed out, failing or unreachable" />
                {attention === 0 ? (
                  <p className="m-0 text-[13px] text-neutral-700">Nothing needs attention.</p>
                ) : (
                  <Cards label="Needs attention">
                    {ascending(connectorList.filter(connectorNeeds), (item) => item.name).map(connectorCard)}
                    {sortedServers.filter(serverNeeds).map(serverCard)}
                  </Cards>
                )}
              </section>
            ) : (
              <>
                {services
                  .filter((group) => showing(group.id))
                  .map((group) => (
                    <section key={group.id} aria-label={group.title}>
                      <GroupHeader title={group.title} sub={group.sub} />
                      <Cards label={group.title}>{group.connectors.map(connectorCard)}</Cards>
                    </section>
                  ))}
                {showing(MAC) && <LocalTools />}
                {showing(PROGRAMS) && <ConnectorPrograms />}
                {shown.length > 0 && showing(MCP) && (
                  <section aria-label="Other MCP servers">
                    <GroupHeader title="Other MCP servers" sub="Servers you added yourself" />
                    <Cards label="Other MCP servers">{sortedServers.map(serverCard)}</Cards>
                  </section>
                )}
              </>
            )}
          </div>
        </div>
      </div>
      {(connector || server) && (
        <aside aria-label="Integration" className="w-105 flex-none overflow-auto border-l border-line bg-card">
          {!manages && (
            <div className="flex items-center gap-3 border-b border-line px-4 py-2.5 text-xs text-neutral-700">
              <span className="min-w-0 flex-1">This device can read Integrations but not change them.</span>
              <Button className="px-3 py-1.25 text-xs" onClick={back}>
                Close
              </Button>
            </div>
          )}
          <div ref={(node) => node?.toggleAttribute('inert', !manages)}>
            {connector && (
              <ConnectorDrawer
                key={connector.id}
                connector={connector}
                onBack={back}
                startDeleting={deleting === connector.id}
                onDeleteShown={deleteShown}
              />
            )}
            {server && <McpDetail key={server.name} server={server} onBack={back} />}
          </div>
        </aside>
      )}
    </>
  );
}
