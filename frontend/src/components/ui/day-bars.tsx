import type { CSSProperties, ReactNode } from 'react';

/** What one stacked part of a day is painted with: a Tailwind class, or a style (a hatch). */
export type DayPaint = { className?: string; style?: CSSProperties };

export type DayPart = { key: string; label: string; value: number; paint: DayPaint };

export type DayColumn = {
  /** Local `YYYY-MM-DD`. */
  date: string;
  /** `Wed 9`. */
  label: string;
  /** `Dec 9`, for a long range where only some days are named. */
  short: string;
  total: number;
  parts: DayPart[];
  /** More lines for the tooltip, after the parts. */
  extra?: string[];
};

export type DaySeries = { key: string; label: ReactNode; paint: DayPaint };

/** A figure in the line above the chart: the first one large. */
export type DaySummary = { value: string; label: string };

/** Above this many days a column has no value over it and only some are named. */
const CROWDED = 14;

/**
 * The console's day chart: a line of figures, then one stacked column per day on a scale with its top, middle and zero
 * marked, the value over each column, the day under it, a tooltip with every part, and a legend with each series' total
 * and share. A column can be a filter (`onPick`), and a hovered day can be shared with other charts (`hover`).
 */
export function DayBars({
  label,
  days,
  today,
  series,
  summary,
  format,
  picked = null,
  hover = null,
  onHover,
  onPick,
}: {
  label: string;
  days: DayColumn[];
  today: string;
  series: DaySeries[];
  summary: DaySummary[];
  format: (value: number) => string;
  picked?: string | null;
  hover?: number | null;
  onHover?: (index: number | null) => void;
  onPick?: (date: string) => void;
}) {
  const max = Math.max(...days.map((day) => day.total), 0.0001);
  const crowded = days.length > CROWDED;
  const tight = days.length > 120;
  const every = Math.ceil(days.length / 10);
  const sum = days.reduce((all, day) => all + day.total, 0);
  const totalOf = (key: string) =>
    days.reduce((all, day) => all + (day.parts.find((part) => part.key === key)?.value ?? 0), 0);
  return (
    <div className="@container rounded-xl border border-line bg-card px-5 pt-4 pb-4 shadow-sm">
      <div className="mb-3 flex flex-wrap items-baseline gap-x-6 gap-y-1">
        {summary.map((one, index) => (
          <div key={one.label}>
            <div className={`font-mono ${index === 0 ? 'text-xl font-bold' : 'text-sm font-semibold'}`}>
              {one.value}
            </div>
            <div className="text-[11px] text-neutral-700">{one.label}</div>
          </div>
        ))}
      </div>
      <div className="relative pl-12">
        {[1, 0.5, 0].map((at) => (
          <div
            key={at}
            aria-hidden
            className="absolute right-0 left-0 flex items-center gap-2"
            style={{ bottom: `calc(1.5rem + ${at} * (100% - 1.5rem - 1.25rem))` }}
          >
            <span className="w-10 text-right font-mono text-[10px] text-neutral-500">{format(max * at)}</span>
            <span className={`h-px flex-1 ${at === 0 ? 'bg-divider' : 'border-t border-dashed border-line'}`} />
          </div>
        ))}
        <fieldset
          aria-label={label}
          className={`relative m-0 flex h-60 min-w-0 items-end border-0 p-0 ${tight ? 'gap-px' : 'gap-1.5'}`}
          onPointerLeave={onHover ? () => onHover(null) : undefined}
        >
          {days.map((day, index) => {
            const isToday = day.date === today;
            const chosen = picked === day.date;
            const tip = [
              `${day.label}${isToday ? ' · today' : ''}: ${format(day.total)}`,
              ...day.parts.filter((part) => part.value > 0).map((part) => `${part.label} ${format(part.value)}`),
              ...(day.extra ?? []),
            ].join('\n');
            const column = (
              <>
                <span className="flex w-full flex-1 flex-col items-center justify-end pb-6">
                  {!crowded && day.total > 0 && (
                    <span className="mb-1 font-mono text-[10px] font-semibold text-neutral-800">
                      {format(day.total)}
                    </span>
                  )}
                  <span
                    className={`flex w-full max-w-16 flex-col-reverse overflow-hidden rounded-t-md transition-[filter,opacity] group-hover:brightness-110 motion-safe:duration-300 ${
                      isToday ? 'ring-2 ring-accent/30' : ''
                    } ${picked !== null && !chosen ? 'opacity-35' : ''}`}
                    style={{
                      height: day.total === 0 ? '2px' : `${Math.max((day.total / max) * (crowded ? 100 : 86), 1.5)}%`,
                      ...(day.total === 0 ? { backgroundColor: 'var(--color-neutral-300)' } : {}),
                    }}
                  >
                    {day.parts.map((part) => (
                      <i
                        key={part.key}
                        className={`block ${part.paint.className ?? ''}`}
                        style={{
                          ...part.paint.style,
                          height: `${day.total === 0 ? 0 : (part.value / day.total) * 100}%`,
                        }}
                      />
                    ))}
                  </span>
                </span>
                <span
                  className={`absolute bottom-0 h-5 text-[10px] whitespace-nowrap ${
                    isToday ? 'font-bold text-text' : 'text-neutral-700'
                  }`}
                >
                  {/* Under 560px: the weekday, a third as many days of a long range, and Today. */}
                  {isToday ? (
                    <>
                      <span className="@max-[560px]:hidden">{crowded ? 'today' : `${day.label} · today`}</span>
                      <span className="hidden @max-[560px]:inline">Today</span>
                    </>
                  ) : crowded ? (
                    index % every === 0 && (
                      <span className={index % (every * 3) === 0 ? '' : '@max-[560px]:hidden'}>{day.short}</span>
                    )
                  ) : (
                    <>
                      <span className="@max-[560px]:hidden">{day.label}</span>
                      <span className="hidden @max-[560px]:inline">{day.label.split(' ')[0]}</span>
                    </>
                  )}
                </span>
              </>
            );
            const look = `group relative flex h-full min-w-0 flex-1 flex-col items-center justify-end rounded-md ${
              hover === index ? 'bg-neutral-300/30' : ''
            }`;
            return onPick ? (
              <button
                key={day.date}
                type="button"
                title={tip}
                aria-pressed={chosen}
                aria-label={tip.replaceAll('\n', ', ')}
                onClick={() => onPick(day.date)}
                onPointerEnter={onHover ? () => onHover(index) : undefined}
                onFocus={onHover ? () => onHover(index) : undefined}
                onBlur={onHover ? () => onHover(null) : undefined}
                className={`${look} cursor-pointer border-0 bg-transparent p-0 ${chosen ? 'bg-info/10 outline outline-1 outline-info/60' : 'hover:bg-neutral-300/30'}`}
              >
                {column}
              </button>
            ) : (
              <div key={day.date} title={tip} className={look}>
                {column}
              </div>
            );
          })}
        </fieldset>
      </div>
      <ul aria-label="Legend" className="m-0 mt-3 flex list-none flex-wrap gap-2 border-t border-line p-0 pt-3 text-xs">
        {series.map((one) => {
          const total = totalOf(one.key);
          if (total === 0) return null;
          return (
            <li key={one.key} className="flex items-center gap-1.5 rounded-full bg-bg px-2.5 py-1 text-neutral-800">
              <i
                aria-hidden
                className={`inline-block size-2 flex-none rounded-full ring-1 ring-card/40 ${one.paint.className ?? ''}`}
                style={one.paint.style}
              />
              {one.label}
              <span className="font-mono text-neutral-700">
                {format(total)}
                {sum > 0 && ` · ${Math.round((total / sum) * 100)}%`}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
