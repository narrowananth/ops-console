import {
  ErrorCode,
  type Issue,
  type IssueChange,
  type IssueComment,
  IssueState,
  type IssueTrackerPlace,
  issueRef,
  type NewIssue,
} from '@ops-console/shared';
import { ApiError } from '../../src/common/errors';
import type { IssueRead, IssueSearch, IssueTrackerClient, IssueTrackers } from '../../src/issues/issue-tracker';

type Kept = { issue: Issue; body: string; comments: IssueComment[] };

/** One tracker's issues in memory, written as `operator`. Pages hold `pageSize` issues, newest first. */
export class FakeIssueTracker implements IssueTrackerClient {
  readonly issues: Kept[] = [];
  readonly searches: IssueSearch[] = [];
  pageSize = 50;
  private clock = Date.parse('2026-12-01T00:00:00Z');

  constructor(
    readonly place: IssueTrackerPlace,
    private readonly labelNames: string[] = ['bug', 'docs'],
  ) {}

  private keyFor(n: number) {
    return this.place.kind === 'jira' || this.place.kind === 'linear' ? `${this.place.scope}-${n}` : String(n);
  }

  private stamp() {
    this.clock += 60_000;
    return new Date(this.clock).toISOString();
  }

  /** Puts an issue on the tracker as someone else did. */
  seed(fields: Partial<Issue> & { title: string }, body = ''): Issue {
    const key = this.keyFor(this.issues.length + 1);
    const at = this.stamp();
    const issue: Issue = {
      key,
      ref: issueRef(this.place.kind, key),
      url: `${this.place.site}/${this.place.scope}/issues/${key}`,
      state: IssueState.Open,
      status: null,
      author: 'someone',
      assignees: [],
      labels: [],
      created_at: at,
      updated_at: at,
      comment_count: 0,
      ...fields,
    };
    this.issues.push({ issue, body, comments: [] });
    return issue;
  }

  private find(key: string): Kept {
    const kept = this.issues.find((one) => one.issue.key === key);
    if (!kept) throw new ApiError(404, ErrorCode.NotFound, 'Fake tracker found no such issue or project');
    return kept;
  }

  async list(search: IssueSearch) {
    this.searches.push(search);
    const words = search.text.toLowerCase();
    const all = this.issues
      .map((one) => one.issue)
      .filter((one) => search.state === 'all' || one.state === search.state)
      .filter((one) => words === '' || one.title.toLowerCase().includes(words))
      .filter((one) => search.label === null || one.labels.includes(search.label))
      .filter((one) => !search.mine || one.assignees.includes('operator'))
      .reverse();
    const from = Number(search.cursor ?? 0);
    const page = all.slice(from, from + this.pageSize);
    return { issues: page, next: from + this.pageSize < all.length ? String(from + this.pageSize) : null };
  }

  async get(key: string): Promise<IssueRead> {
    const kept = this.find(key);
    return { issue: kept.issue, body: kept.body, comments: kept.comments };
  }

  async create(input: NewIssue): Promise<Issue> {
    return this.seed(
      { title: input.title, labels: input.labels, assignees: input.assignees, author: 'operator' },
      input.body,
    );
  }

  async update(key: string, change: IssueChange): Promise<Issue> {
    const kept = this.find(key);
    if (change.body !== undefined) kept.body = change.body;
    kept.issue = {
      ...kept.issue,
      ...(change.title === undefined ? {} : { title: change.title }),
      ...(change.state === undefined ? {} : { state: change.state }),
      ...(change.labels === undefined ? {} : { labels: change.labels }),
      ...(change.assignees === undefined ? {} : { assignees: change.assignees }),
      updated_at: this.stamp(),
    };
    return kept.issue;
  }

  async comment(key: string, body: string): Promise<IssueComment> {
    const kept = this.find(key);
    const comment = { id: String(kept.comments.length + 1), author: 'operator', body, created_at: this.stamp() };
    kept.comments.push(comment);
    kept.issue = { ...kept.issue, comment_count: kept.comments.length };
    return comment;
  }

  async labels() {
    return this.labelNames;
  }
}

/** Every tracker place's fake, made on first open. `refuse` holds the accounts whose sign-in the tracker refuses. */
export class FakeIssueTrackers implements IssueTrackers {
  readonly trackers = new Map<string, FakeIssueTracker>();
  readonly refuse = new Set<string>();

  of(place: Pick<IssueTrackerPlace, 'kind' | 'account' | 'scope' | 'site'>): FakeIssueTracker {
    const id = `${place.kind}:${place.account}:${place.scope}`;
    let tracker = this.trackers.get(id);
    if (!tracker) {
      tracker = new FakeIssueTracker(place);
      this.trackers.set(id, tracker);
    }
    return tracker;
  }

  async open(place: IssueTrackerPlace): Promise<IssueTrackerClient> {
    if (this.refuse.has(place.account)) {
      throw new ApiError(409, ErrorCode.TrackerNotSignedIn, `${place.account} has no sign-in the console can use`);
    }
    return this.of(place);
  }
}
