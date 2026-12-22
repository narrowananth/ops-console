import { z } from 'zod';
import { type IssueTracker, IssueTrackerKind } from './issue-trackers';
import { SessionState } from './agents';
import { WorkspaceMode } from './git-actions';

/** The WHATWG `URL` both Node and the browser have; this package compiles with neither's types. */
declare const URL: new (input: string) => { hostname: string; pathname: string };

/** Whether an issue still wants work. A tracker's own status name (In Progress, Done) is kept beside it. */
export enum IssueState {
  Open = 'open',
  Closed = 'closed',
}

/** The trackers the Issues page reads and writes. Bitbucket's issues and an `other` address open on the web only. */
export const ISSUE_PAGE_TRACKERS: IssueTrackerKind[] = [
  IssueTrackerKind.Github,
  IssueTrackerKind.Gitlab,
  IssueTrackerKind.AzureBoards,
  IssueTrackerKind.Forgejo,
  IssueTrackerKind.Jira,
  IssueTrackerKind.Linear,
  IssueTrackerKind.Shortcut,
];

/**
 * Where a Repo's issues are on their tracker. `account` names the sign-in a token is kept under: the host for GitHub,
 * GitLab, Forgejo and Jira, the organization for Azure Boards, the workspace for Linear and Shortcut. `scope` narrows
 * the tracker to the Repo: `owner/name`, a GitLab project path, an Azure project, a Jira project key, a Linear team
 * key; empty for all of the account (Shortcut, or a Jira or Linear address that names no project).
 */
export const issueTrackerPlaceSchema = z.object({
  kind: z.enum(IssueTrackerKind),
  account: z.string(),
  scope: z.string(),
  /** The tracker's own web address, as `https://host`. */
  site: z.string(),
});

export type IssueTrackerPlace = z.infer<typeof issueTrackerPlaceSchema>;

const segmentsOf = (pathname: string) => pathname.split('/').filter(Boolean).map(decodeURIComponent);

/** Where `tracker`'s issues are, read from its address; null for a tracker the Issues page does not reach. */
export function issueTrackerPlace(tracker: IssueTracker): IssueTrackerPlace | null {
  let parsed: { hostname: string; pathname: string };
  try {
    parsed = new URL(tracker.url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const parts = segmentsOf(parsed.pathname);
  const site = `https://${host}`;
  const place = (account: string, scope: string, at = site): IssueTrackerPlace => ({
    kind: tracker.kind,
    account,
    scope,
    site: at,
  });
  switch (tracker.kind) {
    case IssueTrackerKind.Github:
    case IssueTrackerKind.Forgejo: {
      const [owner, name] = parts;
      return owner && name ? place(host, `${owner}/${name}`) : null;
    }
    case IssueTrackerKind.Gitlab: {
      const end = parts.indexOf('-');
      const path = (end === -1 ? parts.filter((part) => part !== 'issues') : parts.slice(0, end)).join('/');
      return path.includes('/') ? place(host, path) : null;
    }
    case IssueTrackerKind.AzureBoards: {
      // `dev.azure.com/org/project/_workitems`, or `org.visualstudio.com/project/_workitems`.
      if (host.endsWith('.visualstudio.com')) {
        const [project] = parts;
        return project && !project.startsWith('_') ? place(host.split('.')[0] ?? host, project) : null;
      }
      const [org, project] = parts;
      if (!org || !project || project.startsWith('_')) return null;
      return place(org, project, `https://dev.azure.com/${org}`);
    }
    case IssueTrackerKind.Jira: {
      // `/jira/software/projects/OPS/…`, `/projects/OPS`, `/browse/OPS` or `/browse/OPS-12`.
      const at = parts.findIndex((part) => part === 'projects' || part === 'browse');
      const key = at === -1 ? '' : (parts[at + 1] ?? '').replace(/-\d+$/, '').toUpperCase();
      return place(host, /^[A-Z][A-Z0-9_]*$/.test(key) ? key : '');
    }
    case IssueTrackerKind.Linear: {
      // `linear.app/acme/team/ENG/active`.
      const [workspace] = parts;
      if (!workspace) return null;
      const at = parts.indexOf('team');
      return place(workspace, at === -1 ? '' : (parts[at + 1] ?? '').toUpperCase());
    }
    case IssueTrackerKind.Shortcut: {
      const [workspace] = parts;
      return workspace ? place(workspace, '') : null;
    }
    default:
      return null;
  }
}

/** Trackers whose sign-in is a token the operator gives the console; GitHub and GitLab sign in through `gh` and `glab`. */
export const TOKEN_TRACKERS: IssueTrackerKind[] = [
  IssueTrackerKind.AzureBoards,
  IssueTrackerKind.Forgejo,
  IssueTrackerKind.Jira,
  IssueTrackerKind.Linear,
  IssueTrackerKind.Shortcut,
];

/** How the console reaches a tracker, as the Issues page explains it. */
export const ISSUE_TRACKER_SIGN_IN: Record<IssueTrackerKind, string> = {
  [IssueTrackerKind.Github]: 'Through the GitHub CLI (gh). Connect GitHub in Integrations.',
  [IssueTrackerKind.Gitlab]: 'Through the GitLab CLI (glab). Connect GitLab in Integrations.',
  [IssueTrackerKind.Bitbucket]: '',
  [IssueTrackerKind.AzureBoards]:
    'A personal access token with Work Items read and write, made in Azure DevOps › User settings › Personal access tokens.',
  [IssueTrackerKind.Forgejo]: 'An access token with issue read and write, made in Settings › Applications.',
  [IssueTrackerKind.Jira]:
    'The Jira Connector in Integrations, or your Atlassian email and an API token from id.atlassian.com › Security. For Jira Data Center, a personal access token and no email.',
  [IssueTrackerKind.Linear]: 'A personal API key, made in Linear › Settings › Security & access.',
  [IssueTrackerKind.Shortcut]:
    'The Shortcut Connector in Integrations, or an API token made in Shortcut › Settings › API Tokens.',
  [IssueTrackerKind.Other]: '',
};

export const issueSchema = z.object({
  /** The tracker's own id of it, as the console's addresses carry it: `12`, `OPS-7`, `ENG-7`, `123`. */
  key: z.string(),
  /** How people write it: `#12`, `OPS-7`, `ENG-7`, `sc-123`. */
  ref: z.string(),
  url: z.string(),
  title: z.string(),
  state: z.enum(IssueState),
  /** The tracker's status name, such as In Progress; null where the tracker has only open and closed. */
  status: z.string().nullable(),
  author: z.string().nullable(),
  assignees: z.array(z.string()),
  labels: z.array(z.string()),
  created_at: z.string(),
  updated_at: z.string(),
  /** Null when the tracker's list does not say. */
  comment_count: z.number().int().nullable(),
});

export type Issue = z.infer<typeof issueSchema>;

export const issueCommentSchema = z.object({
  id: z.string(),
  author: z.string().nullable(),
  body: z.string(),
  created_at: z.string(),
});

export type IssueComment = z.infer<typeof issueCommentSchema>;

/** A Session linked to an issue, as the issue's detail lists it. */
export const issueSessionSchema = z.object({
  id: z.string(),
  title: z.string(),
  state: z.enum(SessionState),
  branch: z.string().nullable(),
});

export type IssueSession = z.infer<typeof issueSessionSchema>;

export const issueDetailSchema = issueSchema.extend({
  body: z.string(),
  comments: z.array(issueCommentSchema),
  sessions: z.array(issueSessionSchema),
});

export type IssueDetail = z.infer<typeof issueDetailSchema>;

/** `GET /repos/:repo/issues`. `mine`: assigned to the signed-in user. A `q` written as a reference reads that issue. */
export const issueListQuerySchema = z.object({
  state: z.enum(['open', 'closed', 'all']).default('open'),
  q: z.string().trim().max(200).optional(),
  label: z.string().trim().min(1).max(100).optional(),
  mine: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  cursor: z.string().min(1).max(2000).optional(),
});

export type IssueListQuery = z.infer<typeof issueListQuerySchema>;

export const issueListSchema = z.object({
  data: z.array(issueSchema),
  meta: z.object({ next_cursor: z.string().nullable(), tracker: z.enum(IssueTrackerKind) }),
});

const names = z.array(z.string().trim().min(1).max(100)).max(20);

/** `POST /repos/:repo/issues`. */
export const newIssueSchema = z.strictObject({
  title: z.string().trim().min(1).max(256),
  body: z.string().max(65_000).default(''),
  labels: names.default([]),
  assignees: names.default([]),
});

export type NewIssue = z.infer<typeof newIssueSchema>;

/** `PATCH /repos/:repo/issues/:key`: what changes; the lists replace the issue's own. */
export const issueChangeSchema = z
  .strictObject({
    title: z.string().trim().min(1).max(256).optional(),
    body: z.string().max(65_000).optional(),
    state: z.enum(IssueState).optional(),
    labels: names.optional(),
    assignees: names.optional(),
  })
  .refine((change) => Object.values(change).some((value) => value !== undefined), 'nothing to change');

export type IssueChange = z.infer<typeof issueChangeSchema>;

export const newIssueCommentSchema = z.strictObject({ body: z.string().trim().min(1).max(65_000) });

/** An issue template the Repo keeps in its folder: GitHub's, GitLab's, Forgejo's or Gitea's. */
export const issueTemplateSchema = z.object({
  /** The file, relative to the Repo. */
  file: z.string(),
  name: z.string(),
  about: z.string().nullable(),
  title: z.string(),
  body: z.string(),
  labels: z.array(z.string()),
  assignees: z.array(z.string()),
});

export type IssueTemplate = z.infer<typeof issueTemplateSchema>;

/** `POST /repos/:repo/issues/:key/sessions`: a Session on a new branch that starts work on the issue. */
export const startIssueSessionSchema = z.strictObject({
  workspace_mode: z.enum(WorkspaceMode).optional(),
  /** The first message; the issue's title, address and text when left out. Empty sends nothing. */
  prompt: z.string().max(65_000).optional(),
});

/** An issue linked to a Session, as the Session panel lists it. */
export const sessionIssueSchema = z.object({
  repo_id: z.string(),
  key: z.string(),
  ref: z.string(),
  url: z.string(),
  title: z.string(),
  tracker: z.enum(IssueTrackerKind),
  linked_at: z.string(),
});

export type SessionIssue = z.infer<typeof sessionIssueSchema>;

/** `POST /sessions/:id/issues`: links an issue of `repo_id`'s tracker to the Session. */
export const linkSessionIssueSchema = z.strictObject({
  repo_id: z.string().min(1),
  key: z.string().trim().min(1).max(100),
});

/** A tracker sign-in the console keeps: its token sits in the Keychain and never leaves the daemon. */
export const issueTrackerAccountSchema = z.object({
  kind: z.enum(IssueTrackerKind),
  account: z.string(),
  /** Jira Cloud's sign-in email; null elsewhere. */
  email: z.string().nullable(),
  created_at: z.string(),
});

export type IssueTrackerAccount = z.infer<typeof issueTrackerAccountSchema>;

/** `PUT /issue-tracker-accounts`: the token for one tracker account, kept in the Keychain. */
export const saveIssueTrackerAccountSchema = z.strictObject({
  kind: z.enum(TOKEN_TRACKERS as [IssueTrackerKind, ...IssueTrackerKind[]]),
  account: z.string().trim().min(1).max(200),
  token: z.string().trim().min(8).max(4096),
  email: z.string().trim().email().max(320).nullable().optional(),
});

export type SaveIssueTrackerAccount = z.infer<typeof saveIssueTrackerAccountSchema>;

/** `GET /issues/lookup?ref=ENG-7`: the Repo whose tracker holds an issue written as a prefixed key, and the issue. */
export const issueLookupSchema = z.object({ repo_id: z.string(), issue: issueSchema });

/** `ENG-7`, `OPS-123`: a Jira or Linear key. */
export const PREFIXED_KEY = /^([A-Za-z][A-Za-z0-9_]*)-(\d+)$/;
/** `sc-123` or `[sc-123]`: a Shortcut story. */
const SHORTCUT_KEY = /^\[?sc-(\d+)\]?$/i;

/** How a reference typed in a search names an issue: a number, a prefixed key, or a Shortcut story. Null otherwise. */
export function parseIssueRef(text: string): { key: string; prefix: string | null; shortcut: boolean } | null {
  const value = text.trim();
  const number = /^#?(\d+)$/.exec(value);
  if (number) return { key: number[1] ?? '', prefix: null, shortcut: false };
  const story = SHORTCUT_KEY.exec(value);
  if (story) return { key: story[1] ?? '', prefix: null, shortcut: true };
  const prefixed = PREFIXED_KEY.exec(value);
  if (prefixed) return { key: value.toUpperCase(), prefix: (prefixed[1] ?? '').toUpperCase(), shortcut: false };
  return null;
}

/** The reference people write for `key` on a tracker of `kind`. */
export function issueRef(kind: IssueTrackerKind, key: string): string {
  if (kind === IssueTrackerKind.Shortcut) return `sc-${key}`;
  return /^\d+$/.test(key) ? `#${key}` : key;
}

/**
 * The issues a pull request's title, text and branch name refer to on a tracker of `kind`: `#12` and `fixes #12` on a
 * host's own tracker; `OPS-7` (in `scope`'s project when set) on Jira and Linear; `sc-123` on Shortcut. Each key once,
 * in the order met.
 */
export function issueReferences(kind: IssueTrackerKind, scope: string, ...texts: string[]): string[] {
  const text = texts.join('\n');
  const found: string[] = [];
  const add = (key: string) => {
    if (!found.includes(key)) found.push(key);
  };
  if (kind === IssueTrackerKind.Shortcut) {
    for (const match of text.matchAll(/\bsc-(\d+)\b/gi)) add(match[1] ?? '');
    for (const match of text.matchAll(/app\.shortcut\.com\/[^/\s]+\/story\/(\d+)/g)) add(match[1] ?? '');
    return found;
  }
  if (kind === IssueTrackerKind.Jira || kind === IssueTrackerKind.Linear) {
    for (const match of text.matchAll(/\b([A-Z][A-Z0-9_]+)-(\d+)\b/gi)) {
      const prefix = (match[1] ?? '').toUpperCase();
      if (scope === '' || prefix === scope.toUpperCase()) add(`${prefix}-${match[2]}`);
    }
    return found;
  }
  // `#12` not inside a word or an address, `org/repo#12` excluded: that names another repository.
  for (const match of text.matchAll(/(^|[\s(,:;[])#(\d+)\b/g)) add(match[2] ?? '');
  for (const match of text.matchAll(/\/(?:-\/)?issues\/(\d+)\b/g)) add(match[1] ?? '');
  if (kind === IssueTrackerKind.AzureBoards) for (const match of text.matchAll(/\bAB#(\d+)\b/g)) add(match[1] ?? '');
  return found;
}

/** The line a pull request's description gets so the tracker links it to the issue, and closes it on merge where it can. */
export function closingLine(kind: IssueTrackerKind, key: string, url: string): string {
  switch (kind) {
    case IssueTrackerKind.Github:
    case IssueTrackerKind.Gitlab:
    case IssueTrackerKind.Forgejo:
      return `Closes #${key}`;
    case IssueTrackerKind.AzureBoards:
      return `Fixes AB#${key}`;
    case IssueTrackerKind.Shortcut:
      return `[sc-${key}](${url})`;
    default:
      return `${key}: ${url}`;
  }
}
