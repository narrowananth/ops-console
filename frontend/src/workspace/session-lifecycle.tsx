import {
  type AgentRun,
  type JoinGroup,
  planUndo,
  type Session,
  SessionState,
  type UndoableAction,
  type UndoStep,
} from '@ops-console/shared';
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { MenuButton, MenuItem } from '../browser/menu-button';
import { askFirst } from '../components/ui/ask-first';
import { Button } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import type { ContextMenuEntry } from '../components/ui/context-menu';
import { useCommand, useShortcutLabel } from '../keybindings/commands';
import { COPY_FAILED, copyText } from '../lib/clipboard';
import { useAgentRuns, useRunControls } from '../lib/queries';
import { useSessionGroupActions, useSessionGroups } from '../lib/session-groups-queries';
import { type LifecycleCall, sendLifecycle, useApplySession, useLifecycle } from '../lib/session-lifecycle-queries';
import { useRegenerateTitle } from '../lib/text-generation-queries';
import { openSessionId } from '../notifications/coordinator';
import { readConfirmations } from '../settings/general-preferences';
import { sessionPath } from './links';

/** How long the undo toast shows. */
const NOTICE_MS = 5000;

/** The toast at the foot of the inbox: an action with its Undo, or an error. A newer one replaces it. */
type Notice = { key: number; text: string; undo: { id: string; steps: UndoStep[] }[] | null; error: boolean };

let notice: Notice | null = null;
let noticeKey = 0;
const listeners = new Set<() => void>();
const publish = (next: Notice | null) => {
  notice = next;
  for (const listener of listeners) listener();
};
export const showNotice = (text: string, undo: Notice['undo'], error = false) =>
  publish({ key: ++noticeKey, text, undo, error });
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** What the toast says once an undoable action is done. */
const DONE: Record<UndoableAction, string> = {
  settle: 'Settled',
  unpin: 'Unpinned',
  archive: 'Archived',
};

/** What the toast says once a call with no Undo is done on several Sessions. */
const DONE_OTHER: Partial<Record<LifecycleCall['action'], string>> = {
  pin: 'Pinned',
  read: 'Marked read',
  unread: 'Marked unread',
  unsettle: 'Reopened',
};

/** The call one Undo step makes. */
const stepCall = (step: UndoStep): LifecycleCall => {
  switch (step.action) {
    case 'unsettle':
    case 'unarchive':
      return { action: step.action };
    case 'pin':
      return { action: 'pin', order: step.order };
    case 'order':
      return { action: 'order', order: step.order };
  }
};

const undoable = (call: LifecycleCall): UndoableAction | null =>
  call.action === 'settle' || call.action === 'unpin' || call.action === 'archive' ? call.action : null;

/** Unpin and archive ask first when Settings › General says to; everything else goes at once. */
async function confirmed(call: LifecycleCall, sessions: Session[]): Promise<boolean> {
  if (call.action !== 'unpin' && call.action !== 'archive') return true;
  if (!readConfirmations()[call.action]) return true;
  const one = sessions.length === 1 ? `“${sessions[0]?.title}”` : `${sessions.length} Sessions`;
  return call.action === 'unpin'
    ? askFirst({ title: `Unpin ${one}?`, body: 'It leaves Pinned and lists with the others.', action: 'Unpin' })
    : askFirst({
        title: `Archive ${one}?`,
        body: 'It leaves the inbox. Settings › Archive lists it, to unarchive or delete.',
        action: 'Archive',
      });
}

/**
 * Runs one lifecycle call on a Session. Unpin, settle and archive offer Undo, planned from the Session as it was
 * before; a refusal shows its reason in the toast.
 */
export function useLifecycleAct(): (session: Session, call: LifecycleCall) => Promise<Session | null> {
  const lifecycle = useLifecycle();
  return async (session, call) => {
    if (!(await confirmed(call, [session]))) return null;
    try {
      const after = await lifecycle.mutateAsync({ id: session.id, call });
      const action = undoable(call);
      if (action !== null) {
        showNotice(`${DONE[action]} “${session.title}”`, [{ id: session.id, steps: planUndo(action, session) }]);
      }
      return after;
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error), null, true);
      return null;
    }
  };
}

/**
 * One lifecycle call on several Sessions, as a drag down a column of Settle buttons or a group's menu does it: those
 * that refuse are left as they are, and one toast offers Undo for all that changed.
 */
export function useLifecycleBatch(): (sessions: Session[], call: LifecycleCall) => Promise<number> {
  const lifecycle = useLifecycle();
  return async (sessions, call) => {
    if (!(await confirmed(call, sessions))) return 0;
    const action = undoable(call);
    const undo: { id: string; steps: UndoStep[] }[] = [];
    let refused: string | null = null;
    let count = 0;
    for (const session of sessions) {
      try {
        await lifecycle.mutateAsync({ id: session.id, call });
        count += 1;
        if (action !== null) undo.push({ id: session.id, steps: planUndo(action, session) });
      } catch (error) {
        refused ??= error instanceof Error ? error.message : String(error);
      }
    }
    const done = action === null ? (DONE_OTHER[call.action] ?? 'Done') : DONE[action];
    if (count === 0 && refused !== null) showNotice(refused, null, true);
    else showNotice(`${done}: ${count} Session${count === 1 ? '' : 's'}`, undo.length > 0 ? undo : null);
    return count;
  };
}

/** The undo toast. `mod+z` runs its Undo while it shows, unless the focus is in a text field. */
export function LifecycleNotice() {
  const current = useSyncExternalStore(subscribe, () => notice);
  const apply = useApplySession();
  const [undoing, setUndoing] = useState(false);
  const shortcut = useShortcutLabel('session.undo');

  useEffect(() => {
    if (current === null) return;
    const timer = setTimeout(() => {
      if (notice?.key === current.key) publish(null);
    }, NOTICE_MS);
    return () => clearTimeout(timer);
  }, [current]);

  const undo = async () => {
    if (current?.undo == null || undoing) return;
    const targets = current.undo;
    publish(null);
    setUndoing(true);
    try {
      for (const { id, steps } of targets) {
        for (const step of steps) {
          apply(await sendLifecycle(id, stepCall(step)));
        }
      }
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error), null, true);
    } finally {
      setUndoing(false);
    }
  };
  useCommand('session.undo', current?.undo ? () => void undo() : null);

  if (current === null) return null;
  return (
    <div
      role={current.error ? 'alert' : 'status'}
      className="sticky bottom-2 z-10 mx-3 mt-2 flex items-center gap-2 rounded-lg border border-line bg-popover px-3 py-2 text-xs shadow-lg"
    >
      <span className={`min-w-0 flex-1 truncate ${current.error ? 'text-accent-700' : ''}`} title={current.text}>
        {current.text}
      </span>
      {current.undo && (
        <Button
          variant="plain"
          className="flex-none px-2 py-0.5 text-xs"
          title={shortcut ? `Undo (${shortcut})` : 'Undo'}
          onClick={() => void undo()}
        >
          Undo
        </Button>
      )}
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => publish(null)}
        className="flex-none cursor-pointer border-0 bg-transparent px-1 text-neutral-600 hover:text-text"
      >
        ×
      </button>
    </div>
  );
}

/** Why a Session cannot settle now, as the daemon would say it; null when it can. */
export function settleBlocker(session: Session): string | null {
  if (session.state === SessionState.Working) return 'Still running. Stop it before settling.';
  if (session.state === SessionState.WaitingApproval || session.state === SessionState.WaitingInput)
    return 'Waiting on an Approval or a question. Answer it before settling.';
  if (session.queued_messages.length > 0) return 'Has a queued message. Send it or take it back before settling.';
  return null;
}

/** Run a copy from a menu that closes on click: the toast says whether it took. */
function copyNoticed(what: string, text: string) {
  copyText(text).then(
    () => showNotice(`Copied ${what}`, null),
    () => showNotice(COPY_FAILED, null, true),
  );
}

/** When the usage limit a Session's last run ended on resets; null when it did not end on one or no reset is known. */
export function limitResetOf(run: AgentRun | undefined): string | null {
  if (!run || run.running) return null;
  return run.resume?.at ?? run.limit?.resets_at ?? run.reason?.resets_at ?? null;
}

/** The look of a Session row's hover buttons, Settle and ⋯: one height, the console's small button. */
export const ROW_BUTTON =
  'flex h-7 cursor-pointer items-center justify-center rounded-md border border-line bg-card text-xs text-neutral-800 shadow-sm transition-colors hover:border-accent-400 aria-expanded:border-accent-400';

const HEADING = 'px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-[0.06em] text-neutral-600 uppercase';

/** Why Mark unread does nothing for a Session now; null when it can. */
export const unreadBlocker = (session: Session): string | null =>
  session.unread || session.can_mark_unread ? null : 'No turn has finished yet';

/** Mark read or unread, by where the Session stands now. */
export const readCall = (session: Session): LifecycleCall => ({ action: session.unread ? 'read' : 'unread' });

/** Sessions marked unread in this window while open: opening one again is what reads it (docs/specs/cli-and-keys.md 17). */
export const heldUnread = new Set<string>();

/**
 * A Session's actions (t3code's thread menu): Pin, Settle, Mark read or unread, the usage limit's Resume, Organize
 * (groups), Regenerate title, Copy, Open in a window, Auto-settle and Archive. The row's `⋯` button and its right-click
 * menu list the same rows. `dialog` is the group dialog the actions open; render it once beside them.
 */
export function useSessionActions(
  session: Session,
  onPopOut?: () => void,
): { entries: () => ContextMenuEntry[]; dialog: ReactNode } {
  const act = useLifecycleAct();
  const regenerate = useRegenerateTitle();
  const groups = useSessionGroups();
  const groupActions = useSessionGroupActions();
  const run = useAgentRuns().data?.find((one) => one.session.id === session.id);
  const controls = useRunControls(session.id);
  const [grouping, setGrouping] = useState(false);
  const readKey = useShortcutLabel('session.toggleRead');
  const entries = (): ContextMenuEntry[] => {
    const settleWhy = settleBlocker(session);
    const unreadWhy = unreadBlocker(session);
    const reset = limitResetOf(run);
    const groupsOn = groups.data?.enabled ?? false;
    const grouped = session.group_id !== null;
    const perform = (call: LifecycleCall) => () => {
      if (call.action === 'unread' && openSessionId() === session.id) heldUnread.add(session.id);
      void act(session, call);
    };
    const failed = (error: Error) => showNotice(error.message, null, true);
    const link = `${window.location.origin}${sessionPath(session.id)}`;
    const list: ContextMenuEntry[] = [
      {
        label: session.pinned_at ? 'Unpin' : 'Pin',
        onSelect: perform({ action: session.pinned_at ? 'unpin' : 'pin' }),
      },
      session.settled_at
        ? { label: 'Reopen', onSelect: perform({ action: 'unsettle' }) }
        : {
            label: 'Settle',
            disabled: settleWhy !== null,
            title: settleWhy ?? 'Mark it done: it moves to Settled and stays searchable',
            onSelect: perform({ action: 'settle' }),
          },
      session.unread
        ? { label: 'Mark read', hint: readKey ?? undefined, onSelect: perform({ action: 'read' }) }
        : {
            label: 'Mark unread',
            hint: readKey ?? undefined,
            disabled: unreadWhy !== null,
            title: unreadWhy ?? 'Bold in the list again until you next open it',
            onSelect: perform({ action: 'unread' }),
          },
    ];
    if (reset !== null) {
      list.push(
        { heading: 'Usage limit' },
        {
          label: 'Resume',
          disabled: controls.resume.isPending,
          title: 'Start the run again now, on an account with room',
          onSelect: () => controls.resume.mutate(undefined, { onError: failed }),
        },
      );
      if (run?.resume?.at) {
        list.push({
          label: 'Cancel auto-resume',
          title: 'It stays ended when the account frees up',
          onSelect: () => controls.cancelResume.mutate(undefined, { onError: failed }),
        });
      }
    }
    list.push({ separator: true });
    if (groupsOn) {
      list.push({ label: grouped ? 'Move to group…' : 'Add to group…', onSelect: () => setGrouping(true) });
      if (grouped) {
        list.push({
          label: 'Remove from group',
          onSelect: () => groupActions.leave.mutate(session.id, { onError: failed }),
        });
      }
    }
    list.push(
      {
        label: regenerate.isPending ? 'Regenerating…' : 'Regenerate title',
        disabled: regenerate.isPending,
        title: 'Write the title again from the whole conversation, with the text generator',
        onSelect: () =>
          regenerate.mutate(session.id, {
            onSuccess: (done) =>
              showNotice(done.outcome === 'renamed' ? `Renamed “${done.title}”` : `Kept “${done.title}”`, null),
            onError: failed,
          }),
      },
      { label: 'Copy link', title: 'A link that opens this Session', onSelect: () => copyNoticed('the link', link) },
      {
        label: 'Copy Session ID',
        title: "The Session's ID, for scripts and the CLI",
        onSelect: () => copyNoticed('the Session ID', session.id),
      },
    );
    const branch = session.branch;
    if (branch) list.push({ label: 'Copy branch', onSelect: () => copyNoticed('the branch', branch) });
    if (onPopOut) list.push({ label: 'Open in a window', title: 'Show it in a window of its own', onSelect: onPopOut });
    list.push(
      { heading: 'Auto-settle' },
      { label: 'On', selected: session.auto_settle, onSelect: perform({ action: 'auto_settle', on: true }) },
      {
        label: 'Never',
        selected: !session.auto_settle,
        title: 'Auto-settle leaves this Session alone',
        onSelect: perform({ action: 'auto_settle', on: false }),
      },
      { separator: true },
      {
        label: 'Archive',
        title: 'Out of the inbox and the search, into Settings › Archive. A run going stops.',
        onSelect: perform({ action: 'archive' }),
      },
    );
    return list;
  };
  return {
    entries,
    dialog: grouping ? <GroupDialog sessions={[session]} onClose={() => setGrouping(false)} /> : null,
  };
}

/** Draws menu rows in a `MenuButton`'s menu; a click closes it first. */
export function MenuEntries({ entries, close }: { entries: ContextMenuEntry[]; close: () => void }) {
  return entries.map((entry, at) =>
    'separator' in entry ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: rows sit by position
      <div key={at} className="my-1 border-t border-line" />
    ) : 'heading' in entry ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: rows sit by position
      <div key={at} className={HEADING}>
        {entry.heading}
      </div>
    ) : (
      <MenuItem
        // biome-ignore lint/suspicious/noArrayIndexKey: rows sit by position
        key={at}
        selected={entry.selected}
        disabled={entry.disabled}
        title={entry.title}
        hint={entry.hint}
        onClick={() => {
          close();
          entry.onSelect();
        }}
      >
        {entry.label}
      </MenuItem>
    ),
  );
}

/**
 * A Session's `⋯` menu. The row shows it on hover; the open Session's header shows it too (`placement="header"`), drawn
 * with the header's `face`. A row passes the `actions` it also opens on right-click.
 */
export function SessionMenu({
  session,
  placement = 'row',
  face,
  first,
  actions,
  onPopOut,
}: {
  session: Session;
  placement?: 'row' | 'header';
  /** The button's classes in the header, to match the buttons beside it. */
  face?: string;
  /** Items the header's menu lists above the lifecycle ones, such as Restart agent session. */
  first?: (close: () => void) => ReactNode;
  /** The rows the menu lists, when the caller holds them; else the Session's own. */
  actions?: () => ContextMenuEntry[];
  onPopOut?: () => void;
}) {
  const own = useSessionActions(session, onPopOut);
  return (
    <>
      <div
        className={
          placement === 'row'
            ? 'absolute top-1/2 right-1.5 -translate-y-1/2 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100'
            : 'flex-none'
        }
      >
        <MenuButton
          label={placement === 'row' ? `Actions for ${session.title}` : 'Session actions'}
          title="Pin, settle, mark read, group, title, copy or archive"
          face={placement === 'row' ? `${ROW_BUTTON} w-7 p-0` : face}
          width="w-64"
          menuChildren={(close) => (
            <>
              {first && (
                <>
                  {first(close)}
                  <div className="my-1 border-t border-line" />
                </>
              )}
              <MenuEntries entries={(actions ?? own.entries)()} close={close} />
            </>
          )}
        >
          <span aria-hidden className="flex size-4 items-center justify-center text-base leading-none">
            ⋯
          </span>
        </MenuButton>
      </div>
      {actions ? null : own.dialog}
    </>
  );
}

/**
 * Add to group / Move to group (t3code's group dialog): the groups that still have an open Session, then a name to
 * type. Typing a listed group's name joins it; any other name, a settled group's included, makes a new group.
 */
export function GroupDialog({ sessions, onClose }: { sessions: Session[]; onClose: () => void }) {
  const groups = useSessionGroups();
  const actions = useSessionGroupActions();
  const [name, setName] = useState('');
  const first = useRef<HTMLInputElement>(null);
  const listed = (groups.data?.groups ?? []).filter((group) => group.open > 0);
  const typed = name.trim();
  const match = listed.find((group) => group.name.trim().toLowerCase() === typed.toLowerCase());
  const moving = sessions.some((one) => one.group_id !== null);
  const error = actions.join.error ?? actions.create.error;
  const joinAll = async (to: JoinGroup) => {
    for (const one of sessions) await actions.join.mutateAsync({ sessionId: one.id, to });
    onClose();
  };
  return (
    <ConfirmDialog
      title={moving ? 'Move to group' : 'Add to group'}
      action={match || typed === '' ? (match ? `Join ${match.name}` : 'Create group') : 'Create group'}
      disabled={typed === '' || actions.join.isPending}
      pending={actions.join.isPending}
      error={error?.message ?? null}
      initialFocus={first}
      onCancel={onClose}
      onConfirm={() => void joinAll(match ? { group_id: match.id } : { name: typed }).catch(() => undefined)}
    >
      <div className="flex flex-col gap-2">
        {listed.length > 0 && (
          <ul aria-label="Groups" className="m-0 flex max-h-48 list-none flex-col gap-0.5 overflow-y-auto p-0">
            {listed.map((group) => (
              <li key={group.id}>
                <button
                  type="button"
                  disabled={actions.join.isPending || sessions.every((one) => one.group_id === group.id)}
                  onClick={() => void joinAll({ group_id: group.id }).catch(() => undefined)}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent px-2 py-1 text-left text-[13px] hover:bg-neutral-200 disabled:cursor-default disabled:opacity-60"
                >
                  {group.icon && <span aria-hidden>{group.icon}</span>}
                  <span className="min-w-0 flex-1 truncate">{group.name}</span>
                  <span className="font-mono text-[11px] text-neutral-600">{group.open}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <label className="flex flex-col gap-1 text-xs font-semibold">
          {listed.length > 0 ? 'Or a new group' : 'Group name'}
          <input
            ref={first}
            value={name}
            maxLength={80}
            placeholder="Checkout redesign"
            onChange={(event) => setName(event.target.value)}
            className="rounded-md border border-divider bg-card px-2 py-1 text-[13px] font-normal text-text outline-none focus:border-accent-400"
          />
        </label>
      </div>
    </ConfirmDialog>
  );
}
