import { changeRequestNoun, ErrorCode, GitHost } from '@ops-console/shared';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { z } from 'zod';
import { Button, Spinner } from '../components/ui/button';
import { Checkbox } from '../components/ui/checkbox';
import { ApiError } from '../lib/api';
import { useDraftPullRequest, useOpenPullRequest } from '../lib/queries';
import { useStored } from '../lib/remember';
import { PushHookDialog } from './git-actions';

const FIELD =
  'w-full rounded-md border border-line bg-card px-2.5 py-1.5 text-sm text-text read-only:bg-neutral-200 focus-visible:outline-2 focus-visible:outline-accent';

const formSchema = z.object({
  title: z.string(),
  description: z.string(),
  base: z.string(),
  asDraft: z.boolean(),
  labels: z.string(),
});
type Form = z.infer<typeof formSchema>;

/**
 * The form that opens a pull request for the Session's branch. The agent drafts the title and description; the
 * operator edits them, and what they wrote is kept until it opens or Cancel. The console pushes the branch and opens the pull request, so the agent never pushes.
 */
export function OpenPullRequestForm({
  sessionId,
  repoName,
  baseBranch,
  uncommittedFiles,
  host = GitHost.Github,
  onClose,
}: {
  sessionId: string;
  repoName: string;
  baseBranch: string;
  uncommittedFiles: number;
  /** The Repo's Git host: GitLab's form says merge request. */
  host?: GitHost;
  onClose: () => void;
}) {
  const noun = changeRequestNoun(host);
  const draft = useDraftPullRequest(sessionId);
  const open = useOpenPullRequest(sessionId);
  const [kept, setKept] = useStored<Form | null>(
    `workspace.pull-request.${sessionId}`,
    formSchema.nullable(),
    null,
    'typing',
  );
  // The agent's text is not stored: the next opening asks for it again, unless the operator changed the form.
  const [drafted, setDrafted] = useState<Partial<Form>>({});
  const blank: Form = { title: '', description: '', base: baseBranch, asDraft: false, labels: '', ...drafted };
  const { title, description, base, asDraft, labels } = kept ?? blank;
  const change = (next: Partial<Form>) => setKept((now) => ({ ...(now ?? blank), ...next }));
  // The push runs the Repo's pre-push hook, which the operator approves first.
  const [hookOpen, setHookOpen] = useState(false);
  const asked = useRef(false);
  const { mutate: ask } = draft;
  // One draft turn per opening of the form, and none when it opens with words the operator left in it.
  const [reopened] = useState(kept !== null && (kept.title.trim() !== '' || kept.description.trim() !== ''));
  // biome-ignore lint/correctness/useExhaustiveDependencies: asks once
  useEffect(() => {
    if (asked.current || reopened) return;
    asked.current = true;
    ask(baseBranch, {
      onSuccess: (written) => {
        const words = { title: written.title ?? '', description: written.description ?? '' };
        setDrafted(words);
        // The form changed while the agent wrote: its text fills only what the operator left empty.
        setKept(
          (now) =>
            now && {
              ...now,
              title: now.title.trim() === '' ? words.title : now.title,
              description: now.description.trim() === '' ? words.description : now.description,
            },
        );
      },
    });
  }, [ask, baseBranch]);

  // The form is read-only from the first render until the draft ends, so a typed word is never overwritten by it.
  const drafting = !reopened && (draft.isIdle || draft.isPending);
  const error = open.error ?? draft.error;
  const confirm = () => {
    const named = [...new Set(labels.split(',').map((one) => one.trim()))].filter(Boolean);
    void open
      .mutateAsync({
        title,
        description,
        base_branch: base,
        ...(asDraft ? { draft: true } : {}),
        ...(named.length > 0 ? { labels: named } : {}),
      })
      .then(
        () => {
          setKept(null);
          onClose();
        },
        () => {}, // The form shows the error.
      );
  };
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const box = dialog.current;
    if (!box || box.open) return;
    box.showModal();
    return () => box.close();
  }, []);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes a modal dialog natively; the click is the backdrop
    <dialog
      data-slot="dialog"
      ref={dialog}
      aria-labelledby="open-pr-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!open.isPending) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !open.isPending) onClose();
      }}
      className="m-auto w-[min(640px,calc(100vw-32px))] rounded-2xl border border-line bg-card p-0 text-text shadow-2xl backdrop:bg-scrim/35"
    >
      <form
        aria-label={`Open ${noun.long}`}
        className="flex flex-col gap-3 px-6 pt-5 pb-4"
        onSubmit={(event) => {
          event.preventDefault();
          confirm();
        }}
      >
        <h2 id="open-pr-title" className="m-0 font-heading text-lg">
          Open {noun.long}
        </h2>
        <p className="m-0 text-sm text-neutral-700">
          The console pushes the branch to origin and opens the {noun.long} on the Git host. The agent drafted the text;
          edit it first.
        </p>
        <label className="flex flex-col gap-1 text-xs text-neutral-700">
          Title
          <input
            className={FIELD}
            value={title}
            readOnly={drafting}
            placeholder={drafting ? 'Reading the commits…' : 'Title'}
            onChange={(event) => change({ title: event.target.value })}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-neutral-700">
          Description
          <textarea
            className={`${FIELD} min-h-32 resize-y font-mono`}
            value={description}
            readOnly={drafting}
            placeholder={drafting ? 'Reading the commits…' : 'Description'}
            onChange={(event) => change({ description: event.target.value })}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-neutral-700">
          Base branch
          <input
            className={`${FIELD} max-w-80 font-mono`}
            value={base}
            onChange={(event) => change({ base: event.target.value })}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-neutral-700">
          Labels
          <input
            className={`${FIELD} max-w-80`}
            value={labels}
            placeholder="Comma between labels"
            onChange={(event) => change({ labels: event.target.value })}
          />
        </label>
        <label className="flex w-max cursor-pointer items-center gap-2 text-xs text-text">
          <Checkbox checked={asDraft} onChange={(on) => change({ asDraft: on })} />
          Open as a draft
        </label>
        {uncommittedFiles > 0 && (
          <p className="m-0 text-xs text-neutral-700">
            {uncommittedFiles} {uncommittedFiles === 1 ? 'file has' : 'files have'} changes that are not committed. The{' '}
            {noun.long} leaves them out.
          </p>
        )}
        {error && (
          <p role="alert" className="m-0 text-xs text-accent-700">
            {error instanceof Error ? error.message : `The ${noun.long} did not open.`}{' '}
            {error instanceof ApiError && error.code === ErrorCode.ConnectorNotConnected && (
              <Link to="/integrations" className="text-accent-700 underline">
                Connect it in Integrations
              </Link>
            )}
            {error instanceof ApiError && error.code === ErrorCode.PushHooksUnapproved && (
              <button
                type="button"
                className="cursor-pointer border-0 bg-transparent p-0 text-xs text-accent-700 underline"
                onClick={() => setHookOpen(true)}
              >
                Review the hook
              </button>
            )}
          </p>
        )}
        <div className="flex items-center justify-end gap-2 border-t border-line pt-3">
          {drafting && (
            <span className="mr-auto flex items-center gap-1.5 text-xs text-neutral-700">
              <Spinner /> The agent is drafting
            </span>
          )}
          <Button
            className="px-3 py-1.5 text-xs"
            disabled={open.isPending}
            onClick={() => {
              setKept(null);
              onClose();
            }}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            className="px-3 py-1.5 text-xs"
            disabled={drafting || open.isPending || title.trim() === '' || base.trim() === ''}
            title={`Push the branch to origin and open the ${noun.long} on the Git host`}
          >
            {open.isPending ? (
              <>
                <Spinner /> Opening…
              </>
            ) : (
              `Open ${noun.long}`
            )}
          </Button>
        </div>
      </form>
      {hookOpen && (
        <PushHookDialog
          sessionId={sessionId}
          repoId={null}
          repoName={repoName}
          action="Open pull request"
          onApproved={() => {
            setHookOpen(false);
            confirm();
          }}
          onClose={() => setHookOpen(false)}
        />
      )}
    </dialog>
  );
}
