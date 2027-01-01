import type { Server, ServerOverview } from '@ops-console/shared';
import type { ReactNode } from 'react';
import { Empty } from '../components/ui/empty';
import { Column, isOnline } from './server-parts';

/** A page of what the last check read, dimmed while the Server is offline, or why there is nothing to show. */
export function Reading({
  server,
  children,
}: {
  server: Server;
  children: (overview: ServerOverview, readAt: string) => ReactNode;
}) {
  const { overview, overview_at: readAt } = server;
  if (overview === null || readAt === null) {
    return (
      <Empty>{isOnline(server) ? 'Reading the machine…' : 'Nothing read yet: the Server has not answered.'}</Empty>
    );
  }
  if (overview.system === null) {
    return (
      <Empty>
        The Server answers, but it has neither a POSIX shell nor PowerShell, so there is nothing to show. Its terminal
        and the agent's commands still work.
      </Empty>
    );
  }
  return (
    <Column>
      <div className={isOnline(server) ? '' : 'opacity-60'}>{children(overview, readAt)}</div>
    </Column>
  );
}
