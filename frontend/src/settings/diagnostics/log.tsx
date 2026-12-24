import { LOG_LEVEL_RANK, LOG_LEVEL_TEXT, LogLevel, type LogLine } from '@ops-console/shared';
import { useEffect, useRef, useState } from 'react';
import { Section } from '../../app/page';
import { Button } from '../../components/ui/button';
import { Dropdown } from '../../components/ui/dropdown';
import { Empty } from '../../components/ui/empty';
import { Segmented } from '../../components/ui/segmented';
import { copyLabel, useCopy } from '../../lib/clipboard';
import { useDaemonLog, useOpenLogsFolder } from '../../lib/diagnostics-queries';
import { ascending } from '../../lib/sort';
import { SEARCH, SMALL, when } from './look';

/** How far either side of a moment the log shows when it is opened at one. */
const AROUND_MS = 10_000;
const EVERY_SOURCE = '';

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

export const lineText = (line: LogLine) => `${line.at} ${LOG_LEVEL_TEXT[line.level]} [${line.context}] ${line.message}`;

/** The lines written from `from` to `to`, in milliseconds. */
export const linesBetween = (lines: LogLine[], from: number, to: number) =>
  lines.filter((line) => {
    const at = Date.parse(line.at);
    return at >= from && at <= to;
  });

/** Log lines as they are written; with `onPick`, a line's time opens the log around it. */
export function LogLines({ lines, onPick }: { lines: LogLine[]; onPick?: (at: string) => void }) {
  return lines.map((line) => (
    <div key={line.seq} className="whitespace-pre-wrap break-words">
      {onPick ? (
        <button
          type="button"
          title="Show everything logged around this line"
          onClick={() => onPick(line.at)}
          className="cursor-pointer border-0 bg-transparent p-0 font-[inherit] text-neutral-600 hover:text-accent-700 hover:underline"
        >
          {when(line.at)}
        </button>
      ) : (
        <span className="text-neutral-600">{when(line.at)}</span>
      )}{' '}
      <span className={`font-semibold ${LEVEL_COLOUR[line.level]}`}>{LOG_LEVEL_TEXT[line.level]} </span>
      <span className="text-neutral-700">[{line.context}] </span>
      {line.message}
    </div>
  ));
}

/** Diagnostics › Log: the daemon's latest lines, searched, narrowed to a source or level, or opened at a moment. */
export function LogView({ at, onAt }: { at: string | null; onAt: (at: string | null) => void }) {
  const [level, setLevel] = useState(LogLevel.Info);
  const [source, setSource] = useState(EVERY_SOURCE);
  const [text, setText] = useState('');
  // Paused, it shows the lines it had; Problems still follows the log.
  const [paused, setPaused] = useState<LogLine[] | null>(null);
  const [copied, copy] = useCopy();
  const log = useDaemonLog();
  const open = useOpenLogsFolder();
  const box = useRef<HTMLDivElement>(null);
  const all = paused ?? log.data?.lines ?? [];
  const middle = at === null ? Number.NaN : Date.parse(at);
  const moment = Number.isNaN(middle) ? null : middle;
  const near = moment === null ? all : linesBetween(all, moment - AROUND_MS, moment + AROUND_MS);
  const wanted = text.trim().toLowerCase();
  const lines = near.filter(
    (line) =>
      LOG_LEVEL_RANK[line.level] >= LOG_LEVEL_RANK[level] &&
      (source === EVERY_SOURCE || line.context === source) &&
      (wanted === '' || `${line.context} ${line.message}`.toLowerCase().includes(wanted)),
  );
  const sources = ascending(
    [...new Set([...all.map((line) => line.context), ...(source ? [source] : [])])],
    (name) => name,
  );
  const narrowed = level !== LogLevel.Info || source !== EVERY_SOURCE || wanted !== '';
  const clear = () => {
    setLevel(LogLevel.Info);
    setSource(EVERY_SOURCE);
    setText('');
  };
  const last = lines.at(-1)?.seq;
  // Opens at the latest line and keeps to it as lines come in, unless the operator scrolled up to read.
  const following = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a new line arrives or others are shown
  useEffect(() => {
    const node = box.current;
    if (node && moment === null && following.current) node.scrollTop = node.scrollHeight;
  }, [last, lines.length, moment]);
  // Opened at a moment, it shows that moment's line in the middle.
  const drawn = lines.length > 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per moment, when its lines are drawn
  useEffect(() => {
    const node = box.current;
    if (!node || moment === null) return;
    const line = node.children[lines.findIndex((one) => Date.parse(one.at) >= moment)];
    if (!line) return;
    const from = line.getBoundingClientRect().top - node.getBoundingClientRect().top;
    node.scrollTop += from - node.clientHeight / 2;
    // Back from the moment, the log is at its latest line again.
    return () => {
      following.current = true;
    };
  }, [moment, drawn]);
  return (
    <Section
      title="Daemon log"
      sub={
        <>
          The latest 2,000 lines since the daemon started. Pick a line's time to see everything logged around it.{' '}
          <code>ops-console logs</code> shows the whole log.
        </>
      }
      aside={
        <div className="flex items-center gap-2">
          <Button className={SMALL} disabled={lines.length === 0} onClick={() => copy(lines.map(lineText).join('\n'))}>
            {copyLabel(copied, 'Copy shown')}
          </Button>
          <Button className={SMALL} onClick={() => setPaused((was) => (was ? null : all))}>
            {paused ? 'Resume' : 'Pause'}
          </Button>
          <Button className={SMALL} disabled={open.isPending} onClick={() => open.mutate()}>
            Open logs folder
          </Button>
        </div>
      }
    >
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
        <input
          type="search"
          aria-label="Search the log"
          placeholder="Search message or source"
          className={SEARCH}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <Dropdown
          label="Source"
          className="min-w-40"
          value={source}
          options={[
            { value: EVERY_SOURCE, label: 'Every source' },
            ...sources.map((name) => ({ value: name, label: name })),
          ]}
          onChange={setSource}
        />
        <Segmented label="Level" hideLabel options={LEVELS} value={level} onChange={setLevel} />
      </div>
      {open.isError && (
        <p className="m-0 border-b border-line px-4 py-2 text-xs text-accent-700">{open.error.message}</p>
      )}
      {moment !== null && (
        <div className="flex items-center gap-3 border-b border-line px-4 py-2 text-xs">
          <span>10 seconds either side of {new Date(moment).toLocaleTimeString()}</span>
          <Button className={SMALL} onClick={() => onAt(null)}>
            Show the whole log
          </Button>
        </div>
      )}
      {log.isPending ? (
        <Empty>Loading the log…</Empty>
      ) : log.isError ? (
        <Empty>Could not read the log: {log.error.message}</Empty>
      ) : lines.length === 0 ? (
        <Empty>
          {narrowed ? (
            <span className="flex items-center gap-3">
              No log lines match.
              <Button className={SMALL} onClick={clear}>
                Clear filters
              </Button>
            </span>
          ) : moment !== null ? (
            'Nothing was logged then, or the lines are no longer kept.'
          ) : (
            'No log lines yet.'
          )}
        </Empty>
      ) : (
        <div
          ref={box}
          onScroll={({ currentTarget: node }) => {
            following.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
          }}
          className="max-h-[max(15rem,calc(100dvh-23rem))] overflow-auto px-4 py-3 font-mono text-[11.5px] leading-5"
        >
          <LogLines
            lines={lines}
            onPick={(picked) => {
              clear();
              onAt(picked);
            }}
          />
        </div>
      )}
    </Section>
  );
}
