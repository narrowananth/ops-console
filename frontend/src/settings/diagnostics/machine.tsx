import {
  type ChildProcess,
  ProcessKind,
  ProcessSignal,
  RESOURCE_WINDOWS_MS,
  type ResourceHistory,
  type SystemFootprint,
} from '@ops-console/shared';
import { useState } from 'react';
import { Section } from '../../app/page';
import { Button, Spinner } from '../../components/ui/button';
import { ConfirmDialog } from '../../components/ui/confirm-dialog';
import { duration } from '../../components/ui/elapsed';
import { Empty } from '../../components/ui/empty';
import { Segmented } from '../../components/ui/segmented';
import { formatBytes } from '../../lib/bytes';
import {
  useChildProcesses,
  useOpenLogsFolder,
  useResourceHistory,
  useRetryReadings,
  useSignalProcess,
  useSystemFootprint,
  useTakeHeapSnapshot,
} from '../../lib/diagnostics-queries';
import { useBackgroundActivity } from '../../lib/storage-cleanup-queries';
import { Ago, Figure, HEAD, KIND_LABEL, percent, SMALL, TABLE, when } from './look';

/** Diagnostics › Machine: the machine, what the daemon and its Child processes use of it, and stopping one. */
export function MachineView() {
  return (
    <>
      <SystemSection />
      <ProcessesSection />
      <ResourcesSection />
    </>
  );
}

const yesNo = (value: boolean | null) => (value === null ? "can't tell" : value ? 'yes' : 'no');

/** What the free memory is out of, with the cap when a cgroup sets one. */
function memoryLabel(data: SystemFootprint): string {
  const line = `memory free of ${formatBytes(data.total_memory_bytes)}`;
  return data.memory_limit_bytes === null ? line : `${line}, capped at ${formatBytes(data.memory_limit_bytes)}`;
}

/** The machine the daemon runs on, the daemon's share of it, how the readings stand, and the logs folder. */
function SystemSection() {
  const system = useSystemFootprint();
  const background = useBackgroundActivity();
  const retry = useRetryReadings();
  const open = useOpenLogsFolder();
  const data = system.data;
  const power = background.data;
  return (
    <Section title="This machine" sub="What the daemon runs on and what it takes of it">
      {system.isPending ? (
        <Empty>Reading the machine…</Empty>
      ) : system.isError || !data ? (
        <Empty>Could not read the machine: {system.error?.message}</Empty>
      ) : (
        <div className="divide-y divide-line">
          <div className="grid grid-cols-2 gap-x-8 gap-y-4 px-5 py-4 md:grid-cols-4">
            <Figure value={`${data.platform} ${data.arch}`} label="system" />
            <Figure
              value={data.cpu_limit === null ? data.cpus : `${data.cpu_limit} of ${data.cpus}`}
              label={data.cpu_limit === null ? 'cores' : 'cores, capped'}
            />
            <Figure
              value={data.load_average === null ? '—' : data.load_average.map((n) => n.toFixed(2)).join(' ')}
              label="load, 1 5 15 min"
            />
            <Figure value={formatBytes(data.free_memory_bytes)} label={memoryLabel(data)} />
            <Figure
              value={data.disk_free_bytes === null ? '—' : formatBytes(data.disk_free_bytes)}
              label={
                data.disk_total_bytes === null
                  ? 'disk free'
                  : `free of ${formatBytes(data.disk_total_bytes)} on the data disk`
              }
            />
            <Figure value={formatBytes(data.daemon.rss_bytes)} label={`daemon memory, pid ${data.daemon.pid}`} />
            <Figure
              value={formatBytes(data.daemon.heap_used_bytes)}
              label={`daemon heap used of ${formatBytes(data.daemon.heap_total_bytes)}`}
            />
            <Figure value={duration(data.daemon.uptime_seconds * 1000)} label="daemon up" />
          </div>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-5 py-3 text-xs">
            <span className="font-semibold">Readings</span>
            <span className="text-neutral-700">
              every {duration(data.collector.interval_ms)}, {data.collector.samples} kept
              {data.collector.last_sample_at && (
                <>
                  , last <Ago at={Date.parse(data.collector.last_sample_at)} />
                </>
              )}
            </span>
            {power && (
              <span className="text-neutral-700">
                locked {yesNo(power.power.locked)}, low power {yesNo(power.power.low_power)}, on battery{' '}
                {yesNo(power.power.on_battery)}
              </span>
            )}
            {data.collector.error && <span className="text-accent-700">{data.collector.error}</span>}
            {retry.isError && <span className="text-accent-700">{retry.error.message}</span>}
            <Button className={`${SMALL} ml-auto`} disabled={retry.isPending} onClick={() => retry.mutate()}>
              {retry.isPending ? <Spinner /> : 'Retry'}
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 text-xs">
            <span className="font-semibold">Logs</span>
            <code className="min-w-0 flex-1 truncate text-neutral-700" title={data.logs_folder}>
              {data.logs_folder}
            </code>
            {open.isError && <span className="text-accent-700">{open.error.message}</span>}
            <Button className={SMALL} disabled={open.isPending} onClick={() => open.mutate()}>
              Open logs folder
            </Button>
          </div>
        </div>
      )}
    </Section>
  );
}

const WINDOWS: { value: string; label: string }[] = RESOURCE_WINDOWS_MS.map((window) => ({
  value: String(window),
  label: window >= 60 * 60_000 ? `${window / (60 * 60_000)} h` : `${window / 60_000} min`,
}));

const io = (bytes: number | null) => (bytes === null ? '—' : formatBytes(bytes));

function ResourcesSection() {
  const [windowMs, setWindowMs] = useState(String(15 * 60_000));
  const history = useResourceHistory(Number(windowMs));
  const snapshot = useTakeHeapSnapshot();
  const data = history.data;
  return (
    <Section
      title="Resources"
      sub="CPU, memory and disk I/O of the daemon and every process it started, by kind and for the 20 busiest processes in the window"
      aside={
        <div className="flex items-end gap-2">
          <Segmented label="Window" hideLabel options={WINDOWS} value={windowMs} onChange={setWindowMs} />
          <Button
            className={SMALL}
            disabled={snapshot.isPending}
            title="Write the daemon's memory to a .heapsnapshot file, to open in Chrome DevTools' Memory tab"
            onClick={() => snapshot.mutate()}
          >
            {snapshot.isPending && <Spinner />}
            Heap snapshot
          </Button>
        </div>
      }
    >
      {(snapshot.data || snapshot.isError) && (
        <p className="m-0 border-b border-line px-5 py-2 text-xs" data-testid="heap-snapshot">
          {snapshot.data ? (
            <>
              Wrote {formatBytes(snapshot.data.bytes)} to <code className="break-all">{snapshot.data.path}</code>. Open
              it in Chrome DevTools › Memory › Load. It holds what the daemon had in memory, secrets included: keep it
              to yourself.
            </>
          ) : (
            <span className="text-accent-700">Could not write a heap snapshot: {snapshot.error?.message}</span>
          )}
        </p>
      )}
      {history.isPending ? (
        <Empty>Loading readings…</Empty>
      ) : history.isError ? (
        <Empty>Could not read resources: {history.error.message}</Empty>
      ) : !data || data.buckets.length === 0 ? (
        <Empty>{data?.error ?? 'The first reading comes within a few seconds.'}</Empty>
      ) : (
        <>
          {data.error && <p className="m-0 px-5 pt-3 text-xs text-accent-700">{data.error}</p>}
          {data.stats && (
            <div className="flex flex-wrap gap-8 px-5 pt-4">
              <Figure value={percent(data.stats.avg_cpu_percent)} label="average CPU" />
              <Figure value={percent(data.stats.max_cpu_percent)} label="peak CPU" />
              <Figure value={formatBytes(data.stats.avg_rss_bytes)} label="average memory" />
              <Figure value={formatBytes(data.stats.max_rss_bytes)} label="peak memory" />
              <Figure value={data.stats.max_process_count} label="most processes" />
              {data.io_supported && (
                <Figure value={`${io(data.stats.read_bytes)} / ${io(data.stats.write_bytes)}`} label="read / written" />
              )}
              <Figure value={data.stats.samples} label="readings" />
            </div>
          )}
          <ResourceCharts history={data} />
          {!data.io_supported && (
            <p className="m-0 px-5 pb-3 text-[11px] text-neutral-700">
              This system gives no disk I/O per process, so reads and writes aren't shown.
            </p>
          )}
          <table className={`${TABLE} border-t border-line`}>
            <thead>
              <tr className={HEAD}>
                <th>Kind</th>
                <th>Average CPU</th>
                <th>Memory now</th>
                {data.io_supported && <th>Read</th>}
                {data.io_supported && <th>Written</th>}
              </tr>
            </thead>
            <tbody>
              {data.by_kind.map((k) => (
                <tr key={k.kind} className="border-b border-line last:border-0">
                  <td>{KIND_LABEL[k.kind]}</td>
                  <td>{percent(k.avg_cpu_percent)}</td>
                  <td>{formatBytes(k.current_rss_bytes)}</td>
                  {data.io_supported && <td>{io(k.read_bytes)}</td>}
                  {data.io_supported && <td>{io(k.write_bytes)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
          <table className={`${TABLE} border-t border-line`}>
            <thead>
              <tr className={HEAD}>
                <th>Process</th>
                <th>Kind</th>
                <th>Average CPU</th>
                <th>Peak CPU</th>
                <th>Memory</th>
                <th>Peak memory</th>
                {data.io_supported && <th>Read</th>}
                {data.io_supported && <th>Written</th>}
              </tr>
            </thead>
            <tbody>
              {data.top_processes.map((p) => (
                <tr key={p.process_key} className="border-b border-line last:border-0">
                  <td className="font-mono">
                    {p.name} <span className="text-neutral-600">{p.pid}</span>
                  </td>
                  <td>{KIND_LABEL[p.kind]}</td>
                  <td>{percent(p.avg_cpu_percent)}</td>
                  <td>{percent(p.max_cpu_percent)}</td>
                  <td>{formatBytes(p.current_rss_bytes)}</td>
                  <td>{formatBytes(p.max_rss_bytes)}</td>
                  {data.io_supported && <td>{io(p.read_bytes)}</td>}
                  {data.io_supported && <td>{io(p.write_bytes)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </Section>
  );
}

const CHART_W = 600;
const CHART_H = 80;

/** CPU as a column per bucket (average filled, peak as a tick) and memory as a line, across the window. */
function ResourceCharts({ history }: { history: ResourceHistory }) {
  const end = Date.parse(history.read_at);
  const start = end - history.window_ms;
  const x = (iso: string) => ((Date.parse(iso) - start) / history.window_ms) * CHART_W;
  const width = Math.max(1, (history.bucket_ms / history.window_ms) * CHART_W - 1);
  const topCpu = Math.max(100, ...history.buckets.map((b) => b.max_cpu_percent));
  const topRss = Math.max(1, ...history.buckets.map((b) => b.max_rss_bytes));
  const peakRss = Math.max(...history.buckets.map((b) => b.max_rss_bytes));
  const peakCpu = Math.max(...history.buckets.map((b) => b.max_cpu_percent));
  const y = (value: number, top: number) => CHART_H - (value / top) * CHART_H;
  const path = (pick: (b: ResourceHistory['buckets'][number]) => number, top: number) =>
    history.buckets
      .map((b, index) => `${index === 0 ? 'M' : 'L'}${x(b.started_at) + width / 2},${y(pick(b), top)}`)
      .join(' ');
  const line = path((b) => b.max_rss_bytes, topRss);
  const reads = (b: ResourceHistory['buckets'][number]) => b.read_bytes_per_s ?? 0;
  const writes = (b: ResourceHistory['buckets'][number]) => b.write_bytes_per_s ?? 0;
  const topIo = Math.max(1, ...history.buckets.map((b) => Math.max(reads(b), writes(b))));
  return (
    <div className={`grid gap-4 px-5 py-4 ${history.io_supported ? 'md:grid-cols-3' : 'md:grid-cols-2'}`}>
      <figure className="m-0">
        <figcaption className="mb-1 text-[11px] text-neutral-700">
          CPU, peak {percent(peakCpu)} (100% is one core)
        </figcaption>
        <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} className="h-20 w-full" preserveAspectRatio="none" role="img">
          <title>CPU over the window</title>
          {history.buckets.map((b) => (
            <g key={b.started_at}>
              <rect
                x={x(b.started_at)}
                y={y(b.avg_cpu_percent, topCpu)}
                width={width}
                height={CHART_H - y(b.avg_cpu_percent, topCpu)}
                className="fill-accent/70"
              >
                <title>{`${when(b.started_at)}: average ${percent(b.avg_cpu_percent)}, peak ${percent(b.max_cpu_percent)}`}</title>
              </rect>
              <rect
                x={x(b.started_at)}
                y={y(b.max_cpu_percent, topCpu)}
                width={width}
                height={1.5}
                className="fill-accent"
              />
            </g>
          ))}
        </svg>
      </figure>
      <figure className="m-0">
        <figcaption className="mb-1 text-[11px] text-neutral-700">Memory, peak {formatBytes(peakRss)}</figcaption>
        <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} className="h-20 w-full" preserveAspectRatio="none" role="img">
          <title>Memory over the window</title>
          <path d={line} fill="none" strokeWidth={2} vectorEffect="non-scaling-stroke" className="stroke-accent" />
        </svg>
      </figure>
      {history.io_supported && (
        <figure className="m-0">
          <figcaption className="mb-1 text-[11px] text-neutral-700">
            Disk I/O a second, peak {formatBytes(topIo)}: <span className="text-accent-700">read</span>,{' '}
            <span className="text-warn">written</span>
          </figcaption>
          <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} className="h-20 w-full" preserveAspectRatio="none" role="img">
            <title>Disk I/O over the window</title>
            <path
              d={path(reads, topIo)}
              fill="none"
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
              className="stroke-accent"
            />
            <path
              d={path(writes, topIo)}
              fill="none"
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
              className="stroke-warn"
            />
          </svg>
        </figure>
      )}
    </div>
  );
}

function ProcessesSection() {
  const processes = useChildProcesses();
  const signal = useSignalProcess();
  const [stopping, setStopping] = useState<ChildProcess | null>(null);
  const [refused, setRefused] = useState<{ pid: number; message: string } | null>(null);
  const data = processes.data;
  const daemonPid = data?.processes.find((p) => p.kind === ProcessKind.Daemon)?.pid;
  const send = (process: ChildProcess, kind: ProcessSignal) =>
    signal.mutate(
      { pid: process.pid, start_time_ms: process.start_time_ms, signal: kind },
      {
        onSuccess: () => setRefused(null),
        onError: (error) => setRefused({ pid: process.pid, message: error.message }),
        onSettled: () => setStopping(null),
      },
    );
  return (
    <Section
      title="Child processes"
      sub="The daemon and every process it started: agents, MCP servers, terminals and helpers. Command lines stay on this machine."
      aside={
        data && !data.error ? (
          <span className="text-xs text-neutral-700">
            {data.processes.length} processes, {percent(data.total_cpu_percent)} CPU,{' '}
            {formatBytes(data.total_rss_bytes)}
            {daemonPid !== undefined && `, daemon pid ${daemonPid}`}
          </span>
        ) : undefined
      }
    >
      {processes.isPending ? (
        <Empty>Reading processes…</Empty>
      ) : processes.isError ? (
        <Empty>Could not read processes: {processes.error.message}</Empty>
      ) : data?.error ? (
        <Empty>{data.error}</Empty>
      ) : !data || data.processes.length <= 1 ? (
        <Empty>The daemon runs no child processes now.</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className={`${TABLE} min-w-[640px]`}>
            <thead>
              <tr className={HEAD}>
                <th>Process</th>
                <th>Kind</th>
                <th>PID</th>
                <th>CPU</th>
                <th>Memory</th>
                <th>Running</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.processes.map((p) => (
                <tr key={`${p.pid}:${p.start_time_ms}`} className="border-b border-line last:border-0">
                  <td className="w-full max-w-0 font-mono" style={{ paddingLeft: `${0.75 + p.depth}rem` }}>
                    {p.depth > 0 && (
                      <span aria-hidden className="mr-1 text-neutral-500">
                        └
                      </span>
                    )}
                    {p.name}
                    {p.label && <span className="ml-2 font-sans text-neutral-700">{p.label}</span>}
                    {p.command && p.command !== p.name && (
                      <div className="truncate text-[11px] text-neutral-600" title={p.command}>
                        {p.command}
                      </div>
                    )}
                    {refused?.pid === p.pid && <div className="font-sans text-accent-700">{refused.message}</div>}
                  </td>
                  <td>{KIND_LABEL[p.kind]}</td>
                  <td className="font-mono">{p.pid}</td>
                  <td>{percent(p.cpu_percent)}</td>
                  <td>{formatBytes(p.rss_bytes)}</td>
                  <td className="font-mono">{p.elapsed}</td>
                  <td className="text-right whitespace-nowrap">
                    {p.kind !== ProcessKind.Daemon && (
                      <span className="inline-flex gap-1.5">
                        {data.signals.includes(ProcessSignal.Interrupt) && (
                          <Button
                            className={SMALL}
                            disabled={signal.isPending}
                            title="Send SIGINT: the process may clean up and exit"
                            onClick={() => send(p, ProcessSignal.Interrupt)}
                          >
                            Interrupt
                          </Button>
                        )}
                        <Button
                          className={SMALL}
                          disabled={signal.isPending}
                          title="Send SIGKILL: the process ends at once"
                          onClick={() => setStopping(p)}
                        >
                          Stop
                        </Button>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {stopping && (
        <ConfirmDialog
          title={`Stop ${stopping.name}?`}
          action="Stop"
          pending={signal.isPending}
          onConfirm={() => send(stopping, ProcessSignal.Kill)}
          onCancel={() => setStopping(null)}
        >
          Send SIGKILL to process {stopping.pid}? It can't clean up.
        </ConfirmDialog>
      )}
    </Section>
  );
}
