import {
  type ChildProcess,
  LOG_LEVEL_TEXT,
  LogLevel,
  type OtlpCheckResult,
  OtlpSignal,
  type OtlpSignalState,
  OtlpSource,
  ProcessKind,
  ProcessSignal,
  RESOURCE_WINDOWS_MS,
  type ResourceHistory,
  Scope,
  type SystemFootprint,
} from '@ops-console/shared';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { activityTabPath } from '../activity/activity-tabs';
import { Section } from '../app/page';
import { Button, Spinner } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Dropdown } from '../components/ui/dropdown';
import { duration, useNow } from '../components/ui/elapsed';
import { Empty } from '../components/ui/empty';
import { ManagedNote } from '../components/ui/managed-note';
import { Segmented } from '../components/ui/segmented';
import { Toggle } from '../components/ui/toggle';
import { formatBytes } from '../lib/bytes';
import { copyLabel, useCopy } from '../lib/clipboard';
import {
  useCheckOtlp,
  useChildProcesses,
  useDaemonLog,
  useDaemonLogSetting,
  useOpenLogsFolder,
  useOtlpExport,
  useRefreshDiagnostics,
  useResourceHistory,
  useRetryReadings,
  useSaveDaemonLogSetting,
  useSaveOtlp,
  useSignalProcess,
  useSystemFootprint,
  useTakeHeapSnapshot,
  useTraceFile,
  useTraceSummary,
} from '../lib/diagnostics-queries';
import { usePolicy } from '../lib/queries';
import { useScopes } from '../lib/remote-queries';
import { ascending } from '../lib/sort';
import { useBackgroundActivity } from '../lib/storage-cleanup-queries';
import { FeedbackSection } from './feedback-section';

const SMALL = 'px-3 py-1.25 text-xs';
const INPUT =
  'min-w-0 flex-1 rounded-md border border-divider bg-card px-2.5 py-1.5 font-mono text-xs text-text outline-none focus:border-accent-400 read-only:text-neutral-700';
const TABLE = 'w-full border-collapse text-left text-xs [&_td]:px-3 [&_td]:py-1.5 [&_th]:px-3 [&_th]:py-2';
const HEAD = 'border-b border-line text-[11px] font-semibold text-neutral-700';

const when = (iso: string) => new Date(iso).toLocaleTimeString();
const ms = (value: number) => (value >= 1000 ? `${(value / 1000).toFixed(1)} s` : `${Math.round(value)} ms`);
const signedBytes = (value: number) => (value < 0 ? `−${formatBytes(-value)}` : formatBytes(value));
const percent = (value: number) => `${value.toFixed(value < 10 ? 1 : 0)}%`;

const KIND_LABEL: Record<ProcessKind, string> = {
  [ProcessKind.Daemon]: 'Daemon',
  [ProcessKind.Agent]: 'Agent',
  [ProcessKind.McpServer]: 'MCP server',
  [ProcessKind.Terminal]: 'Terminal',
  [ProcessKind.Other]: 'Other',
};

/**
 * Settings › Diagnostics: the daemon's own log, its Trace spans, what it and its Child processes use, OTLP export and
 * Feedback.
 */
export function DiagnosticsPane() {
  const canChange = useScopes().holds(Scope.Diagnostics);
  return (
    <div>
      <p className="m-0 mb-6 px-1 text-xs text-neutral-700">
        What the daemon itself is doing. Agent runs that failed are on{' '}
        <Link className="text-accent-700 underline" to={activityTabPath('failures')}>
          Failed runs
        </Link>
        , and what the agents did is on{' '}
        <Link className="text-accent-700 underline" to={activityTabPath('insights')}>
          Insights
        </Link>
        .
        {!canChange &&
          ' This device needs the diagnostics scope to read this tab, stop processes or change the export.'}
      </p>
      <RefreshBar />
      <SystemSection canChange={canChange} />
      <LogSection />
      <LogSettingSection canChange={canChange} />
      <FailuresSection />
      <SpansSection />
      <ResourcesSection canChange={canChange} />
      <ProcessesSection canChange={canChange} />
      <OtlpSection canChange={canChange} />
      <FeedbackSection canChange={canChange} />
    </div>
  );
}

/** `4s ago`, `3m 05s ago`: how long since `at`, counting while shown. */
function Ago({ at }: { at: number }) {
  const now = useNow(true);
  return <>{now - at < 1000 ? 'just now' : `${duration(now - at)} ago`}</>;
}

/** When the tab last read the machine, and a Refresh that reads every figure again now. */
function RefreshBar() {
  const system = useSystemFootprint();
  const refresh = useRefreshDiagnostics();
  const [busy, setBusy] = useState(false);
  return (
    <div className="mb-4 flex items-center justify-end gap-3 px-1 text-xs text-neutral-700">
      {system.dataUpdatedAt > 0 && (
        <span>
          Checked <Ago at={system.dataUpdatedAt} />
        </span>
      )}
      <Button
        className={SMALL}
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void refresh().finally(() => setBusy(false));
        }}
      >
        {busy ? <Spinner /> : 'Refresh'}
      </Button>
    </div>
  );
}

const yesNo = (value: boolean | null) => (value === null ? "can't tell" : value ? 'yes' : 'no');

/** `2 of 8 GB free` with the cap, when a cgroup sets one. */
function memoryLine(data: SystemFootprint): string {
  const line = `${formatBytes(data.free_memory_bytes)} free of ${formatBytes(data.total_memory_bytes)}`;
  return data.memory_limit_bytes === null ? line : `${line}, capped at ${formatBytes(data.memory_limit_bytes)}`;
}

/** The machine the daemon runs on, the daemon's share of it, how the readings stand, and the logs folder. */
function SystemSection({ canChange }: { canChange: boolean }) {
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
            <Figure value={formatBytes(data.free_memory_bytes)} label={memoryLine(data)} />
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
              value={`${formatBytes(data.daemon.heap_used_bytes)} / ${formatBytes(data.daemon.heap_total_bytes)}`}
              label="daemon heap used"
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
            <Button
              className={`${SMALL} ml-auto`}
              disabled={!canChange || retry.isPending}
              onClick={() => retry.mutate()}
            >
              {retry.isPending ? <Spinner /> : 'Retry'}
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 text-xs">
            <span className="font-semibold">Logs</span>
            <code className="min-w-0 flex-1 truncate text-neutral-700" title={data.logs_folder}>
              {data.logs_folder}
            </code>
            {open.isError && <span className="text-accent-700">{open.error.message}</span>}
            <Button className={SMALL} disabled={!canChange || open.isPending} onClick={() => open.mutate()}>
              Open logs folder
            </Button>
          </div>
        </div>
      )}
    </Section>
  );
}

const LEVELS: { value: LogLevel; label: string }[] = [
  { value: LogLevel.Info, label: 'All' },
  { value: LogLevel.Warn, label: 'Warnings and errors' },
  { value: LogLevel.Error, label: 'Errors' },
];

const LEVEL_COLOUR: Record<LogLevel, string> = {
  [LogLevel.Info]: 'text-neutral-700',
  [LogLevel.Warn]: 'text-warn',
  [LogLevel.Error]: 'text-accent-700',
};

function LogSection() {
  const [level, setLevel] = useState(LogLevel.Info);
  const [paused, setPaused] = useState(false);
  const log = useDaemonLog(level, paused);
  const box = useRef<HTMLDivElement>(null);
  const lines = log.data?.lines ?? [];
  const last = lines.at(-1)?.seq;
  // Keeps to the bottom as lines come in, unless the operator scrolled up to read.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a new line arrives
  useEffect(() => {
    const node = box.current;
    if (node && node.scrollHeight - node.scrollTop - node.clientHeight < 80) node.scrollTop = node.scrollHeight;
  }, [last]);
  return (
    <Section
      title="Daemon log"
      sub={
        <>
          The latest 2,000 lines since the daemon started. <code>ops-console logs</code> shows the whole log.
        </>
      }
      aside={
        <div className="flex items-end gap-2">
          <Segmented label="Level" hideLabel options={LEVELS} value={level} onChange={setLevel} />
          <Button className={SMALL} onClick={() => setPaused((was) => !was)}>
            {paused ? 'Resume' : 'Pause'}
          </Button>
        </div>
      }
    >
      {log.isPending ? (
        <Empty>Loading the log…</Empty>
      ) : log.isError ? (
        <Empty>Could not read the log: {log.error.message}</Empty>
      ) : lines.length === 0 ? (
        <Empty>No log lines at this level yet.</Empty>
      ) : (
        <div ref={box} className="max-h-80 overflow-auto px-4 py-3 font-mono text-[11.5px] leading-5">
          {lines.map((line) => (
            <div key={line.seq} className="whitespace-pre-wrap break-words">
              <span className="text-neutral-600">{when(line.at)} </span>
              <span className={`font-semibold ${LEVEL_COLOUR[line.level]}`}>{LOG_LEVEL_TEXT[line.level]} </span>
              <span className="text-neutral-700">[{line.context}] </span>
              {line.message}
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

const WRITTEN: { value: LogLevel; label: string; description: string }[] = [
  { value: LogLevel.Info, label: 'Info', description: 'Everything the daemon says' },
  { value: LogLevel.Warn, label: 'Warnings', description: 'Warnings and errors only' },
  { value: LogLevel.Error, label: 'Errors', description: 'Errors only' },
];

/** What the daemon writes to its log, saved for every start. */
function LogSettingSection({ canChange }: { canChange: boolean }) {
  const setting = useDaemonLogSetting();
  const save = useSaveDaemonLogSetting();
  const data = setting.data;
  return (
    <Section title="Logging" sub="What the daemon writes to its log and to this tab, from now on and at every start">
      {setting.isPending ? (
        <Empty>Loading…</Empty>
      ) : setting.isError || !data ? (
        <Empty>Could not read the log setting: {setting.error?.message}</Empty>
      ) : (
        <div className="divide-y divide-line">
          <div className="flex flex-wrap items-center gap-4 px-5 py-3">
            <div className="min-w-0 flex-1">
              <div className="font-semibold">Lowest level written</div>
              <div className="text-xs text-neutral-700">Lines below it are left out of the log file and this tab.</div>
            </div>
            <Dropdown
              label="Lowest level written"
              className="min-w-40"
              value={data.level}
              options={WRITTEN}
              disabled={!canChange || save.isPending}
              onChange={(level) => save.mutate({ ...data, level })}
            />
          </div>
          <div className="flex flex-wrap items-center gap-4 px-5 py-3">
            <div className="min-w-0 flex-1">
              <div className="font-semibold">Log pushed events</div>
              <div className="text-xs text-neutral-700">
                A line for each WebSocket event the daemon pushes to a tab, by name and size. Busy; turn it off when
                done.
              </div>
            </div>
            <Toggle
              label="Log pushed events"
              checked={data.websocket_events}
              disabled={!canChange || save.isPending}
              onChange={(websocket_events) => save.mutate({ ...data, websocket_events })}
            />
          </div>
          {save.isError && <p className="m-0 px-5 py-2 text-xs text-accent-700">{save.error.message}</p>}
        </div>
      )}
    </Section>
  );
}

function FailuresSection() {
  const traces = useTraceSummary();
  const data = traces.data;
  return (
    <Section title="Daemon errors" sub="Requests that answered 5xx or broke off, failed agent runs and failed Scans">
      {traces.isPending ? (
        <Empty>Loading errors…</Empty>
      ) : traces.isError ? (
        <Empty>Could not read errors: {traces.error.message}</Empty>
      ) : !data || data.latest_failures.length === 0 ? (
        <Empty>No failed requests, runs or Scans since the daemon started.</Empty>
      ) : (
        <div className="grid gap-0 divide-y divide-line">
          <table className={TABLE}>
            <thead>
              <tr className={HEAD}>
                <th>Latest</th>
                <th>Cause</th>
                <th>Took</th>
                <th>When</th>
              </tr>
            </thead>
            <tbody>
              {data.latest_failures.map((failure) => (
                <tr key={failure.span_id} className="border-b border-line last:border-0">
                  <td className="font-mono">{failure.name}</td>
                  <td className="font-mono text-accent-700">{failure.cause}</td>
                  <td>{ms(failure.duration_ms)}</td>
                  <td>{when(failure.ended_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <table className={TABLE}>
            <thead>
              <tr className={HEAD}>
                <th>Most common</th>
                <th>Cause</th>
                <th>Count</th>
                <th>Last seen</th>
              </tr>
            </thead>
            <tbody>
              {data.common_failures.map((failure) => (
                <tr key={`${failure.name} ${failure.cause}`} className="border-b border-line last:border-0">
                  <td className="font-mono">{failure.name}</td>
                  <td className="font-mono text-accent-700">{failure.cause}</td>
                  <td>{failure.count}</td>
                  <td>{when(failure.last_seen_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

function Figure({ value, label }: { value: ReactNode; label: string }) {
  return (
    <div className="min-w-0">
      <div className="font-heading text-lg font-semibold">{value}</div>
      <div className="text-[11px] text-neutral-700">{label}</div>
    </div>
  );
}

/** The trace file as `ops-console trace summary` reads it, with lines that are no span counted as parse errors. */
function TraceFileLine() {
  const file = useTraceFile();
  if (file.isPending) return null;
  if (file.isError) return <p className="m-0 px-5 py-3 text-xs text-accent-700">{file.error.message}</p>;
  if (!file.data) return <p className="m-0 px-5 py-3 text-xs text-neutral-700">No trace file written yet.</p>;
  const data = file.data;
  return (
    <p className="m-0 flex flex-wrap gap-x-4 gap-y-1 border-t border-line px-5 py-3 text-xs text-neutral-700">
      <code className="min-w-0 truncate" title={data.path}>
        {data.path}
      </code>
      <span>
        {data.files} {data.files === 1 ? 'file' : 'files'}, {formatBytes(data.bytes)}, {data.spans} spans
      </span>
      <span className={data.parse_errors > 0 ? 'text-accent-700' : ''}>
        {data.parse_errors} {data.parse_errors === 1 ? 'line' : 'lines'} not read
      </span>
    </p>
  );
}

function CopyTraceId({ id }: { id: string }) {
  const [state, copy] = useCopy();
  return (
    <Button className={SMALL} title={`Copy trace id ${id}`} onClick={() => copy(id)}>
      {copyLabel(state, 'Copy trace id')}
    </Button>
  );
}

function SpansSection() {
  const traces = useTraceSummary();
  const data = traces.data;
  return (
    <Section
      title="Trace spans"
      sub="Each API request, agent run and Scan since the daemon started, and the page views and requests each browser timed, the latest 5,000. The tab's own reads are left out."
    >
      <TraceFileLine />
      {traces.isPending ? (
        <Empty>Loading spans…</Empty>
      ) : traces.isError ? (
        <Empty>Could not read spans: {traces.error.message}</Empty>
      ) : !data || data.span_count === 0 ? (
        <Empty>No spans yet.</Empty>
      ) : (
        <>
          <div className="flex flex-wrap gap-8 px-5 py-4">
            <Figure value={data.span_count} label="spans" />
            <Figure value={data.failure_count} label="failed" />
            <Figure value={data.slow_count} label={`took ${ms(data.slow_threshold_ms)} or more`} />
            {data.first_span_at && data.last_span_at && (
              <Figure value={`${when(data.first_span_at)} – ${when(data.last_span_at)}`} label="first to last" />
            )}
          </div>
          <table className={`${TABLE} border-t border-line`}>
            <thead>
              <tr className={HEAD}>
                <th>Busiest</th>
                <th>Count</th>
                <th>Failed</th>
                <th>Average</th>
                <th>Longest</th>
                <th title="How much the daemon's heap grew while one ran, on average">Heap growth</th>
              </tr>
            </thead>
            <tbody>
              {data.top_spans.map((span) => (
                <tr key={span.name} className="border-b border-line last:border-0">
                  <td className="font-mono">{span.name}</td>
                  <td>{span.count}</td>
                  <td className={span.failure_count > 0 ? 'text-accent-700' : ''}>{span.failure_count}</td>
                  <td>{ms(span.average_ms)}</td>
                  <td>{ms(span.max_ms)}</td>
                  <td>{span.average_heap_delta_bytes === null ? '–' : signedBytes(span.average_heap_delta_bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <table className={`${TABLE} border-t border-line`}>
            <thead>
              <tr className={HEAD}>
                <th>Slowest</th>
                <th>Took</th>
                <th>Ended</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.slowest_spans.map((span) => (
                <tr key={span.span_id} className="border-b border-line last:border-0">
                  <td className="font-mono">{span.name}</td>
                  <td>{ms(span.duration_ms)}</td>
                  <td>{when(span.ended_at)}</td>
                  <td className="text-right">
                    <CopyTraceId id={span.trace_id} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </Section>
  );
}

const WINDOWS: { value: string; label: string }[] = RESOURCE_WINDOWS_MS.map((window) => ({
  value: String(window),
  label: window >= 60 * 60_000 ? `${window / (60 * 60_000)} h` : `${window / 60_000} min`,
}));

const io = (bytes: number | null) => (bytes === null ? '—' : formatBytes(bytes));

function ResourcesSection({ canChange }: { canChange: boolean }) {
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
          {canChange && (
            <Button
              className={SMALL}
              disabled={snapshot.isPending}
              title="Write the daemon's memory to a .heapsnapshot file, to open in Chrome DevTools' Memory tab"
              onClick={() => snapshot.mutate()}
            >
              {snapshot.isPending && <Spinner />}
              Heap snapshot
            </Button>
          )}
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

function ProcessesSection({ canChange }: { canChange: boolean }) {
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
        <table className={TABLE}>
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
                <td className="font-mono" style={{ paddingLeft: `${0.75 + p.depth}rem` }}>
                  {p.depth > 0 && (
                    <span aria-hidden className="mr-1 text-neutral-500">
                      └
                    </span>
                  )}
                  {p.name}
                  {p.label && <span className="ml-2 font-sans text-neutral-700">{p.label}</span>}
                  {p.command && p.command !== p.name && (
                    <div className="max-w-md truncate text-[11px] text-neutral-600" title={p.command}>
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
                          disabled={!canChange || signal.isPending}
                          title="Send SIGINT: the process may clean up and exit"
                          onClick={() => send(p, ProcessSignal.Interrupt)}
                        >
                          Interrupt
                        </Button>
                      )}
                      <Button
                        className={SMALL}
                        disabled={!canChange || signal.isPending}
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

const SOURCE_LINE: Record<OtlpSource, string> = {
  [OtlpSource.Environment]: 'set by',
  [OtlpSource.Settings]: 'saved here',
  [OtlpSource.Off]: 'off',
};

function OtlpSection({ canChange }: { canChange: boolean }) {
  const otlp = useOtlpExport();
  const save = useSaveOtlp();
  const organization = usePolicy().data?.organization ?? null;
  const [traces, setTraces] = useState<string | null>(null);
  const [logs, setLogs] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<string | null>(null);
  const data = otlp.data;
  if (otlp.isPending) {
    return (
      <Section title="OTLP export" sub="Send Trace spans, log lines and metrics to an OpenTelemetry collector">
        <Empty>Loading the export…</Empty>
      </Section>
    );
  }
  if (otlp.isError || !data) {
    return (
      <Section title="OTLP export" sub="Send Trace spans, log lines and metrics to an OpenTelemetry collector">
        <Empty>Could not read the export: {otlp.error?.message}</Empty>
      </Section>
    );
  }
  const denied = data.policy_denied;
  const writable = canChange && denied === null;
  const tracesValue = traces ?? data.traces.saved_url ?? '';
  const logsValue = logs ?? data.logs.saved_url ?? '';
  const metricsValue = metrics ?? data.metrics.saved_url ?? '';
  const blank = (text: string) => (text.trim() === '' ? null : text.trim());
  return (
    <Section
      title="OTLP export"
      sub="Send Trace spans, log lines and metrics (memory, CPU, the event loop, requests and runs by outcome, process groups) to an OpenTelemetry collector you run, over HTTP as JSON, every 10 seconds. Nothing is sent until a URL is set. Headers, such as an API key, come only from OPS_CONSOLE_OTLP_HEADERS."
    >
      <div className="divide-y divide-line">
        {denied !== null && (
          <div role="note" className="flex items-center gap-2 px-5 py-3 text-xs">
            {organization && <ManagedNote organization={organization} reason={denied} />}
            <span className="text-neutral-700">
              {denied} Nothing is sent, whatever is set here or in the environment.
            </span>
          </div>
        )}
        <SignalRow
          label="Traces"
          signal={OtlpSignal.Traces}
          state={data.traces}
          value={tracesValue}
          onChange={setTraces}
          canChange={writable}
        />
        <SignalRow
          label="Logs"
          signal={OtlpSignal.Logs}
          state={data.logs}
          value={logsValue}
          onChange={setLogs}
          canChange={writable}
        />
        <SignalRow
          label="Metrics"
          signal={OtlpSignal.Metrics}
          state={data.metrics}
          value={metricsValue}
          onChange={setMetrics}
          canChange={canChange}
        />
        <div className="flex items-center justify-end gap-3 px-5 py-3">
          {save.isError && <span className="text-xs text-accent-700">{save.error.message}</span>}
          {save.isPending && <Spinner />}
          <Button
            className={SMALL}
            disabled={(traces === null && logs === null) || save.isPending}
            onClick={() => {
              setTraces(null);
              setLogs(null);
              save.reset();
            }}
          >
            Discard
          </Button>
          <Button
            variant="primary"
            className={SMALL}
            disabled={!writable || save.isPending}
            onClick={() =>
              save.mutate(
                { traces_url: blank(tracesValue), logs_url: blank(logsValue), metrics_url: blank(metricsValue) },
                {
                  onSuccess: () => {
                    setTraces(null);
                    setLogs(null);
                    setMetrics(null);
                  },
                },
              )
            }
          >
            Save
          </Button>
        </div>
      </div>
    </Section>
  );
}

const CHECK_LINE = (result: OtlpCheckResult) =>
  result.result === 'accepted'
    ? `Accepted in ${result.latency_ms} ms`
    : result.result === 'rejected'
      ? `Rejected: HTTP ${result.status}`
      : result.timed_out
        ? 'Unreachable: timed out'
        : 'Unreachable';

function SignalRow({
  label,
  signal,
  state,
  value,
  onChange,
  canChange,
}: {
  label: string;
  signal: OtlpSignal;
  state: OtlpSignalState;
  value: string;
  onChange: (value: string) => void;
  canChange: boolean;
}) {
  const id = useId();
  const check = useCheckOtlp();
  const fromEnv = state.source === OtlpSource.Environment;
  const shown = fromEnv ? (state.url ?? '') : value;
  // Testing the URL in use sends its environment headers; a URL typed here goes without any.
  const typed = !fromEnv && value.trim() !== '' && value.trim() !== state.url ? value.trim() : undefined;
  return (
    <div className="flex flex-col gap-2 px-5 py-4">
      <div className="flex items-center gap-3">
        <label htmlFor={id} className="w-12 flex-none font-semibold">
          {label}
        </label>
        <input
          id={id}
          className={INPUT}
          value={shown}
          readOnly={fromEnv || !canChange}
          placeholder={`http://localhost:4318/v1/${signal}`}
          onChange={(event) => onChange(event.target.value)}
        />
        <Button
          className={SMALL}
          disabled={!canChange || check.isPending || (shown.trim() === '' && !fromEnv)}
          onClick={() => check.mutate(typed === undefined ? { signal } : { signal, url: typed })}
        >
          {check.isPending ? <Spinner /> : 'Test'}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pl-15 text-[11px] text-neutral-700">
        <span>
          {SOURCE_LINE[state.source]} {state.variable && <code>{state.variable}</code>}
        </span>
        {state.header_names.length > 0 && (
          <span className="inline-flex flex-wrap gap-1">
            headers
            {ascending(state.header_names, (name) => name).map((name) => (
              <code key={name} className="rounded bg-neutral-200 px-1">
                {name}
              </code>
            ))}
          </span>
        )}
        {state.source !== OtlpSource.Off && (
          <span>
            {state.sent} sent, {state.failed} failed, {state.dropped} dropped
            {state.last_sent_at && `, last at ${when(state.last_sent_at)}`}
          </span>
        )}
        {state.last_error && <span className="text-accent-700">last error: {state.last_error}</span>}
        {check.data && (
          <span className={check.data.result === 'accepted' ? 'text-ok' : 'text-accent-700'}>
            {CHECK_LINE(check.data)}
          </span>
        )}
        {check.isError && <span className="text-accent-700">{check.error.message}</span>}
      </div>
    </div>
  );
}
