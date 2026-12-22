import { type IssueDetail, IssueState } from '@ops-console/shared';
import { type FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button, Spinner } from '../components/ui/button';
import { Empty } from '../components/ui/empty';
import { Markdown } from '../components/ui/markdown';
import {
  useCommentOnIssue,
  useIssue,
  useIssueLabels,
  useStartIssueSession,
  useUpdateIssue,
} from '../lib/issue-queries';
import { ago } from '../monitor/scan-scope';
import { sessionPath } from '../workspace/links';
import { IssueStateMark, NameChips, TrackerTrouble } from './issue-parts';

const FIELD =
  'w-full rounded-md border border-divider bg-card px-2.5 py-1.5 text-[13px] text-text outline-none focus:border-accent-400';

/** A titled block of the issue's side column. */
function Facet({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section aria-label={label} className="flex flex-col gap-1.5">
      <h3 className="m-0 text-[11px] font-semibold tracking-[0.06em] text-neutral-700 uppercase">{label}</h3>
      {children}
    </section>
  );
}

/** The issue's title, and a field to change it once Edit is pressed. */
function Title({ issue, onSave, saving }: { issue: IssueDetail; onSave: (title: string) => void; saving: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === null) {
    return (
      <div className="flex items-start gap-2">
        <h2 className="m-0 min-w-0 flex-1 text-xl leading-snug font-bold tracking-[-0.01em]">
          <span className="font-medium text-neutral-600">{issue.ref}</span> {issue.title}
        </h2>
        <Button variant="plain" className="flex-none px-2 py-1 text-xs" onClick={() => setDraft(issue.title)}>
          Edit title
        </Button>
      </div>
    );
  }
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (draft.trim() === '' || draft.trim() === issue.title) return setDraft(null);
    onSave(draft.trim());
    setDraft(null);
  };
  return (
    <form onSubmit={submit} className="flex items-center gap-2">
      <input
        aria-label="Issue title"
        value={draft}
        // biome-ignore lint/a11y/noAutofocus: the operator just asked to edit it
        autoFocus
        onChange={(event) => setDraft(event.target.value)}
        className={`${FIELD} text-base font-semibold`}
      />
      <Button type="submit" variant="primary" className="px-3 py-1 text-xs" disabled={saving}>
        Save
      </Button>
      <Button className="px-3 py-1 text-xs" onClick={() => setDraft(null)}>
        Cancel
      </Button>
    </form>
  );
}

/** The issue's text, drawn as Markdown, and an editor for it. */
function Body({ issue, onSave, saving }: { issue: IssueDetail; onSave: (body: string) => void; saving: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft !== null) {
    return (
      <div className="flex flex-col gap-2">
        <textarea
          aria-label="Issue description"
          value={draft}
          rows={10}
          onChange={(event) => setDraft(event.target.value)}
          className={`${FIELD} resize-y font-mono text-xs`}
        />
        <div className="flex justify-end gap-1.5">
          <Button className="px-3 py-1 text-xs" onClick={() => setDraft(null)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            className="px-3 py-1 text-xs"
            disabled={saving}
            onClick={() => {
              onSave(draft);
              setDraft(null);
            }}
          >
            Save description
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="rounded-lg border border-line bg-card px-4 py-3">
      <div className="mb-2 flex items-center gap-2 text-xs text-neutral-700">
        <span className="flex-1">
          <strong className="font-semibold text-text">{issue.author ?? 'Someone'}</strong> opened it{' '}
          {ago(issue.created_at)}
        </span>
        <Button variant="plain" className="px-2 py-0.5 text-xs" onClick={() => setDraft(issue.body)}>
          Edit description
        </Button>
      </div>
      {issue.body.trim() === '' ? (
        <p className="m-0 text-xs text-neutral-600 italic">No description.</p>
      ) : (
        <Markdown source={issue.body} />
      )}
    </div>
  );
}

function Comments({ repoId, issue }: { repoId: string; issue: IssueDetail }) {
  const post = useCommentOnIssue(repoId, issue.key);
  const [draft, setDraft] = useState('');
  return (
    <section aria-label="Comments" className="flex flex-col gap-3">
      <h3 className="m-0 text-sm font-semibold">
        Comments {issue.comments.length > 0 && <span className="text-neutral-600">· {issue.comments.length}</span>}
      </h3>
      {issue.comments.length === 0 && <p className="m-0 text-xs text-neutral-600">No comments yet.</p>}
      <ol className="m-0 flex list-none flex-col gap-2.5 p-0">
        {issue.comments.map((comment) => (
          <li key={comment.id} className="rounded-lg border border-line bg-card px-4 py-3">
            <div className="mb-1.5 text-xs text-neutral-700">
              <strong className="font-semibold text-text">{comment.author ?? 'Someone'}</strong>{' '}
              <span title={new Date(comment.created_at).toLocaleString()}>{ago(comment.created_at)}</span>
            </div>
            <Markdown source={comment.body} />
          </li>
        ))}
      </ol>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (draft.trim() !== '') post.mutate(draft, { onSuccess: () => setDraft('') });
        }}
        className="flex flex-col gap-1.5"
      >
        <textarea
          aria-label="New comment"
          value={draft}
          rows={3}
          placeholder="Leave a comment on the tracker"
          onChange={(event) => setDraft(event.target.value)}
          className={`${FIELD} resize-y`}
        />
        {post.isError && (
          <p role="alert" className="m-0 text-xs text-accent-700">
            Could not comment: {post.error.message}
          </p>
        )}
        <div className="flex justify-end">
          <Button
            type="submit"
            variant="primary"
            className="px-3 py-1 text-xs"
            disabled={draft.trim() === '' || post.isPending}
          >
            {post.isPending && <Spinner />}
            Comment
          </Button>
        </div>
      </form>
    </section>
  );
}

/** One issue of a Repo's tracker: its text, comments, labels, assignees and Sessions, and what the operator does next. */
export function IssueView({ repoId, issueKey }: { repoId: string; issueKey: string }) {
  const detail = useIssue(repoId, issueKey);
  const update = useUpdateIssue(repoId, issueKey);
  const labels = useIssueLabels(repoId);
  const start = useStartIssueSession(repoId, issueKey);
  const navigate = useNavigate();
  if (detail.isPending) return <Empty>Reading the issue…</Empty>;
  if (detail.isError) return <TrackerTrouble repoId={repoId} error={detail.error} />;
  const issue = detail.data;
  const open = issue.state === IssueState.Open;
  return (
    <div className="@container flex flex-col gap-5 px-6 py-5">
      <header className="flex flex-col gap-2">
        <Title issue={issue} saving={update.isPending} onSave={(title) => update.mutate({ title })} />
        <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-700">
          <IssueStateMark state={issue.state} status={issue.status} />
          <span title={`Updated ${new Date(issue.updated_at).toLocaleString()}`}>updated {ago(issue.updated_at)}</span>
          <span aria-hidden>·</span>
          <a
            href={issue.url}
            target="_blank"
            rel="noreferrer"
            className="font-semibold text-accent-700 no-underline hover:underline"
          >
            Open on the tracker ↗
          </a>
          <span className="ml-auto flex gap-1.5">
            <Button
              className="px-3 py-1 text-xs"
              disabled={update.isPending}
              title={open ? 'Close the issue on the tracker' : 'Open the issue again on the tracker'}
              onClick={() => update.mutate({ state: open ? IssueState.Closed : IssueState.Open })}
            >
              {open ? 'Close issue' : 'Reopen issue'}
            </Button>
            <Button
              variant="primary"
              className="px-3 py-1 text-xs"
              disabled={start.isPending}
              title="A Session on a new branch for this issue, linked to it, that asks the agent to work on it"
              onClick={() => start.mutate({}, { onSuccess: (session) => navigate(sessionPath(session.id)) })}
            >
              {start.isPending && <Spinner />}
              Start a Session
            </Button>
          </span>
        </div>
        {(update.isError || start.isError) && (
          <p role="alert" className="m-0 text-xs text-accent-700">
            {update.error?.message ?? start.error?.message}
          </p>
        )}
      </header>
      <div className="flex flex-col gap-6 @3xl:flex-row">
        <div className="flex min-w-0 flex-1 flex-col gap-6">
          <Body issue={issue} saving={update.isPending} onSave={(body) => update.mutate({ body })} />
          <Comments repoId={repoId} issue={issue} />
        </div>
        <aside className="flex w-full flex-none flex-col gap-5 @3xl:w-64">
          <Facet label="Labels">
            <NameChips
              what="label"
              names={issue.labels}
              offered={labels.data ?? []}
              disabled={update.isPending}
              onChange={(next) => update.mutate({ labels: next })}
            />
          </Facet>
          <Facet label="Assignees">
            <NameChips
              what="assignee"
              names={issue.assignees}
              disabled={update.isPending}
              onChange={(next) => update.mutate({ assignees: next })}
            />
          </Facet>
          <Facet label="Sessions">
            {issue.sessions.length === 0 ? (
              <p className="m-0 text-xs text-neutral-600">No Session works on it yet.</p>
            ) : (
              <ul aria-label="Sessions on this issue" className="m-0 flex list-none flex-col gap-1 p-0">
                {issue.sessions.map((session) => (
                  <li key={session.id}>
                    <Link
                      to={sessionPath(session.id)}
                      className="flex flex-col rounded-md px-2 py-1 text-xs text-text no-underline hover:bg-neutral-200"
                    >
                      <span className="truncate font-medium">{session.title}</span>
                      <span className="text-neutral-600">
                        {session.state.replace('_', ' ')}
                        {session.branch && <span className="font-mono"> · {session.branch}</span>}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Facet>
        </aside>
      </div>
    </div>
  );
}
