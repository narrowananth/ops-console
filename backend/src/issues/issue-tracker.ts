import {
  ErrorCode,
  ISSUE_TRACKER_LABELS,
  type Issue,
  type IssueChange,
  type IssueComment,
  IssueState,
  type IssueTrackerKind,
  type IssueTrackerPlace,
  type NewIssue,
} from '@ops-console/shared';
import { ApiError } from '../common/errors';

export const ISSUE_TRACKERS = Symbol('ISSUE_TRACKERS');

/** What a list asks of a tracker. `text` is free words; a reference is read by `get` before a list runs. */
export type IssueSearch = {
  state: 'open' | 'closed' | 'all';
  text: string;
  label: string | null;
  mine: boolean;
  cursor: string | null;
};

/** An issue with its text and comments, oldest comment first. */
export type IssueRead = { issue: Issue; body: string; comments: IssueComment[] };

/**
 * One tracker's issues for one Repo. Each method throws an `ApiError`: `tracker_not_signed_in` when the tracker refuses
 * the sign-in, `not_found`, `rate_limited`, or `upstream_failed` with the tracker's own words.
 */
export interface IssueTrackerClient {
  list(search: IssueSearch): Promise<{ issues: Issue[]; next: string | null }>;
  get(key: string): Promise<IssueRead>;
  create(input: NewIssue): Promise<Issue>;
  update(key: string, change: IssueChange): Promise<Issue>;
  comment(key: string, body: string): Promise<IssueComment>;
  /** The labels the operator can put on an issue; empty where the tracker takes any word. */
  labels(): Promise<string[]>;
}

/** Opens the client of a tracker place with the sign-in the console holds for it. */
export interface IssueTrackers {
  open(place: IssueTrackerPlace): Promise<IssueTrackerClient>;
}

/** No sign-in for the tracker: the Issues page offers its token form. */
export function notSignedIn(
  kind: IssueTrackerKind,
  account: string,
  why = 'has no sign-in the console can use',
): ApiError {
  return new ApiError(409, ErrorCode.TrackerNotSignedIn, `${ISSUE_TRACKER_LABELS[kind]} at ${account} ${why}`);
}

/** The error of a tracker's answer, by its HTTP status. `words` is the tracker's own message, cut short. */
export function trackerError(kind: IssueTrackerKind, account: string, status: number, words: string): ApiError {
  const label = ISSUE_TRACKER_LABELS[kind];
  if (status === 401 || status === 403) return notSignedIn(kind, account, 'refused the sign-in');
  if (status === 404) return new ApiError(404, ErrorCode.NotFound, `${label} found no such issue or project`);
  if (status === 429) return new ApiError(429, ErrorCode.RateLimited, `${label} is rate limiting the console`);
  const said = words.trim().slice(0, 300);
  return new ApiError(502, ErrorCode.UpstreamFailed, `${label} answered ${status}${said ? `: ${said}` : ''}`);
}

/** Open unless the tracker says it is done. */
export const stateOf = (closed: boolean): IssueState => (closed ? IssueState.Closed : IssueState.Open);

/** The values in `next` that `now` lacks, and those `now` has that `next` lacks. */
export function difference(now: string[], next: string[]): { added: string[]; removed: string[] } {
  return { added: next.filter((one) => !now.includes(one)), removed: now.filter((one) => !next.includes(one)) };
}
