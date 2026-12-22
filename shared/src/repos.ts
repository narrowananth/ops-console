import { z } from 'zod';
import { ACCENT_COLOR } from './account-identity';
import { AccessMode } from './agents';
import { WorkspaceMode } from './git-actions';
import { issueTrackerUrlSchema } from './issue-trackers';
import { MISSING_PROJECT_FILE, repoActionInputSchema, repoProjectFileSchema, WorktreeSubmodules } from './project-file';
import { repoWorktreeCleanupPatchSchema, repoWorktreeCleanupSchema } from './storage-cleanup';

export enum GitHost {
  Github = 'github',
  Bitbucket = 'bitbucket',
  Gitlab = 'gitlab',
  /** Azure DevOps Repos; its `slug` is `organization/project/repository`. */
  AzureDevops = 'azure_devops',
  /** Forgejo and Gitea, Codeberg among them. */
  Forgejo = 'forgejo',
  Local = 'local',
}

/** Bitbucket Cloud's website host and its two SSH hosts: `git@ssh.bitbucket.org:owner/name.git` is a Bitbucket remote. */
const BITBUCKET_HOSTNAMES = ['bitbucket.org', 'ssh.bitbucket.org', 'altssh.bitbucket.org'];

/** Azure DevOps' website and SSH hosts; `<organization>.visualstudio.com` is its older address. */
const AZURE_HOSTNAMES = ['dev.azure.com', 'ssh.dev.azure.com', 'vs-ssh.visualstudio.com'];

/** The public server of each host: a Repo there keeps `host_server` null. */
export const PUBLIC_SERVER: Partial<Record<GitHost, string>> = {
  [GitHost.Github]: 'github.com',
  [GitHost.Gitlab]: 'gitlab.com',
  [GitHost.Bitbucket]: 'bitbucket.org',
  [GitHost.AzureDevops]: 'dev.azure.com',
  [GitHost.Forgejo]: 'codeberg.org',
};

/** A self-hosted server the operator added a Git host account for: GitHub Enterprise, GitLab, Forgejo or Gitea. */
export type HostServer = { server: string; host: GitHost };

/** The Git host a lowercase hostname belongs to: a public one, or a server of `servers`. Any other host is `local`. */
export function gitHostOf(hostname: string, servers: readonly HostServer[] = []): GitHost {
  const own = servers.find((one) => one.server === hostname);
  if (own) return own.host;
  if (hostname === 'github.com') return GitHost.Github;
  if (hostname === 'gitlab.com') return GitHost.Gitlab;
  if (hostname === 'codeberg.org') return GitHost.Forgejo;
  if (AZURE_HOSTNAMES.includes(hostname) || hostname.endsWith('.visualstudio.com')) return GitHost.AzureDevops;
  return BITBUCKET_HOSTNAMES.includes(hostname) ? GitHost.Bitbucket : GitHost.Local;
}

/** The website of a Repo's server: its own for a self-hosted one, else the host's public one. */
export function serverUrl(host: GitHost, server: string | null): string | null {
  const name = server ?? PUBLIC_SERVER[host];
  return name ? `https://${name}` : null;
}

/** A commit's page on the Repo's Git host; null for a local Repo. */
export function commitPageUrl(
  host: GitHost,
  slug: string | null,
  sha: string,
  server: string | null = null,
): string | null {
  const site = serverUrl(host, server);
  if (slug === null || site === null) return null;
  if (host === GitHost.Github || host === GitHost.Forgejo) return `${site}/${slug}/commit/${sha}`;
  if (host === GitHost.Gitlab) return `${site}/${slug}/-/commit/${sha}`;
  if (host === GitHost.Bitbucket) return `${site}/${slug}/commits/${sha}`;
  const [org, project, name] = slug.split('/');
  return `${site}/${org}/${project}/_git/${name}/commit/${sha}`;
}

const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The repository and number a pull request's web address names on a Repo's server; null for another address. */
export function pullRequestInUrl(
  host: GitHost,
  server: string | null,
  url: string,
): { slug: string; number: number } | null {
  const site = serverUrl(host, server);
  if (site === null) return null;
  const at = escapeRe(site);
  const pattern =
    host === GitHost.Github || host === GitHost.Forgejo
      ? new RegExp(`^${at}/([^/]+/[^/]+)/pulls?/(\\d+)`, 'i')
      : host === GitHost.Gitlab
        ? new RegExp(`^${at}/(.+?)/-/merge_requests/(\\d+)`, 'i')
        : host === GitHost.Bitbucket
          ? new RegExp(`^${at}/([^/]+/[^/]+)/pull-requests/(\\d+)`, 'i')
          : new RegExp(`^${at}/([^/]+)/([^/]+)/_git/([^/]+)/pullrequest/(\\d+)`, 'i');
  const match = pattern.exec(url);
  if (!match) return null;
  if (host === GitHost.AzureDevops) {
    const [, org, project, name, number] = match as unknown as [string, string, string, string, string];
    return { slug: [org, project, name].map((part) => decodeURIComponent(part)).join('/'), number: Number(number) };
  }
  return { slug: match[1] as string, number: Number(match[2]) };
}

/** What a host calls a pull request: GitLab says merge request. `title` starts a sentence or a heading. */
export function changeRequestNoun(host: GitHost): { long: string; short: string; title: string } {
  return host === GitHost.Gitlab
    ? { long: 'merge request', short: 'MR', title: 'Merge request' }
    : { long: 'pull request', short: 'PR', title: 'Pull request' };
}

export const repoSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** The top folder of the repository on this machine. */
  path: z.string(),
  host: z.enum(GitHost),
  /** The self-hosted server the Repo lives on, such as `git.example.com`; null on the host's public server. */
  host_server: z.string().nullable().default(null),
  /** The Git host account its pull requests are read and written with; null for the host's default sign-in. */
  host_account_id: z.string().nullable().default(null),
  /** `owner/name` on the host; null for a local Repo. */
  remote_slug: z.string().nullable(),
  /** The `owner/name` the folder's `origin` names, when it differs from `remote_slug`: the host moved the Repo and git was not told. */
  origin_slug: z.string().nullable(),
  default_branch: z.string(),
  created_at: z.string(),
  /** Read from git on every read; null when the folder is gone. */
  branch: z.string().nullable(),
  dirty: z.boolean(),
  missing: z.boolean(),
  /** Sessions in this Repo; removing it asks whether to keep or delete them. */
  session_count: z.number().int(),
  /** The Repo's own Worktree cleanup: null inherits Settings › Worktrees. */
  worktree_cleanup: repoWorktreeCleanupSchema.default(null),
  /** The Repo's Issue tracker address; null works it out from the folder's `origin` remote. */
  issue_tracker_url: z.string().nullable().default(null),
  /** The Repo's `ops-console.json` as its own folder holds it. */
  project_file: repoProjectFileSchema.default(MISSING_PROJECT_FILE),
  /** The Repo's own Actions, kept by the console; the file's follow them. */
  actions: z.array(repoActionInputSchema).default([]),
  /** The Repo's own Submodules choice: null inherits this machine's, then the file's. */
  worktree_submodules: z.enum(WorktreeSubmodules).nullable().default(null),
  /** Its badge's `#RRGGBB` Accent colour; null for the default. */
  color: z.string().nullable().default(null),
  /** An emoji or two letters its badge shows instead of the monogram; null for the monogram. */
  icon: z.string().nullable().default(null),
  /** Pinned Repos sort first. */
  pinned_at: z.string().nullable().default(null),
  /** Hidden Repos stay out of New Session and the Repo filter. */
  hidden_at: z.string().nullable().default(null),
  /** The Repo group it lists under; null for none. */
  group_name: z.string().nullable().default(null),
  /** Moves the clean folder forward to origin's default branch after each background fetch. */
  auto_pull: z.boolean().default(false),
  /** New Session's choices for this Repo; null takes the console's. */
  default_workspace_mode: z.enum(WorkspaceMode).nullable().default(null),
  default_access_mode: z.enum(AccessMode).nullable().default(null),
});

export type Repo = z.infer<typeof repoSchema>;

/** What removing a Repo does with its Sessions. */
export enum RemovedRepoSessions {
  /** Hidden with the Repo; importing the same folder again brings both back. */
  Keep = 'keep',
  Delete = 'delete',
}

/** Needed only when the Repo has Sessions. */
export const removeRepoQuerySchema = z.object({ sessions: z.enum(RemovedRepoSessions).optional() });

export const repoListSchema = z.object({ data: z.array(repoSchema), meta: z.object({ next_cursor: z.null() }) });

export const importRepoSchema = z.object({ path: z.string().trim().min(1) });

/** What the folder dialog asks for; no body is the dialog for one or more git repositories. */
export const pickFolderSchema = z.object({
  /** One folder, for a place to put things rather than a repository to import. */
  multiple: z.boolean().optional(),
  prompt: z.string().trim().min(1).max(200).optional(),
});

/** Where `POST /repos/clone` puts a clone: the operator's chosen folder, kept in the `repos` setting. */
export const REPOS_SETTING = 'repos';

export const reposSettingSchema = z.object({
  /** An absolute folder; null until the operator chooses one. Every clone goes into it. */
  clone_folder: z
    .string()
    .trim()
    .min(1)
    .max(1000)
    // `/…` on macOS and Linux; `C:\…` or a `\\server\share` path on Windows.
    .refine((folder) => /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(folder), 'an absolute path')
    .nullable(),
});

export type ReposSetting = z.infer<typeof reposSettingSchema>;

export const REPOS_SETTING_DEFAULT: ReposSetting = { clone_folder: null };

/** Clones the repository at `url` into a new folder of the clone folder. `name` replaces the folder name the address gives. */
/** `GET /repos/browse`: the folders inside `path`, absolute or under `~`, for the command palette's Local folder. */
export const browseFoldersQuerySchema = z.object({ path: z.string().trim().min(1).max(4096) });

export const folderEntrySchema = z.object({
  name: z.string(),
  /** Absolute. */
  path: z.string(),
  /** The folder is the top of a git repository. */
  repo: z.boolean(),
});

export const folderBrowseSchema = z.object({
  /** The folder listed, absolute. */
  path: z.string(),
  /** The folder above it; null at the top. */
  parent: z.string().nullable(),
  /** Its folders, by name, hidden ones left out. */
  entries: z.array(folderEntrySchema),
});
export type FolderBrowse = z.infer<typeof folderBrowseSchema>;

/** `POST /repos/new`: a new git repository in the clone folder, with a README and a first commit, imported. */
export const newRepoSchema = z.object({
  name: z.string().trim().min(1).max(100),
  /** Also make it a private repository on GitHub, through `gh`, and push to it. */
  publish: z.boolean().default(false),
});

export const newRepoResultSchema = z.object({
  repo: z.lazy(() => repoSchema),
  /** Why publishing to GitHub failed; null when it was not asked for or worked. The Repo is imported either way. */
  publish_error: z.string().nullable(),
});
export type NewRepoResult = z.infer<typeof newRepoResultSchema>;

export const cloneRepoSchema = z.object({
  url: z.string().trim().min(1).max(1000),
  name: z.string().trim().min(1).max(100).optional(),
  /** The client's own id: `repo.clone_progressed` carries it, and `DELETE /repos/clones/:clone_id` cancels the clone. */
  clone_id: z.string().trim().min(1).max(100).optional(),
});

/** WebSocket `repo.clone_progressed`: git's own progress of a running clone. */
export const cloneProgressSchema = z.object({
  clone_id: z.string(),
  /** git's phase, such as `Receiving objects`. */
  phase: z.string(),
  /** Of that phase, 0 to 100. */
  percent: z.number().int().min(0).max(100),
});

export type CloneProgress = z.infer<typeof cloneProgressSchema>;

export type CloneAddress =
  | { ok: true; url: string; protocol: 'ssh' | 'https'; hostname: string; host: GitHost; name: string }
  | { ok: false; reason: string };

const ONLY_HTTPS_AND_SSH =
  'Only https and ssh addresses can be cloned: https://host/owner/name, git@host:owner/name.git or host/owner/name';
const SCHEME = /^(https|ssh):\/\/(?:([^/]*)@)?([A-Za-z0-9.-]+)(?::\d{1,5})?\/(.+)$/i;
const OTHER_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const SCP = /^([A-Za-z0-9._-]+)@([A-Za-z0-9.-]+):(?!\/)(.+)$/;
const SHORTHAND = /^([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)\/(.+)$/;
const FOLDER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** A folder name a clone may take: letters, digits, dots, dashes and underscores, starting with a letter or digit. */
export const isCloneFolderName = (name: string): boolean => FOLDER_NAME.test(name);

const refuse = (reason: string): CloneAddress => ({ ok: false, reason });

/**
 * What an address typed into the clone box names, or why it cannot be cloned. Only https and ssh are cloned: a `file:`
 * or `git:` address, a local path and an option are refused, and so is a password in the address, which would be saved in
 * the repository's settings and shown on screen. A user name is kept. `host/owner/name` is read as `https://host/owner/name.git`.
 */
export function parseCloneAddress(input: string): CloneAddress {
  const text = input.trim().replace(/\/+$/, '');
  if (text === '') return refuse('Paste a repository address');
  if (text.length > 500) return refuse('That address is too long');
  if (/\s/.test(text) || text.startsWith('-')) return refuse(ONLY_HTTPS_AND_SSH);

  let protocol: 'ssh' | 'https';
  let hostname: string;
  let path: string;
  let url = text;
  const scheme = SCHEME.exec(text);
  const scp = scheme ? null : SCP.exec(text);
  if (scheme) {
    const userinfo = scheme[2] ?? '';
    if (userinfo.includes(':')) {
      return refuse(
        'Take the password out of the address: use the SSH address, or let git’s credential helper keep the login',
      );
    }
    protocol = scheme[1]?.toLowerCase() === 'ssh' ? 'ssh' : 'https';
    hostname = (scheme[3] ?? '').toLowerCase();
    path = scheme[4] ?? '';
  } else if (scp) {
    protocol = 'ssh';
    hostname = (scp[2] ?? '').toLowerCase();
    path = scp[3] ?? '';
  } else if (!OTHER_SCHEME.test(text) && !text.includes('@') && SHORTHAND.test(text)) {
    const shorthand = SHORTHAND.exec(text);
    protocol = 'https';
    hostname = (shorthand?.[1] ?? '').toLowerCase();
    path = shorthand?.[2] ?? '';
    url = `https://${hostname}/${path.replace(/\.git$/, '')}.git`;
  } else {
    return refuse(ONLY_HTTPS_AND_SSH);
  }

  const parts = path.split('/').filter(Boolean);
  if (parts.length < 2) return refuse('The address needs an owner and a name, such as acme/orders');
  const name = (parts.at(-1) ?? '').replace(/\.git$/, '');
  if (!FOLDER_NAME.test(name)) return refuse('Could not make a folder name from that address');
  return { ok: true, url, protocol, hostname, host: gitHostOf(hostname), name };
}

/**
 * The same repository over the other protocol, for a Git host the console knows: `git@host:owner/name.git` for an https
 * address and `https://host/owner/name.git` for an ssh one. Null for any other host, which may serve only one.
 */
export function otherProtocolUrl(address: Extract<CloneAddress, { ok: true }>): string | null {
  // Azure DevOps names a repository by another path over SSH (`v3/org/project/name`).
  if (address.host === GitHost.Local || address.host === GitHost.AzureDevops) return null;
  const match = /^(?:[a-z]+:\/\/(?:[^/@]*@)?[^/]+\/|[^@/\s]+@[^:]+:)(.+?)(?:\.git)?$/i.exec(address.url);
  const slug = match?.[1];
  if (!slug) return null;
  const host = address.host === GitHost.Bitbucket ? 'bitbucket.org' : address.hostname;
  return address.protocol === 'https' ? `git@${host}:${slug}.git` : `https://${host}/${slug}.git`;
}

/** `PATCH /repos/:id`: a new name, the Repo's Worktree cleanup, its Issue tracker address, or several. */
export const renameRepoSchema = z
  .object({
    name: z.string().trim().min(1).optional(),
    worktree_cleanup: repoWorktreeCleanupPatchSchema.optional(),
    issue_tracker_url: issueTrackerUrlSchema.optional(),
    /** `inherit` drops the Repo's own Submodules choice. */
    worktree_submodules: z.union([z.enum(WorktreeSubmodules), z.literal('inherit')]).optional(),
    color: z.string().regex(ACCENT_COLOR, 'a #RRGGBB colour').nullable().optional(),
    /** One emoji or up to two letters. */
    icon: z.string().trim().min(1).max(8).nullable().optional(),
    pinned: z.boolean().optional(),
    hidden: z.boolean().optional(),
    group_name: z.string().trim().max(60).nullable().optional(),
    auto_pull: z.boolean().optional(),
    default_workspace_mode: z.enum(WorkspaceMode).nullable().optional(),
    default_access_mode: z.enum(AccessMode).nullable().optional(),
    /** A Git host account on the Repo's host and server; null goes back to the default sign-in. */
    host_account_id: z.string().min(1).nullable().optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), 'at least one field');

export type RepoPatch = z.infer<typeof renameRepoSchema>;

/** `POST /repos/:id/publish`: a private GitHub repository for a Repo with no `origin`, set as `origin` and pushed. */
export const publishRepoSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[A-Za-z0-9._-]+$/, 'letters, digits, dots, dashes and underscores'),
});

/** `POST /repos/folder-imports`: a folder that is no repository, whose repositories are imported. */
export const importFolderSchema = z.object({ path: z.string().trim().min(1) });

export const folderImportSchema = z.object({
  imported: z.array(z.lazy(() => repoSchema)),
  /** Repositories the folder's `ops-console.json` leaves out, relative to it. */
  ignored: z.array(z.string()),
  /** Repositories already imported, by folder. */
  skipped: z.array(z.string()),
});
export type FolderImport = z.infer<typeof folderImportSchema>;

export const branchSchema = z.object({
  name: z.string(),
  current: z.boolean(),
  /** Only origin has the branch: a Session on it fetches it and makes a local branch tracking it. */
  remote: z.boolean(),
  /** Whether the Git host lists an open pull request from this branch. */
  has_open_pr: z.boolean(),
});

export type Branch = z.infer<typeof branchSchema>;
