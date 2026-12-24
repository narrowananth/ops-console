import { SpanKind, type SpanRow, SpanStatus } from '@ops-console/shared';
import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { Section } from '../../app/page';
import { Button } from '../../components/ui/button';
import { Dropdown } from '../../components/ui/dropdown';
import { Empty } from '../../components/ui/empty';
import { Segmented } from '../../components/ui/segmented';
import { formatBytes } from '../../lib/bytes';
import { copyLabel, useCopy } from '../../lib/clipboard';
import { useDaemonLog, useSpans, useTraceFile, useTraceSummary } from '../../lib/diagnostics-queries';
import { sessionPath } from '../../workspace/links';
import { LogLines, linesBetween, lineText } from './log';
import { Figure, HEAD, ms, SEARCH, SMALL, signedBytes, TABLE, when } from './look';

/** How long before a span started and after it ended its log lines are looked for. */
const LOG_MARGIN_MS = 2000;
/** The longest search the daemon takes. */
const SEARCH_LIMIT = 200;
const EVERY_KIND = '';

export const SPAN_KIND_LABEL: Record<SpanKind, string> = {
  [SpanKind.Http]: 'Request',
  [SpanKind.Run]: 'Agent run',
  [SpanKind.Scan]: 'Scan',
  [SpanKind.Browser]: 'Browser',
};

const KINDS: { value: SpanKind | typeof EVERY_KIND; label: string }[] = [
  { value: EVERY_KIND, label: 'Every kind' },
  ...Object.values(SpanKind).map((kind) => ({ value: kind, label: SPAN_KIND_LABEL[kind] })),
];

const STATUSES: { value: SpanStatus; label: string }[] = [
  { value: SpanStatus.Any, label: 'All' },
  { value: SpanStatus.Failed, label: 'Failed' },
  { value: SpanStatus.Slow, label: 'Slow' },
];

/** The Session a span ran in, when it names one. */
export const sessionOf = (span: SpanRow) => {
  const id = span.attributes['session.id'];
  return typeof id === 'string' ? id : null;
};

const HEAP = 'process.heap.delta_bytes';

/** A span with everything known about it, as text to paste into a message or an issue. */
export const spanText = (span: SpanRow) =>
  [
    `${span.name}${span.cause === null ? '' : ` failed: ${span.cause}`}`,
    `Started ${span.started_at}, took ${ms(span.duration_ms)}`,
    `Trace id ${span.trace_id}`,
    ...Object.entries(span.attributes).map(([name, value]) => `${name}: ${value}`),
  ].join('\n');

/** The log lines written while a span ran, with a margin either side. */
export function useSpanLog(span: SpanRow | null) {
  const log = useDaemonLog();
  const lines =
    span === null
      ? []
      : linesBetween(
          log.data?.lines ?? [],
          Date.parse(span.started_at) - LOG_MARGIN_MS,
          Date.parse(span.ended_at) + LOG_MARGIN_MS,
        );
  return { log, lines };
}

/** One span opened: what it carries, the log written while it ran, and where to go from there. */
export function SpanDetail({ span, onLog }: { span: SpanRow; onLog: (at: string) => void }) {
  const { log, lines } = useSpanLog(span);
  const [copied, copy] = useCopy();
  const [copiedId, copyId] = useCopy();
  const sessionId = sessionOf(span);
  const facts: [string, string][] = [
    ['Started', new Date(span.started_at).toLocaleString()],
    ['Took', ms(span.duration_ms)],
    ...(span.cause === null ? [] : [['Cause', span.cause] as [string, string]]),
    ['Trace id', span.trace_id],
    ...Object.entries(span.attributes).map(([name, value]): [string, string] => [
      name === HEAP ? 'Heap growth' : name,
      name === HEAP && typeof value === 'number' ? signedBytes(value) : String(value),
    ]),
  ];
  return (
    <div className="grid gap-3">
      <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-5 gap-y-1 text-xs">
        {facts.map(([name, value]) => (
          <Fragment key={name}>
            <dt className="text-neutral-700">{name}</dt>
            <dd className="m-0 min-w-0 break-words font-mono">{value}</dd>
          </Fragment>
        ))}
      </dl>
      <div>
        <div className="mb-1 text-[11px] font-semibold text-neutral-700">
          Logged while it ran, give or take 2 seconds
        </div>
        {log.isPending ? (
          <p className="m-0 text-xs text-neutral-700">Loading the log…</p>
        ) : log.isError ? (
          <p className="m-0 text-xs text-accent-700">Could not read the log: {log.error.message}</p>
        ) : lines.length === 0 ? (
          <p className="m-0 text-xs text-neutral-700">Nothing, or the lines are no longer kept.</p>
        ) : (
          <div className="max-h-64 overflow-auto rounded-md border border-line bg-bg px-3 py-2 font-mono text-[11.5px] leading-5">
            <LogLines lines={lines} />
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button className={SMALL} onClick={() => onLog(span.ended_at)}>
          Show in the log
        </Button>
        <Button className={SMALL} onClick={() => copy([spanText(span), ...lines.map(lineText)].join('\n'))}>
          {copyLabel(copied, 'Copy details')}
        </Button>
        <Button className={SMALL} title={`Copy trace id ${span.trace_id}`} onClick={() => copyId(span.trace_id)}>
          {copyLabel(copiedId, 'Copy trace id')}
        </Button>
        {sessionId && (
          <Link className="self-center px-1 text-xs text-accent-700 underline" to={sessionPath(sessionId)}>
            Open the Session
          </Link>
        )}
      </div>
    </div>
  );
}

/** Diagnostics › Traces: every span kept, searched and opened, with the busiest and slowest under them. */
export function TracesView({
  text,
  onText,
  onLog,
}: {
  text: string;
  onText: (text: string) => void;
  onLog: (at: string) => void;
}) {
  const [kind, setKind] = useState<SpanKind | typeof EVERY_KIND>(EVERY_KIND);
  const [status, setStatus] = useState(SpanStatus.Any);
  const [open, setOpen] = useState<string | null>(null);
  const spans = useSpans({ q: text.slice(0, SEARCH_LIMIT), status, ...(kind === EVERY_KIND ? {} : { kind }) });
  const summary = useTraceSummary().data;
  const rows = spans.data?.data ?? [];
  const find = (next: string) => {
    setKind(EVERY_KIND);
    setStatus(SpanStatus.Any);
    onText(next);
  };
  return (
    <>
      <Section
        title="Trace spans"
        sub="Each API request, agent run and Scan since the daemon started, and what each browser timed: the latest 5,000. Open one for its log lines."
        aside={
          summary && (
            <span className="text-xs text-neutral-700">
              {summary.span_count} spans, {summary.failure_count} failed, {summary.slow_count} took{' '}
              {ms(summary.slow_threshold_ms)} or more
            </span>
          )
        }
      >
        <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
          <input
            type="search"
            aria-label="Search the spans"
            placeholder="Search route, cause, trace id or Session id"
            className={SEARCH}
            maxLength={SEARCH_LIMIT}
            value={text}
            onChange={(event) => onText(event.target.value)}
          />
          <Dropdown label="Kind of span" className="min-w-36" value={kind} options={KINDS} onChange={setKind} />
          <Segmented label="Outcome" hideLabel options={STATUSES} value={status} onChange={setStatus} />
        </div>
        {spans.isPending ? (
          <Empty>Loading spans…</Empty>
        ) : spans.isError ? (
          <Empty>Could not read spans: {spans.error.message}</Empty>
        ) : rows.length === 0 ? (
          <Empty>{spans.data.meta.kept === 0 ? 'No spans yet.' : 'No spans match.'}</Empty>
        ) : (
          <>
            <div className="max-h-[62vh] overflow-auto">
              <table className={TABLE}>
                <thead>
                  <tr className={HEAD}>
                    <th>When</th>
                    <th>Name</th>
                    <th>Kind</th>
                    <th>Result</th>
                    <th>Took</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((span) => {
                    const isOpen = open === span.span_id;
                    return (
                      <Fragment key={span.span_id}>
                        <tr className="border-b border-line last:border-0 hover:bg-neutral-100">
                          <td className="whitespace-nowrap">{when(span.ended_at)}</td>
                          <td className="font-mono">
                            <button
                              type="button"
                              aria-expanded={isOpen}
                              onClick={() => setOpen(isOpen ? null : span.span_id)}
                              className="cursor-pointer border-0 bg-transparent p-0 text-left font-[inherit] text-text hover:text-accent-700 hover:underline"
                            >
                              {span.name}
                            </button>
                          </td>
                          <td>{SPAN_KIND_LABEL[span.kind]}</td>
                          <td className={span.cause === null ? 'text-neutral-700' : 'font-mono text-accent-700'}>
                            {span.cause ?? 'ok'}
                          </td>
                          <td className={summary && span.duration_ms >= summary.slow_threshold_ms ? 'text-warn' : ''}>
                            {ms(span.duration_ms)}
                          </td>
                        </tr>
                        {isOpen && (
                          <tr className="border-b border-line bg-neutral-100">
                            <td colSpan={5}>
                              <div className="px-2 py-3">
                                <SpanDetail span={span} onLog={onLog} />
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {spans.data.meta.matched > rows.length && (
              <p className="m-0 border-t border-line px-4 py-2 text-xs text-neutral-700">
                The latest {rows.length} of {spans.data.meta.matched} that match.
              </p>
            )}
          </>
        )}
        <TraceFileLine />
      </Section>
      {summary && summary.span_count > 0 && (
        <Section title="Where the time goes" sub="By name, since the daemon started. Pick one to see its spans above.">
          {summary.first_span_at && summary.last_span_at && (
            <div className="px-5 py-4">
              <Figure value={`${when(summary.first_span_at)} – ${when(summary.last_span_at)}`} label="first to last" />
            </div>
          )}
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
              {summary.top_spans.map((span) => (
                <tr key={span.name} className="border-b border-line last:border-0">
                  <td className="font-mono">
                    <Find text={span.name} onFind={() => find(span.name)} />
                  </td>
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
              </tr>
            </thead>
            <tbody>
              {summary.slowest_spans.map((span) => (
                <tr key={span.span_id} className="border-b border-line last:border-0">
                  <td className="font-mono">
                    <Find
                      text={span.name}
                      onFind={() => {
                        find(span.trace_id);
                        setOpen(span.span_id);
                      }}
                    />
                  </td>
                  <td>{ms(span.duration_ms)}</td>
                  <td>{when(span.ended_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}
    </>
  );
}

function Find({ text, onFind }: { text: string; onFind: () => void }) {
  return (
    <button
      type="button"
      title="Show in the list above"
      onClick={onFind}
      className="cursor-pointer border-0 bg-transparent p-0 text-left font-[inherit] text-text hover:text-accent-700 hover:underline"
    >
      {text}
    </button>
  );
}

/** The trace file as `ops-console trace summary` reads it, with lines that are no span counted as parse errors. */
export function TraceFileLine() {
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
