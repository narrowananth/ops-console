import {
  type AgentRun,
  type CustomSnooze,
  type JoinGroup,
  planUndo,
  resolveCustomSnooze,
  resolveSnoozeChoices,
  type Session,
  SessionState,
  type UndoableAction,
  type UndoStep,
  undoStepApplies,
} from '@ops-console/shared';
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { MenuButton, MenuItem } from '../browser/menu-button';
import { Button } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { DatePicker } from '../components/ui/date-picker';
import { Dropdown, type DropdownOption } from '../components/ui/dropdown';
import { Segmented } from '../components/ui/segmented';
import { TimePicker } from '../components/ui/time-picker';
import { useCommand, useShortcutLabel } from '../keybindings/commands';
import { COPY_FAILED, copyText } from '../lib/clipboard';
import { useAgentRuns, useRunControls } from '../lib/queries';
import { useSessionGroupActions, useSessionGroups } from '../lib/session-groups-queries';
import {
  type LifecycleCall,
  sendLifecycle,
  useApplySession,
  useLifecycle,
  useSessionLifecycleSetting,
} from '../lib/session-lifecycle-queries';
import { useRegenerateTitle } from '../lib/text-generation-queries';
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
  snooze: 'Snoozed',
  unpin: 'Unpinned',
  archive: 'Archived',
};

/** The call one Undo step makes. */
const stepCall = (step: UndoStep): LifecycleCall => {
  switch (step.action) {
    case 'unsettle':
    case 'unarchive':
      return { action: step.action };
    case 'unsnooze':
      return { action: 'wake' };
    case 'pin':
      return { action: 'pin', order: step.order };
    case 'order':
      return { action: 'order', order: step.order };
    case 'snooze':
      return { action: 'snooze', until: step.until };
  }
};

const undoable = (call: LifecycleCall): UndoableAction | null =>
  call.action === 'settle' || call.action === 'snooze' || call.action === 'unpin' || call.action === 'archive'
    ? call.action
    : null;

/**
 * Runs one lifecycle call on a Session. Unpin, settle, snooze and archive offer Undo, planned from the Session as it was
 * before; a refusal shows its reason in the toast.
 */
export function useLifecycleAct(): (session: Session, call: LifecycleCall) => Promise<Session | null> {
  const lifecycle = useLifecycle();
  return async (session, call) => {
    try {
      const after = await lifecycle.mutateAsync({ id: session.id, call });
      const action = undoable(call);
      if (action !== null) {
        showNotice(`${DONE[action]} “${session.title}”`, [
          { id: session.id, steps: planUndo(action, session, Date.now()) },
        ]);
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
    const action = undoable(call);
    const undo: { id: string; steps: UndoStep[] }[] = [];
    let refused: string | null = null;
    for (const session of sessions) {
      try {
        await lifecycle.mutateAsync({ id: session.id, call });
        if (action !== null) undo.push({ id: session.id, steps: planUndo(action, session, Date.now()) });
      } catch (error) {
        refused ??= error instanceof Error ? error.message : String(error);
      }
    }
    const done = action === null ? 'Done' : DONE[action];
    const count = undo.length === 0 && action === null ? sessions.length : undo.length;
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
          if (!undoStepApplies(step, Date.now())) continue;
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

/** Why a Session cannot snooze now; null when it can. */
export function snoozeBlocker(session: Session): string | null {
  if (session.state === SessionState.WaitingApproval) return 'Waiting on an Approval. Answer it before snoozing.';
  if (session.queued_messages.length > 0) return 'Has a queued message. Send it or take it back before snoozing.';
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

const HEADING = 'px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-[0.06em] text-neutral-600 uppercase';

/**
 * A Session's menu (t3code's thread menu): Pin, Settle, Snooze, Mark the usage limit's reset, Organize (groups),
 * Rename-adjacent title work, Copy, Auto-settle and Archive. The row shows it on hover; the open Session's header shows it
 * too (`placement="header"`).
 */
export function SessionMenu({
  session,
  snoozed,
  placement = 'row',
  first,
}: {
  session: Session;
  snoozed: boolean;
  placement?: 'row' | 'header';
  /** Items the header's menu lists above the lifecycle ones, such as Restart agent session. */
  first?: (close: () => void) => ReactNode;
}) {
  const act = useLifecycleAct();
  const setting = useSessionLifecycleSetting();
  const regenerate = useRegenerateTitle();
  const groups = useSessionGroups();
  const groupActions = useSessionGroupActions();
  const run = useAgentRuns().data?.find((one) => one.session.id === session.id);
  const controls = useRunControls(session.id);
  const [custom, setCustom] = useState(false);
  const [grouping, setGrouping] = useState(false);
  const settleWhy = settleBlocker(session);
  const snoozeWhy = snoozeBlocker(session);
  const reset = limitResetOf(run);
  const resetsLater = reset !== null && Date.parse(reset) > Date.now();
  const groupsOn = groups.data?.enabled ?? false;
  const grouped = session.group_id !== null;
  const perform = (close: () => void, call: LifecycleCall) => {
    close();
    void act(session, call);
  };
  const regenerateTitle = () =>
    regenerate.mutate(session.id, {
      onSuccess: (done) =>
        showNotice(done.outcome === 'renamed' ? `Renamed “${done.title}”` : `Kept “${done.title}”`, null),
      onError: (error) => showNotice(error.message, null, true),
    });
  const link = `${window.location.origin}${sessionPath(session.id)}`;
  return (
    <>
      <div
        className={
          placement === 'row'
            ? 'absolute top-1/2 right-1.5 -translate-y-1/2 rounded-md bg-card opacity-0 shadow-sm group-hover:opacity-100 group-focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100'
            : 'flex-none'
        }
      >
        <MenuButton
          label={placement === 'row' ? `Actions for ${session.title}` : 'Session actions'}
          title="Pin, settle, snooze, group, title, copy or archive"
          icon
          width="w-64"
          menuChildren={(close) => (
            <>
              {first && (
                <>
                  {first(close)}
                  <div className="my-1 border-t border-line" />
                </>
              )}
              <MenuItem onClick={() => perform(close, { action: session.pinned_at ? 'unpin' : 'pin' })}>
                {session.pinned_at ? 'Unpin' : 'Pin'}
              </MenuItem>
              {session.settled_at ? (
                <MenuItem onClick={() => perform(close, { action: 'unsettle' })}>Reopen</MenuItem>
              ) : (
                <MenuItem
                  disabled={settleWhy !== null}
                  title={settleWhy ?? 'Mark it done: it moves to Settled and stays searchable'}
                  onClick={() => perform(close, { action: 'settle' })}
                >
                  Settle
                </MenuItem>
              )}
              {reset !== null && (
                <>
                  <div className={HEADING}>Usage limit</div>
                  <MenuItem
                    disabled={controls.resume.isPending}
                    title="Start the run again now, on an account with room"
                    onClick={() => {
                      close();
                      controls.resume.mutate(undefined, { onError: (error) => showNotice(error.message, null, true) });
                    }}
                  >
                    Resume
                  </MenuItem>
                  {resetsLater && (
                    <MenuItem
                      disabled={snoozeWhy !== null}
                      title={snoozeWhy ?? `Hide it until the limit resets, ${new Date(reset).toLocaleString()}`}
                      onClick={() => perform(close, { action: 'snooze', until: reset })}
                    >
                      Snooze until reset
                    </MenuItem>
                  )}
                  {run?.resume?.at && (
                    <MenuItem
                      title="It stays ended when the account frees up"
                      onClick={() => {
                        close();
                        controls.cancelResume.mutate(undefined, {
                          onError: (error) => showNotice(error.message, null, true),
                        });
                      }}
                    >
                      Cancel auto-resume
                    </MenuItem>
                  )}
                </>
              )}
              {snoozed ? (
                <MenuItem onClick={() => perform(close, { action: 'wake' })}>Wake</MenuItem>
              ) : (
                <>
                  <div className={HEADING}>Snooze</div>
                  {resolveSnoozeChoices(setting.data?.snooze_presets ?? [], new Date()).map((choice) => (
                    <MenuItem
                      key={choice.id}
                      disabled={snoozeWhy !== null}
                      title={snoozeWhy ?? undefined}
                      onClick={() => perform(close, { action: 'snooze', until: choice.until })}
                    >
                      {choice.label}
                    </MenuItem>
                  ))}
                  <MenuItem
                    disabled={snoozeWhy !== null}
                    title={snoozeWhy ?? undefined}
                    onClick={() => {
                      close();
                      setCustom(true);
                    }}
                  >
                    Custom…
                  </MenuItem>
                </>
              )}
              <div className="my-1 border-t border-line" />
              {groupsOn && (
                <>
                  <MenuItem
                    onClick={() => {
                      close();
                      setGrouping(true);
                    }}
                  >
                    {grouped ? 'Move to group…' : 'Add to group…'}
                  </MenuItem>
                  {grouped && (
                    <MenuItem
                      onClick={() => {
                        close();
                        groupActions.leave.mutate(session.id, {
                          onError: (error) => showNotice(error.message, null, true),
                        });
                      }}
                    >
                      Remove from group
                    </MenuItem>
                  )}
                </>
              )}
              <MenuItem
                disabled={regenerate.isPending}
                title="Write the title again from the whole conversation, with the text generator"
                onClick={() => {
                  close();
                  regenerateTitle();
                }}
              >
                {regenerate.isPending ? 'Regenerating…' : 'Regenerate title'}
              </MenuItem>
              <MenuItem
                title="A link that opens this Session"
                onClick={() => {
                  close();
                  copyNoticed('the link', link);
                }}
              >
                Copy link
              </MenuItem>
              <MenuItem
                title="The Session's ID, for scripts and the CLI"
                onClick={() => {
                  close();
                  copyNoticed('the Session ID', session.id);
                }}
              >
                Copy Session ID
              </MenuItem>
              {session.branch && (
                <MenuItem
                  onClick={() => {
                    close();
                    copyNoticed('the branch', session.branch ?? '');
                  }}
                >
                  Copy branch
                </MenuItem>
              )}
              <div className={HEADING}>Auto-settle</div>
              <MenuItem
                selected={session.auto_settle}
                onClick={() => perform(close, { action: 'auto_settle', on: true })}
              >
                On
              </MenuItem>
              <MenuItem
                selected={!session.auto_settle}
                title="Auto-settle leaves this Session alone"
                onClick={() => perform(close, { action: 'auto_settle', on: false })}
              >
                Never
              </MenuItem>
              <div className="my-1 border-t border-line" />
              <MenuItem
                title="Out of the inbox and the search, into Settings › Archive. A run going stops."
                onClick={() => perform(close, { action: 'archive' })}
              >
                Archive
              </MenuItem>
            </>
          )}
        >
          <span aria-hidden className="text-base leading-none">
            ⋯
          </span>
        </MenuButton>
      </div>
      {custom && (
        <CustomSnoozeDialog
          title={session.title}
          onCancel={() => setCustom(false)}
          onSnooze={(until) => {
            setCustom(false);
            void act(session, { action: 'snooze', until });
          }}
        />
      )}
      {grouping && <GroupDialog sessions={[session]} onClose={() => setGrouping(false)} />}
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

const pad = (value: number) => String(value).padStart(2, '0');
const dayOf = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** The units a snooze counts in. */
export const SNOOZE_UNITS: DropdownOption<'minutes' | 'hours' | 'days'>[] = [
  { value: 'minutes', label: 'minutes' },
  { value: 'hours', label: 'hours' },
  { value: 'days', label: 'days' },
];

/** Custom…: a date and time, or an amount of minutes, hours or days; Snooze waits for a time in the future. */
export function CustomSnoozeDialog({
  title,
  onCancel,
  onSnooze,
}: {
  title: string;
  onCancel: () => void;
  onSnooze: (until: string) => void;
}) {
  const tomorrow = new Date(Date.now() + 86_400_000);
  const [input, setInput] = useState<CustomSnooze>({
    mode: 'date',
    date: dayOf(tomorrow),
    time: '09:00',
  });
  const first = useRef<HTMLButtonElement | null>(null);
  const today = dayOf(new Date());
  const until = resolveCustomSnooze(input, new Date());
  const field =
    'rounded-md border border-divider bg-card px-2 py-1 text-xs text-text outline-none focus:border-accent-400';
  return (
    <ConfirmDialog
      title={`Snooze “${title}”`}
      action="Snooze"
      disabled={until === null}
      initialFocus={first}
      onCancel={onCancel}
      onConfirm={() => until && onSnooze(until)}
    >
      <div className="flex flex-col gap-3">
        <Segmented
          label="Snooze for"
          hideLabel
          value={input.mode}
          options={[
            { value: 'date', label: 'Date and time' },
            { value: 'duration', label: 'Duration' },
          ]}
          onChange={(mode) =>
            setInput(
              mode === 'date'
                ? {
                    mode,
                    date: dayOf(tomorrow),
                    time: '09:00',
                  }
                : { mode, amount: '1', unit: 'hours' },
            )
          }
        />
        {input.mode === 'date' ? (
          <div className="flex gap-2">
            <DatePicker
              label="Wake date"
              className="w-40"
              buttonRef={first}
              min={today}
              value={input.date}
              onChange={(date) => setInput({ ...input, date })}
            />
            <TimePicker
              label="Wake time"
              className="w-24"
              value={input.time}
              onChange={(time) => setInput({ ...input, time })}
            />
          </div>
        ) : (
          <div className="flex gap-2">
            <input
              type="number"
              min="1"
              aria-label="Amount"
              value={input.amount}
              onChange={(event) => setInput({ ...input, amount: event.target.value })}
              className={`${field} w-20`}
            />
            <Dropdown
              label="Unit"
              compact
              className="w-28"
              value={input.unit}
              onChange={(unit) => setInput({ ...input, unit })}
              options={SNOOZE_UNITS}
            />
          </div>
        )}
        <p className="m-0 text-xs text-neutral-700">
          {until === null ? 'Pick a time in the future.' : `Wakes ${new Date(until).toLocaleString()}.`}
        </p>
      </div>
    </ConfirmDialog>
  );
}
