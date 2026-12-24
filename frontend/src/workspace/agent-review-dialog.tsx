import { useRef } from 'react';
import { z } from 'zod';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { useStored } from '../lib/remember';

/** Where the note for a pull request, as `<repo>#<n>`, is kept. */
export const reviewNoteKey = (pr: string) => `workspace.draft.${pr}.review-note`;

/**
 * The Review note dialog: an optional note that narrows the review. Start opens the Session with it; the note is kept
 * until the Session opens.
 */
export function AgentReviewDialog({
  pr,
  onStart,
  onCancel,
}: {
  /** The pull request the note is kept under, as `<repo>#<n>`. */
  pr: string;
  onStart: (note: string) => void;
  onCancel: () => void;
}) {
  const [note, setNote] = useStored(reviewNoteKey(pr), z.string(), '', 'typing');
  const start = () => onStart(note.trim());
  const field = useRef<HTMLTextAreaElement>(null);
  return (
    <ConfirmDialog title="Agent Review" action="Start" initialFocus={field} onConfirm={start} onCancel={onCancel}>
      <p className="m-0 mb-2">
        Optional. Tell the agent where to look or what to read first, such as a related pull request this one continues.
        This opens a Session where the agent follows the Review PR Trigger skill with your note.
      </p>
      <textarea
        ref={field}
        aria-label="Note for the agent"
        value={note}
        rows={4}
        placeholder="Example: continues #123; check the retry path and the migration"
        onChange={(event) => setNote(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) start();
        }}
        className="field-sizing-content max-h-[40vh] min-h-24 w-full resize-y overflow-y-auto rounded-md border border-divider bg-bg px-2.5 py-2 font-body text-[13px] leading-relaxed text-text outline-none focus:border-accent-400 focus:shadow-[0_0_0_3px_var(--color-accent-100)]"
      />
      <span title="⌘Enter or Ctrl+Enter starts the review." className="text-xs text-neutral-600">
        Markdown · ⌘↵ to start
      </span>
    </ConfirmDialog>
  );
}
