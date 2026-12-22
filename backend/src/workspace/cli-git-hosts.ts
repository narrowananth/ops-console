import { ErrorCode, GitHost, PUBLIC_SERVER } from '@ops-console/shared';
import { ApiError } from '../common/errors';
import { AzureDevopsHost } from './azure-devops-host';
import { BitbucketHost } from './bitbucket-host';
import { ForgejoHost } from './forgejo-host';
import type { GitHostAdapter, GitHosts, HostTarget } from './git-host';
import { GithubHost } from './github-host';
import { GitlabHost } from './gitlab-host';
import { DEFAULT_ACCESS, type HostAccess } from './host-access';

/** Where an adapter for a Git host account gets its sign-in. */
export interface HostAccessSource {
  /** The account's access; throws `not_found` for an account that was deleted. */
  access(accountId: string, server: string | null): HostAccess;
}

/**
 * Each host through its own CLI, signed in as the operator (ADR 0005): `gh`, `glab`, `bkt`, `az`; Forgejo over HTTPS.
 * A Repo with a Git host account goes through that account's sign-in, on its own server.
 */
export class CliGitHosts implements GitHosts {
  private readonly defaults = new Map<GitHost, GitHostAdapter>();
  private readonly byTarget = new Map<string, GitHostAdapter>();

  constructor(private readonly accounts: HostAccessSource | null = null) {}

  supports(host: GitHost): boolean {
    return host !== GitHost.Local;
  }

  for(host: GitHost): GitHostAdapter {
    let adapter = this.defaults.get(host);
    if (!adapter) {
      adapter = make(host, DEFAULT_ACCESS);
      this.defaults.set(host, adapter);
    }
    return adapter;
  }

  forRepo(target: HostTarget): GitHostAdapter {
    const server = target.hostServer === PUBLIC_SERVER[target.host] ? null : target.hostServer;
    if (target.hostAccountId === null && server === null) return this.for(target.host);
    const key = `${target.host}|${server ?? ''}|${target.hostAccountId ?? ''}`;
    let adapter = this.byTarget.get(key);
    if (!adapter) {
      const access =
        target.hostAccountId !== null && this.accounts
          ? this.accounts.access(target.hostAccountId, server)
          : { ...DEFAULT_ACCESS, server };
      adapter = make(target.host, access);
      this.byTarget.set(key, adapter);
    }
    return adapter;
  }

  /** Drops the adapters of an account that changed or went. */
  forget(accountId: string): void {
    for (const key of [...this.byTarget.keys()]) if (key.endsWith(`|${accountId}`)) this.byTarget.delete(key);
  }
}

function make(host: GitHost, access: HostAccess): GitHostAdapter {
  if (host === GitHost.Github) return new GithubHost('gh', access);
  if (host === GitHost.Gitlab) return new GitlabHost('glab', access);
  if (host === GitHost.Bitbucket) return new BitbucketHost();
  if (host === GitHost.AzureDevops) return new AzureDevopsHost(access);
  if (host === GitHost.Forgejo) {
    return new ForgejoHost(access.server === null ? { ...access, server: 'codeberg.org' } : access);
  }
  throw new ApiError(409, ErrorCode.InvalidState, 'a local Repo has no pull requests');
}
