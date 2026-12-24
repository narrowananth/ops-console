import { PencilIcon, TerminalIcon } from '../components/ui/icons';
import { type Cite, citeLabel, removeCite, updateCite, useCiteNote } from './cites';
import { CHIP_CLASS } from './mentions';

/** Scrolls the conversation to the reply a cite came from and marks it for a moment. */
export function showCiteSource(messageId: string): boolean {
  const reply = document.querySelector<HTMLElement>(`li[data-message-id="${CSS.escape(messageId)}"]`);
  if (reply === null) return false;
  reply.scrollIntoView({ block: 'center', behavior: 'smooth' });
  reply.animate([{ backgroundColor: 'var(--color-accent-100)' }, { backgroundColor: 'transparent' }], {
    duration: 1200,
    easing: 'ease-out',
  });
  return true;
}

/**
 * The passages cited from agent replies, as chips above the box (t3code's Cite): the chip goes to its source, the pencil
 * adds or edits a comment, and × drops it. They go with the next message, before the operator's words.
 */
export function CiteChips({ sessionId, cites }: { sessionId: string; cites: Cite[] }) {
  const [note, setNote] = useCiteNote(sessionId);
  const open = cites.find((one) => one.id === note?.id) ?? null;
  const comment = note?.comment ?? '';
  const save = () => {
    if (open) updateCite(sessionId, open.id, comment.trim());
    setNote(null);
  };
  return (
    <div className="mb-1.5 flex flex-col gap-1.5">
      <ul aria-label="Cited passages" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
        {cites.map((cite) => (
          <li
            key={cite.id}
            data-cite={cite.id}
            title={`${cite.text}${cite.comment ? `\n\n${cite.comment}` : ''}`}
            className={`${CHIP_CLASS.file} align-middle`}
          >
            {cite.message_id === null ? (
              // Terminal lines: the chip names the terminal; the lines show in its tip.
              <span className="flex min-w-0 items-center gap-1 truncate [&>svg]:size-3 [&>svg]:flex-none">
                <TerminalIcon />
                {citeLabel(cite)}
                {cite.comment && <span className="ml-1 text-neutral-600">· {cite.comment}</span>}
              </span>
            ) : (
              <button
                type="button"
                aria-label={`Go to the cited passage ${citeLabel(cite)}`}
                onClick={() => cite.message_id !== null && showCiteSource(cite.message_id)}
                className="min-w-0 cursor-pointer truncate border-0 bg-transparent p-0 text-left text-inherit"
              >
                <span aria-hidden className="mr-1 text-neutral-600">
                  “
                </span>
                {citeLabel(cite)}
                {cite.comment && <span className="ml-1 text-neutral-600">· {cite.comment}</span>}
              </button>
            )}
            <button
              type="button"
              aria-label={cite.comment ? 'Edit the comment' : 'Add a comment'}
              title={cite.comment ? 'Edit the comment' : 'Add a comment'}
              onClick={() => {
                if (open?.id === cite.id) return;
                // One comment is open at a time: the one being written is saved as it stands.
                if (open) updateCite(sessionId, open.id, comment.trim());
                setNote({ id: cite.id, comment: cite.comment });
              }}
              className="ml-1 flex cursor-pointer items-center border-0 bg-transparent p-0 text-neutral-600 hover:text-text [&>svg]:size-3"
            >
              <PencilIcon />
            </button>
            <button
              type="button"
              aria-label={`Remove the cited passage ${citeLabel(cite)}`}
              onClick={() => removeCite(sessionId, cite.id)}
              className="ml-1 cursor-pointer border-0 bg-transparent p-0 text-neutral-600 hover:text-text"
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      {open && (
        <form
          aria-label="Comment on the cited passage"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
          className="flex flex-col gap-1.5 rounded-xl border border-line bg-card p-2"
        >
          <blockquote className="m-0 line-clamp-3 border-l-2 border-line pl-2 text-xs text-neutral-700">
            {open.text}
          </blockquote>
          <textarea
            // biome-ignore lint/a11y/noAutofocus: the pencil opens this to type in
            autoFocus
            aria-label="Comment"
            value={comment}
            placeholder="What about this passage?"
            onChange={(event) => setNote({ id: open.id, comment: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                setNote(null);
              } else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                save();
              }
            }}
            rows={2}
            className="w-full resize-y rounded-md border border-line bg-surface px-2 py-1 text-sm text-text outline-none focus:border-accent-400"
          />
          <span className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setNote(null)}
              className="cursor-pointer rounded-full border border-line bg-card px-3 py-1 text-xs text-text hover:bg-neutral-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="cursor-pointer rounded-full border-0 bg-accent px-3 py-1 text-xs text-on-fill hover:bg-accent-600"
            >
              Save
            </button>
          </span>
        </form>
      )}
    </div>
  );
}
