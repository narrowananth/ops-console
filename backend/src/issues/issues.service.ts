import { Inject, Injectable } from '@nestjs/common';
import {
  ActionActor,
  ActionKind,
  ActionOutcome,
  ErrorCode,
  ISSUE_PAGE_TRACKERS,
  type Issue,
  type IssueChange,
  type IssueComment,
  type IssueDetail,
  type IssueListQuery,
  type IssueTemplate,
  type IssueTrackerAccount,
  IssueTrackerKind,
  type IssueTrackerPlace,
  issueRef,
  issueTrackerPlace,
  type NewIssue,
  parseIssueRef,
  type SaveIssueTrackerAccount,
  type Session,
  type SessionIssue,
  type startIssueSessionSchema,
} from '@ops-console/shared';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { z } from 'zod';
import { ActionLogService } from '../action-log/action-log.service';
import { AgentRuntime } from '../agent/runtime';
import { SessionsService } from '../agent/sessions.service';
import { ApiError } from '../common/errors';
import { issueTrackerAccounts, sessionIssues, sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { KEYCHAIN, type Keychain } from '../keychain/keychain';
import { ReposService } from '../repos/repos.service';
import { WorkspaceSessionsService } from '../workspace/workspace-sessions.service';
import { readIssueTemplates } from './issue-templates';
import { ISSUE_TRACKERS, type IssueTrackerClient, type IssueTrackers } from './issue-tracker';
import { trackerTokenKey } from './tracker-sign-ins';

/** How many Repos a prefixed key is tried on when none names that project or team. */
const LOOKUP_TRIES = 5;

/** A branch name for work on an issue: `ops-7-fix-the-total`. */
export function issueBranch(issue: Pick<Issue, 'key' | 'title'>): string {
  const words = issue.title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  const key = issue.key.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return `${/^\d+$/.test(key) ? `issue-${key}` : key}${words ? `-${words}` : ''}`;
}

/** The first message of a Session started from an issue: what to work on, where it is, and its text. */
export function issuePrompt(issue: Issue, body: string): string {
  const text = body.trim();
  return [`Work on ${issue.ref}: ${issue.title}`, issue.url, ...(text ? ['', text] : [])].join('\n');
}

/** The Issues page: each Repo's issues on its tracker, read and written as the operator, and their Sessions. */
@Injectable()
export class IssuesService {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(ISSUE_TRACKERS) private readonly trackers: IssueTrackers,
    @Inject(ReposService) private readonly repos: ReposService,
    @Inject(ActionLogService) private readonly actionLog: ActionLogService,
    @Inject(KEYCHAIN) private readonly keychain: Keychain,
    @Inject(WorkspaceSessionsService) private readonly workspace: WorkspaceSessionsService,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
  ) {}

  /** Where the Repo's issues are, for a tracker the page reads; 409 otherwise. */
  async place(repoId: string): Promise<IssueTrackerPlace> {
    const tracker = await this.repos.issueTracker(repoId);
    const place = tracker === null ? null : issueTrackerPlace(tracker);
    if (place === null || !ISSUE_PAGE_TRACKERS.includes(place.kind)) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        'The Repo has no issue tracker the Issues page reads: set its Issue tracker in Repos',
      );
    }
    return place;
  }

  private async client(repoId: string): Promise<{ place: IssueTrackerPlace; tracker: IssueTrackerClient }> {
    const place = await this.place(repoId);
    return { place, tracker: await this.trackers.open(place) };
  }

  /** A page of issues. A search written as a reference (`#12`, `OPS-7`, `sc-3`) reads that one issue. */
  async list(repoId: string, query: IssueListQuery): Promise<{ issues: Issue[]; next: string | null }> {
    const { tracker } = await this.client(repoId);
    const ref = query.q ? parseIssueRef(query.q) : null;
    if (ref !== null && query.cursor === undefined) {
      try {
        return { issues: [(await tracker.get(ref.key)).issue], next: null };
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== ErrorCode.NotFound) throw error;
        return { issues: [], next: null };
      }
    }
    return tracker.list({
      state: query.state,
      text: query.q ?? '',
      label: query.label ?? null,
      mine: query.mine ?? false,
      cursor: query.cursor ?? null,
    });
  }

  async get(repoId: string, key: string): Promise<IssueDetail> {
    const { tracker } = await this.client(repoId);
    const read = await tracker.get(key);
    return {
      ...read.issue,
      body: read.body,
      comments: read.comments,
      sessions: this.sessionsOf(repoId, read.issue.key),
    };
  }

  async create(repoId: string, input: NewIssue): Promise<Issue> {
    const { place, tracker } = await this.client(repoId);
    return this.logged(place, null, `create issue "${input.title}"`, () => tracker.create(input));
  }

  async update(repoId: string, key: string, change: IssueChange): Promise<Issue> {
    const { place, tracker } = await this.client(repoId);
    const what = Object.keys(change)
      .filter((field) => change[field as keyof IssueChange] !== undefined)
      .join(', ');
    const issue = await this.logged(place, key, `edit ${what}`, () => tracker.update(key, change));
    if (change.title !== undefined) {
      this.store.write((tx) =>
        tx
          .update(sessionIssues)
          .set({ title: issue.title })
          .where(and(eq(sessionIssues.repoId, repoId), eq(sessionIssues.key, issue.key)))
          .run(),
      );
    }
    return issue;
  }

  async comment(repoId: string, key: string, body: string): Promise<IssueComment> {
    const { place, tracker } = await this.client(repoId);
    return this.logged(place, key, 'comment', () => tracker.comment(key, body));
  }

  async labels(repoId: string): Promise<string[]> {
    const { tracker } = await this.client(repoId);
    return (await tracker.labels()).sort((a, b) => a.localeCompare(b));
  }

  /** The issue templates in the Repo's folder. */
  templates(repoId: string): Promise<IssueTemplate[]> {
    return readIssueTemplates(this.repos.rowOf(repoId).path);
  }

  /**
   * The Repo whose tracker holds an issue written as a prefixed key (`ENG-7`, a Jira or Linear key) or a Shortcut story
   * (`sc-12`), and the issue: first the Repos whose tracker names that project or team, then a few that name none.
   */
  async lookup(ref: string): Promise<{ repo_id: string; issue: Issue }> {
    const parsed = parseIssueRef(ref);
    if (parsed === null || (parsed.prefix === null && !parsed.shortcut)) {
      throw new ApiError(400, ErrorCode.ValidationFailed, 'invalid query: ref is not a key such as ENG-7 or sc-12');
    }
    const kinds = parsed.shortcut ? [IssueTrackerKind.Shortcut] : [IssueTrackerKind.Jira, IssueTrackerKind.Linear];
    const named: { id: string; place: IssueTrackerPlace }[] = [];
    const open: { id: string; place: IssueTrackerPlace }[] = [];
    for (const { id } of this.repos.folders()) {
      const tracker = await this.repos.issueTracker(id).catch(() => null);
      const place = tracker === null ? null : issueTrackerPlace(tracker);
      if (place === null || !kinds.includes(place.kind)) continue;
      if (place.scope !== '' && place.scope === parsed.prefix) named.push({ id, place });
      else if (place.scope === '') open.push({ id, place });
    }
    let failure: unknown = null;
    for (const { id, place } of [...named, ...open.slice(0, LOOKUP_TRIES)]) {
      try {
        const tracker = await this.trackers.open(place);
        return { repo_id: id, issue: (await tracker.get(parsed.key)).issue };
      } catch (error) {
        failure = error;
      }
    }
    if (failure instanceof ApiError && failure.code !== ErrorCode.NotFound) throw failure;
    throw new ApiError(404, ErrorCode.NotFound, `No Repo's issue tracker has ${ref.trim()}`);
  }

  /** A Session on a new branch for the issue, linked to it, whose first message asks the agent to work on it. */
  async startSession(repoId: string, key: string, input: z.infer<typeof startIssueSessionSchema>): Promise<Session> {
    const { place, tracker } = await this.client(repoId);
    const read = await tracker.get(key);
    const session = await this.workspace.create({
      repo_id: repoId,
      branch: issueBranch(read.issue),
      new_branch: true,
      ...(input.workspace_mode === undefined ? {} : { workspace_mode: input.workspace_mode }),
    });
    this.sessions.update(session.id, { title: `${read.issue.ref} ${read.issue.title}`.slice(0, 200) });
    this.keepLink(session.id, repoId, place.kind, read.issue);
    const prompt = input.prompt ?? issuePrompt(read.issue, read.body);
    if (prompt.trim() !== '') await this.runtime.sendOperator(session.id, prompt);
    return this.sessions.view(this.sessions.get(session.id));
  }

  /** The issues linked to a Session, oldest link first. */
  sessionIssues(sessionId: string): SessionIssue[] {
    this.sessions.get(sessionId);
    return this.store.db
      .select()
      .from(sessionIssues)
      .where(eq(sessionIssues.sessionId, sessionId))
      .orderBy(asc(sessionIssues.createdAt))
      .all()
      .map((row) => ({
        repo_id: row.repoId,
        key: row.key,
        ref: issueRef(row.tracker as IssueTrackerKind, row.key),
        url: row.url,
        title: row.title,
        tracker: row.tracker as IssueTrackerKind,
        linked_at: row.createdAt,
      }));
  }

  /** Links an issue of `repoId`'s tracker to the Session, read from the tracker first so a mistyped key is refused. */
  async link(sessionId: string, repoId: string, key: string): Promise<SessionIssue[]> {
    this.sessions.get(sessionId);
    const { place, tracker } = await this.client(repoId);
    const ref = parseIssueRef(key);
    const read = await tracker.get(ref?.key ?? key);
    this.keepLink(sessionId, repoId, place.kind, read.issue);
    return this.sessionIssues(sessionId);
  }

  unlink(sessionId: string, repoId: string, key: string): void {
    this.sessions.get(sessionId);
    this.store.write((tx) =>
      tx
        .delete(sessionIssues)
        .where(
          and(eq(sessionIssues.sessionId, sessionId), eq(sessionIssues.repoId, repoId), eq(sessionIssues.key, key)),
        )
        .run(),
    );
  }

  /** The tracker accounts the console keeps a token for; the tokens stay in the Keychain. */
  accounts(): IssueTrackerAccount[] {
    return this.store.db
      .select()
      .from(issueTrackerAccounts)
      .orderBy(asc(issueTrackerAccounts.kind), asc(issueTrackerAccounts.account))
      .all()
      .map((row) => ({
        kind: row.kind as IssueTrackerKind,
        account: row.account,
        email: row.email,
        created_at: row.createdAt,
      }));
  }

  /** Keeps a tracker account's token in the Keychain, replacing one kept before. */
  async saveAccount(input: SaveIssueTrackerAccount): Promise<IssueTrackerAccount> {
    const account = input.account.toLowerCase();
    await this.keychain.set(trackerTokenKey(input.kind, account), input.token);
    const email = input.kind === IssueTrackerKind.Jira ? (input.email ?? null) : null;
    this.store.write((tx) =>
      tx
        .insert(issueTrackerAccounts)
        .values({ kind: input.kind, account, email })
        .onConflictDoUpdate({ target: [issueTrackerAccounts.kind, issueTrackerAccounts.account], set: { email } })
        .run(),
    );
    const saved = this.accounts().find((one) => one.kind === input.kind && one.account === account);
    if (!saved) throw new ApiError(500, ErrorCode.Internal, 'The tracker account was not kept');
    return saved;
  }

  async deleteAccount(kind: IssueTrackerKind, account: string): Promise<void> {
    const where = and(eq(issueTrackerAccounts.kind, kind), eq(issueTrackerAccounts.account, account));
    if (!this.store.db.select().from(issueTrackerAccounts).where(where).get()) {
      throw new ApiError(404, ErrorCode.NotFound, 'No such tracker account');
    }
    await this.keychain.delete(trackerTokenKey(kind, account));
    this.store.write((tx) => tx.delete(issueTrackerAccounts).where(where).run());
  }

  private sessionsOf(repoId: string, key: string): IssueDetail['sessions'] {
    return this.store.db
      .select({ id: sessions.id, title: sessions.title, state: sessions.state, branch: sessions.branch })
      .from(sessionIssues)
      .innerJoin(sessions, eq(sessions.id, sessionIssues.sessionId))
      .where(and(eq(sessionIssues.repoId, repoId), eq(sessionIssues.key, key)))
      .orderBy(desc(sessions.lastActiveAt))
      .all();
  }

  private keepLink(sessionId: string, repoId: string, kind: IssueTrackerKind, issue: Issue): void {
    this.store.write((tx) =>
      tx
        .insert(sessionIssues)
        .values({ sessionId, repoId, key: issue.key, tracker: kind, url: issue.url, title: issue.title })
        .onConflictDoUpdate({
          target: [sessionIssues.sessionId, sessionIssues.repoId, sessionIssues.key],
          set: { url: issue.url, title: issue.title },
        })
        .run(),
    );
  }

  /** Runs a write to the tracker with an Action Log row made first, closed with how it went. */
  private async logged<T>(place: IssueTrackerPlace, key: string | null, command: string, work: () => Promise<T>) {
    const where = place.scope || place.account;
    const row = this.actionLog.start({
      sessionId: null,
      kind: ActionKind.Ticket,
      actor: ActionActor.Operator,
      target: `${place.kind}:${where}${key === null ? '' : ` ${key}`}`,
      command,
    });
    try {
      const done = await work();
      this.actionLog.finish(row, ActionOutcome.Ok);
      return done;
    } catch (error) {
      this.actionLog.finish(row, ActionOutcome.Failed, error instanceof Error ? error.message : 'tracker write failed');
      throw error;
    }
  }
}
