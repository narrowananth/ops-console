import type { ReactNode } from 'react';

/** Which way a figure moving up reads: better, worse, or neither (cost and tokens only say how much was done). */
export type Better = 'up' | 'down' | 'neither';

/**
 * How a figure moved from the range before: an arrow, the change in words, and a tone. The arrow and the words carry
 * the meaning, so the tone is never alone. Null when the range before had nothing to compare with.
 */
export function Delta({
  now,
  before,
  better,
  points = false,
}: {
  now: number | null;
  before: number | null;
  better: Better;
  /** A rate: the change reads in points (`+4 pts`), not as a share of the rate before. */
  points?: boolean;
}) {
  if (now === null || before === null) return null;
  const change = points ? Math.round((now - before) * 100) : before === 0 ? null : (now - before) / before;
  if (change === null) {
    return now === 0 ? null : <span className="text-[11px] text-neutral-700">new this range</span>;
  }
  const flat = points ? change === 0 : Math.abs(change) < 0.005;
  const up = change > 0;
  const tone =
    flat || better === 'neither'
      ? 'text-neutral-700'
      : (up && better === 'up') || (!up && better === 'down')
        ? 'text-ok'
        : 'text-accent-700';
  const size = points ? `${Math.abs(change)} pts` : `${Math.round(Math.abs(change) * 100)}%`;
  return (
    <span className={`inline-flex items-center gap-0.5 font-mono text-[11px] font-semibold ${tone}`}>
      <span aria-hidden>{flat ? '→' : up ? '↑' : '↓'}</span>
      {flat ? 'same' : size}
      <span className="sr-only">{flat ? ' as' : up ? ' more than' : ' less than'} the range before</span>
    </span>
  );
}

/**
 * One series over the days of a range: a 2px line with the area under it, the last day marked, and a hover target per
 * day that names the day and its value. A day with no value (a rate with no run) leaves a gap. With `onHover`, the day
 * under the pointer is reported, and `hover` draws a hairline on that day, so several lines can read one day together.
 */
export function Sparkline({
  values,
  labels,
  format,
  color,
  hover = null,
  onHover,
  className = 'h-8',
}: {
  values: (number | null)[];
  labels: string[];
  format: (value: number) => string;
  color: string;
  hover?: number | null;
  onHover?: (index: number | null) => void;
  className?: string;
}) {
  if (values.length < 2) return null;
  const width = 120;
  const height = 32;
  const known = values.filter((value): value is number => value !== null);
  const max = Math.max(...known, 0);
  const min = Math.min(...known, 0);
  const span = max - min || 1;
  const x = (index: number) => (index / (values.length - 1)) * width;
  const y = (value: number) => height - 2 - ((value - min) / span) * (height - 4);
  const runs: [number, number][][] = [];
  values.forEach((value, index) => {
    if (value === null) return;
    const last = runs.at(-1);
    if (last && values[index - 1] !== null && index > 0) last.push([x(index), y(value)]);
    else runs.push([[x(index), y(value)]]);
  });
  const lastIndex = values.findLastIndex((value) => value !== null);
  const lastValue = values[lastIndex];
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className={`block w-full overflow-visible ${className}`}
      role="img"
      onPointerLeave={onHover ? () => onHover(null) : undefined}
      aria-label={`Per day: ${values.map((value, index) => `${labels[index]} ${value === null ? 'none' : format(value)}`).join(', ')}`}
    >
      {runs.map((run) => {
        const line = run.map(([px, py]) => `${px},${py}`).join(' ');
        const first = run[0];
        const end = run.at(-1);
        return (
          <g key={line}>
            {first && end && run.length > 1 && (
              <polygon points={`${first[0]},${height} ${line} ${end[0]},${height}`} fill={color} opacity={0.12} />
            )}
            {run.length === 1 && first && <circle cx={first[0]} cy={first[1]} r={1.5} fill={color} />}
            <polyline
              points={line}
              fill="none"
              stroke={color}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          </g>
        );
      })}
      {hover !== null && hover >= 0 && hover < values.length && (
        <line
          x1={x(hover)}
          x2={x(hover)}
          y1={0}
          y2={height}
          stroke="var(--color-neutral-500)"
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
        />
      )}
      {lastValue !== null && lastValue !== undefined && (
        <circle cx={x(lastIndex)} cy={y(lastValue)} r={2.5} fill={color} vectorEffect="non-scaling-stroke" />
      )}
      {values.map((value, index) => (
        <rect
          // biome-ignore lint/suspicious/noArrayIndexKey: one target per day, in day order
          key={index}
          x={x(index) - width / values.length / 2}
          y={0}
          width={width / values.length}
          height={height}
          fill="transparent"
          onPointerEnter={onHover ? () => onHover(index) : undefined}
        >
          <title>{`${labels[index]}: ${value === null ? 'no runs' : format(value)}`}</title>
        </rect>
      ))}
    </svg>
  );
}

export type Bar = { key: string; label: ReactNode; value: number; shown: string; note?: ReactNode; tip?: string };

/**
 * Named rows, each with a thin bar sized against the largest. One measure, one hue: the bar says how much, the label
 * says what. The numbers sit beside the bar in text ink.
 */
export function BarList({ bars, color, empty }: { bars: Bar[]; color: string; empty: string }) {
  if (bars.length === 0) return <p className="m-0 py-3 text-xs text-neutral-700">{empty}</p>;
  const max = Math.max(...bars.map((bar) => bar.value), 0) || 1;
  return (
    <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
      {bars.map((bar) => (
        <li key={bar.key} title={bar.tip} className="min-w-0">
          <div className="flex items-baseline gap-2 text-[12.5px]">
            <span className="min-w-0 flex-1 truncate">{bar.label}</span>
            {bar.note && <span className="flex-none text-[11px] text-neutral-700">{bar.note}</span>}
            <span className="flex-none font-mono text-xs font-semibold">{bar.shown}</span>
          </div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-neutral-200">
            <div
              className="h-full rounded-full"
              style={{ width: `${Math.max((bar.value / max) * 100, bar.value > 0 ? 2 : 0)}%`, backgroundColor: color }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}
