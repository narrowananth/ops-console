import { HEALTH_INTERVAL_MS, type Server, ServerRange, type ServerSample } from '@ops-console/shared';
import { type KeyboardEvent, type PointerEvent, useState } from 'react';
import { Empty } from '../components/ui/empty';
import { Segmented } from '../components/ui/segmented';
import { formatBytes } from '../lib/bytes';
import { useHealthChecksSetting } from '../lib/queries';
import { useServerHistory } from '../lib/server-queries';
import { runsOf } from './figures';
import { Block, CARD, Failure } from './server-parts';

const HOUR_MS = 3_600_000;
/** How long each range is, and how far apart its points are. */
const RANGES: Record<ServerRange, { label: string; words: string; ms: number; step: number }> = {
  [ServerRange.Hour]: { label: '1 h', words: 'the last hour', ms: HOUR_MS, step: 60_000 },
  [ServerRange.Day]: { label: '24 h', words: 'the last 24 hours', ms: 24 * HOUR_MS, step: 900_000 },
  [ServerRange.Week]: { label: '7 d', words: 'the last 7 days', ms: 168 * HOUR_MS, step: HOUR_MS },
  [ServerRange.Month]: { label: '30 d', words: 'the last 30 days', ms: 720 * HOUR_MS, step: 6 * HOUR_MS },
};

type Measure = {
  key: Exclude<keyof ServerSample, 'at'>;
  title: string;
  format: (value: number) => string;
  /** The top of the scale for a peak. */
  top: (peak: number) => number;
};

const firstOver = (steps: number[], peak: number): number => steps.find((step) => step >= peak) ?? peak;
const percent = (value: number) => `${value < 10 ? value.toFixed(1) : Math.round(value)}%`;
const percentTop = (peak: number) => firstOver([10, 25, 50, 100], peak);
const rate = (value: number) => `${formatBytes(Math.round(value))}/s`;
const rateTop = (peak: number) =>
  firstOver(
    [1024, 1024 ** 2, 1024 ** 3].flatMap((unit) => [1, 2, 5, 10, 20, 50, 100, 200, 500].map((step) => step * unit)),
    peak,
  );

const MEASURES: Measure[] = [
  { key: 'cpu_percent', title: 'CPU', format: percent, top: percentTop },
  { key: 'memory_percent', title: 'Memory', format: percent, top: percentTop },
  {
    key: 'load',
    title: 'Load',
    format: (value) => value.toFixed(2),
    top: (peak) => firstOver([0.5, 1, 2, 4, 8, 16, 32, 64, 128, 256], peak),
  },
  { key: 'disk_percent', title: 'Fullest disk', format: percent, top: percentTop },
  { key: 'received', title: 'Network in', format: rate, top: rateTop },
  { key: 'sent', title: 'Network out', format: rate, top: rateTop },
];

/** How the Server did over a range: one small chart a measure, with one pointer across all of them. */
export function Trends({ server }: { server: Server }) {
  const [range, setRange] = useState(ServerRange.Day);
  const history = useServerHistory(server.id, range);
  const every = HEALTH_INTERVAL_MS[useHealthChecksSetting().current.servers] ?? 0;
  const [hover, setHover] = useState<number | null>(null);
  const samples = history.data ?? [];
  const shown = MEASURES.filter(({ key }) => samples.some((sample) => sample[key] !== null));
  return (
    <Block
      title="Trends"
      sub="One reading a minute at most, kept for 30 days"
      aside={
        <Segmented
          label="Range"
          hideLabel
          value={range}
          options={Object.values(ServerRange).map((value) => ({ value, label: RANGES[value].label }))}
          onChange={(next) => {
            setHover(null);
            setRange(next);
          }}
        />
      }
    >
      {history.isPending ? (
        <div className={CARD}>
          <Empty>Reading the history…</Empty>
        </div>
      ) : history.isError ? (
        <Failure>Could not read the history: {history.error.message}</Failure>
      ) : samples.length < 2 || shown.length === 0 ? (
        <div className={CARD}>
          <Empty>
            Not enough readings in {RANGES[range].words} to draw yet. The curves fill in as the console checks the
            Server.
          </Empty>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((measure) => (
            <Trend
              key={measure.key}
              measure={measure}
              samples={samples}
              range={range}
              every={every}
              end={Math.max(history.dataUpdatedAt, Date.parse(samples.at(-1)?.at ?? ''))}
              hover={hover}
              onHover={setHover}
            />
          ))}
        </div>
      )}
    </Block>
  );
}

const timeText = (at: number, range: ServerRange) =>
  new Date(at).toLocaleString(
    undefined,
    range === ServerRange.Hour || range === ServerRange.Day
      ? { hour: '2-digit', minute: '2-digit' }
      : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' },
  );

const edgeText = (at: number, range: ServerRange) =>
  range === ServerRange.Hour || range === ServerRange.Day
    ? timeText(at, range)
    : new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

function Trend({
  measure,
  samples,
  range,
  every,
  end,
  hover,
  onHover,
}: {
  measure: Measure;
  samples: ServerSample[];
  range: ServerRange;
  /** How far apart the automatic checks are. */
  every: number;
  /** The right edge: when the history was read. */
  end: number;
  hover: number | null;
  onHover: (at: number | null) => void;
}) {
  const { key, title, format } = measure;
  const { ms, step, words } = RANGES[range];
  const points = samples.flatMap((sample) => {
    const value = sample[key];
    return value === null ? [] : [{ at: Date.parse(sample.at), value }];
  });
  const [first, last] = [points[0], points.at(-1)];
  if (!first || !last) return null;
  const peak = Math.max(...points.map(({ value }) => value));
  const average = points.reduce((sum, { value }) => sum + value, 0) / points.length;
  const top = measure.top(peak);
  // A point is the middle of its stretch, so the oldest can lie a little before the left edge.
  const x = (at: number) => Math.min(100, Math.max(0, ((at - (end - ms)) / ms) * 100));
  const y = (value: number) => 100 - (value / top) * 100;
  const nearest = (at: number) =>
    points.reduce((best, point) => (Math.abs(point.at - at) < Math.abs(best.at - at) ? point : best), last);
  const picked = hover === null ? null : nearest(hover);
  const marked = picked ?? last;
  const grown = last.value - first.value;

  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    onHover(nearest(end - ms + ((event.clientX - box.left) / box.width) * ms).at);
  };
  const onKey = (event: KeyboardEvent) => {
    const by = { ArrowLeft: -1, ArrowRight: 1, Home: -points.length, End: points.length }[event.key];
    if (by === undefined) return;
    event.preventDefault();
    const to = Math.min(points.length - 1, Math.max(0, points.indexOf(marked) + by));
    onHover(points[to]?.at ?? null);
  };

  return (
    <figure aria-label={title} className={`m-0 flex min-w-0 flex-col px-4 pt-3 pb-2.5 ${CARD}`}>
      <figcaption className="flex items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate text-xs text-neutral-700">{title}</span>
        <span className="font-mono text-base font-bold tabular-nums">{format(last.value)}</span>
      </figcaption>
      <div className="mt-0.5 mb-3 text-right text-[11px] text-neutral-700">
        {key === 'disk_percent'
          ? Math.abs(grown) < 0.05
            ? 'no change'
            : `${grown > 0 ? 'up' : 'down'} ${Math.abs(grown).toFixed(1)} points`
          : `average ${format(average)} · peak ${format(peak)}`}
      </div>
      <div
        role="slider"
        tabIndex={0}
        aria-label={`${title} over ${words}`}
        aria-valuemin={0}
        aria-valuemax={points.length - 1}
        aria-valuenow={points.indexOf(marked)}
        aria-valuetext={`${timeText(marked.at, range)}: ${format(marked.value)}`}
        onPointerMove={onMove}
        onPointerLeave={() => onHover(null)}
        onKeyDown={onKey}
        onBlur={() => onHover(null)}
        className="relative h-24 cursor-crosshair rounded-sm"
      >
        <span aria-hidden className="absolute inset-x-0 top-0 border-t border-line" />
        <span aria-hidden className="absolute inset-x-0 top-1/2 border-t border-line" />
        <span aria-hidden className="absolute inset-x-0 bottom-0 h-px bg-divider" />
        <span aria-hidden className="absolute top-0.5 left-0 font-mono text-[10px] text-neutral-600">
          {format(top)}
        </span>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full" aria-hidden>
          {runsOf(points, step, every).map((run) => {
            const line = run.map(({ at, value }) => `${x(at).toFixed(2)},${y(value).toFixed(2)}`).join(' L');
            const from = x(run[0]?.at ?? 0).toFixed(2);
            const to = x(run.at(-1)?.at ?? 0).toFixed(2);
            return (
              <g key={run[0]?.at}>
                <path d={`M${from},100 L${line} L${to},100 Z`} className="fill-info/10" />
                <path
                  // The last bit has no length: it makes a lone reading a dot.
                  d={`M${line} h0`}
                  fill="none"
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                  className="stroke-info"
                />
              </g>
            );
          })}
        </svg>
        {picked && (
          <span aria-hidden className="absolute inset-y-0 w-px bg-neutral-500" style={{ left: `${x(picked.at)}%` }} />
        )}
        <span
          aria-hidden
          className="absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-info ring-2 ring-card"
          style={{ left: `${x(marked.at)}%`, top: `${y(marked.value)}%` }}
        />
        {picked && (
          <span
            aria-hidden
            className="pointer-events-none absolute -top-2 z-1 -translate-y-full rounded-md border border-line bg-popover px-2 py-1 text-[11px] whitespace-nowrap text-text shadow-md"
            style={x(picked.at) > 50 ? { right: `${100 - x(picked.at)}%` } : { left: `${x(picked.at)}%` }}
          >
            <span className="font-mono font-bold">{format(picked.value)}</span>{' '}
            <span className="text-neutral-700">{timeText(picked.at, range)}</span>
          </span>
        )}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-neutral-700">
        <span>{edgeText(end - ms, range)}</span>
        <span>now</span>
      </div>
    </figure>
  );
}
