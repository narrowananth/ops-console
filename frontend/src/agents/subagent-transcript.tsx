import type { Subagent } from '@ops-console/shared';
import { useEffect, useRef } from 'react';
import { Button, Spinner } from '../components/ui/button';
import { copyConversation } from '../components/ui/markdown-copy';
import { useSubagentMessages } from '../lib/queries';
import { isRunning } from './subagent-look';
import { MessageView } from './transcript';

const NO_FILES: never[] = [];
const ignore = () => {};

/**
 * One subagent's own conversation: the task it was given, what it did and what it handed back, read only. A modal over
 * the Session; Escape, Close and a click on the dimmed page close it.
 */
export function SubagentTranscript({
  sessionId,
  subagent,
  onClose,
}: {
  sessionId: string;
  subagent: Subagent;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const messages = useSubagentMessages(sessionId, subagent.id, isRunning(subagent));

  useEffect(() => {
    const box = dialog.current;
    if (!box || box.open) return;
    box.showModal();
    return () => box.close();
  }, []);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes a modal dialog natively; the click is the backdrop
    <dialog
      ref={dialog}
      aria-label={`Subagent ${subagent.description}`}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="m-auto flex h-[min(720px,calc(100vh-48px))] w-[min(860px,calc(100vw-32px))] flex-col rounded-xl border border-line bg-card p-0 text-text shadow-2xl backdrop:bg-scrim/35"
    >
      <header className="flex items-center gap-3 border-b border-line px-5 py-3">
        <span className="flex min-w-0 flex-1 flex-col">
          <b className="truncate text-sm">{subagent.description}</b>
          <span className="text-xs text-neutral-700">
            {[subagent.type, subagent.model].filter(Boolean).join(' · ') || 'Subagent'}
          </span>
        </span>
        <Button className="px-3 py-1.5 text-xs" onClick={onClose}>
          Close
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto py-3">
        {messages.isPending ? (
          <p className="flex items-center gap-2 px-5 text-sm text-neutral-700">
            <Spinner /> Reading its transcript…
          </p>
        ) : messages.isError ? (
          <p className="px-5 text-sm text-neutral-700">Could not read its transcript: {messages.error.message}</p>
        ) : messages.data.length === 0 ? (
          <p className="px-5 text-sm text-neutral-700">It has said nothing yet.</p>
        ) : (
          <ul
            aria-label="Subagent transcript"
            onCopy={copyConversation}
            className="m-0 flex list-none flex-col gap-3 p-0"
          >
            {messages.data.map((message) => (
              <MessageView
                key={message.id}
                message={message}
                sessionId={sessionId}
                files={NO_FILES}
                editable={false}
                readOnly
                onEdit={ignore}
                onDelete={ignore}
              />
            ))}
          </ul>
        )}
      </div>
    </dialog>
  );
}
