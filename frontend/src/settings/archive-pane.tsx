import type { Session } from '@ops-console/shared';
import { useDeferredValue, useState } from 'react';
import { Section } from '../app/page';
import { Button } from '../components/ui/button';
import { contextMenuHandlers } from '../components/ui/context-menu';
import { Empty } from '../components/ui/empty';
import { copyText } from '../lib/clipboard';
import { useRepos } from '../lib/queries';
import { useArchivedSessions, useLifecycle } from '../lib/session-lifecycle-queries';
import { ascending } from '../lib/sort';
import { ago, when } from '../monitor/scan-scope';
import { DeleteSessionDialog } from '../workspace/delete-session-dialog';
import { SearchField } from '../workspace/list-parts';

/** How many rows the Archive draws at first, and how many more each Show more adds. */
export const ARCHIVE_CHUNK = 50;

const NO_REPO = 'No Repo';

/**
 * Settings › Archive: every archived Session, under its Repo A→Z and newest archived first within it, to unarchive or
 * delete. The list draws a chunk at a time and reads the next page from the daemon when the drawn rows run out.
 */
export function ArchivePane() {
  const [q, setQ] = useState('');
  const needle = useDeferredValue(q.trim());
  const archived = useArchivedSessions(needle);
  const repos = useRepos();
  const [drawn, setDrawn] = useState(ARCHIVE_CHUNK);
  if (archived.isPending) return <Empty>Reading archived Sessions…</Empty>;
  if (archived.isError) return <Empty>Could not read archived Sessions: {archived.error.message}</Empty>;
  const all = archived.data.pages.flatMap((page) => page.data);
  const repoName = (session: Session) =>
    repos.data?.data.find((repo) => repo.id === session.repo_id)?.name ?? (session.repo_id ? 'Repo' : NO_REPO);
  const shown = all.slice(0, drawn);
  const more = all.length > drawn || archived.hasNextPage;
  const showMore = () => {
    setDrawn((count) => count + ARCHIVE_CHUNK);
    if (all.length <= drawn + ARCHIVE_CHUNK && archived.hasNextPage) void archived.fetchNextPage();
  };
  const groups = new Map<string, Session[]>();
  for (const session of shown) groups.set(repoName(session), [...(groups.get(repoName(session)) ?? []), session]);
  // Repos A→Z, with the Sessions that have none last.
  const names = ascending([...groups.keys()], (name) => (name === NO_REPO ? '￿' : name));
  const empty = all.length === 0 && needle === '';
  return (
    <Section
      title="Archive"
      sub="Sessions taken out of the inbox and the search. Unarchive puts one back where it was."
      aside={
        <div className="w-60">
          <SearchField
            label="Search archived Sessions"
            value={q}
            placeholder="Search title, branch, Repo, folder"
            onChange={(value) => {
              setQ(value);
              setDrawn(ARCHIVE_CHUNK);
            }}
          />
        </div>
      }
    >
      {empty ? (
        <div className="px-5 py-4 text-xs text-neutral-700">
          <p className="m-0 font-semibold text-neutral-900">No archived Sessions</p>
          <p className="mt-1 mb-0">
            Archive a Session from its ⋯ menu in the Sessions list, or from the command palette. Auto-settle never
            archives; an archived Session stays here until you unarchive or delete it.
          </p>
        </div>
      ) : all.length === 0 ? (
        <p className="m-0 px-5 py-4 text-xs text-neutral-700">No archived Session matches “{needle}”.</p>
      ) : (
        <>
          <p className="m-0 px-1 pb-2 text-[11px] text-neutral-600" aria-live="polite">
            {archived.hasNextPage ? `${all.length}+` : all.length} archived{' '}
            {all.length === 1 && !archived.hasNextPage ? 'Session' : 'Sessions'}
            {needle ? ` matching “${needle}”` : ''}
          </p>
          {names.map((name) => (
            <section key={name} aria-label={name} className="mb-4 last:mb-0">
              <h3 className="m-0 px-1 pb-1 text-[11px] font-semibold tracking-wide text-neutral-600 uppercase">
                {name}
              </h3>
              <ul aria-label={`Archived Sessions in ${name}`} className="m-0 list-none divide-y divide-line p-0">
                {(groups.get(name) ?? []).map((session) => (
                  <ArchivedRow key={session.id} session={session} repo={name} />
                ))}
              </ul>
            </section>
          ))}
          {more && (
            <div className="px-1 pt-2">
              <Button
                variant="plain"
                className="px-3 py-1.25 text-xs"
                disabled={archived.isFetchingNextPage}
                onClick={showMore}
              >
                {archived.isFetchingNextPage ? 'Reading more…' : 'Show more'}
              </Button>
            </div>
          )}
        </>
      )}
    </Section>
  );
}

function ArchivedRow({ session, repo }: { session: Session; repo: string }) {
  const lifecycle = useLifecycle();
  const [asking, setAsking] = useState(false);
  // Unarchive and Delete wait while either is on its way, so a second click never races the first.
  const busy = lifecycle.isPending || asking;
  const error = lifecycle.error?.message ?? null;
  const unarchive = () => lifecycle.mutate({ id: session.id, call: { action: 'unarchive' } });
  const menu = contextMenuHandlers(`Actions for ${session.title}`, () => [
    { label: 'Unarchive', onSelect: unarchive, disabled: busy },
    { label: 'Delete…', onSelect: () => setAsking(true), disabled: busy },
    { separator: true },
    { label: 'Copy title', onSelect: () => void copyText(session.title) },
    ...(session.branch ? [{ label: 'Copy branch', onSelect: () => void copyText(session.branch ?? '') }] : []),
    ...(session.folder ? [{ label: 'Copy folder path', onSelect: () => void copyText(session.folder ?? '') }] : []),
  ]);
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: the row takes focus so Shift+F10 opens its menu
    <li className="flex items-center gap-3 px-5 py-3" tabIndex={0} aria-busy={lifecycle.isPending} {...menu}>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-semibold">{session.title}</div>
        <div className="truncate font-mono text-[11px] text-neutral-600">
          {repo}
          {session.branch ? ` · ${session.branch}` : ''}
          <span title={`Created ${when(session.created_at)}`}> · created {ago(session.created_at)}</span>
          {session.archived_at && (
            <span title={`Archived ${when(session.archived_at)}`}> · archived {ago(session.archived_at)}</span>
          )}
        </div>
        {session.folder && (
          <div className="truncate font-mono text-[11px] text-neutral-500" dir="ltr">
            {session.folder}
          </div>
        )}
        {error && (
          <p role="alert" className="m-0 text-xs text-accent-700">
            {error}
          </p>
        )}
      </div>
      <Button className="px-3 py-1.25 text-xs" disabled={busy} onClick={unarchive}>
        {lifecycle.isPending ? 'Unarchiving…' : 'Unarchive'}
      </Button>
      <Button variant="plain" className="px-3 py-1.25 text-xs" disabled={busy} onClick={() => setAsking(true)}>
        Delete
      </Button>
      {asking && (
        <DeleteSessionDialog
          session={session}
          title={`Delete “${session.title}”?`}
          onCancel={() => setAsking(false)}
          onDone={() => setAsking(false)}
        >
          The conversation and its files go for good.
        </DeleteSessionDialog>
      )}
    </li>
  );
}
