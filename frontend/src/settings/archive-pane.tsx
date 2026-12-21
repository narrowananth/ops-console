import type { Session } from '@ops-console/shared';
import { useState } from 'react';
import { Section } from '../app/page';
import { Button } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Empty } from '../components/ui/empty';
import { useDeleteSession, useRepos } from '../lib/queries';
import { useArchivedSessions, useLifecycle } from '../lib/session-lifecycle-queries';
import { ago } from '../monitor/scan-scope';
import { SearchField } from '../workspace/list-parts';

/** Settings › Archive: the archived Sessions, newest archived first, to unarchive or delete. */
export function ArchivePane() {
  const archived = useArchivedSessions();
  const repos = useRepos();
  const [q, setQ] = useState('');
  if (archived.isPending) return <Empty>Reading archived Sessions…</Empty>;
  if (archived.isError) return <Empty>Could not read archived Sessions: {archived.error.message}</Empty>;
  const repoName = (session: Session) =>
    repos.data?.data.find((repo) => repo.id === session.repo_id)?.name ?? (session.repo_id ? 'Repo' : 'No Repo');
  const needle = q.trim().toLowerCase();
  const shown = archived.data.filter(
    (session) =>
      needle === '' ||
      [session.title, session.branch, repoName(session)].some((text) => text?.toLowerCase().includes(needle)),
  );
  return (
    <Section
      title="Archive"
      sub="Sessions taken out of the inbox and the search. Unarchive puts one back where it was."
      aside={
        <div className="w-60">
          <SearchField
            label="Search archived Sessions"
            value={q}
            placeholder="Search title, branch, Repo"
            onChange={setQ}
          />
        </div>
      }
    >
      {archived.data.length === 0 ? (
        <p className="m-0 px-5 py-4 text-xs text-neutral-700">No archived Sessions</p>
      ) : shown.length === 0 ? (
        <p className="m-0 px-5 py-4 text-xs text-neutral-700">No archived Session matches “{q.trim()}”.</p>
      ) : (
        <ul aria-label="Archived Sessions" className="m-0 list-none divide-y divide-line p-0">
          {shown.map((session) => (
            <ArchivedRow key={session.id} session={session} repo={repoName(session)} />
          ))}
        </ul>
      )}
    </Section>
  );
}

function ArchivedRow({ session, repo }: { session: Session; repo: string }) {
  const lifecycle = useLifecycle();
  const remove = useDeleteSession();
  const [asking, setAsking] = useState(false);
  const error = lifecycle.error?.message ?? null;
  return (
    <li className="flex items-center gap-3 px-5 py-3">
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-semibold">{session.title}</div>
        <div className="truncate font-mono text-[11px] text-neutral-600">
          {repo}
          {session.branch ? ` · ${session.branch}` : ''}
          {session.archived_at ? ` · archived ${ago(session.archived_at)}` : ''}
        </div>
        {error && (
          <p role="alert" className="m-0 text-xs text-accent-700">
            {error}
          </p>
        )}
      </div>
      <Button
        className="px-3 py-1.25 text-xs"
        disabled={lifecycle.isPending}
        onClick={() => lifecycle.mutate({ id: session.id, call: { action: 'unarchive' } })}
      >
        Unarchive
      </Button>
      <Button variant="plain" className="px-3 py-1.25 text-xs" onClick={() => setAsking(true)}>
        Delete
      </Button>
      {asking && (
        <ConfirmDialog
          title={`Delete “${session.title}”?`}
          action="Delete"
          pending={remove.isPending}
          error={remove.error?.message ?? null}
          onCancel={() => setAsking(false)}
          onConfirm={() => remove.mutate(session.id, { onSuccess: () => setAsking(false) })}
        >
          The conversation and its files go for good.
        </ConfirmDialog>
      )}
    </li>
  );
}
