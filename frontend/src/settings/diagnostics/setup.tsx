import { LogLevel, type OtlpCheckResult, OtlpSignal, type OtlpSignalState, OtlpSource } from '@ops-console/shared';
import { useId, useState } from 'react';
import { Section } from '../../app/page';
import { Button, Spinner } from '../../components/ui/button';
import { Dropdown } from '../../components/ui/dropdown';
import { Empty } from '../../components/ui/empty';
import { ManagedNote } from '../../components/ui/managed-note';
import { Toggle } from '../../components/ui/toggle';
import {
  useCheckOtlp,
  useDaemonLogSetting,
  useOtlpExport,
  useSaveDaemonLogSetting,
  useSaveOtlp,
} from '../../lib/diagnostics-queries';
import { usePolicy } from '../../lib/queries';
import { ascending } from '../../lib/sort';
import { FeedbackSection } from '../feedback-section';
import { INPUT, SMALL, when } from './look';

/** Diagnostics › Setup: what the daemon logs, where it exports to, and Feedback. */
export function SetupView() {
  return (
    <>
      <LogSettingSection />
      <OtlpSection />
      <FeedbackSection />
    </>
  );
}

const WRITTEN: { value: LogLevel; label: string; description: string }[] = [
  { value: LogLevel.Info, label: 'Info', description: 'Everything the daemon says' },
  { value: LogLevel.Warn, label: 'Warnings', description: 'Warnings and errors only' },
  { value: LogLevel.Error, label: 'Errors', description: 'Errors only' },
];

/** What the daemon writes to its log, saved for every start. */
function LogSettingSection() {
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
              disabled={save.isPending}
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
              disabled={save.isPending}
              onChange={(websocket_events) => save.mutate({ ...data, websocket_events })}
            />
          </div>
          {save.isError && <p className="m-0 px-5 py-2 text-xs text-accent-700">{save.error.message}</p>}
        </div>
      )}
    </Section>
  );
}

const SOURCE_LINE: Record<OtlpSource, string> = {
  [OtlpSource.Environment]: 'set by',
  [OtlpSource.Settings]: 'saved here',
  [OtlpSource.Off]: 'off',
};

function OtlpSection() {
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
  const writable = denied === null;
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
          canChange
        />
        <div className="flex items-center justify-end gap-3 px-5 py-3">
          {save.isError && <span className="text-xs text-accent-700">{save.error.message}</span>}
          {save.isPending && <Spinner />}
          <Button
            className={SMALL}
            disabled={(traces === null && logs === null && metrics === null) || save.isPending}
            onClick={() => {
              setTraces(null);
              setLogs(null);
              setMetrics(null);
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
