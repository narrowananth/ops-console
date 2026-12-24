import {
  LogLevel,
  type LogLine,
  type OtlpExport,
  OtlpSignal,
  type SystemFootprint,
  type TraceSummary,
} from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { Section } from '../../app/page';
import { Button, Spinner } from '../../components/ui/button';
import { duration } from '../../components/ui/elapsed';
import { Empty } from '../../components/ui/empty';
import { formatBytes } from '../../lib/bytes';
import { copyLabel, useCopy } from '../../lib/clipboard';
import {
  useDaemonLog,
  useOtlpExport,
  useSpans,
  useSystemFootprint,
  useTraceSummary,
} from '../../lib/diagnostics-queries';
import { useStartTriage } from '../../lib/feedback-queries';
import { useStored } from '../../lib/remember';
import { sessionPath } from '../../workspace/links';
import { LogLines, lineText } from './log';
import { Ago, type DiagnosticsView, SMALL, when } from './look';
import { SpanDetail, spanText, useSpanLog } from './traces';

/** What the triage request takes. */
const TRIAGE_MAX = 4000;
/** Occurrences a problem lists once opened. */
const SHOWN = 20;

type Problem = {
  key: string;
  title: string;
  cause: string;
  count: number;
  lastAt: string;
} & (
  | { from: 'span' }
  | { from: 'log'; level: LogLevel; lines: LogLine[] }
  | { from: 'state'; view: DiagnosticsView; action: string }
);

const LINK =
  'cursor-pointer border-0 bg-transparent p-0 text-left font-[inherit] text-accent-700 underline hover:text-text';

/** A message with its ids, numbers and quoted values out, so two lines about the same thing group as one. */
export const shapeOf = (message: string) =>
  (message.split('\n')[0] ?? '')
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/gi, '…')
    .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{8,}\b/gi, '…')
    .replace(/\d+/g, '…');

function logProblems(lines: LogLine[]): Problem[] {
  const groups = new Map<string, LogLine[]>();
  for (const line of lines) {
    if (line.level === LogLevel.Info) continue;
    const key = `log ${line.context} ${shapeOf(line.message)}`;
    const group = groups.get(key);
    if (group) group.push(line);
    else groups.set(key, [line]);
  }
  return [...groups].flatMap(([key, group]) => {
    const last = group.at(-1);
    if (!last) return [];
    const cause = last.message.split('\n')[0] ?? '';
    return [
      {
        from: 'log',
        key,
        title: last.context,
        cause,
        count: group.length,
        lastAt: last.at,
        level: last.level,
        lines: group,
      },
    ];
  });
}

const spanProblems = (summary: TraceSummary | undefined): Problem[] =>
  (summary?.common_failures ?? []).map((failure) => ({
    from: 'span',
    key: `span ${failure.name} ${failure.cause}`,
    title: failure.name,
    cause: failure.cause,
    count: failure.count,
    lastAt: failure.last_seen_at,
  }));

/** What is wrong now and has no event of its own: a failing process read, an export that does not arrive. */
function stateProblems(system: SystemFootprint | undefined, otlp: OtlpExport | undefined): Problem[] {
  const problems: Problem[] = [];
  if (system?.collector.error) {
    problems.push({
      from: 'state',
      key: 'state readings',
      title: 'Process readings',
      cause: system.collector.error,
      count: 1,
      lastAt: system.read_at,
      view: 'machine',
      action: 'Open Machine',
    });
  }
  for (const signal of Object.values(OtlpSignal)) {
    const state = otlp?.[signal];
    if (!state?.last_error) continue;
    problems.push({
      from: 'state',
      key: `state otlp ${signal}`,
      title: `OTLP export, ${signal}`,
      cause: state.last_error,
      count: state.failed,
      lastAt: system?.read_at ?? new Date().toISOString(),
      view: 'setup',
      action: 'Open OTLP export',
    });
  }
  return problems;
}

/** Everything wrong since the daemon started, latest first, and which of it the operator hid. */
export function useProblems() {
  const traces = useTraceSummary();
  const log = useDaemonLog();
  const system = useSystemFootprint();
  const otlp = useOtlpExport();
  const [hidden, setHidden] = useStored('diagnostics.hidden-problems', z.record(z.string(), z.string()), {});
  const all = [
    ...stateProblems(system.data, otlp.data),
    ...[...spanProblems(traces.data), ...logProblems(log.data?.lines ?? [])].sort((a, b) =>
      b.lastAt.localeCompare(a.lastAt),
    ),
  ];
  // Hidden until it happens again: a later time than the one it was hidden at brings it back.
  const isHidden = (problem: Problem) => problem.from !== 'state' && (hidden[problem.key] ?? '') >= problem.lastAt;
  return {
    pending: traces.isPending || log.isPending,
    errors: [traces.error, log.error].filter((error) => error !== null),
    open: all.filter((problem) => !isHidden(problem)),
    hidden: all.filter(isHidden),
    system: system.data,
    hide: (problems: Problem[]) => {
      const kept = new Set(all.map((problem) => problem.key));
      setHidden((now) =>
        Object.fromEntries([
          ...Object.entries(now).filter(([key]) => kept.has(key)),
          ...problems.map((problem) => [problem.key, problem.lastAt]),
        ]),
      );
    },
    showAll: () => setHidden({}),
  };
}

/**
 * Diagnostics › Problems: what went wrong, grouped, each opening to every time it happened with its log and the ways
 * to act on it.
 */
export function ProblemsView({
  problems,
  onView,
  onLog,
}: {
  problems: ReturnType<typeof useProblems>;
  onView: (view: DiagnosticsView) => void;
  onLog: (at: string) => void;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const { open, hidden, system } = problems;
  return (
    <>
      {system && (
        <ul className="m-0 mb-6 flex list-none flex-wrap gap-x-6 gap-y-1 p-0 px-1 text-xs text-neutral-700">
          <li>Daemon up {duration(system.daemon.uptime_seconds * 1000)}</li>
          <li>{formatBytes(system.daemon.rss_bytes)} daemon memory</li>
          <li>{formatBytes(system.free_memory_bytes)} memory free</li>
          {system.disk_free_bytes !== null && <li>{formatBytes(system.disk_free_bytes)} disk free</li>}
          <li>
            <button type="button" className={LINK} onClick={() => onView('machine')}>
              Processes and usage
            </button>
          </li>
        </ul>
      )}
      <Section
        title="Problems"
        sub="Failed requests, agent runs and Scans, and the warnings and errors in the log, since the daemon started. Open one to see each time it happened."
        aside={
          open.some((problem) => problem.from !== 'state') ? (
            <Button
              className={SMALL}
              title="Each comes back when it happens again"
              onClick={() => problems.hide(open.filter((problem) => problem.from !== 'state'))}
            >
              Hide all
            </Button>
          ) : undefined
        }
      >
        {problems.errors.map((error) => (
          <p key={error.message} className="m-0 border-b border-line px-5 py-2 text-xs text-accent-700">
            Could not read everything: {error.message}
          </p>
        ))}
        {problems.pending ? (
          <Empty>Looking for problems…</Empty>
        ) : open.length === 0 ? (
          problems.errors.length === 0 && (
            <Empty>{hidden.length === 0 ? 'Nothing has gone wrong since the daemon started.' : 'Nothing new.'}</Empty>
          )
        ) : (
          <ul aria-label="Problems" className="m-0 list-none divide-y divide-line p-0">
            {open.map((problem) => (
              <ProblemRow
                key={problem.key}
                problem={problem}
                isOpen={openKey === problem.key}
                onToggle={() => setOpenKey(openKey === problem.key ? null : problem.key)}
                onHide={() => problems.hide([problem])}
                onView={onView}
                onLog={onLog}
              />
            ))}
          </ul>
        )}
        {hidden.length > 0 && (
          <p className="m-0 flex items-center gap-3 border-t border-line px-5 py-2 text-xs text-neutral-700">
            {hidden.length} hidden until {hidden.length === 1 ? 'it happens' : 'they happen'} again.
            <button type="button" className={LINK} onClick={problems.showAll}>
              Show {hidden.length === 1 ? 'it' : 'them'}
            </button>
          </p>
        )}
      </Section>
    </>
  );
}

function ProblemRow({
  problem,
  isOpen,
  onToggle,
  onHide,
  onView,
  onLog,
}: {
  problem: Problem;
  isOpen: boolean;
  onToggle: () => void;
  onHide: () => void;
  onView: (view: DiagnosticsView) => void;
  onLog: (at: string) => void;
}) {
  const warning = problem.from === 'log' && problem.level === LogLevel.Warn;
  const words = (
    <>
      <span className={`mt-1.5 size-2 flex-none rounded-full ${warning ? 'bg-warn' : 'bg-accent'}`} aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-mono text-xs font-semibold">
          {problem.from === 'log' && <span className="font-sans font-normal text-neutral-700">Log </span>}
          {problem.title}
        </span>
        <span className={`block font-mono text-xs break-words ${isOpen ? '' : 'line-clamp-2'} text-neutral-700`}>
          {problem.cause}
        </span>
      </span>
      <span className="flex-none text-right text-xs text-neutral-700">
        <span className="block font-semibold text-text">{problem.count === 1 ? 'once' : `${problem.count} times`}</span>
        {problem.from === 'state' ? 'now' : <Ago at={Date.parse(problem.lastAt)} />}
      </span>
    </>
  );
  if (problem.from === 'state') {
    return (
      <li className="flex items-start gap-3 px-5 py-3">
        {words}
        <Button className={SMALL} onClick={() => onView(problem.view)}>
          {problem.action}
        </Button>
      </li>
    );
  }
  return (
    <li>
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={onToggle}
        className="flex w-full cursor-pointer items-start gap-3 border-0 bg-transparent px-5 py-3 text-left font-[inherit] text-text hover:bg-neutral-100"
      >
        {words}
      </button>
      {isOpen && (
        <div className="grid gap-4 border-t border-line bg-neutral-100 px-5 py-4">
          {problem.from === 'span' ? (
            <SpanProblem problem={problem} onHide={onHide} onLog={onLog} />
          ) : (
            <LogProblem problem={problem} lines={problem.lines} onHide={onHide} onLog={onLog} />
          )}
        </div>
      )}
    </li>
  );
}

function SpanProblem({
  problem,
  onHide,
  onLog,
}: {
  problem: Problem;
  onHide: () => void;
  onLog: (at: string) => void;
}) {
  const spans = useSpans({ name: problem.title, cause: problem.cause, limit: SHOWN });
  const [picked, setPicked] = useState<string | null>(null);
  const rows = spans.data?.data ?? [];
  const span = rows.find((row) => row.span_id === picked) ?? rows[0] ?? null;
  const { lines } = useSpanLog(span);
  if (spans.isPending) return <p className="m-0 text-xs text-neutral-700">Loading each time it happened…</p>;
  if (spans.isError) return <p className="m-0 text-xs text-accent-700">Could not read it: {spans.error.message}</p>;
  if (span === null) return <p className="m-0 text-xs text-neutral-700">Its spans are no longer kept.</p>;
  return (
    <>
      <Actions text={[headline(problem), spanText(span), ...lines.map(lineText)].join('\n')} onHide={onHide} />
      {rows.length > 1 && (
        <Times
          times={rows.map((row) => ({ key: row.span_id, at: row.ended_at }))}
          on={span.span_id}
          onPick={setPicked}
        />
      )}
      <SpanDetail key={span.span_id} span={span} onLog={onLog} />
    </>
  );
}

function LogProblem({
  problem,
  lines,
  onHide,
  onLog,
}: {
  problem: Problem;
  lines: LogLine[];
  onHide: () => void;
  onLog: (at: string) => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const [copied, copy] = useCopy();
  const latest = lines.slice(-SHOWN).reverse();
  const line = latest.find((one) => String(one.seq) === picked) ?? latest[0];
  if (!line) return null;
  return (
    <>
      <Actions text={[headline(problem), lineText(line)].join('\n')} onHide={onHide} />
      {latest.length > 1 && (
        <Times
          times={latest.map((one) => ({ key: String(one.seq), at: one.at }))}
          on={String(line.seq)}
          onPick={setPicked}
        />
      )}
      <div className="max-h-64 overflow-auto rounded-md border border-line bg-bg px-3 py-2 font-mono text-[11.5px] leading-5">
        <LogLines lines={[line]} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button className={SMALL} onClick={() => onLog(line.at)}>
          Show in the log
        </Button>
        <Button className={SMALL} onClick={() => copy(lineText(line))}>
          {copyLabel(copied, 'Copy line')}
        </Button>
      </div>
    </>
  );
}

const headline = (problem: Problem) =>
  `${problem.title}: ${problem.cause}\nHappened ${problem.count === 1 ? 'once' : `${problem.count} times`} since the daemon started, last at ${problem.lastAt}.`;

/** Each time a problem happened, latest first; the one picked is shown under them. */
function Times({
  times,
  on,
  onPick,
}: {
  times: { key: string; at: string }[];
  on: string;
  onPick: (key: string) => void;
}): ReactNode {
  return (
    <fieldset className="m-0 flex min-w-0 flex-wrap gap-1.5 border-0 p-0">
      <legend className="mb-1 p-0 text-[11px] font-semibold text-neutral-700">
        {times.length === SHOWN ? `The latest ${SHOWN} times` : 'Each time'}
      </legend>
      {times.map(({ key, at }) => (
        <button
          key={key}
          type="button"
          aria-pressed={key === on}
          onClick={() => onPick(key)}
          className={`cursor-pointer rounded-md border px-2 py-1 font-mono text-[11px] ${key === on ? 'border-accent-400 bg-card font-semibold' : 'border-line bg-transparent text-neutral-700 hover:bg-card'}`}
        >
          {when(at)}
        </button>
      ))}
    </fieldset>
  );
}

/** Handing a problem to an agent, with what is known about it, or hiding it. */
function Actions({ text, onHide }: { text: string; onHide: () => void }) {
  const triage = useStartTriage();
  const navigate = useNavigate();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="primary"
        className={SMALL}
        disabled={triage.isPending}
        title="Starts a Triage Session with these details and this install's facts"
        onClick={() =>
          triage.mutate(
            { description: text.slice(0, TRIAGE_MAX) },
            { onSuccess: (started) => navigate(sessionPath(started.session_id)) },
          )
        }
      >
        {triage.isPending && <Spinner />}
        Ask an agent
      </Button>
      <Button className={SMALL} title="Comes back when it happens again" onClick={onHide}>
        Hide
      </Button>
      {triage.isError && <span className="text-xs text-accent-700">{triage.error.message}</span>}
    </div>
  );
}
