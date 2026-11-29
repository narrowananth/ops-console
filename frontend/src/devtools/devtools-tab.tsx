import {
  AccessLevel,
  CheckTarget,
  type Connection,
  ConnectionEnv,
  ConnectionType,
  type FoundDatabase,
  FoundSource,
  HealthArea,
  type HealthItem,
  HealthStatus,
  isFailing,
} from '@ops-console/shared';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { PageColumn } from '../app/page';
import { useUi } from '../app/ui-store';
import { BrandIcon, CONNECTION_BRAND } from '../components/ui/brand-icon';
import { Button } from '../components/ui/button';
import { Empty } from '../components/ui/empty';
import { GlobeIcon, LaptopIcon } from '../components/ui/icons';
import {
  FailingPill,
  HealthBar,
  HealthLine,
  isRecovered,
  RecoveredPill,
  rowDomId,
  useAreaHealth,
} from '../health/health-parts';
import { cardColumns } from '../lib/card-columns';
import { queryKeys, useCheckConnection, useConnections, useFoundDatabases } from '../lib/queries';
import { useAddress } from '../lib/remember';
import { ascending } from '../lib/sort';
import { statusGlyph } from '../mcp/status';
import { ConnectionForm } from './connection-form';
import { ACCESS_TIPS, hostOf, matches, PROD_TIP, TYPE_BLURBS, TYPE_LABELS } from './fields';
import { FoundCard, IgnoredPart, PlaceBadge, ScanBar } from './found-databases';
import { connectionPlace, type Place, portOf } from './place';

type View = { kind: 'list' } | { kind: 'pick' } | { kind: 'new'; type: ConnectionType } | { kind: 'edit'; id: string };
type Filter = 'all' | Place;
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'local', label: 'On this Mac' },
  { value: 'external', label: 'External' },
];

function parseView(value: string | null): View {
  if (value === null) return { kind: 'list' };
  if (value === 'new') return { kind: 'pick' };
  if (value.startsWith('new:')) {
    const type = value.slice('new:'.length) as ConnectionType;
    return Object.values(ConnectionType).includes(type) ? { kind: 'new', type } : { kind: 'pick' };
  }
  return { kind: 'edit', id: value };
}

const ACCESS_LABEL: Record<AccessLevel, string> = {
  [AccessLevel.None]: 'Claude: off',
  [AccessLevel.Read]: 'Claude: read-only',
  [AccessLevel.Write]: 'Claude: read / write',
};

function ConnectionCard({
  connection,
  health,
  tag,
  onOpen,
}: {
  connection: Connection;
  health: HealthItem | undefined;
  /** Where it runs (Docker, Installed) or its Environment, when there is something to say. */
  tag: ReactNode;
  onOpen: () => void;
}) {
  const client = useQueryClient();
  const retry = useCheckConnection();
  const failing = health !== undefined && isFailing(health.status);
  const status = statusGlyph[connection.status];
  const detail = failing ? (health.detail ?? connection.status_detail) : null;
  const failed = detail ?? (connection.status === HealthStatus.Fail ? connection.status_detail : null);
  return (
    <li
      aria-label={connection.name}
      id={health ? rowDomId(health) : undefined}
      tabIndex={-1}
      className={`flex flex-col rounded-xl border shadow-sm outline-none transition-colors ${
        failing ? 'border-accent-300 bg-accent-100/50' : 'border-line bg-card'
      }`}
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full cursor-pointer flex-col gap-2 rounded-xl border-0 bg-transparent p-3 text-left text-text transition-colors hover:bg-neutral-200/50"
      >
        <span className="flex w-full items-start gap-3">
          <BrandIcon brand={CONNECTION_BRAND[connection.type]} />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2 font-mono text-[13px] font-semibold">
              <span className="truncate">{connection.name}</span>
              {connection.is_prod && (
                <span
                  title={PROD_TIP}
                  className="rounded-full bg-accent-100 px-2 py-px font-sans text-xs font-semibold text-accent-700"
                >
                  PROD
                </span>
              )}
              {health && !failing && isRecovered(health) && <RecoveredPill />}
            </span>
            <span className={`block truncate font-mono text-xs ${failed ? 'text-accent-700' : 'text-neutral-700'}`}>
              {failed ? failed : `${TYPE_LABELS[connection.type]} · ${hostOf(connection.config)}`}
            </span>
          </span>
          {tag}
        </span>
        <span className="flex w-full items-center gap-2 text-xs">
          {failing ? (
            <FailingPill since={health.failing_since} />
          ) : (
            <span title={status.tip} className={`font-mono ${status.className}`}>
              {status.glyph}
            </span>
          )}
          <span className="flex-1" />
          <span title={ACCESS_TIPS[connection.access]} className="text-neutral-700">
            {ACCESS_LABEL[connection.access]}
          </span>
        </span>
      </button>
      {health && (
        <div className="px-3 pb-3">
          <HealthLine item={health}>
            {failing && (
              <button
                type="button"
                disabled={retry.isPending}
                onClick={() =>
                  retry.mutate(connection.id, {
                    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.healthWatch }),
                  })
                }
                className="cursor-pointer rounded-md border border-divider bg-card px-2.5 py-0.75 text-xs font-semibold text-text shadow-sm hover:bg-neutral-200 disabled:cursor-default disabled:opacity-50"
              >
                {retry.isPending ? 'Retrying…' : 'Retry'}
              </button>
            )}
            {failing && health.status === HealthStatus.Auth && (
              <button
                type="button"
                onClick={onOpen}
                className="cursor-pointer rounded-md border border-accent/45 bg-accent-100 px-2.5 py-0.75 text-xs font-semibold text-accent-700 shadow-sm hover:bg-accent-200"
              >
                Edit credentials
              </button>
            )}
            {retry.isError && (
              <span role="alert" className="text-accent-700">
                {retry.error.message}
              </span>
            )}
          </HealthLine>
        </div>
      )}
    </li>
  );
}

/** Where a Connection on this Mac runs, when a found database with its port says so. */
function originOf(connection: Connection, found: FoundDatabase[]): ReactNode {
  const port = portOf(connection.config);
  const hit = port === null ? undefined : found.find((item) => item.port === port);
  if (!hit) return null;
  return hit.source === FoundSource.Docker ? (
    <PlaceBadge tone="docker">{hit.runtime ? `Docker · ${hit.runtime}` : 'Docker'}</PlaceBadge>
  ) : (
    <PlaceBadge>Installed</PlaceBadge>
  );
}

const envOf = (connection: Connection): ReactNode =>
  connection.env === ConnectionEnv.Prod ? null : (
    <PlaceBadge tone={connection.env === ConnectionEnv.Staging ? 'warn' : 'plain'}>
      {connection.env.toUpperCase()}
    </PlaceBadge>
  );

/** The page header's `+ Add connection`: opens the type picker, and goes while a form or the picker is open. */
export function AddConnectionButton() {
  const [address, setAddress] = useAddress('connection', 'found');
  if (address.connection !== null) return null;
  return (
    <Button variant="primary" onClick={() => setAddress({ connection: 'new', found: null })}>
      + Add connection
    </Button>
  );
}

/** The type picker and the Connection form sit in a readable column; the list takes the whole page. */
const Framed = ({ children }: { children: ReactNode }) => (
  <PageColumn wide>
    <div className="overflow-hidden rounded-xl border border-line bg-card shadow-sm">{children}</div>
  </PageColumn>
);

/** A titled group of cards: heading with its count and a line under it, then the grid. */
function Group({
  icon,
  title,
  count,
  blurb,
  children,
}: {
  icon: ReactNode;
  title: string;
  count: number;
  blurb: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="@container mb-8 last:mb-0">
      <div className="mb-3 flex flex-wrap items-center gap-2.5">
        <span aria-hidden className="flex size-7 flex-none items-center justify-center rounded-lg bg-neutral-200">
          {icon}
        </span>
        <h2 className="m-0 text-[15px]">{title}</h2>
        <span className="rounded-full bg-neutral-200 px-1.75 py-px text-xs">{count}</span>
        <span className="text-xs text-neutral-700">{blurb}</span>
      </div>
      {children}
    </section>
  );
}

export function DevToolsTab() {
  const { collapsed } = useUi();
  const grid = `m-0 grid list-none grid-cols-1 gap-3 p-0 ${cardColumns(collapsed)}`;
  const connections = useConnections();
  const foundList = useFoundDatabases();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  // What is open lives in the address: `connection=new` to pick a type, `new:<type>`, or a Connection's id.
  // `found` is the key of the found database a new Connection starts from.
  const [address, setAddress] = useAddress('connection', 'found');
  const view = parseView(address.connection);
  const setView = (next: View, found: string | null = null) =>
    setAddress({
      connection:
        next.kind === 'list' ? null : next.kind === 'pick' ? 'new' : next.kind === 'new' ? `new:${next.type}` : next.id,
      found,
    });
  const list = () => setView({ kind: 'list' });
  const { items } = useAreaHealth(HealthArea.Connections);

  if (connections.isPending) return <Empty>Loading connections…</Empty>;
  if (connections.isError) return <Empty>Could not read connections: {connections.error.message}</Empty>;
  const { data } = connections.data;
  const foundAll = foundList.data?.data ?? [];

  if (view.kind === 'pick') {
    return (
      <Framed>
        <div className="flex items-center gap-3 border-b border-line px-5 py-3">
          <Button className="px-2.5 py-1 text-xs" onClick={list}>
            ← Back
          </Button>
          <div>
            <strong className="block text-[13px]">Add a connection</strong>
            <span className="text-xs text-neutral-700">Pick the kind of database</span>
          </div>
        </div>
        <ul
          aria-label="Connection types"
          className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3 p-5"
        >
          {ascending(Object.values(ConnectionType), (type) => TYPE_LABELS[type]).map((type) => (
            <li key={type}>
              <button
                type="button"
                onClick={() => setView({ kind: 'new', type })}
                className="group flex w-full cursor-pointer items-center gap-3.5 rounded-xl border border-line bg-bg px-4 py-3.5 text-left text-text transition-all hover:-translate-y-px hover:border-accent-300 hover:bg-card hover:shadow-md"
              >
                <BrandIcon brand={CONNECTION_BRAND[type]} size="lg" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{TYPE_LABELS[type]}</span>
                  <span className="block text-xs text-neutral-700">{TYPE_BLURBS[type]}</span>
                </span>
                <span aria-hidden className="text-neutral-500 transition-colors group-hover:text-accent">
                  →
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Framed>
    );
  }
  if (view.kind === 'new') {
    if (address.found && foundList.isPending) return <Empty>Loading the found database…</Empty>;
    const found = address.found ? foundAll.find((item) => item.key === address.found) : undefined;
    return (
      <Framed>
        <ConnectionForm type={view.type} found={found} onDone={list} onCancel={list} />
      </Framed>
    );
  }
  if (view.kind === 'edit') {
    const connection = data.find((item) => item.id === view.id);
    if (connection)
      return (
        <Framed>
          <ConnectionForm type={connection.type} connection={connection} onDone={list} onCancel={list} />
        </Framed>
      );
  }

  const query = search.trim().toLowerCase();
  const shown = data.filter((item) => matches(query, item.name, TYPE_LABELS[item.type], hostOf(item.config), item.env));
  const onMac = ascending(
    shown.filter((item) => connectionPlace(item) === 'local'),
    (item) => item.name,
  );
  const external = ascending(
    shown.filter((item) => connectionPlace(item) === 'external'),
    (item) => item.name,
  );
  const seen = foundAll.filter((item) =>
    matches(query, item.name, item.detail, TYPE_LABELS[item.type], String(item.port)),
  );
  const fresh = ascending(
    seen.filter((item) => !item.ignored),
    (item) => item.name,
  );
  const ignored = seen.filter((item) => item.ignored);
  const counts: Record<Filter, number> = {
    all: external.length + onMac.length + fresh.length,
    external: external.length,
    local: onMac.length + fresh.length,
  };
  const healthOf = (connection: Connection) =>
    items.find((item) => item.target === CheckTarget.Connection && item.id === connection.id);

  return (
    <div className="w-full min-w-0 self-start">
      <HealthBar area={HealthArea.Connections} />
      <div className="px-8 py-5">
        <div className="mb-5 flex flex-wrap items-center gap-2.5 text-xs">
          <input
            type="search"
            aria-label="Search connections"
            placeholder="Search connections"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="w-56 rounded-md border border-divider bg-card px-2.5 py-1 text-xs text-text"
          />
          <fieldset aria-label="Show" className="m-0 flex min-w-0 gap-0.5 rounded-lg border-0 bg-neutral-200 p-1">
            {FILTERS.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
                className={`cursor-pointer rounded-md border-0 px-3 py-1 text-xs transition-colors ${
                  filter === value
                    ? 'bg-card font-semibold text-text shadow-sm'
                    : 'bg-transparent text-neutral-700 hover:text-text'
                }`}
              >
                {label} <span className="text-neutral-600">{counts[value]}</span>
              </button>
            ))}
          </fieldset>
          <span className="flex-1" />
          <ScanBar scannedAt={foundList.data?.meta.scanned_at} />
        </div>
        {query !== '' && counts.all === 0 && <Empty>No connection matches “{search.trim()}”.</Empty>}
        {filter !== 'local' && (query === '' || external.length > 0) && (
          <Group
            icon={<GlobeIcon />}
            title="External"
            count={external.length}
            blurb="Databases outside this Mac, added by hand. Type #name in a message to use one."
          >
            {external.length === 0 ? (
              <p className="m-0 flex flex-wrap items-center gap-3 text-[13px] text-neutral-700">
                No external connections yet. Add a database that is not on this Mac: its host, port and login once.
                <Button className="px-2.5 py-1 text-xs" onClick={() => setView({ kind: 'pick' })}>
                  Add one
                </Button>
              </p>
            ) : (
              <ul aria-label="External connections" className={grid}>
                {external.map((connection) => (
                  <ConnectionCard
                    key={connection.id}
                    connection={connection}
                    health={healthOf(connection)}
                    tag={envOf(connection)}
                    onOpen={() => setView({ kind: 'edit', id: connection.id })}
                  />
                ))}
              </ul>
            )}
          </Group>
        )}
        {filter !== 'external' && (query === '' || counts.local > 0) && (
          <Group
            icon={<LaptopIcon />}
            title="On this Mac"
            count={counts.local}
            blurb="Found automatically in Docker and on this machine. Nothing here leaves your Mac."
          >
            {foundList.isPending && (
              <p className="m-0 text-[13px] text-neutral-700">Looking for databases on this Mac…</p>
            )}
            {foundList.isError && (
              <p role="alert" className="m-0 mb-3 text-[13px] text-accent-700">
                Could not look for databases on this Mac: {foundList.error.message}
              </p>
            )}
            {foundList.isSuccess && counts.local === 0 && (
              <p className="m-0 text-[13px] text-neutral-700">Nothing new found on this Mac</p>
            )}
            {counts.local > 0 && (
              <ul aria-label="Databases on this Mac" className={grid}>
                {onMac.map((connection) => (
                  <ConnectionCard
                    key={connection.id}
                    connection={connection}
                    health={healthOf(connection)}
                    tag={originOf(connection, foundAll)}
                    onOpen={() => setView({ kind: 'edit', id: connection.id })}
                  />
                ))}
                {fresh.map((item) => (
                  <FoundCard
                    key={item.key}
                    found={item}
                    onSetUp={() => setView({ kind: 'new', type: item.type }, item.key)}
                  />
                ))}
              </ul>
            )}
            <IgnoredPart ignored={ignored} />
          </Group>
        )}
      </div>
    </div>
  );
}
