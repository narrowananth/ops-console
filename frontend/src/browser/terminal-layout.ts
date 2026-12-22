import type { SessionProcess } from '@ops-console/shared';
import { z } from 'zod';
import { readStored, setStored, useStored } from '../lib/remember';

/** How a split group lays its terminals: side by side (`terminal.split`) or one above the other (`terminal.splitVertical`). */
export type SplitDirection = 'horizontal' | 'vertical';

const groupSchema = z.object({ ids: z.array(z.string()), direction: z.enum(['horizontal', 'vertical']) });
export type TerminalGroup = z.infer<typeof groupSchema>;

/** A Session's terminals as the operator left them: the dock open or not, the process in focus, and the split groups. */
const layoutSchema = z.object({
  open: z.boolean(),
  picked: z.string().nullable(),
  groups: z.array(groupSchema),
});
export type TerminalLayout = z.infer<typeof layoutSchema>;

const layoutKey = (sessionId: string) => `workspace.terminals.${sessionId}`;

/** Whether the dock was open, for a Session with nothing kept yet: the choice last made in any Session. */
const LAST_OPEN = 'workspace.session-terminals-open';

const blank = (): TerminalLayout => ({ open: readStored(LAST_OPEN, z.boolean(), false), picked: null, groups: [] });

/** The Session's terminal layout, kept per Session in this browser, and its setter. */
export function useTerminalLayout(
  sessionId: string,
): [TerminalLayout, (change: (now: TerminalLayout) => TerminalLayout) => void] {
  const [kept, setKept] = useStored(layoutKey(sessionId), layoutSchema.nullable(), null);
  const update = (change: (now: TerminalLayout) => TerminalLayout) =>
    setKept((now) => {
      const next = change(now ?? blank());
      if (next.open !== (now ?? blank()).open) setStored(LAST_OPEN, z.boolean(), false, next.open);
      return next;
    });
  return [kept ?? blank(), update];
}

/** Whether the Session's terminals dock is open, and its setter. */
export function useTerminalsOpen(sessionId: string): [boolean, (next: boolean | ((now: boolean) => boolean)) => void] {
  const [layout, update] = useTerminalLayout(sessionId);
  return [
    layout.open,
    (next) => update((now) => ({ ...now, open: typeof next === 'function' ? next(now.open) : next })),
  ];
}

/** The groups the operator split, with the processes gone dropped; every other process is a group of its own. */
export function groupsOf(groups: TerminalGroup[], list: SessionProcess[]): TerminalGroup[] {
  const alive = new Set(list.map((one) => one.id));
  const kept = groups
    .map((group) => ({ ...group, ids: group.ids.filter((id) => alive.has(id)) }))
    .filter((group) => group.ids.length > 0);
  const placed = new Set(kept.flatMap((group) => group.ids));
  return [
    ...kept,
    ...list.filter((one) => !placed.has(one.id)).map((one) => ({ ids: [one.id], direction: 'horizontal' as const })),
  ];
}

/** `added` joins the group of `beside`, after it, and the group takes `direction`. */
export function splitInto(
  groups: TerminalGroup[],
  beside: string,
  added: string,
  direction: SplitDirection,
): TerminalGroup[] {
  return groups.map((group) => {
    const at = group.ids.indexOf(beside);
    if (at === -1) return group;
    return { ids: [...group.ids.slice(0, at + 1), added, ...group.ids.slice(at + 1)], direction };
  });
}
