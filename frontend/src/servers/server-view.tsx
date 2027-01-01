import type { Server } from '@ops-console/shared';
import { Fragment, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Empty } from '../components/ui/empty';
import { IconButton } from '../components/ui/icon-button';
import { ReconnectIcon, ServerIcon } from '../components/ui/icons';
import { useAddress } from '../lib/remember';
import { useServerChecks, useServers } from '../lib/server-queries';
import { DatabasesTab } from './databases-tab';
import { uptime } from './figures';
import { FingerprintBanner } from './fingerprint';
import { OverviewTab } from './overview-tab';
import { RestartServer } from './restart-server';
import { Ago, AskAgent, addressOf, Failure, isOnline, ServerStatus } from './server-parts';
import type { OpenTab, ServerTab } from './server-tabs';
import { SettingsTab } from './settings-tab';
import { SpecificationTab } from './specification-tab';
import { TerminalTab } from './terminal-tab';
import { UpdatesTab } from './updates-tab';
import { WorkloadsTab } from './workloads-tab';

const TABS: { id: ServerTab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'specification', label: 'Specification' },
  { id: 'workloads', label: 'Workloads' },
  { id: 'databases', label: 'Databases' },
  { id: 'updates', label: 'Updates' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'settings', label: 'Settings' },
];

/** One Server: how it is, and everything the operator does on it. */
export function ServerView() {
  const { id = '' } = useParams();
  const servers = useServers();
  const server = servers.data?.find((one) => one.id === id);
  if (servers.isPending) return <Empty>Reading the Server…</Empty>;
  if (servers.isError) {
    return (
      <Empty>
        <span role="alert">Could not read the Server: {servers.error.message}</span>
      </Empty>
    );
  }
  if (!server) {
    return (
      <Empty>
        This Server is no longer here. <Link to="/servers">All servers</Link>
      </Empty>
    );
  }
  // Another Server starts afresh: nothing typed or picked for one carries over.
  return <OpenServer key={server.id} server={server} />;
}

function OpenServer({ server }: { server: Server }) {
  const [address, setAddress] = useAddress('tab');
  const checks = useServerChecks(server.id);
  /** The terminal took the page: the header and the tabs give their room to it. */
  const [wide, setWide] = useState(false);
  const current = TABS.find((tab) => tab.id === address.tab)?.id ?? 'overview';
  const open: OpenTab = (tab) => setAddress({ tab: tab === 'overview' ? null : tab }, { replace: true });
  const { overview } = server;
  const facts = [
    overview?.system,
    overview?.uptime_s != null && `up ${uptime(overview.uptime_s)}`,
    server.last_checked_at && (
      <>
        checked <Ago at={server.last_checked_at} />
      </>
    ),
  ].filter(Boolean);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {!wide && (
        <header className="flex-none border-b border-line">
          <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-3 px-8 pt-4 pb-3 max-[900px]:px-4">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <span
                aria-hidden
                className="flex size-10 flex-none items-center justify-center rounded-xl border border-line bg-card text-neutral-700 shadow-sm"
              >
                <ServerIcon />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-3">
                  <h2 className="m-0 min-w-0 truncate text-base">
                    <Link to="/servers" className="font-normal text-neutral-700 no-underline hover:text-text">
                      Servers
                    </Link>
                    <span aria-hidden className="px-1.5 font-normal text-neutral-600">
                      /
                    </span>
                    {server.name}
                  </h2>
                  <ServerStatus server={server} />
                </div>
                <div className="mt-0.5 truncate text-xs text-neutral-700">
                  <span className="font-mono">{addressOf(server)}</span>
                  {facts.map((fact, index) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of facts, read in order
                    <Fragment key={index}> · {fact}</Fragment>
                  ))}
                </div>
              </div>
              <IconButton
                label="Check now"
                title="Check now. It checks itself every 30 seconds while this page is open"
                disabled={checks.isFetching}
                onClick={() => void checks.refetch()}
              >
                <span className={`flex ${checks.isFetching ? 'animate-spin' : ''}`}>
                  <ReconnectIcon />
                </span>
              </IconButton>
              <RestartServer server={server} />
              <AskAgent
                prompt={`On the Server ${server.name}: why is it slow? Look at its load, memory, disks and containers, and tell me what you find.`}
              />
            </div>
            {server.restarting_since !== null ? (
              <p role="status" className="m-0 text-xs text-neutral-700">
                Restarting since <Ago at={server.restarting_since} />. This page follows it until it is back.
              </p>
            ) : (
              !isOnline(server) &&
              server.seen_fingerprint === null &&
              server.status_detail && <Failure>{server.status_detail}</Failure>
            )}
            {checks.error && <Failure>The check could not run: {checks.error.message}</Failure>}
            <div
              role="tablist"
              aria-label="Server"
              className="flex w-fit max-w-full gap-0.5 overflow-x-auto rounded-lg bg-neutral-200 p-0.75"
            >
              {TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={tab.id === current}
                  onClick={() => open(tab.id)}
                  className={`cursor-pointer rounded-md border-0 px-3 py-1 text-xs ${
                    tab.id === current
                      ? 'bg-card font-bold text-text shadow-sm'
                      : 'bg-transparent text-neutral-700 hover:text-text'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        </header>
      )}
      <FingerprintBanner server={server} />
      <div role="tabpanel" className="flex min-h-0 flex-1 overflow-auto">
        {current === 'overview' && <OverviewTab server={server} onTab={open} />}
        {current === 'specification' && <SpecificationTab server={server} onTab={open} />}
        {current === 'workloads' && <WorkloadsTab server={server} onTab={open} />}
        {current === 'databases' && <DatabasesTab server={server} />}
        {current === 'updates' && <UpdatesTab server={server} />}
        {current === 'terminal' && <TerminalTab server={server} wide={wide} onWide={setWide} />}
        {current === 'settings' && <SettingsTab server={server} />}
      </div>
    </div>
  );
}
