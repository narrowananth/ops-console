import { type ServerTerminal, ServerTerminalKind, type TerminalTarget } from '@ops-console/shared';
import { useMutation } from '@tanstack/react-query';
import { groupsOf, type SplitDirection, splitInto, useTerminalLayout } from '../browser/terminal-layout';
import { closeServerTerminal, openServerTerminal, useServerTerminals } from '../lib/server-queries';

/** Where a shell starts: the Server itself, or a container, a pod or a folder on it. */
export type ShellTarget = Exclude<TerminalTarget, { kind: 'service' }>;

export function targetName(target: TerminalTarget | null): string | null {
  if (target === null) return null;
  return target.kind === 'folder' ? target.path : target.name;
}

type Opening = {
  target?: ShellTarget;
  /** Puts the new shell beside or under another. */
  split?: { beside: string; direction: SplitDirection };
  /** The ended shell the new one takes the place of. */
  replaces?: string;
};

/** The shells open on a Server, how the operator laid them out, and what opens and closes one. */
export function useShells(serverId: string) {
  const terminals = useServerTerminals(serverId);
  const [layout, setLayout] = useTerminalLayout(`server.${serverId}`);
  const list = (terminals.data ?? []).filter((one) => one.kind === ServerTerminalKind.Shell);
  const pick = (id: string) => setLayout((now) => (now.picked === id ? now : { ...now, picked: id }));
  const open = useMutation({
    // Reconnect opens the new shell first, so one that cannot connect leaves the old output on show.
    mutationFn: async ({ target, replaces }: Opening): Promise<ServerTerminal> => {
      const terminal = await openServerTerminal(serverId, {
        kind: ServerTerminalKind.Shell,
        ...(target === undefined ? {} : { target }),
      });
      if (replaces !== undefined) await closeServerTerminal(replaces).catch(() => undefined);
      return terminal;
    },
    onSuccess: async ({ id }, { split, replaces }) => {
      setLayout((now) => {
        const groups = groupsOf(now.groups, list);
        if (split) return { ...now, picked: id, groups: splitInto(groups, split.beside, id, split.direction) };
        const swapped = groups.map((group) => ({
          ...group,
          ids: group.ids.map((one) => (one === replaces ? id : one)),
        }));
        return { ...now, picked: id, groups: replaces === undefined ? now.groups : swapped };
      });
      await terminals.refetch();
    },
  });
  const close = useMutation({
    mutationFn: closeServerTerminal,
    onSettled: () => void terminals.refetch(),
  });
  return { terminals, list, layout, pick, open, close };
}
