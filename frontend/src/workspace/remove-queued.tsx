import type { ReactNode } from 'react';
import { useRunQueue } from '../lib/queries';

/**
 * Remove for a Session's queued message, wherever it shows. It goes at once, as in t3code: it is not sent and does not
 * come back into the box, and nothing asks first.
 */
export function RemoveQueued({
  sessionId,
  messageId,
  button,
}: {
  sessionId: string;
  /** The Queued message to remove. */
  messageId: string;
  /** Draws the page's own button; `remove` takes the message out, `pending` while it goes. */
  button: (remove: () => void, pending: boolean) => ReactNode;
}) {
  const queue = useRunQueue(sessionId);
  return (
    <>
      {button(() => queue.takeBack.mutate(messageId), queue.takeBack.isPending)}
      {queue.takeBack.isError && (
        <span role="alert" className="text-xs text-accent-700">
          {queue.takeBack.error.message}
        </span>
      )}
    </>
  );
}
