import { SessionState } from '@ops-console/shared';
import { NavLink } from 'react-router-dom';
import { RunTray } from '../agent-runs/run-tray';
import { useAgentRuns } from '../lib/queries';
import { lastAddress } from './last-address';
import { SidebarPopover, useSidebarPopover } from './sidebar-popover';

const NEEDS_YOU: SessionState[] = [SessionState.WaitingInput, SessionState.WaitingApproval];

/** A pulse line, drawn like the other rail icons. */
function ActivityIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M3 12h4l3-8 4 16 3-8h4" />
    </svg>
  );
}

/** The arrow at the end of a sidebar card: its popover opens beside the sidebar. */
export function OpensBeside() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className="flex-none self-center text-neutral-500 transition-transform group-hover:translate-x-0.5 group-hover:text-neutral-700"
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

/**
 * The sidebar's Activity card. It opens the Activity page; its arrow opens the tray beside the sidebar of every agent
 * run in any Session: the ones going now, with their subagents, and the ones that stopped, were paused or ran out of
 * usage, which stay until dismissed (`RunTray`). The card shows how many go, with a live ping while one does, and under
 * it what waits on the operator or ended; a run waiting on the operator tints it.
 */
export function RunningTasks({ collapsed }: { collapsed: boolean }) {
  const runs = useAgentRuns().data ?? [];
  const { open, setOpen, box, trigger, room } = useSidebarPopover();
  const going = runs.filter((run) => run.running);
  const ended = runs.length - going.length;
  const waiting = going.filter((run) => NEEDS_YOU.includes(run.session.state)).length;

  const label =
    runs.length === 0
      ? 'No agent running'
      : [
          going.length > 0 ? `${going.length} agent ${going.length === 1 ? 'run' : 'runs'} going` : 'No agent running',
          waiting > 0 ? `${waiting} waiting on you` : null,
          ended > 0 ? `${ended} ended` : null,
        ]
          .filter(Boolean)
          .join(', ');
  const live = going.length > 0;
  const tile = (
    <span
      aria-hidden
      className={`relative grid size-6 flex-none place-items-center rounded-md transition-colors [&>svg]:size-4 ${
        waiting > 0
          ? 'bg-accent text-on-fill'
          : live
            ? 'bg-accent-100 text-accent-700'
            : 'bg-neutral-200 text-neutral-600'
      }`}
    >
      <ActivityIcon />
      {live && (
        <span className="absolute -top-0.75 -right-0.75 flex size-2.5">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-accent opacity-60" />
          <span className="relative inline-flex size-2.5 rounded-full bg-accent ring-2 ring-card" />
        </span>
      )}
    </span>
  );
  const sub =
    waiting > 0
      ? [`${waiting} ${waiting === 1 ? 'needs' : 'need'} you`, ended > 0 ? `${ended} ended` : null]
      : live
        ? ['working', ended > 0 ? `${ended} ended` : null]
        : [ended > 0 ? `${ended} ended` : 'Nothing going'];
  const tone =
    waiting > 0
      ? 'border-accent-300 bg-accent-100 text-accent-900'
      : open
        ? 'border-divider bg-card text-text'
        : 'border-line bg-card text-text hover:border-divider';
  return (
    <div ref={box} className="relative">
      <div
        className={`group flex items-stretch rounded-lg border text-xs shadow-sm transition-colors ${collapsed ? 'mx-auto size-9' : 'w-full'} ${tone}`}
      >
        <NavLink
          to={lastAddress('/activity')}
          aria-label={`Activity: ${label}`}
          title={`Open Activity. ${label}`}
          className={`relative flex min-w-0 flex-1 items-center gap-2 rounded-lg text-left text-inherit no-underline hover:text-inherit ${
            waiting > 0 ? 'hover:bg-accent-200' : 'hover:bg-neutral-100'
          } ${collapsed ? 'justify-center' : 'px-2 py-2'}`}
        >
          {collapsed ? (
            <>
              <span className={live || waiting > 0 ? 'text-accent' : 'text-neutral-600'}>
                <ActivityIcon />
              </span>
              {live && (
                <span className="absolute -top-1.5 -right-1.5 h-4 min-w-4 rounded-full bg-accent px-0.75 text-center font-mono text-[9.5px] leading-4 font-bold text-on-fill shadow-[0_0_0_2px_var(--color-surface)]">
                  {going.length}
                </span>
              )}
            </>
          ) : (
            <>
              {tile}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13px] leading-5">
                  <b className="font-mono font-semibold">{going.length}</b> running
                </span>
                <span
                  className={`truncate text-[11px] leading-4 ${waiting > 0 ? 'font-semibold text-accent-700' : 'text-neutral-700'}`}
                >
                  {sub.filter(Boolean).join(' · ')}
                </span>
              </span>
            </>
          )}
        </NavLink>
        {!collapsed && (
          <button
            ref={trigger}
            type="button"
            aria-label="Running agents"
            aria-expanded={open}
            title={`Agent runs beside the sidebar. ${label}`}
            onClick={() => setOpen(!open)}
            className="flex flex-none cursor-pointer items-center rounded-r-lg border-0 border-l border-inherit bg-transparent px-1.5 hover:bg-neutral-100"
          >
            <OpensBeside />
          </button>
        )}
      </div>
      {open && (
        <SidebarPopover label="Agent runs" room={room} width="w-185 max-w-[calc(100vw-20rem)]">
          <RunTray />
        </SidebarPopover>
      )}
    </div>
  );
}
