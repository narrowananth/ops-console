import {
  type DelegatedTask,
  DelegatedTaskState,
  EnvironmentCapability,
  type GuestProposal,
  type GuestShare,
  LinkKind,
  type LinkRequest,
  LinkRequestState,
  LinkState,
  type Session,
} from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { MenuItem } from '../browser/menu-button';
import { Button, Spinner } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { StatusPill } from '../components/ui/pathway';
import { copyLabel, useCopy } from '../lib/clipboard';
import {
  sessionEnvironmentsOn,
  useAnswerLinkRequest,
  useDelegatedTaskAction,
  useDelegatedTasks,
  useGuestProposalAction,
  useGuestProposals,
  useGuestShareAction,
  useGuestShares,
  useLinkedEnvironments,
  useLinkRequests,
  useMachineHandoff,
} from '../lib/environment-queries';
import { switchEnvironment } from '../lib/environment-target';
import { sessionPath } from '../workspace/links';
import type { AddKind } from './add-environment-dialog';
import { INPUT, SMALL } from './environment-look';
import { useEnvironmentUi } from './environment-switcher';

const ADD_KIND: Record<LinkKind, AddKind> = {
  [LinkKind.Ssh]: 'ssh',
  [LinkKind.Wsl]: 'wsl',
  [LinkKind.Console]: 'console',
};

const TASK_LOOK: Record<
  DelegatedTaskState,
  { label: string; pill: 'running' | 'pending' | 'done' | 'failed' | 'skipped' }
> = {
  [DelegatedTaskState.Working]: { label: 'Working', pill: 'running' },
  [DelegatedTaskState.Waiting]: { label: 'Waiting on you', pill: 'pending' },
  [DelegatedTaskState.Done]: { label: 'Done', pill: 'done' },
  [DelegatedTaskState.Failed]: { label: 'Failed', pill: 'failed' },
  [DelegatedTaskState.Lost]: { label: 'Lost', pill: 'skipped' },
};

function Card({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section
      aria-label={label}
      className="mx-6 my-1.5 flex flex-col gap-2 rounded-lg border border-line bg-card px-4 py-3 text-[13px] shadow-sm"
    >
      {children}
    </section>
  );
}

/**
 * Above the composer: the Session's Link requests, its Delegated tasks on Linked environments, and the messages guests
 * proposed through a Guest link. Each card answers in place.
 */
export function SessionEnvironmentCards({ session }: { session: Session }) {
  const requests = useLinkRequests(session.id).data ?? [];
  const tasks = useDelegatedTasks(session.id).data ?? [];
  const proposals = useGuestProposals(session.id).data ?? [];
  if (!sessionEnvironmentsOn()) return null;
  const asked = requests.filter((request) => request.state === LinkRequestState.Asked);
  return (
    <>
      {asked.map((request) => (
        <LinkRequestCard key={request.id} request={request} />
      ))}
      {tasks.map((task) => (
        <DelegatedTaskCard key={task.id} task={task} />
      ))}
      {proposals.map((proposal) => (
        <ProposalCard key={proposal.id} proposal={proposal} />
      ))}
    </>
  );
}

/** The agent asked for a machine: link one now, pick one already linked, or decline. */
function LinkRequestCard({ request }: { request: LinkRequest }) {
  const answer = useAnswerLinkRequest(request.session_id);
  const links = (useLinkedEnvironments().data ?? []).filter((link) => link.state === LinkState.Connected);
  const add = useEnvironmentUi((state) => state.add);
  const reply = (environmentId: string | null) => answer.mutate({ id: request.id, environment_id: environmentId });
  return (
    <Card label="Link request">
      <div className="flex items-center gap-2">
        <span className="font-semibold">The agent asks to link a machine</span>
        {request.host && <code className="text-xs">{request.host}</code>}
      </div>
      <div className="text-neutral-700">{request.reason}</div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          className={SMALL}
          disabled={answer.isPending}
          onClick={() =>
            add({
              kind: request.kind === null ? 'ssh' : ADD_KIND[request.kind],
              host: request.host,
              onLinked: (link) => reply(link.id),
            })
          }
        >
          Link a machine…
        </Button>
        {links.map((link) => (
          <Button key={link.id} className={SMALL} disabled={answer.isPending} onClick={() => reply(link.id)}>
            Use {link.label}
          </Button>
        ))}
        <Button className={SMALL} disabled={answer.isPending} onClick={() => reply(null)}>
          Decline
        </Button>
      </div>
      {answer.error && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          {answer.error.message}
        </p>
      )}
    </Card>
  );
}

/** Work handed to a Linked environment: its state there, the newest reply, and a reply box while it waits. */
function DelegatedTaskCard({ task }: { task: DelegatedTask }) {
  const action = useDelegatedTaskAction(task.session_id);
  const [text, setText] = useState('');
  const look = TASK_LOOK[task.state];
  const going = task.state === DelegatedTaskState.Working || task.state === DelegatedTaskState.Waiting;
  return (
    <Card label={`Delegated task on ${task.environment_label}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">Delegated to {task.environment_label}</span>
        <code className="text-xs">{task.repo}</code>
        <StatusPill state={look.pill}>{look.label}</StatusPill>
        <span className="ml-auto flex gap-2">
          {task.state !== DelegatedTaskState.Lost && (
            <Button
              className={SMALL}
              title="Show that console in this tab, on this task's Session"
              onClick={() => switchEnvironment(task.environment_id, sessionPath(task.remote_session_id))}
            >
              Open there
            </Button>
          )}
          {going && (
            <Button
              className={SMALL}
              disabled={action.isPending}
              onClick={() => action.mutate({ id: task.id, cancel: true })}
            >
              Stop
            </Button>
          )}
        </span>
      </div>
      <div className="line-clamp-2 text-xs text-neutral-700" title={task.task}>
        {task.task}
      </div>
      {task.question && (
        <div className="rounded-md bg-accent-100 px-3 py-2 text-xs text-accent-700">{task.question}</div>
      )}
      {task.last_reply && !task.question && (
        <div className="line-clamp-4 text-xs whitespace-pre-wrap">{task.last_reply}</div>
      )}
      {task.state === DelegatedTaskState.Waiting && (
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim() === '') return;
            action.mutate({ id: task.id, reply: text.trim() }, { onSuccess: () => setText('') });
          }}
        >
          <input
            aria-label={`Reply to ${task.environment_label}`}
            value={text}
            onChange={(event) => setText(event.target.value)}
            className={`${INPUT} min-w-0 flex-1`}
          />
          <Button type="submit" variant="primary" className={SMALL} disabled={action.isPending || text.trim() === ''}>
            Reply
          </Button>
        </form>
      )}
      {action.error && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          {action.error.message}
        </p>
      )}
    </Card>
  );
}

/** A guest's proposed message: send it as the operator's own, or dismiss it. */
function ProposalCard({ proposal }: { proposal: GuestProposal }) {
  const action = useGuestProposalAction(proposal.session_id);
  return (
    <Card label={`Proposal from ${proposal.name}`}>
      <div className="flex items-center gap-2">
        <span className="font-semibold">{proposal.name} (guest) proposes</span>
        <span className="text-xs text-neutral-700">{new Date(proposal.created_at).toLocaleTimeString()}</span>
      </div>
      <div className="max-h-40 overflow-auto text-[13px] whitespace-pre-wrap">{proposal.text}</div>
      {proposal.attachments.length > 0 && (
        <div className="text-xs text-neutral-700">
          {proposal.attachments.map((one) => `${one.name} (${Math.ceil(one.size / 1024)} KB)`).join(', ')}
        </div>
      )}
      <div className="flex gap-2">
        <Button
          variant="primary"
          className={SMALL}
          disabled={action.isPending}
          onClick={() => action.mutate({ id: proposal.id, action: 'send' })}
        >
          Send
        </Button>
        <Button
          className={SMALL}
          disabled={action.isPending}
          onClick={() => action.mutate({ id: proposal.id, action: 'dismiss' })}
        >
          Dismiss
        </Button>
      </div>
      {action.error && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          {action.error.message}
        </p>
      )}
    </Card>
  );
}

type Opened = { kind: 'guests' | 'move'; session: Session } | null;

/**
 * The Session menu's environment items, Share with a guest and Move to another machine, and the dialogs they open.
 * Neither applies while the tab shows a Linked environment, nor on a Paired device.
 */
export function useSessionEnvironmentMenu(): {
  /** Whether the items show: on this console, to a Loopback client. */
  on: boolean;
  items: (session: Session, close: () => void) => ReactNode;
  dialogs: ReactNode;
} {
  const [opened, setOpened] = useState<Opened>(null);
  const movable = (useLinkedEnvironments().data ?? []).filter(
    (link) => link.state === LinkState.Connected && link.capabilities.includes(EnvironmentCapability.Handoff),
  );
  if (!sessionEnvironmentsOn()) return { on: false, items: () => null, dialogs: null };
  return {
    on: true,
    items: (session, close) => (
      <>
        <MenuItem
          title="A 24-hour link that lets someone watch this Session and propose messages"
          onClick={() => {
            close();
            setOpened({ kind: 'guests', session });
          }}
        >
          Share with a guest…
        </MenuItem>
        {session.repo_id !== null && (
          <MenuItem
            disabled={movable.length === 0}
            title={
              movable.length === 0
                ? 'Link another machine first, in Settings › Environments'
                : 'Move this Session, its branch and uncommitted work to a Linked environment'
            }
            onClick={() => {
              close();
              setOpened({ kind: 'move', session });
            }}
          >
            Move to another machine…
          </MenuItem>
        )}
      </>
    ),
    dialogs: (
      <>
        {opened?.kind === 'guests' && <GuestLinksDialog session={opened.session} onClose={() => setOpened(null)} />}
        {opened?.kind === 'move' && <MachineHandoffDialog session={opened.session} onClose={() => setOpened(null)} />}
      </>
    ),
  };
}

/** Guest links to the Session: make one, copy it once, and end any still live. */
export function GuestLinksDialog({ session, onClose }: { session: Session; onClose: () => void }) {
  const shares = useGuestShares(session.id);
  const action = useGuestShareAction(session.id);
  const [made, setMade] = useState<GuestShare | null>(null);
  const [copied, copy] = useCopy();
  const live = (shares.data ?? []).filter((share) => !share.revoked && Date.parse(share.expires_at) > Date.now());
  return (
    <ConfirmDialog
      title="Share with a guest"
      action="New Guest link"
      dismiss="Close"
      pending={action.isPending && 'create' in (action.variables ?? {})}
      error={action.error?.message ?? null}
      onCancel={onClose}
      onConfirm={() => action.mutate({ create: true }, { onSuccess: (share) => setMade(share) })}
    >
      <p className="m-0 mb-3">
        Someone with the link watches this Session for 24 hours over Remote access, with secrets masked, and may propose
        messages. You send or dismiss each one. They reach nothing else.
      </p>
      {made?.link && (
        <div className="mb-3 flex items-center gap-2 rounded-md border border-line bg-surface px-3 py-2">
          <code className="min-w-0 flex-1 truncate text-xs">{made.link}</code>
          <Button className={SMALL} onClick={() => copy(made.link ?? '')}>
            {copyLabel(copied, 'Copy link')}
          </Button>
        </div>
      )}
      {made?.link && (
        <p className="m-0 mb-3 text-xs text-neutral-700">The link shows only now. Copy it before closing.</p>
      )}
      {shares.isPending ? (
        <Spinner />
      ) : live.length === 0 ? (
        <p className="m-0 text-xs text-neutral-700">No Guest link is live.</p>
      ) : (
        <ul aria-label="Guest links" className="m-0 flex list-none flex-col gap-1.5 p-0">
          {live.map((share) => (
            <li key={share.id} className="flex items-center gap-2 text-xs">
              <span className="min-w-0 flex-1">
                Ends {new Date(share.expires_at).toLocaleString()}
                {share.pending_proposals > 0 && ` · ${share.pending_proposals} waiting`}
              </span>
              <Button className={SMALL} disabled={action.isPending} onClick={() => action.mutate({ revoke: share.id })}>
                End link
              </Button>
            </li>
          ))}
        </ul>
      )}
    </ConfirmDialog>
  );
}

/** Pick a Linked environment that takes handoffs; the Session there opens once it lands. */
function MachineHandoffDialog({ session, onClose }: { session: Session; onClose: () => void }) {
  const links = (useLinkedEnvironments().data ?? []).filter(
    (link) => link.state === LinkState.Connected && link.capabilities.includes(EnvironmentCapability.Handoff),
  );
  const [picked, setPicked] = useState<string | null>(links[0]?.id ?? null);
  const move = useMachineHandoff(session.id);
  return (
    <ConfirmDialog
      title="Move to another machine"
      action={move.data ? 'Open it there' : 'Move'}
      dismiss={move.data ? 'Stay here' : 'Cancel'}
      pending={move.isPending}
      disabled={picked === null}
      error={move.error?.message ?? null}
      onCancel={onClose}
      onConfirm={() => {
        if (move.data) {
          switchEnvironment(move.data.environment_id, sessionPath(move.data.remote_session_id));
          return;
        }
        if (picked !== null) move.mutate(picked);
      }}
    >
      {move.data ? (
        <p className="m-0">
          The Session landed on {links.find((link) => link.id === move.data?.environment_id)?.label ?? 'it'}. This one
          stays here with a note of where it went.
        </p>
      ) : (
        <>
          <p className="m-0 mb-3">
            The branch and its uncommitted work travel as a git bundle; nothing is committed here. The conversation goes
            as a note the new Session opens with. This Session stays here.
          </p>
          <ul aria-label="Environments" className="m-0 flex list-none flex-col gap-1 p-0">
            {links.map((link) => (
              <li key={link.id}>
                <button
                  type="button"
                  aria-pressed={picked === link.id}
                  onClick={() => setPicked(link.id)}
                  className={`flex w-full cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-left text-xs ${
                    picked === link.id ? 'border-accent bg-accent-100' : 'border-line bg-surface'
                  }`}
                >
                  {link.label}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </ConfirmDialog>
  );
}
