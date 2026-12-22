import { type Part, RunOutcome, SessionState, type SpawnedSession, SpawnRole } from '@ops-console/shared';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { z } from 'zod';
import { apiSend } from '../lib/api';
import { useRepoSessions, useStopSession } from '../lib/queries';
import { sessionPath } from '../workspace/links';
import { SESSION_STATE_TIP } from '../workspace/sessions-pane';

type SpawnPart = Extract<Part, { kind: 'spawn' }>;

/** How a run that ended any way but done reads on a child's row. */
const OUTCOME: Record<RunOutcome, string | null> = {
  [RunOutcome.Done]: null,
  [RunOutcome.Stopped]: 'stopped',
  [RunOutcome.Paused]: 'paused',
  [RunOutcome.Failed]: 'failed',
  [RunOutcome.RateLimited]: 'out of usage',
  [RunOutcome.SignedOut]: 'signed out',
  [RunOutcome.Interrupted]: 'interrupted by a restart',
};

/** The role each Spawned Session was given, as its badge reads and what it means. */
const ROLE: Record<SpawnRole, { label: string; tip: string }> = {
  [SpawnRole.Implementation]: { label: 'implement', tip: 'Changes code on a branch and opens a pull request' },
  [SpawnRole.Research]: { label: 'research', tip: 'Reads and reports; changes nothing' },
  [SpawnRole.Review]: { label: 'review', tip: 'Reviews code and reports findings; changes nothing' },
  [SpawnRole.Test]: { label: 'test', tip: 'Runs or writes tests and reports what passed and failed' },
  [SpawnRole.General]: { label: 'general', tip: 'Any task' },
};

const going = (child: SpawnedSession) => child.state !== SessionState.Idle && child.state !== SessionState.Failed;

function ChildRow({ child }: { child: SpawnedSession }) {
  const ended = child.state === SessionState.Idle && child.run_outcome ? OUTCOME[child.run_outcome] : null;
  const label = ended ?? child.state.replace('_', ' ');
  const working = going(child);
  const stop = useStopSession(child.id);
  const [open, setOpen] = useState(false);
  return (
    <li aria-label={`Session ${child.title}`} className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
        <span className="font-semibold text-text">{child.repo_name ?? 'No Repo'}</span>
        {child.role && (
          <span
            title={ROLE[child.role].tip}
            className="flex-none rounded-full border border-line px-1.75 text-neutral-700"
          >
            {ROLE[child.role].label}
          </span>
        )}
        <span
          title={SESSION_STATE_TIP[child.state]}
          className={`flex-none rounded-full px-1.75 font-mono ${working ? 'bg-accent-100 text-accent-700' : 'bg-neutral-200 text-neutral-700'}`}
        >
          {label}
        </span>
        {child.branch && (
          <span title="The branch this Session works on" className="max-w-60 truncate font-mono text-neutral-700">
            {child.branch}
          </span>
        )}
        {child.pull_request && (
          <a
            href={child.pull_request.url}
            target="_blank"
            rel="noreferrer"
            title="Open this pull request on the Git host"
            className="rounded-full border border-line bg-card px-2 py-0.5 text-text no-underline hover:border-accent-300 hover:bg-accent-100"
          >
            PR #{child.pull_request.number} ↗
          </a>
        )}
        <span className="ml-auto flex items-center gap-1">
          {working && (
            <button
              type="button"
              disabled={stop.isPending}
              onClick={() => stop.mutate()}
              title={`Stop the Session "${child.title}"'s run`}
              className="cursor-pointer rounded-md px-2 py-0.5 font-semibold text-text hover:bg-neutral-200 disabled:opacity-60"
            >
              Stop
            </button>
          )}
          <Link
            to={sessionPath(child.id)}
            title={`Open the Session "${child.title}"`}
            className="rounded-md px-2 py-0.5 font-semibold text-text no-underline hover:bg-neutral-200"
          >
            Open
          </Link>
        </span>
      </div>
      {child.result_preview !== null && (
        <div className="flex flex-col gap-1 rounded-md bg-neutral-100 px-2.5 py-1.5 text-xs text-text">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((was) => !was)}
            className="flex cursor-pointer items-center gap-2 bg-transparent p-0 text-left text-xs font-semibold text-neutral-700"
          >
            Result
            <span
              className="font-normal"
              title={child.delivered ? 'Its agent has read this result' : 'Its agent has not read this result yet'}
            >
              {child.delivered ? '· sent to this Session' : '· not read yet'}
            </span>
          </button>
          <p className={`m-0 whitespace-pre-wrap ${open ? '' : 'line-clamp-2'}`}>{child.result_preview}</p>
        </div>
      )}
    </li>
  );
}

/**
 * The agent's `spawn_sessions` call in a Session's transcript: the Sessions it started, each with its state, branch
 * and pull request, kept fresh by `session.updated`. Read from the call's own children, so it holds after a reload.
 */
export function SpawnCard({ part, sessionId }: { part: SpawnPart; sessionId: string }) {
  const sessions = useRepoSessions();
  const parent = sessions.data?.find((one) => one.id === sessionId);
  const children = parent?.spawned.filter((child) => child.call_id === part.call_id) ?? [];
  const asked = part.entries.length;
  const waiting = parent?.state === SessionState.WaitingApproval;
  const working = children.filter(going);
  const [stopping, setStopping] = useState(false);
  const stopAll = () => {
    setStopping(true);
    void Promise.allSettled(
      working.map((child) => apiSend('POST', `/sessions/${child.id}/stop`, undefined, z.undefined())),
    ).finally(() => setStopping(false));
  };
  return (
    <section
      aria-label="Sessions started together"
      className="flex flex-col gap-2 rounded-lg border border-line bg-surface px-3.5 py-2.5"
    >
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold tracking-wide text-neutral-700 uppercase">
          {children.length === 0
            ? `${asked} Session${asked === 1 ? '' : 's'} asked for`
            : `Started ${children.length} of ${asked} Session${asked === 1 ? '' : 's'}`}
        </span>
        {working.length > 1 && (
          <button
            type="button"
            disabled={stopping}
            onClick={stopAll}
            title="Stop every run in this batch that still goes"
            className="ml-auto cursor-pointer rounded-md px-2 py-0.5 text-xs font-semibold text-text hover:bg-neutral-200 disabled:opacity-60"
          >
            Stop all
          </button>
        )}
      </div>
      {children.length === 0 ? (
        <span className="text-xs text-neutral-700">
          {parent === undefined
            ? 'Reading the Sessions…'
            : waiting
              ? 'Waiting for your Approval.'
              : 'Not started: the list was refused, or you denied it. The tasks stay with you.'}
        </span>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {children.map((child) => (
            <ChildRow key={child.id} child={child} />
          ))}
        </ul>
      )}
    </section>
  );
}
