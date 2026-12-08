import {
  type AgentRun,
  type IdleGap,
  idleGaps,
  type Lane,
  mergeSegments,
  RunPhase,
  type RunStep,
  type Segment,
  SubagentStatus,
} from '@ops-console/shared';
import { type PointerEvent as ReactPointerEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { consolePx, consoleWindow } from '../app/ui-store';
import { pinchFactor } from '../components/ui/viewer/pan-zoom';
import { StatusIcon } from './run-breakdown';
import { clock as clockOf, clockSeconds, legendMs, PHASE } from './run-look';
import type { RunClock } from './run-model';
import { Heading, plural, shown } from './run-parts';

/** Subagent lanes the timeline draws before "Show more". */
const LANES_SHOWN = 8;
const MIN_PX = 2;
/** The idle badge's height, so it sits in the middle of the first lane. */
const IDLE_BADGE = 22;
const MERGE_PX = 3;
/** Under this width the timeline draws its narrower name column, as it does in the tray whatever the width. */
const COMPACT_BELOW = 520;

/**
 * Pixel sizes of the two densities: a lane's height, its bar, the name column, the axis, how tall the box grows, an idle
 * band's width and the least room between ticks. Both draw everything: two lines per name and per tick, and a row and a
 * band that hold the idle badge whole; the compact one only has a narrower name column.
 */
const SIZE = {
  full: { row: 48, bar: 20, names: 220, axis: 44, tall: 560, gap: 96, tick: 116 },
  compact: { row: 44, bar: 18, names: 168, axis: 44, tall: 460, gap: 92, tick: 108 },
};
/** Room after the run's end, so the last tick's label and the now label show whole. */
const END_ROOM = 72;
/** How far before the now line a tick's label would reach the now label, which sits just after the line. */
const NOW_ROOM = 64;

/** Tick spacings the axis picks from, in milliseconds: the smallest that keeps its labels a tick width apart. */
const TICK_MS = [1e3, 2e3, 5e3, 10e3, 15e3, 30e3, 60e3, 120e3, 300e3, 600e3, 900e3, 1800e3, 3600e3, 7200e3];

/** The most pixels the lanes draw across, so a long run zoomed in stays inside what a browser lays out. */
const MOST_PX = 400_000;

type Zoom = { kind: 'fit' } | { kind: 'last'; ms: number } | { kind: 'px'; px: number };
type LaneFilter = 'all' | 'failed' | 'running';

/** What a bar says when it is hovered or focused. */
type Tip = {
  phase: RunPhase;
  name: string;
  what: string | null;
  starts: string;
  length: string;
  failure: string | null;
  x: number;
  y: number;
};

type GestureEvent = Event & { scale: number; clientX: number };

/** A time to a pixel, and back, with each folded gap one fixed-width band. */
function layoutOf(start: number, end: number, folded: IdleGap[], px: number, band: number) {
  const gaps = [...folded].sort((a, b) => a.start - b.start);
  const x = (at: number) => {
    const t = Math.min(end, Math.max(start, at));
    let before = 0;
    let marks = 0;
    for (const gap of gaps) {
      if (t >= gap.end) {
        before += gap.end - gap.start;
        marks++;
      } else if (t > gap.start) {
        return (gap.start - start - before) * px + marks * band + ((t - gap.start) / (gap.end - gap.start)) * band;
      }
    }
    return (t - start - before) * px + marks * band;
  };
  const timeAt = (pixel: number) => {
    let low = start;
    let high = end;
    for (let index = 0; index < 40; index++) {
      const mid = (low + high) / 2;
      if (x(mid) < pixel) low = mid;
      else high = mid;
    }
    return (low + high) / 2;
  };
  return { x, timeAt, width: x(end) };
}

const hatch = (color: string) => `repeating-linear-gradient(135deg, ${color} 0 3px, transparent 3px 7px)`;

/** The short id of a subagent: the start of its task id. */
const shortId = (id: string) => id.slice(0, 6);

/** What a segment says: its phase, the call it is, when it starts and how long it lasts. */
function segmentFacts(
  segment: Segment,
  lane: Lane,
  step: RunStep | undefined,
): Pick<Tip, 'phase' | 'name' | 'what' | 'starts' | 'length' | 'failure'> {
  const name =
    segment.phase === RunPhase.Thinking
      ? 'Thinking'
      : segment.phase === RunPhase.Subagents
        ? lane.id === null
          ? 'Waiting on subagents'
          : 'Waiting on its subagents'
        : segment.phase === RunPhase.WaitingLimit
          ? 'Waiting on the usage limit'
          : PHASE[segment.phase].label;
  return {
    phase: segment.phase,
    name,
    what: step ? shown(step.summary) : null,
    starts: clockSeconds(segment.start),
    length: legendMs(segment.end - segment.start),
    failure: step?.ok === false ? (step.error ?? 'the call failed') : null,
  };
}

/**
 * One lane per agent, the main agent first and each subagent with its type and short id, in a name column that stays
 * while the lanes scroll sideways. Every stretch of a lane's time is a bar in its phase's colour, thinking included, with
 * the width of its time. A sticky axis gives regular ticks and gridlines. A stretch no lane did anything in folds into
 * one striped band that says how long it idled, which opens on a click. Fit, 1m and 5m, a trackpad pinch (or ctrl and
 * the wheel) and the plus and minus buttons zoom; a drag or a sideways scroll moves along the run.
 */
export function Timeline({
  run,
  clock,
  steps,
  onJump,
  compact: tight = false,
}: {
  run: AgentRun;
  clock: RunClock;
  steps: RunStep[];
  onJump: (stepId: string) => void;
  /** The tray's narrow popover: a narrower name column. */
  compact?: boolean;
}) {
  const [zoom, setZoom] = useState<Zoom>({ kind: 'fit' });
  const [open, setOpen] = useState<number[]>([]);
  const [filter, setFilter] = useState<LaneFilter>('all');
  const [more, setMore] = useState(false);
  const [boxWidth, setBoxWidth] = useState(0);
  // The tooltip has its own state, so a pointer move redraws it and not the lanes.
  const tipHost = useRef<(tip: Tip | null) => void>(() => {});
  const setTip = (tip: Tip | null) => tipHost.current(tip);
  const scroller = useRef<HTMLDivElement>(null);
  const dragged = useRef(false);
  // What a zoom or a resize keeps in place: a time and where it sits in the view, or the newest end of the run.
  const keep = useRef<{ at: number; offset: number } | 'end' | null>(null);
  const atEnd = useRef(true);

  // The lanes draw once the run has a call or a subagent, so the box may not exist at first.
  const empty = steps.length === 0 && clock.lanes.length <= 1;
  // biome-ignore lint/correctness/useExhaustiveDependencies: measures the box when it appears
  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const watch = new ResizeObserver(() => setBoxWidth(node.clientWidth));
    setBoxWidth(node.clientWidth);
    watch.observe(node);
    return () => watch.disconnect();
  }, [empty]);

  const compact = tight || (boxWidth > 0 && boxWidth < COMPACT_BELOW);
  const size = compact ? SIZE.compact : SIZE.full;
  const { start, end } = clock;
  const span = Math.max(1, end - start);
  const viewWidth = Math.max(120, boxWidth - size.names - END_ROOM - 2);

  const gaps = useMemo(
    () =>
      idleGaps(clock.lanes, start, end).filter(
        // The stretch since the last call of a run still going is not idle yet.
        (gap) => !(run.running && gap.end >= end),
      ),
    [clock.lanes, start, end, run.running],
  );
  const folded = gaps.filter((gap) => !open.includes(gap.start));
  const opened = gaps.filter((gap) => open.includes(gap.start));
  const hidden = folded.reduce((sum, gap) => sum + gap.end - gap.start, 0);
  const visibleMs = Math.max(1, span - hidden);
  const fitPx = Math.max(1e-4, (viewWidth - folded.length * size.gap) / visibleMs);
  const mostPx = Math.max(fitPx, Math.min(viewWidth / 1000, MOST_PX / visibleMs));
  const wanted = zoom.kind === 'fit' ? fitPx : zoom.kind === 'last' ? viewWidth / zoom.ms : zoom.px;
  const px = Math.min(mostPx, Math.max(fitPx, wanted));
  const layout = layoutOf(start, end, folded, px, size.gap);
  const innerWidth = Math.ceil(layout.width);
  const fitted = px <= fitPx * 1.001;

  // Applies what the last zoom asked to keep, once the lanes have their new width.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on a change of scale or width, not of every tick
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const asked = keep.current;
    keep.current = null;
    if (asked === 'end') node.scrollLeft = node.scrollWidth;
    else if (asked) node.scrollLeft = layout.x(asked.at) - asked.offset;
    else if (run.running && atEnd.current) node.scrollLeft = node.scrollWidth;
  }, [px, innerWidth, size.names]);

  const zoomTo = (next: number, clientX?: number) => {
    const node = scroller.current;
    if (!node) return;
    const box = node.getBoundingClientRect();
    const offset =
      clientX === undefined
        ? viewWidth / 2
        : Math.min(viewWidth, Math.max(0, consolePx(clientX - box.left) - size.names));
    keep.current = { at: layout.timeAt(node.scrollLeft + offset), offset };
    atEnd.current = false;
    setZoom(next <= fitPx * 1.001 ? { kind: 'fit' } : { kind: 'px', px: Math.min(mostPx, next) });
  };
  // The wheel and Safari's gesture events come from outside React and must read the latest scale.
  const api = useRef({ px, zoomTo });
  api.current = { px, zoomTo };
  // biome-ignore lint/correctness/useExhaustiveDependencies: listens once the box exists
  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      api.current.zoomTo(api.current.px * pinchFactor(event.deltaY), event.clientX);
    };
    let base = 1;
    const onGestureStart = (event: Event) => {
      event.preventDefault();
      base = api.current.px;
    };
    const onGesture = (event: Event) => {
      event.preventDefault();
      const gesture = event as GestureEvent;
      api.current.zoomTo(base * gesture.scale, gesture.clientX);
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    node.addEventListener('gesturestart', onGestureStart);
    node.addEventListener('gesturechange', onGesture);
    return () => {
      node.removeEventListener('wheel', onWheel);
      node.removeEventListener('gesturestart', onGestureStart);
      node.removeEventListener('gesturechange', onGesture);
    };
  }, [empty]);

  const last = (ms: number) => {
    keep.current = 'end';
    atEnd.current = true;
    setZoom({ kind: 'last', ms });
  };
  const startPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    const node = scroller.current;
    if (event.button !== 0 || !node || innerWidth <= viewWidth) return;
    if (event.target instanceof Element && event.target.closest('button')) return;
    const from = event.clientX;
    const base = node.scrollLeft;
    let moved = false;
    const move = (next: PointerEvent) => {
      if (Math.abs(next.clientX - from) > 4) moved = true;
      if (moved) node.scrollLeft = base - consolePx(next.clientX - from);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (!moved) return;
      dragged.current = true;
      setTimeout(() => {
        dragged.current = false;
      }, 0);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const stepOf = useMemo(() => new Map(steps.map((step) => [step.id, step])), [steps]);
  const subs = clock.lanes.slice(1);
  const counted = (status: SubagentStatus) => subs.filter((lane) => lane.status === status).length;
  const failed = counted(SubagentStatus.Failed);
  const working = counted(SubagentStatus.Working);
  const stopped = counted(SubagentStatus.Stopped);
  const done = counted(SubagentStatus.Done);
  const pickable = subs.filter((lane) =>
    filter === 'failed'
      ? lane.status === SubagentStatus.Failed
      : filter === 'running'
        ? lane.status === SubagentStatus.Working
        : true,
  );
  const drawn = more ? pickable : pickable.slice(0, LANES_SHOWN);
  const lanes: Lane[] = [...(clock.main ? [clock.main] : []), ...drawn];

  const live = run.running;
  const tickMs = TICK_MS.find((one) => one * px >= size.tick) ?? (TICK_MS.at(-1) as number);
  const ticks: { at: number; clock: string; elapsed: string }[] = [];
  for (let at = Math.ceil(start / tickMs) * tickMs; at <= end; at += tickMs) {
    if (folded.some((gap) => at > gap.start && at < gap.end)) continue;
    // A tick whose label would run under the now label is left out; the now line marks that time.
    if (live && layout.x(at) > innerWidth - NOW_ROOM) continue;
    ticks.push({
      at,
      clock: tickMs < 60_000 ? clockSeconds(at) : clockOf(at),
      elapsed: `+${legendMs(at - start)}`,
    });
  }

  const hover = (segment: Segment, lane: Lane, event: { clientX: number; clientY: number }) =>
    setTip({
      ...segmentFacts(segment, lane, segment.stepId === null ? undefined : stepOf.get(segment.stepId)),
      x: event.clientX,
      y: event.clientY,
    });
  const focus = (segment: Segment, lane: Lane, node: HTMLElement) => {
    const box = node.getBoundingClientRect();
    hover(segment, lane, { clientX: box.left + box.width / 2, clientY: box.bottom });
  };

  const zoomButton = (text: string, active: boolean, onClick: () => void, title: string) => (
    <button
      type="button"
      aria-pressed={active}
      title={title}
      onClick={onClick}
      className={`cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] ${
        active ? 'border-text bg-text text-card' : 'border-divider bg-card text-neutral-800 hover:bg-neutral-200'
      }`}
    >
      {text}
    </button>
  );
  const roundButton = (text: string, label: string, onClick: () => void, disabled: boolean) => (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-5.5 cursor-pointer items-center justify-center rounded-full border border-divider bg-card p-0 text-[13px] leading-none text-neutral-800 hover:bg-neutral-200 disabled:cursor-default disabled:opacity-40"
    >
      {text}
    </button>
  );
  const tabs: [LaneFilter, string][] = [
    ['all', 'All'],
    ['failed', 'Failed'],
    ['running', 'Running'],
  ];
  const lastMs = zoom.kind === 'last' ? zoom.ms : null;

  return (
    <section data-testid="timeline" className="mb-5">
      <Heading note={subs.length > 0 ? `main agent and ${plural(subs.length, 'subagent')}` : 'main agent'}>
        Timeline
      </Heading>
      <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px] text-neutral-800">
        {subs.length > 0 && (
          <span className="font-mono">
            {plural(subs.length, 'subagent')} · {done} done
            {working > 0 ? ` · ${working} working` : ''}
            {stopped > 0 ? ` · ${stopped} stopped` : ''}
            {failed > 0 ? ` · ${failed} failed` : ''}
          </span>
        )}
        <span className="flex-1" />
        {subs.length > 0 && (
          <span role="tablist" aria-label="Show lanes" className="flex gap-1">
            {tabs.map(([id, text]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={filter === id}
                onClick={() => setFilter(id)}
                className={`cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] ${
                  filter === id ? 'border-text bg-text text-card' : 'border-divider bg-card hover:bg-neutral-200'
                }`}
              >
                {text}
              </button>
            ))}
          </span>
        )}
        <fieldset aria-label="Zoom" className="m-0 flex items-center gap-1 border-0 p-0">
          {zoomButton(
            'Fit',
            fitted,
            () => {
              keep.current = null;
              setZoom({ kind: 'fit' });
            },
            'The whole run',
          )}
          {zoomButton(
            '1m',
            !fitted && lastMs === 60_000,
            () => last(60_000),
            'A minute across the view, at the newest end',
          )}
          {zoomButton(
            '5m',
            !fitted && lastMs === 300_000,
            () => last(300_000),
            '5 minutes across the view, at the newest end',
          )}
          {roundButton('−', 'Zoom out', () => zoomTo(px / 1.5), fitted)}
          {roundButton('+', 'Zoom in', () => zoomTo(px * 1.5), px >= mostPx * 0.999)}
        </fieldset>
      </div>

      {empty ? (
        <p className="m-0 rounded-xl border border-line bg-card px-4 py-3 text-xs text-neutral-700">
          {run.running ? 'The run has made no calls yet.' : 'The console kept no calls for this run.'}
        </p>
      ) : (
        // Its own stacking context: the axis and name column stay under the run card's sticky header when the page scrolls.
        <div className="relative isolate rounded-xl border border-line bg-card">
          <div
            ref={scroller}
            onPointerDown={startPan}
            onScroll={(event) => {
              const node = event.currentTarget;
              atEnd.current = node.scrollLeft + node.clientWidth >= node.scrollWidth - 24;
            }}
            className={`overflow-auto overscroll-x-contain rounded-xl ${innerWidth > viewWidth ? 'cursor-grab' : ''}`}
            style={{ maxHeight: size.tall }}
          >
            {boxWidth === 0 ? (
              <div role="status" aria-busy="true" aria-label="Reading the timeline" className="flex flex-col gap-2 p-3">
                {lanes.map((lane) => (
                  <span key={lane.id ?? 'main'} className="block h-3 animate-pulse rounded-md bg-neutral-200" />
                ))}
              </div>
            ) : (
              <div className="relative" style={{ width: size.names + innerWidth + END_ROOM }}>
                <div
                  data-testid="timeline-axis"
                  className="sticky top-0 z-30 flex border-b border-divider bg-card"
                  style={{ height: size.axis }}
                >
                  <div
                    className="sticky left-0 z-31 flex flex-none items-end border-r border-line bg-card px-3 pb-1.5 text-[11px] font-bold tracking-wider text-neutral-700 uppercase"
                    style={{ width: size.names }}
                  >
                    Agent
                  </div>
                  <div className="relative flex-none" style={{ width: innerWidth }}>
                    {ticks.map((tick) => (
                      <span
                        key={tick.at}
                        data-tick=""
                        className="absolute inset-y-0 border-l border-divider pl-1.5 font-mono text-[11.5px] leading-snug whitespace-nowrap text-neutral-800"
                        style={{ left: layout.x(tick.at) }}
                      >
                        <span className="block pt-1">{tick.clock}</span>
                        <span className="block text-neutral-700">{tick.elapsed}</span>
                      </span>
                    ))}
                    {opened.map((gap) => (
                      <button
                        key={gap.start}
                        type="button"
                        title="Fold this stretch again"
                        onClick={() => setOpen(open.filter((one) => one !== gap.start))}
                        className="absolute bottom-1 z-10 cursor-pointer rounded border border-dashed border-neutral-400 bg-card px-1.5 font-mono text-[11px] text-neutral-800"
                        style={{ left: layout.x(gap.start) + 2 }}
                      >
                        Fold {legendMs(gap.end - gap.start)} idle
                      </button>
                    ))}
                    {live && (
                      <span
                        data-testid="now-label"
                        className="absolute top-1 z-10 rounded-full bg-accent px-2 py-px font-mono text-[11px] text-on-fill"
                        style={{ left: innerWidth + 3 }}
                      >
                        now
                      </span>
                    )}
                  </div>
                </div>

                <div className="relative">
                  <div
                    aria-hidden
                    className="pointer-events-none absolute top-0 bottom-0 z-0"
                    style={{ left: size.names, width: innerWidth }}
                  >
                    {ticks.map((tick) => (
                      <span
                        key={tick.at}
                        className="absolute inset-y-0 border-l border-line"
                        style={{ left: layout.x(tick.at) }}
                      />
                    ))}
                  </div>
                  <div
                    className="pointer-events-none absolute top-0 bottom-0 z-10"
                    style={{ left: size.names, width: innerWidth }}
                  >
                    {folded.map((gap) => (
                      <button
                        key={gap.start}
                        type="button"
                        data-testid="idle-gap"
                        title={`Nothing happened for ${legendMs(gap.end - gap.start)}. Show it.`}
                        aria-label={`${legendMs(gap.end - gap.start)} idle. Show the stretch.`}
                        onClick={() => setOpen([...open, gap.start])}
                        className="pointer-events-auto absolute inset-y-0 flex cursor-pointer justify-center border-0 border-x border-dashed border-neutral-500 p-0"
                        style={{
                          left: layout.x(gap.start),
                          width: size.gap,
                          background: hatch('color-mix(in srgb, var(--color-neutral-400) 45%, transparent)'),
                        }}
                      >
                        <span
                          className="h-fit rounded-full border border-neutral-500 bg-card px-2 py-0.5 font-mono text-[11.5px] leading-tight whitespace-nowrap text-neutral-800"
                          style={{ marginTop: (size.row - IDLE_BADGE) / 2 }}
                        >
                          {legendMs(gap.end - gap.start)} idle
                        </span>
                      </button>
                    ))}
                    {live && (
                      <span
                        data-testid="now-line"
                        className="absolute inset-y-0 border-l-2 border-accent"
                        style={{ left: innerWidth - 1 }}
                      />
                    )}
                  </div>

                  {lanes.map((lane, row) => {
                    const merged = mergeSegments(lane.segments, MERGE_PX / px);
                    const marker = lane.failed;
                    const markerAt = marker ? (marker.finishedAt ?? marker.startedAt) : null;
                    const top = (size.row - size.bar) / 2;
                    const name = lane.id === null ? 'Main agent' : (lane.type ?? 'subagent');
                    return (
                      <div
                        key={lane.id ?? 'main'}
                        className={`flex ${row > 0 ? 'border-t border-line' : ''}`}
                        style={{ height: size.row }}
                      >
                        <div
                          data-lane-label={lane.id ?? 'main'}
                          title={`${lane.label}${lane.type && lane.id !== null ? ` (${lane.type})` : ''}`}
                          className="sticky left-0 z-20 flex min-w-0 flex-none items-center gap-2 border-r border-line bg-card px-3"
                          style={{ width: size.names, paddingLeft: 10 + Math.max(0, lane.depth - 1) * 8 }}
                        >
                          <StatusIcon status={lane.status} running={run.running} />
                          <span className="flex min-w-0 flex-col leading-tight">
                            <span className="flex min-w-0 items-baseline gap-1.5">
                              <span className="truncate text-[13px] font-semibold">{name}</span>
                              {lane.id !== null && (
                                <span className="flex-none font-mono text-[11px] text-neutral-700">
                                  {shortId(lane.id)}
                                </span>
                              )}
                            </span>
                            <span className="truncate text-[11.5px] text-neutral-700">
                              {lane.id === null ? plural(lane.steps, 'call') : lane.label}
                            </span>
                          </span>
                        </div>
                        <div
                          data-lane={lane.id ?? 'main'}
                          className="relative z-1 flex-none"
                          style={{ width: innerWidth }}
                        >
                          <span
                            aria-hidden
                            className="absolute inset-x-0 rounded-md bg-neutral-100"
                            style={{ top, height: size.bar }}
                          />
                          {merged.flatMap((segment) =>
                            outsideGaps(segment, folded).map(([from, to]) => {
                              const color = PHASE[segment.phase].color;
                              const waiting = segment.phase === RunPhase.Subagents;
                              const piece: Segment = { ...segment, start: from, end: to };
                              const info = segmentFacts(
                                piece,
                                lane,
                                segment.stepId === null ? undefined : stepOf.get(segment.stepId),
                              );
                              const shared = {
                                'data-phase': segment.phase,
                                'aria-label': `${info.name}${info.what ? `: ${info.what}` : ''}, starts ${info.starts}, ${info.length}`,
                                onPointerEnter: (event: ReactPointerEvent) => hover(piece, lane, event),
                                onPointerMove: (event: ReactPointerEvent) => hover(piece, lane, event),
                                onPointerLeave: () => setTip(null),
                                style: {
                                  left: layout.x(from),
                                  width: Math.max(MIN_PX, layout.x(to) - layout.x(from) - 1),
                                  top,
                                  height: size.bar,
                                  background: waiting ? hatch(color) : color,
                                  boxShadow: waiting ? `inset 0 0 0 1px ${color}` : undefined,
                                },
                              };
                              const stepId = segment.stepId;
                              return stepId ? (
                                <button
                                  type="button"
                                  key={`${segment.phase}-${from}`}
                                  {...shared}
                                  onFocus={(event) => focus(piece, lane, event.currentTarget)}
                                  onBlur={() => setTip(null)}
                                  onClick={() => !dragged.current && onJump(stepId)}
                                  className="absolute cursor-pointer rounded-[5px] border-0 p-0"
                                />
                              ) : (
                                <span
                                  key={`${segment.phase}-${from}`}
                                  role="img"
                                  {...shared}
                                  className="absolute rounded-[5px]"
                                />
                              );
                            }),
                          )}
                          {marker &&
                            markerAt !== null &&
                            !folded.some((g) => markerAt > g.start && markerAt < g.end) && (
                              <button
                                type="button"
                                title={`${lane.label} failed: ${marker.error ?? 'a call failed'}`}
                                aria-label={`${lane.label} failed. Show the step`}
                                onClick={() => !dragged.current && onJump(marker.id)}
                                className="absolute z-10 flex size-4.5 -translate-x-1/2 cursor-pointer items-center justify-center rounded-full border-0 bg-accent p-0 text-[11px] font-bold text-on-fill"
                                style={{ left: layout.x(markerAt), top: Math.max(0, top - 4) }}
                              >
                                !
                              </button>
                            )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {pickable.length > LANES_SHOWN && (
        <button
          type="button"
          onClick={() => setMore(!more)}
          className="mt-1 cursor-pointer border-0 bg-transparent p-0 text-xs text-accent-700"
        >
          {more ? `Show the first ${LANES_SHOWN}` : `Show ${pickable.length - LANES_SHOWN} more`}
        </button>
      )}
      {pickable.length === 0 && subs.length > 0 && (
        <p className="m-0 mt-1 text-xs text-neutral-700">
          No subagent is {filter === 'failed' ? 'failed' : 'running'}.
        </p>
      )}
      <TipHost bind={(set) => (tipHost.current = set)} />
    </section>
  );
}

/** The parts of a segment that no folded gap covers. */
function outsideGaps(segment: Segment, gaps: IdleGap[]): [number, number][] {
  let out: [number, number][] = [[segment.start, segment.end]];
  for (const gap of gaps) {
    out = out.flatMap(([a, b]): [number, number][] =>
      b <= gap.start || a >= gap.end
        ? [[a, b]]
        : (
            [
              [a, Math.min(b, gap.start)],
              [Math.max(a, gap.end), b],
            ] as [number, number][]
          ).filter(([x, y]) => y > x),
    );
  }
  return out;
}

/** Holds the tooltip's state and hands its setter to the timeline. */
function TipHost({ bind }: { bind: (set: (tip: Tip | null) => void) => void }) {
  const [tip, setTip] = useState<Tip | null>(null);
  bind(setTip);
  return tip && <BarTip tip={tip} />;
}

/** The tooltip of a bar: its phase, the call, when it starts and how long it lasts. It follows the pointer. */
function BarTip({ tip }: { tip: Tip }) {
  const width = 280;
  // The pointer is in window pixels; the tooltip is placed in the console's own, which the display size may zoom.
  const view = consoleWindow();
  const x = consolePx(tip.x);
  const y = consolePx(tip.y);
  const left = Math.max(8, Math.min(x + 12, view.width - width - 8));
  const flip = y > view.height - 140;
  return (
    <div
      role="tooltip"
      className="pointer-events-none fixed z-60 rounded-lg bg-text px-2.5 py-2 text-[11.5px] text-card shadow-lg"
      style={{
        left,
        top: flip ? undefined : y + 14,
        bottom: flip ? view.height - y + 14 : undefined,
        width,
      }}
    >
      <div className="flex items-center gap-1.5 font-bold">
        <i className="block size-2.25 rounded-[3px]" style={{ background: PHASE[tip.phase].color }} />
        {tip.name}
      </div>
      {tip.what && <div className="my-0.5 font-mono break-all">{tip.what}</div>}
      <div className="opacity-75">
        Starts {tip.starts} · {tip.length}
      </div>
      {tip.failure && <div className="mt-0.5 text-accent-300">Failed: {tip.failure}</div>}
    </div>
  );
}
