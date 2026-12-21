import {
  resolveSnoozeChoices,
  type Session,
  type SessionGroup,
  SessionSection,
  SessionState,
} from '@ops-console/shared';
import { type ReactNode, useRef, useState } from 'react';
import { MenuButton, MenuItem } from '../browser/menu-button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { useSessionGroupActions } from '../lib/session-groups-queries';
import { type LifecycleCall, useSessionLifecycleSetting } from '../lib/session-lifecycle-queries';
import { settleBlocker, showNotice } from './session-lifecycle';

const HEADING = 'px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-[0.06em] text-neutral-600 uppercase';

/** A folded group's most urgent status in place of its count: waiting on the operator, then working (t3code). */
function urgentOf(members: Session[]): { text: string; tone: string } | null {
  if (
    members.some((one) =>
      [SessionState.WaitingInput, SessionState.WaitingApproval, SessionState.Failed].includes(one.state),
    )
  )
    return { text: 'needs you', tone: 'bg-accent-100 text-accent-700' };
  if (members.some((one) => one.state === SessionState.Working))
    return { text: 'working', tone: 'bg-info/14 text-info' };
  return null;
}

/**
 * One Session group under its heading in a section of the inbox (t3code's thread groups). The heading folds the group,
 * drags to move it among groups, takes a dropped row into the group, and has the group's menu: New Session in group,
 * Edit group, Pin, Settle, Snooze or Wake its Sessions in this section, and Ungroup.
 */
export function GroupBlock({
  group,
  section,
  members,
  folded,
  countLabel,
  onToggle,
  onNewSession,
  onDragStart,
  onDrop,
  batch,
  allSessions,
  children,
}: {
  group: SessionGroup;
  section: SessionSection;
  /** The group's Sessions in this section, in the group's order. */
  members: Session[];
  folded: boolean;
  /** The count the heading shows: `10+` when more settled Sessions are below Show more. */
  countLabel: string;
  onToggle: () => void;
  onNewSession: () => void;
  onDragStart: () => void;
  onDrop: () => void;
  batch: (sessions: Session[], call: LifecycleCall) => Promise<number>;
  /** Every Session the inbox read, for Unpin group, which reaches the group's pinned Sessions in other sections too. */
  allSessions: Session[];
  children: ReactNode;
}) {
  const actions = useSessionGroupActions();
  const setting = useSessionLifecycleSetting();
  const [editing, setEditing] = useState(false);
  const urgent = folded ? urgentOf(members) : null;
  const act = (close: () => void, sessions: Session[], call: LifecycleCall) => {
    close();
    void batch(sessions, call);
  };
  const pinnedAnywhere = allSessions.filter((one) => one.group_id === group.id && one.pinned_at !== null);
  const settleable = members.filter((one) => settleBlocker(one) === null && one.settled_at === null);
  return (
    <li aria-label={`Group ${group.name}`} className="flex flex-col">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the heading drags to move the group; its menu and the row menus do the same by keyboard */}
      <div
        className="group/heading relative flex items-center"
        draggable
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', `group:${group.id}`);
          event.stopPropagation();
          onDragStart();
        }}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onDrop();
        }}
      >
        <button
          type="button"
          aria-label={`Fold group ${group.name}`}
          aria-expanded={!folded}
          title={folded ? `Show ${group.name}` : `Fold ${group.name}`}
          onClick={onToggle}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md border-0 bg-transparent px-2.5 py-1 text-left text-xs font-semibold text-neutral-800 hover:bg-neutral-200"
        >
          <svg
            width="9"
            height="9"
            viewBox="0 0 10 10"
            aria-hidden
            className={`flex-none text-neutral-600 transition-transform ${folded ? '-rotate-90' : ''}`}
          >
            <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          {group.icon && <span aria-hidden>{group.icon}</span>}
          <span className="min-w-0 flex-1 truncate">{group.name}</span>
          {urgent ? (
            <span className={`flex-none rounded-sm px-1.25 text-[11px] leading-4 font-medium ${urgent.tone}`}>
              {urgent.text}
            </span>
          ) : (
            <span className="flex-none font-mono text-[11px] font-medium text-neutral-600">{countLabel}</span>
          )}
        </button>
        <div className="flex-none opacity-0 group-hover/heading:opacity-100 group-focus-within/heading:opacity-100 has-[[aria-expanded=true]]:opacity-100">
          <MenuButton
            label={`Actions for group ${group.name}`}
            title="New Session in group, edit, pin, settle, snooze or ungroup"
            icon
            width="w-60"
            menuChildren={(close) => (
              <>
                <MenuItem
                  onClick={() => {
                    close();
                    onNewSession();
                  }}
                >
                  New Session in group
                </MenuItem>
                <MenuItem
                  onClick={() => {
                    close();
                    setEditing(true);
                  }}
                >
                  Edit group…
                </MenuItem>
                <div className="my-1 border-t border-line" />
                {section === SessionSection.Pinned ? (
                  <MenuItem
                    title="Unpins every pinned Session of the group, in other sections too"
                    onClick={() => act(close, pinnedAnywhere, { action: 'unpin' })}
                  >
                    Unpin group
                  </MenuItem>
                ) : (
                  <MenuItem onClick={() => act(close, members, { action: 'pin' })}>Pin group</MenuItem>
                )}
                {section === SessionSection.Settled ? (
                  <MenuItem onClick={() => act(close, members, { action: 'unsettle' })}>Reopen group</MenuItem>
                ) : (
                  <MenuItem
                    disabled={settleable.length === 0}
                    title={
                      settleable.length < members.length
                        ? 'Sessions that are running or waiting stay as they are'
                        : undefined
                    }
                    onClick={() => act(close, settleable, { action: 'settle' })}
                  >
                    Settle group
                  </MenuItem>
                )}
                {section === SessionSection.Snoozed ? (
                  <MenuItem onClick={() => act(close, members, { action: 'wake' })}>Wake group</MenuItem>
                ) : (
                  <>
                    <div className={HEADING}>Snooze group</div>
                    {resolveSnoozeChoices(setting.data?.snooze_presets ?? [], new Date()).map((choice) => (
                      <MenuItem
                        key={choice.id}
                        onClick={() => act(close, members, { action: 'snooze', until: choice.until })}
                      >
                        {choice.label}
                      </MenuItem>
                    ))}
                  </>
                )}
                <div className="my-1 border-t border-line" />
                <MenuItem
                  title="Its Sessions list on their own again; the group goes"
                  onClick={() => {
                    close();
                    actions.ungroup.mutate(group.id, { onError: (error) => showNotice(error.message, null, true) });
                  }}
                >
                  Ungroup
                </MenuItem>
              </>
            )}
          >
            <span aria-hidden className="text-base leading-none">
              ⋯
            </span>
          </MenuButton>
        </div>
      </div>
      <ul
        aria-label={`${group.name} Sessions`}
        className="m-0 flex list-none flex-col gap-px border-l border-line p-0 pl-1.5 ml-3.5"
      >
        {children}
      </ul>
      {editing && <EditGroupDialog group={group} onClose={() => setEditing(false)} />}
    </li>
  );
}

/** Edit group: its name and icon (an emoji or a short mark). */
function EditGroupDialog({ group, onClose }: { group: SessionGroup; onClose: () => void }) {
  const actions = useSessionGroupActions();
  const [name, setName] = useState(group.name);
  const [icon, setIcon] = useState(group.icon ?? '');
  const first = useRef<HTMLInputElement>(null);
  const field =
    'rounded-md border border-divider bg-card px-2 py-1 text-[13px] font-normal text-text outline-none focus:border-accent-400';
  return (
    <ConfirmDialog
      title="Edit group"
      action="Save"
      disabled={name.trim() === '' || actions.update.isPending}
      pending={actions.update.isPending}
      error={actions.update.error?.message ?? null}
      initialFocus={first}
      onCancel={onClose}
      onConfirm={() =>
        actions.update.mutate(
          { id: group.id, change: { name: name.trim(), icon: icon.trim() === '' ? null : icon.trim() } },
          { onSuccess: onClose },
        )
      }
    >
      <div className="flex gap-2">
        <label className="flex w-16 flex-col gap-1 text-xs font-semibold">
          Icon
          <input value={icon} maxLength={16} onChange={(event) => setIcon(event.target.value)} className={field} />
        </label>
        <label className="flex flex-1 flex-col gap-1 text-xs font-semibold">
          Name
          <input
            ref={first}
            value={name}
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
            className={field}
          />
        </label>
      </div>
    </ConfirmDialog>
  );
}
