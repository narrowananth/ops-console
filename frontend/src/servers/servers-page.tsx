import { CheckTarget, HealthArea, HealthStatus, type Server, type ServerOverview } from '@ops-console/shared';
import { Link } from 'react-router-dom';
import { Empty } from '../components/ui/empty';
import { ServerIcon } from '../components/ui/icons';
import { HealthBar, rowDomId } from '../health/health-parts';
import { useServers } from '../lib/server-queries';
import { ascending } from '../lib/sort';
import { serverPath } from '../workspace/links';
import { AddServer } from './add-server';
import { concernsOf } from './attention';
import { fullestDisk, percentOf, plural, uptime } from './figures';
import { Ago, addressOf, CARD, Column, isOnline, Meter, Pill, ServerStatus } from './server-parts';

/** Every Server as a card, A to Z, under the area's health bar. */
export function ServersPage() {
  const servers = useServers();
  const all = ascending(servers.data ?? [], (server) => server.name);
  return (
    <div className="flex w-full flex-col self-start">
      <HealthBar
        area={HealthArea.Servers}
        action={(item) => (
          <Link to={serverPath(item.id)} className="font-semibold text-accent-700">
            Open
          </Link>
        )}
      />
      {servers.isPending ? (
        <Empty>Reading servers…</Empty>
      ) : servers.isError ? (
        <Empty>
          <span role="alert">Could not read the servers: {servers.error.message}</span>
        </Empty>
      ) : all.length === 0 ? (
        <NoServers />
      ) : (
        <Column>
          <Summary servers={all} />
          <ul
            aria-label="Servers"
            className="m-0 mt-5 grid list-none grid-cols-[repeat(auto-fill,minmax(360px,1fr))] gap-3 p-0 max-[480px]:grid-cols-1"
          >
            {all.map((server) => (
              <ServerCard key={server.id} server={server} />
            ))}
          </ul>
        </Column>
      )}
    </div>
  );
}

function NoServers() {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-3 px-6 py-20 text-center">
      <h2 className="m-0 text-base">No servers yet</h2>
      <p className="m-0 text-[13px] text-neutral-700">
        A Server is any machine you can reach over SSH: one in the cloud, one at home, a virtual machine. The console
        shows how it does and what runs on it, opens terminals there and connects to its databases.
      </p>
      <AddServer />
      <p className="m-0 text-xs text-neutral-700">Or ask the agent in a Session: “add my server web-1.example.com”.</p>
    </div>
  );
}

/** All Servers in four numbers. */
function Summary({ servers }: { servers: Server[] }) {
  const online = servers.filter(isOnline).length;
  const waiting = servers.filter((server) => needsLook(server)).length;
  const containers = servers.flatMap((server) => server.overview?.containers ?? []);
  const updates = servers.reduce((sum, server) => sum + (server.overview?.updates ?? 0), 0);
  const restarts = servers.filter((server) => server.overview?.restart_needed).length;
  return (
    <section aria-label="All servers" className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
      <Tile
        label="Online"
        value={`${online} of ${servers.length}`}
        sub={online === servers.length ? 'All answer' : `${plural(servers.length - online, 'server')} not answering`}
      />
      <Tile
        label="Need a look"
        value={String(waiting)}
        sub={waiting === 0 ? 'Nothing is wrong' : 'Offline, full or failing'}
      />
      <Tile
        label="Containers running"
        value={String(containers.filter(({ state }) => state === 'running').length)}
        sub={`of ${containers.length}`}
      />
      <Tile
        label="Updates waiting"
        value={String(updates)}
        sub={restarts === 0 ? 'No restart needed' : `${plural(restarts, 'server')} to restart`}
      />
    </section>
  );
}

const Tile = ({ label, value, sub }: { label: string; value: string; sub: string }) => (
  <div className={`min-w-0 px-4 py-3 ${CARD}`}>
    <div className="truncate text-xs text-neutral-700">{label}</div>
    <div className="mt-0.5 truncate font-mono text-xl font-bold tabular-nums">{value}</div>
    <div className="mt-0.5 truncate text-xs text-neutral-700" title={sub}>
      {sub}
    </div>
  </div>
);

const isWrong = ({ status, restarting_since: restarting }: Server) =>
  restarting === null && (status === HealthStatus.Fail || status === HealthStatus.Auth);
/** Waiting updates are news, not trouble. */
const troublesOf = (server: Server) => concernsOf(server).filter(({ tone }) => tone !== 'info');
const needsLook = (server: Server) => isWrong(server) || troublesOf(server).length > 0;

function ServerCard({ server }: { server: Server }) {
  const { overview, overview_at: readAt, status_detail: detail } = server;
  const online = isOnline(server);
  return (
    <li
      id={rowDomId({ target: CheckTarget.Server, id: server.id, name: server.name })}
      className={`rounded-xl border shadow-sm transition-colors ${
        isWrong(server)
          ? 'border-accent-200 bg-accent-100/50 hover:bg-accent-100'
          : 'border-line bg-card hover:bg-neutral-100'
      }`}
    >
      <Link to={serverPath(server.id)} className="flex h-full flex-col gap-4 px-4 py-4 text-text no-underline">
        <div className="flex min-w-0 items-center gap-3">
          <span
            aria-hidden
            className="flex size-9 flex-none items-center justify-center rounded-lg border border-line bg-surface text-neutral-700"
          >
            <ServerIcon />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="m-0 truncate text-sm font-bold">{server.name}</h2>
            <div className="truncate font-mono text-xs text-neutral-700" title={addressOf(server)}>
              {addressOf(server)}
            </div>
          </div>
          <ServerStatus server={server} />
        </div>
        {isWrong(server) && detail && <p className="m-0 line-clamp-2 text-xs text-accent-700">{detail}</p>}
        {overview && (
          <div className={`flex flex-1 flex-col gap-4 ${online ? '' : 'opacity-55'}`}>
            <CardMeters overview={overview} />
            <CardFacts server={server} overview={overview} />
          </div>
        )}
        {!online && readAt && (
          <span className="text-xs text-neutral-700">
            Last numbers from <Ago at={readAt} />
          </span>
        )}
      </Link>
    </li>
  );
}

function CardMeters({ overview }: { overview: ServerOverview }) {
  const disk = fullestDisk(overview);
  return (
    <div className="grid grid-cols-3 gap-4">
      <Meter label="CPU" percent={overview.cpu_percent} />
      <Meter label="Memory" percent={overview.memory && percentOf(overview.memory)} />
      <Meter label={disk ? `Disk ${disk.mount}` : 'Disk'} percent={disk && percentOf(disk)} />
    </div>
  );
}

/** What is wrong first, then what runs there and what the machine is. */
function CardFacts({ server, overview }: { server: Server; overview: ServerOverview }) {
  const { containers, updates, uptime_s: up } = overview;
  const running = containers.filter(({ state }) => state === 'running').length;
  const troubles = troublesOf(server);
  const facts = [
    containers.length > 0 && `${running} of ${containers.length} containers running`,
    updates !== null && (updates === 0 ? 'Up to date' : `${plural(updates, 'update')} waiting`),
    up !== null && `Up ${uptime(up)}`,
  ].filter(Boolean);
  return (
    <div className="mt-auto flex flex-col gap-2">
      {troubles.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {troubles.map(({ id, tone, title }) => (
            <Pill key={id} tone={tone}>
              {title}
            </Pill>
          ))}
        </div>
      )}
      {facts.length > 0 && <div className="text-xs text-neutral-700">{facts.join(' · ')}</div>}
    </div>
  );
}
