import { ConnectorId, ErrorCode, IssueTrackerKind, type IssueTrackerPlace } from '@ops-console/shared';
import { and, eq } from 'drizzle-orm';
import { ApiError } from '../common/errors';
import {
  HostedAuthError,
  HostedFailed,
  type HostedOpen,
  HostedRateLimited,
  HostedUnreachable,
} from '../connectors/hosted-mcp';
import { issueTrackerAccounts } from '../db/schema';
import type { Store } from '../db/store';
import type { Keychain } from '../keychain/keychain';
import { AzureBoards } from './azure-boards';
import { CliApi } from './cli-api';
import { HostIssues } from './github-issues';
import { GitlabIssues } from './gitlab-issues';
import { type IssueTrackerClient, type IssueTrackers, notSignedIn } from './issue-tracker';
import { JiraIssues, JiraMcp, JiraRest } from './jira-issues';
import { LinearIssues } from './linear-issues';
import { ShortcutIssues, ShortcutMcp, ShortcutRest } from './shortcut-issues';
import { type Fetch, TrackerHttp } from './tracker-http';

/** The Keychain item of a tracker account's token (ADR 0004). */
export const trackerTokenKey = (kind: IssueTrackerKind, account: string) => `issue-tracker:${kind}:${account}`;

/** Where Linear's and Shortcut's APIs are; tests point them at stand-ins. */
export type TrackerApis = { linear?: string; shortcut?: string };

const LINEAR_API = 'https://api.linear.app/graphql';
const SHORTCUT_API = 'https://api.app.shortcut.com/api/v3';

/** The Jira or Shortcut Connector's hosted server, signed in; null when the console holds no sign-in for it. */
export type ConnectorServer = (id: ConnectorId.Jira | ConnectorId.Shortcut) => Promise<HostedOpen | null>;

/** A hosted server's failure as the Issues page's error. */
function hostedError(kind: IssueTrackerKind, account: string) {
  return (error: unknown): ApiError => {
    if (error instanceof ApiError) return error;
    if (error instanceof HostedAuthError) return notSignedIn(kind, account, 'refused the Connector’s sign-in');
    if (error instanceof HostedRateLimited) {
      return new ApiError(429, ErrorCode.RateLimited, 'The tracker is rate limiting the console');
    }
    if (error instanceof HostedUnreachable) return new ApiError(502, ErrorCode.UpstreamFailed, error.message);
    if (error instanceof HostedFailed) {
      return new ApiError(502, ErrorCode.UpstreamFailed, `The tracker answered: ${error.message.slice(0, 300)}`);
    }
    return new ApiError(502, ErrorCode.UpstreamFailed, 'The tracker did not answer');
  };
}

const basic = (user: string, secret: string) => `Basic ${Buffer.from(`${user}:${secret}`).toString('base64')}`;

/**
 * Each tracker's client with the sign-in the console holds for it: `gh` and `glab` for GitHub and GitLab, a token in the
 * Keychain for the rest, or for Jira and Shortcut their Connector's hosted server when no token is kept.
 */
export class TrackerSignIns implements IssueTrackers {
  constructor(
    private readonly keychain: Keychain,
    private readonly store: Store,
    private readonly connectorServer: ConnectorServer | null,
    private readonly apis: TrackerApis = {},
    private readonly fetcher: Fetch = fetch,
  ) {}

  async open(place: IssueTrackerPlace): Promise<IssueTrackerClient> {
    const { kind, account, scope, site } = place;
    switch (kind) {
      case IssueTrackerKind.Github:
        return new HostIssues(
          new CliApi('gh', kind, account, account === 'github.com' ? [] : ['--hostname', account]),
          kind,
          scope,
        );
      case IssueTrackerKind.Gitlab:
        return new GitlabIssues(
          new CliApi('glab', kind, account, account === 'gitlab.com' ? [] : ['--hostname', account]),
          scope,
        );
      default:
        break;
    }
    const token = await this.keychain.get(trackerTokenKey(kind, account));
    const http = (base: string, headers: Record<string, string>) =>
      new TrackerHttp(kind, account, base, headers, this.fetcher);
    if (token === null) {
      const connector =
        kind === IssueTrackerKind.Jira
          ? ConnectorId.Jira
          : kind === IssueTrackerKind.Shortcut
            ? ConnectorId.Shortcut
            : null;
      const open = connector && this.connectorServer ? await this.connectorServer(connector) : null;
      if (open === null) throw notSignedIn(kind, account);
      return kind === IssueTrackerKind.Jira
        ? new JiraIssues(new JiraMcp(open, account, hostedError(kind, account)), site, scope)
        : new ShortcutIssues(new ShortcutMcp(open, hostedError(kind, account)));
    }
    switch (kind) {
      case IssueTrackerKind.Forgejo:
        return new HostIssues(http(`${site}/api/v1/`, { authorization: `token ${token}` }), kind, scope);
      case IssueTrackerKind.AzureBoards: {
        const project = `${site}/${encodeURIComponent(scope)}`;
        return new AzureBoards(http(`${project}/_apis/`, { authorization: basic('', token) }), project);
      }
      case IssueTrackerKind.Jira: {
        const email = this.email(kind, account);
        const auth = email === null ? `Bearer ${token}` : basic(email, token);
        return new JiraIssues(new JiraRest(http(site, { authorization: auth }), email !== null), site, scope);
      }
      case IssueTrackerKind.Linear:
        return new LinearIssues(http(this.apis.linear ?? LINEAR_API, { authorization: token }), account, scope);
      case IssueTrackerKind.Shortcut:
        return new ShortcutIssues(
          new ShortcutRest(http(this.apis.shortcut ?? SHORTCUT_API, { 'shortcut-token': token })),
        );
      default:
        throw new ApiError(409, ErrorCode.InvalidState, 'The Issues page does not read this tracker');
    }
  }

  /** Jira Cloud's sign-in email kept beside the token; null for a Data Center token. */
  private email(kind: IssueTrackerKind, account: string): string | null {
    return (
      this.store.db
        .select({ email: issueTrackerAccounts.email })
        .from(issueTrackerAccounts)
        .where(and(eq(issueTrackerAccounts.kind, kind), eq(issueTrackerAccounts.account, account)))
        .get()?.email ?? null
    );
  }
}
