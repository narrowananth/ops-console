import { ErrorCode, ISSUE_PAGE_TRACKERS, IssueState, issueTrackerPlace, TOKEN_TRACKERS } from '@ops-console/shared';
import { type FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '../components/ui/button';
import { Dropdown } from '../components/ui/dropdown';
import { ApiError } from '../lib/api';
import { useIssueTracker } from '../lib/palette-queries';
import { settingsTabPath } from '../settings/tabs';

/** Where an issue of a Repo opens in the console: the Issues page with it picked. */
export function issuePath(repoId: string, key?: string): string {
  return `/issues?${new URLSearchParams(key === undefined ? { repo: repoId } : { repo: repoId, issue: key })}`;
}

/** Whether the Issues page reads the Repo's tracker; false while that is not known yet. */
export function useIssuesReachable(repoId: string | null): boolean {
  const tracker = useIssueTracker(repoId).data ?? null;
  const place = tracker === null ? null : issueTrackerPlace(tracker);
  return place !== null && ISSUE_PAGE_TRACKERS.includes(place.kind);
}

/** Settings › Issue trackers, with the form filled for a tracker account when one is named. */
export function trackerSettingsPath(kind?: string, account?: string): string {
  const base = settingsTabPath('trackers');
  if (kind === undefined || account === undefined) return base;
  return `${base}&${new URLSearchParams({ kind, account })}`;
}

export function IssueStateMark({ state, status }: { state: IssueState; status?: string | null }) {
  const open = state === IssueState.Open;
  return (
    <span
      title={status ? `${open ? 'Open' : 'Closed'} · ${status}` : open ? 'Open' : 'Closed'}
      className={`inline-flex flex-none items-center gap-1 rounded-full px-2 py-px text-xs font-medium ${
        open ? 'bg-ok/15 text-ok' : 'bg-neutral-200 text-neutral-700'
      }`}
    >
      <span aria-hidden className={`size-1.5 rounded-full ${open ? 'bg-ok' : 'bg-neutral-500'}`} />
      {status ?? (open ? 'Open' : 'Closed')}
    </span>
  );
}

/**
 * Why the Issues page cannot read a Repo's tracker, with the way out: a Repo with no tracker the page reads goes to
 * Repos; a tracker with no sign-in goes to Settings › Issue trackers with its account filled, or to Integrations for
 * GitHub and GitLab.
 */
export function TrackerTrouble({ repoId, error }: { repoId: string; error: Error }) {
  const tracker = useIssueTracker(repoId).data ?? null;
  const place = tracker === null ? null : issueTrackerPlace(tracker);
  const code = error instanceof ApiError ? error.code : null;
  return (
    <div
      role="alert"
      className="mx-3 mt-3 flex flex-col gap-2 rounded-md bg-accent-100 px-3 py-2.5 text-xs text-accent-700"
    >
      <span>{error.message}</span>
      {code === ErrorCode.TrackerNotSignedIn &&
        (place !== null && TOKEN_TRACKERS.includes(place.kind) ? (
          <Link to={trackerSettingsPath(place.kind, place.account)} className="font-semibold text-accent-700">
            Sign in to the tracker in Settings › Issue trackers →
          </Link>
        ) : (
          <Link to="/integrations" className="font-semibold text-accent-700">
            Connect it in Integrations →
          </Link>
        ))}
      {code === ErrorCode.InvalidState && (
        <Link to="/repos" className="font-semibold text-accent-700">
          Set the Repo's Issue tracker in Repos →
        </Link>
      )}
    </div>
  );
}

const CHIP = 'inline-flex items-center gap-1 rounded-full border border-line bg-card px-2 py-0.5 text-xs';

/**
 * A list of names, labels or assignees, as chips each with a remove button, and a way to add one: a searchable list of
 * `offered` names that also takes a new one, or a text field when nothing is offered.
 */
export function NameChips({
  what,
  names,
  offered,
  disabled = false,
  onChange,
}: {
  /** `label` or `assignee`, as the buttons name it. */
  what: string;
  names: string[];
  /** The names to pick from; undefined for a text field. */
  offered?: string[];
  disabled?: boolean;
  onChange: (names: string[]) => void;
}) {
  const [draft, setDraft] = useState('');
  const add = (name: string) => {
    const value = name.trim();
    if (value !== '' && !names.includes(value)) onChange([...names, value]);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    add(draft);
    setDraft('');
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {names.map((name) => (
        <span key={name} className={CHIP}>
          {name}
          <button
            type="button"
            aria-label={`Remove ${what} ${name}`}
            disabled={disabled}
            onClick={() => onChange(names.filter((one) => one !== name))}
            className="flex size-3.5 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-neutral-600 hover:bg-neutral-200 hover:text-text disabled:cursor-default disabled:opacity-50"
          >
            ×
          </button>
        </span>
      ))}
      {offered !== undefined ? (
        <Dropdown
          label={`Add a ${what}`}
          caption=""
          variant="chip"
          opens="down"
          align="left"
          searchable
          disabled={disabled}
          value=""
          placeholder={`+ ${what}`}
          options={offered.filter((name) => !names.includes(name)).map((name) => ({ value: name, label: name }))}
          onChange={add}
          create={{ label: (name) => `Add “${name}”`, onCreate: add }}
          listClassName="w-60"
        />
      ) : (
        <form onSubmit={submit} className="flex items-center gap-1">
          <input
            aria-label={`Add a ${what}`}
            value={draft}
            disabled={disabled}
            placeholder={`+ ${what}`}
            onChange={(event) => setDraft(event.target.value)}
            className="h-6 w-28 rounded-md border border-divider bg-card px-2 text-xs text-text outline-none focus:border-accent-400"
          />
          {draft.trim() !== '' && (
            <Button type="submit" className="px-2 py-0.5 text-xs" disabled={disabled}>
              Add
            </Button>
          )}
        </form>
      )}
    </div>
  );
}
