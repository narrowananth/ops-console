import { type FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLinkSessionIssue, useSessionIssues, useUnlinkSessionIssue } from '../lib/issue-queries';
import { issuePath } from './issue-parts';

/**
 * The Session panel's Issues: the issues linked to the Session, each opening on the Issues page, with Unlink, and a
 * field that links another of the Repo's issues by its reference. A pull request the Session opens names each of them.
 */
export function SessionIssues({ sessionId, repoId }: { sessionId: string; repoId: string }) {
  const issues = useSessionIssues(sessionId);
  const link = useLinkSessionIssue(sessionId);
  const unlink = useUnlinkSessionIssue(sessionId);
  const [draft, setDraft] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const key = draft.trim().replace(/^#/, '');
    if (key !== '') link.mutate({ repo_id: repoId, key }, { onSuccess: () => setDraft('') });
  };
  return (
    <div className="flex flex-col gap-1 px-3 pb-1">
      {(issues.data ?? []).length > 0 && (
        <ul aria-label="Issues linked to this Session" className="m-0 flex list-none flex-col gap-0.5 p-0">
          {(issues.data ?? []).map((issue) => (
            <li key={`${issue.repo_id}:${issue.key}`} className="flex items-center gap-2 text-sm">
              <Link
                to={issuePath(issue.repo_id, issue.key)}
                title={`Open ${issue.ref} on the Issues page`}
                className="min-w-0 flex-1 truncate text-text no-underline hover:underline"
              >
                <span className="font-mono text-xs text-neutral-700">{issue.ref}</span> {issue.title}
              </Link>
              <button
                type="button"
                aria-label={`Unlink ${issue.ref}`}
                title="Unlink the issue from this Session"
                disabled={unlink.isPending}
                onClick={() => unlink.mutate({ repo_id: issue.repo_id, key: issue.key })}
                className="flex size-4 flex-none cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-neutral-600 hover:bg-neutral-200 hover:text-text disabled:opacity-50"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={submit} className="flex items-center gap-1.5">
        <input
          aria-label="Link an issue"
          value={draft}
          placeholder="Link an issue: #12, OPS-7"
          onChange={(event) => setDraft(event.target.value)}
          className="h-7 min-w-0 flex-1 rounded-md border border-divider bg-card px-2 text-xs text-text outline-none focus:border-accent-400"
        />
      </form>
      {link.isError && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          {link.error.message}
        </p>
      )}
    </div>
  );
}
