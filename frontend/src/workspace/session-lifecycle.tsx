import {
  type CustomSnooze,
  planUndo,
  resolveCustomSnooze,
  resolveSnoozeChoices,
  type Session,
  SessionState,
  type UndoableAction,
  type UndoStep,
  undoStepApplies,
} from '@ops-console/shared';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { MenuButton, MenuItem } from '../browser/menu-button';
import { Button } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Segmented } from '../components/ui/segmented';
import { useCommand, useShortcutLabel } from '../keybindings/commands';
import {
  type LifecycleCall,
  sendLifecycle,
  useApplySession,
  useLifecycle,
  useSessionLifecycleSetting,
} from '../lib/session-lifecycle-queries';

/** How long the undo toast shows. */
const NOTICE_MS = 5000;

/** The toast at the foot of the inbox: an action with its Undo, or an error. A newer one replaces it. */
type Notice = { key: number; text: string; undo: { id: string; steps: UndoStep[] } | null; error: boolean };

let notice: Notice | null = null;
let noticeKey = 0;
const listeners = new Set<() => void>();
const publish = (next: Notice | null) => {
  notice = next;
  for (const listener of listeners) listener();
};
const showNotice = (text: string, undo: Notice['undo'], error = false) =>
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
        showNotice(`${DONE[action]} “${session.title}”`, {
          id: session.id,
          steps: planUndo(action, session, Date.now()),
        });
      }
      return after;
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error), null, true);
      return null;
    }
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
    const { id, steps } = current.undo;
    publish(null);
    setUndoing(true);
    try {
      for (const step of steps) {
        if (!undoStepApplies(step, Date.now())) continue;
        apply(await sendLifecycle(id, stepCall(step)));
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

/** A row's ⋯ menu: Pin, Settle, Snooze, Auto-settle and Archive. */
export function SessionMenu({ session, snoozed }: { session: Session; snoozed: boolean }) {
  const act = useLifecycleAct();
  const setting = useSessionLifecycleSetting();
  const [custom, setCustom] = useState(false);
  const settleWhy = settleBlocker(session);
  const snoozeWhy = snoozeBlocker(session);
  const run = (close: () => void, call: LifecycleCall) => {
    close();
    void act(session, call);
  };
  return (
    <>
      <div className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded-md bg-card opacity-0 shadow-sm group-hover:opacity-100 group-focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100">
        <MenuButton
          label={`Actions for ${session.title}`}
          title="Pin, settle, snooze or archive"
          icon
          width="w-60"
          menuChildren={(close) => (
            <>
              <MenuItem onClick={() => run(close, { action: session.pinned_at ? 'unpin' : 'pin' })}>
                {session.pinned_at ? 'Unpin' : 'Pin'}
              </MenuItem>
              {session.settled_at ? (
                <MenuItem onClick={() => run(close, { action: 'unsettle' })}>Reopen</MenuItem>
              ) : (
                <MenuItem
                  disabled={settleWhy !== null}
                  title={settleWhy ?? 'Mark it done: it moves to Settled and stays searchable'}
                  onClick={() => run(close, { action: 'settle' })}
                >
                  Settle
                </MenuItem>
              )}
              {snoozed ? (
                <MenuItem onClick={() => run(close, { action: 'wake' })}>Wake</MenuItem>
              ) : (
                <>
                  <div className="px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-[0.06em] text-neutral-600 uppercase">
                    Snooze
                  </div>
                  {resolveSnoozeChoices(setting.data?.snooze_presets ?? [], new Date()).map((choice) => (
                    <MenuItem
                      key={choice.id}
                      disabled={snoozeWhy !== null}
                      title={snoozeWhy ?? undefined}
                      onClick={() => run(close, { action: 'snooze', until: choice.until })}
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
              <div className="px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-[0.06em] text-neutral-600 uppercase">
                Auto-settle
              </div>
              <MenuItem selected={session.auto_settle} onClick={() => run(close, { action: 'auto_settle', on: true })}>
                On
              </MenuItem>
              <MenuItem
                selected={!session.auto_settle}
                title="Auto-settle leaves this Session alone"
                onClick={() => run(close, { action: 'auto_settle', on: false })}
              >
                Never
              </MenuItem>
              <div className="my-1 border-t border-line" />
              <MenuItem
                title="Out of the inbox and the search, into Settings › Archive. A run going stops."
                onClick={() => run(close, { action: 'archive' })}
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
    </>
  );
}

const pad = (value: number) => String(value).padStart(2, '0');

/** Custom…: a date and time, or an amount of minutes, hours or days; Snooze waits for a time in the future. */
function CustomSnoozeDialog({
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
    date: `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`,
    time: '09:00',
  });
  const first = useRef<HTMLInputElement>(null);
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
                    date: `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`,
                    time: '09:00',
                  }
                : { mode, amount: '1', unit: 'hours' },
            )
          }
        />
        {input.mode === 'date' ? (
          <div className="flex gap-2">
            <input
              ref={first}
              type="date"
              aria-label="Wake date"
              value={input.date}
              onChange={(event) => setInput({ ...input, date: event.target.value })}
              className={field}
            />
            <input
              type="time"
              aria-label="Wake time"
              value={input.time}
              onChange={(event) => setInput({ ...input, time: event.target.value })}
              className={field}
            />
          </div>
        ) : (
          <div className="flex gap-2">
            <input
              ref={first}
              type="number"
              min="1"
              aria-label="Amount"
              value={input.amount}
              onChange={(event) => setInput({ ...input, amount: event.target.value })}
              className={`${field} w-20`}
            />
            <select
              aria-label="Unit"
              value={input.unit}
              onChange={(event) => setInput({ ...input, unit: event.target.value as 'minutes' | 'hours' | 'days' })}
              className={field}
            >
              <option value="minutes">minutes</option>
              <option value="hours">hours</option>
              <option value="days">days</option>
            </select>
          </div>
        )}
        <p className="m-0 text-xs text-neutral-700">
          {until === null ? 'Pick a time in the future.' : `Wakes ${new Date(until).toLocaleString()}.`}
        </p>
      </div>
    </ConfirmDialog>
  );
}
