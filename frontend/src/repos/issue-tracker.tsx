import { ISSUE_TRACKER_LABELS, issueTrackerUrlSchema, type Repo } from '@ops-console/shared';
import { type FormEvent, useState } from 'react';
import { Button } from '../components/ui/button';
import { ExternalIcon } from '../components/ui/icons';
import { useIssueTracker, useSetIssueTracker } from '../lib/palette-queries';

/**
 * A Repo card's Issues line: where the command palette's Open issues goes. The operator sets an address for a tracker
 * the remote does not name (Jira, Linear, Shortcut, Azure Boards), or clears it to follow the `origin` remote again.
 */
export function RepoIssueTracker({ repo }: { repo: Repo }) {
  const tracker = useIssueTracker(repo.id);
  const save = useSetIssueTracker();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [invalid, setInvalid] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = draft.trim();
    const parsed = issueTrackerUrlSchema.safeParse(value === '' ? null : value);
    if (!parsed.success) {
      setInvalid('Give an https address, such as https://example.atlassian.net/jira/software/projects/OPS');
      return;
    }
    save.mutate({ id: repo.id, url: parsed.data }, { onSuccess: () => setEditing(false) });
  };

  if (editing) {
    return (
      <form onSubmit={submit} className="flex flex-col gap-1.5 text-xs" aria-label={`Issue tracker of ${repo.name}`}>
        <label className="flex flex-col gap-1">
          <span className="text-neutral-700">Issue tracker address</span>
          <input
            type="url"
            value={draft}
            autoFocus
            placeholder="Empty follows the origin remote"
            onChange={(event) => {
              setDraft(event.target.value);
              setInvalid(null);
            }}
            className="rounded-md border border-line bg-bg px-2 py-1 font-mono text-[11px] text-text outline-none focus:border-accent-400"
          />
        </label>
        {(invalid ?? save.error?.message) && (
          <span role="alert" className="text-accent-700">
            {invalid ?? save.error?.message}
          </span>
        )}
        <div className="flex gap-2">
          <Button type="submit" variant="primary" className="px-2.5 py-1 text-xs" disabled={save.isPending}>
            Save
          </Button>
          <Button type="button" variant="plain" className="px-2.5 py-1 text-xs" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </div>
      </form>
    );
  }

  const found = tracker.data;
  return (
    <div className="flex min-w-0 items-center gap-2 text-xs text-neutral-700">
      <span className="flex-none">Issues</span>
      {tracker.isPending ? (
        <span>…</span>
      ) : tracker.isError ? (
        <span className="text-accent-700">could not read</span>
      ) : found ? (
        <a
          href={found.url}
          target="_blank"
          rel="noreferrer"
          title={found.from === 'origin' ? `${found.url}, from the origin remote` : found.url}
          className="inline-flex min-w-0 items-center gap-1 truncate text-accent-700 hover:underline"
        >
          <span className="truncate">{ISSUE_TRACKER_LABELS[found.kind]}</span>
          <ExternalIcon />
        </a>
      ) : (
        <span>none found</span>
      )}
      <Button
        variant="plain"
        className="ml-auto flex-none px-2 py-0.5 text-xs"
        title="Set the address Open issues goes to, for a tracker the origin remote does not name"
        onClick={() => {
          setDraft(repo.issue_tracker_url ?? '');
          setEditing(true);
        }}
      >
        Edit
      </Button>
    </div>
  );
}
