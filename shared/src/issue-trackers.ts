import { z } from 'zod';

/** The WHATWG `URL` both Node and the browser have; this package compiles with neither's types. */
declare const URL: new (input: string) => { protocol: string; hostname: string; pathname: string };

/** The issue trackers Open issues knows by name; any other address is `other`. */
export enum IssueTrackerKind {
  Github = 'github',
  Gitlab = 'gitlab',
  Bitbucket = 'bitbucket',
  AzureBoards = 'azure-boards',
  Forgejo = 'forgejo',
  Jira = 'jira',
  Linear = 'linear',
  Shortcut = 'shortcut',
  Other = 'other',
}

export const ISSUE_TRACKER_LABELS: Record<IssueTrackerKind, string> = {
  [IssueTrackerKind.Github]: 'GitHub Issues',
  [IssueTrackerKind.Gitlab]: 'GitLab Issues',
  [IssueTrackerKind.Bitbucket]: 'Bitbucket Issues',
  [IssueTrackerKind.AzureBoards]: 'Azure Boards',
  [IssueTrackerKind.Forgejo]: 'Forgejo Issues',
  [IssueTrackerKind.Jira]: 'Jira',
  [IssueTrackerKind.Linear]: 'Linear',
  [IssueTrackerKind.Shortcut]: 'Shortcut',
  [IssueTrackerKind.Other]: 'Issue tracker',
};

export const issueTrackerSchema = z.object({
  url: z.string(),
  kind: z.enum(IssueTrackerKind),
  /** `setting`: the Repo's Issue tracker address; `origin`: worked out from the folder's `origin` remote. */
  from: z.enum(['setting', 'origin']),
});

export type IssueTracker = z.infer<typeof issueTrackerSchema>;

/** An Issue tracker address the operator sets on a Repo: an `https` page; null clears it. */
export const issueTrackerUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine((value) => {
    try {
      return new URL(value).protocol === 'https:';
    } catch {
      return false;
    }
  }, 'an https address')
  .nullable();

/** The tracker an address belongs to, by its host. */
export function issueTrackerKindOf(url: string): IssueTrackerKind {
  const { hostname, pathname } = new URL(url);
  const host = hostname.toLowerCase();
  if (host.endsWith('.atlassian.net') || host.includes('jira')) return IssueTrackerKind.Jira;
  if (host === 'linear.app') return IssueTrackerKind.Linear;
  if (host === 'app.shortcut.com' || host.endsWith('.shortcut.com')) return IssueTrackerKind.Shortcut;
  if (host === 'dev.azure.com' || host.endsWith('.visualstudio.com')) return IssueTrackerKind.AzureBoards;
  if (host === 'github.com') return IssueTrackerKind.Github;
  if (host === 'gitlab.com' || host.includes('gitlab') || pathname.includes('/-/issues'))
    return IssueTrackerKind.Gitlab;
  if (host === 'bitbucket.org') return IssueTrackerKind.Bitbucket;
  if (host === 'codeberg.org' || host.includes('forgejo') || host.includes('gitea')) return IssueTrackerKind.Forgejo;
  return IssueTrackerKind.Other;
}

/** The host and the path of a remote: `git@github.com:acme/orders.git`, `ssh://…`, `https://…`. Null otherwise. */
function remoteParts(remote: string): { host: string; path: string; https: boolean } | null {
  const value = remote.trim();
  const scp = /^[^@/\s]+@([^:/\s]+):(.+)$/.exec(value);
  if (scp) return { host: (scp[1] ?? '').toLowerCase(), path: scp[2] ?? '', https: false };
  try {
    const url = new URL(value);
    if (!['https:', 'http:', 'ssh:', 'git:'].includes(url.protocol)) return null;
    return {
      host: url.hostname.toLowerCase(),
      path: url.pathname.replace(/^\//, ''),
      https: url.protocol === 'https:',
    };
  } catch {
    return null;
  }
}

/**
 * The issue list of the host an `origin` remote names, or null for a host with no issue list Ops Console knows:
 * GitHub, GitLab (gitlab.com or a host named gitlab), Bitbucket Cloud, Azure DevOps (Boards' work items) and Forgejo
 * or Gitea (Codeberg, or a host so named).
 */
export function issueTrackerFromRemote(remote: string): IssueTracker | null {
  const parts = remoteParts(remote);
  if (parts === null) return null;
  const path = parts.path.replace(/\.git$/, '').replace(/\/+$/, '');
  const { host } = parts;
  const origin = (kind: IssueTrackerKind, url: string): IssueTracker => ({ url, kind, from: 'origin' });
  if (host === 'ssh.dev.azure.com' || host === 'dev.azure.com' || host.endsWith('.visualstudio.com')) {
    // ssh: `v3/org/project/repo`; https: `org/project/_git/repo`, or `project/_git/repo` on org.visualstudio.com.
    const segments = path.split('/').filter(Boolean);
    if (host === 'ssh.dev.azure.com' && segments[0] === 'v3' && segments.length >= 3)
      return origin(IssueTrackerKind.AzureBoards, `https://dev.azure.com/${segments[1]}/${segments[2]}/_workitems`);
    const git = segments.indexOf('_git');
    if (git < 1) return null;
    const base = host.endsWith('.visualstudio.com') ? `https://${host}` : 'https://dev.azure.com';
    return origin(IssueTrackerKind.AzureBoards, `${base}/${segments.slice(0, git).join('/')}/_workitems`);
  }
  if (path.split('/').filter(Boolean).length < 2) return null;
  const site = host === 'ssh.bitbucket.org' || host === 'altssh.bitbucket.org' ? 'bitbucket.org' : host;
  if (site === 'github.com') return origin(IssueTrackerKind.Github, `https://github.com/${path}/issues`);
  if (site === 'bitbucket.org') return origin(IssueTrackerKind.Bitbucket, `https://bitbucket.org/${path}/issues`);
  if (site === 'gitlab.com' || site.includes('gitlab'))
    return origin(IssueTrackerKind.Gitlab, `https://${site}/${path}/-/issues`);
  if (site === 'codeberg.org' || site.includes('forgejo') || site.includes('gitea'))
    return origin(IssueTrackerKind.Forgejo, `https://${site}/${path}/issues`);
  return null;
}
