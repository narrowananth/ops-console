import { type ReactNode, useState } from 'react';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { useRunQueue } from '../lib/queries';

/**
 * Delete for a Session's queued message, wherever it shows: the button the page draws, and the question it opens. A
 * deleted message is not sent and does not come back into the box. The question goes with the note when the message
 * leaves, as when it was sent while the question was open.
 */
export function DeleteQueued({
  sessionId,
  messageId,
  button,
}: {
  sessionId: string;
  /** The Queued message to delete. */
  messageId: string;
  /** Draws the page's own button; `open` asks. */
  button: (open: () => void) => ReactNode;
}) {
  const queue = useRunQueue(sessionId);
  const [asking, setAsking] = useState(false);
  const close = () => {
    queue.takeBack.reset();
    setAsking(false);
  };
  return (
    <>
      {button(() => setAsking(true))}
      {asking && (
        <ConfirmDialog
          title="Delete the queued message?"
          action="Delete"
          pending={queue.takeBack.isPending}
          error={queue.takeBack.error?.message ?? null}
          onConfirm={() => queue.takeBack.mutate(messageId, { onSuccess: close })}
          onCancel={close}
        >
          It will not be sent, and it does not come back into the box. What you have typed since stays.
        </ConfirmDialog>
      )}
    </>
  );
}
