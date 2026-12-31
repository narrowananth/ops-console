import { GitHost, type PullRequestDetail, pullRequestPagePath, sessionPagePath } from '@ops-console/shared';
import type { HostRefs } from '../components/ui/markdown-parse';

/** The address of a Session on the Sessions page. The desktop app's links open the same address. */
export const sessionPath = (sessionId: string) => sessionPagePath(sessionId);

/** The address of one message in a Session: the Sessions page opens the Session with that message in view. */
export const messageLink = (sessionId: string, messageId: string) => sessionPagePath(sessionId, messageId);

/** The address of a pull request in an imported Repo, on the Pull requests page. */
export const pullRequestPath = pullRequestPagePath;

/** A Session's own window, with no sidebar: one Session per window. */
export const sessionWindowPath = (sessionId: string) => `/session-window/${encodeURIComponent(sessionId)}`;

/** The Monitor address of an Alert. */
export const alertPath = (alertId: string) => `/monitor?${new URLSearchParams({ alert: alertId })}`;

/** A Connector open beside the Integrations list. */
export const connectorPath = (connectorId: string) =>
  `/integrations?${new URLSearchParams({ open: `connector:${connectorId}` })}`;

/** An MCP server open beside the Integrations list; a server is known by its name. */
export const mcpServerPath = (name: string) => `/integrations?${new URLSearchParams({ open: `mcp:${name}` })}`;

/** A Server's own page. */
export const serverPath = (id: string) => `/servers/${encodeURIComponent(id)}`;

/** Where a new Session's composer keeps its draft; the pull request view writes it before opening the Session. */
export const sessionDraftKey = (sessionId: string) => `workspace.draft.session.${sessionId}`;

/** `pull` is null on Bitbucket, where a bare `#123` names an issue, not a pull request. */
const REPO_PAGE: Partial<Record<GitHost, { pattern: RegExp; commit: string; pull: string | null }>> = {
  [GitHost.Github]: { pattern: /^(https:\/\/[^/]+\/[^/]+\/[^/]+)\/pull\/\d+/, commit: 'commit', pull: 'pull' },
  [GitHost.Bitbucket]: {
    pattern: /^(https:\/\/[^/]+\/[^/]+\/[^/]+)\/pull-requests\/\d+/,
    commit: 'commits',
    pull: null,
  },
};

/**
 * How a pull request's description and comments link commits and `#123` on its host, built from the pull request's own
 * address, and the people on it that `@Name` matches.
 */
export function pullRequestRefs(pr: PullRequestDetail): HostRefs {
  const page = REPO_PAGE[pr.host];
  const repo = page?.pattern.exec(pr.url)?.[1];
  return {
    commitBase: page && repo ? `${repo}/${page.commit}/` : null,
    pullBase: page?.pull && repo ? `${repo}/${page.pull}/` : null,
    people: [pr.author, ...pr.approved_by, ...pr.comments.map((comment) => comment.author)],
    logins: pr.host === GitHost.Github,
  };
}
