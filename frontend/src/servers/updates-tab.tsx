import {
  AccessLevel,
  type Server,
  type ServerUpdate,
  type ServerUpdateRun,
  type ServerUpdates,
  UpdateAction,
  UpdateKind,
  UpdateRunState,
} from '@ops-console/shared';
import { useEffect, useRef, useState } from 'react';
import { Button, Spinner } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Empty } from '../components/ui/empty';
import { useServerUpdateRun, useServerUpdates, useStartUpdate } from '../lib/server-queries';
import { ascending } from '../lib/sort';
import { plural } from './figures';
import { RestartServer } from './restart-server';
import { Ago, AskAgent, Block, CARD, Column, Failure, isReady, Pill, TD, TH, type Tone } from './server-parts';

/** The package, system and kernel updates that wait, and the last refresh or install with its log. */
export function UpdatesTab({ server }: { server: Server }) {
  const ready = isReady(server);
  const updates = useServerUpdates(server.id, ready);
  const run = useServerUpdateRun(server.id, ready);
  const start = useStartUpdate(server.id);
  const [asking, setAsking] = useState(false);
  const running = run.data?.state === UpdateRunState.Running;
  const held = !ready || running || start.isPending;
  const waiting = updates.data?.packages ?? null;
  const close = () => {
    start.reset();
    setAsking(false);
  };
  return (
    <Column>
      {updates.data?.restart_needed && (
        <div className={`mb-6 flex flex-wrap items-center gap-3 px-4 py-3 text-[13px] ${CARD}`}>
          <div className="min-w-0 flex-1">
            <span className="font-semibold">A restart is needed.</span>{' '}
            <span className="text-neutral-700">An installed update takes effect after the machine restarts.</span>
          </div>
          <RestartServer server={server} />
        </div>
      )}
      <Block
        title="Updates"
        sub={updates.data?.manager && `from ${updates.data.manager}`}
        aside={
          <>
            <Button
              className="px-2.5 py-1 text-xs"
              disabled={held || !updates.data?.manager}
              title="The package manager reads its sources again"
              onClick={() => start.mutate(UpdateAction.Refresh)}
            >
              Check for updates
            </Button>
            <Button
              variant="primary"
              className="px-2.5 py-1 text-xs"
              disabled={held || !waiting?.length}
              onClick={() => setAsking(true)}
            >
              {waiting?.length ? `Install ${plural(waiting.length, 'update')}` : 'Install'}
            </Button>
            {server.access !== AccessLevel.None && (
              <AskAgent
                prompt={`On the Server ${server.name}: list the updates that wait and tell me which could break something. Install nothing yet.`}
              />
            )}
          </>
        }
      >
        {start.error && !asking && (
          <div className="mb-3 px-1">
            <Failure>{start.error.message}</Failure>
          </div>
        )}
        {updates.data && waiting?.length ? (
          <Waiting updates={waiting} />
        ) : (
          <div className={CARD}>
            <Empty>
              {updates.isError ? (
                <span role="alert">Could not list the updates: {updates.error.message}</span>
              ) : updates.data ? (
                nothing(updates.data)
              ) : ready ? (
                'Asking the machine what waits…'
              ) : (
                'The updates are listed when the Server is online.'
              )}
            </Empty>
          </div>
        )}
      </Block>
      {run.data && <LastRun run={run.data} />}
      {asking && (
        <ConfirmDialog
          title={`Install ${plural(waiting?.length ?? 0, 'update')} on ${server.name}?`}
          action="Install"
          pending={start.isPending}
          error={start.error?.message}
          onConfirm={() => start.mutate(UpdateAction.Install, { onSuccess: close })}
          onCancel={close}
        >
          Services that are updated restart, and can stop answering for a moment. The install goes on there even when
          you close the console. It does not restart the machine.
        </ConfirmDialog>
      )}
    </Column>
  );
}

const nothing = ({ manager, packages }: ServerUpdates): string => {
  if (manager === null) return 'The console knows no package manager on this machine.';
  if (packages === null) return `${manager} could not list its updates. Check for updates shows why in its log.`;
  return 'Nothing waits. Check for updates has the machine look again.';
};

const KINDS: Record<UpdateKind, { label: string; tone: Tone }> = {
  [UpdateKind.Kernel]: { label: 'Kernel', tone: 'warn' },
  [UpdateKind.System]: { label: 'System', tone: 'warn' },
  [UpdateKind.Package]: { label: 'Package', tone: 'idle' },
};

/** The kernel and the system first: those ask for a restart. */
function Waiting({ updates }: { updates: ServerUpdate[] }) {
  const order = Object.keys(KINDS);
  const rows = ascending(updates, ({ name }) => name).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  return (
    <div className={`overflow-x-auto ${CARD}`}>
      <table className="w-full border-collapse text-[13px]">
        <thead>
          <tr className="border-b border-line">
            <th className={TH}>Name</th>
            <th className={TH}>Kind</th>
            <th className={TH}>Installed</th>
            <th className={TH}>New</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ name, current, version, kind }) => (
            <tr key={`${name} ${version}`} className="border-t border-line first:border-t-0">
              <td className={`${TD} font-semibold break-words`}>{name}</td>
              <td className={TD}>
                <Pill tone={KINDS[kind].tone}>{KINDS[kind].label}</Pill>
              </td>
              <td className={`${TD} font-mono text-xs text-neutral-700`}>{current ?? '–'}</td>
              <td className={`${TD} font-mono text-xs`}>{version ?? '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const ACTIONS: Record<UpdateAction, string> = {
  [UpdateAction.Refresh]: 'Check for updates',
  [UpdateAction.Install]: 'Install',
};

const STATES: Record<UpdateRunState, { label: string; tone: Tone }> = {
  [UpdateRunState.Running]: { label: 'Running', tone: 'info' },
  [UpdateRunState.Done]: { label: 'Done', tone: 'ok' },
  [UpdateRunState.Failed]: { label: 'Failed', tone: 'bad' },
  [UpdateRunState.Interrupted]: { label: 'Interrupted', tone: 'bad' },
};

/** How close to its end a log counts as read to the end. */
const AT_END_PX = 24;

function LastRun({ run }: { run: ServerUpdateRun }) {
  const { action, state, exit_code: code, started_at: started, ended_at: ended, log } = run;
  const box = useRef<HTMLPreElement>(null);
  const follows = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new piece of log scrolls to its end
  useEffect(() => {
    if (follows.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [log]);
  return (
    <Block
      title="Last run"
      sub={
        <>
          {ACTIONS[action]}, {ended ? 'ended' : 'started'} <Ago at={ended ?? started} />
        </>
      }
      aside={
        <span role="status" className="flex items-center gap-2 text-xs">
          {state === UpdateRunState.Running && <Spinner />}
          <Pill tone={STATES[state].tone}>
            {STATES[state].label}
            {state === UpdateRunState.Failed && code !== null && `, exit code ${code}`}
          </Pill>
        </span>
      }
    >
      <pre
        ref={box}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the keyboard scrolls it
        tabIndex={0}
        role="log"
        aria-live="off"
        aria-label="Log of the last run"
        onScroll={({ currentTarget: { scrollHeight, scrollTop, clientHeight } }) => {
          follows.current = scrollHeight - scrollTop - clientHeight < AT_END_PX;
        }}
        className={`m-0 max-h-96 overflow-auto px-4 py-3 font-mono text-xs whitespace-pre-wrap ${CARD}`}
      >
        {log.trim() || 'Nothing printed yet.'}
      </pre>
    </Block>
  );
}
