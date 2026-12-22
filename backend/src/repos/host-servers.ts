import { type HostServer, PUBLIC_SERVER } from '@ops-console/shared';
import { gitHostAccounts } from '../db/schema';
import type { Store } from '../db/store';

/** The self-hosted servers the operator added a Git host account for: their remotes belong to that host. */
export function hostServers(db: Store['db']): HostServer[] {
  return db
    .select({ server: gitHostAccounts.server, host: gitHostAccounts.host })
    .from(gitHostAccounts)
    .all()
    .filter((one) => PUBLIC_SERVER[one.host] !== one.server);
}
