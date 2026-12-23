import { ErrorCode, GitHost } from '@ops-console/shared';
import { ApiError } from '../common/errors';
import { AzureDevopsHost } from './azure-devops-host';
import { BitbucketHost } from './bitbucket-host';
import { ForgejoHost } from './forgejo-host';
import type { GitHostAdapter, GitHosts } from './git-host';
import { GithubHost } from './github-host';
import { GitlabHost } from './gitlab-host';
import { DEFAULT_ACCESS, type HostAccess } from './host-access';

/** Each host through its own CLI, signed in as the operator (ADR 0005): `gh`, `glab`, `bkt`, `az`; Forgejo over HTTPS. */
export class CliGitHosts implements GitHosts {
  private readonly defaults = new Map<GitHost, GitHostAdapter>();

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
