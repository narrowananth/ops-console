import type { SessionRow } from './sessions.service';

/** What a message the console handled itself answers with: the message's id, and the side chat `/side` started. */
export type Intercepted = { message_id: string; side_chat_id?: string };

/**
 * Returns what it did when it handled the message itself; the message then starts no run in its Session. `queuedAt` is
 * when the operator sent a message that waited in the queue; null for one sent now.
 */
export type MessageInterceptor = (session: SessionRow, text: string, queuedAt: string | null) => Intercepted | null;

/**
 * Lets a kind's spec, and the console's own slash commands (`/side`, `/goal`, `/compact`, `/clear`), act on an operator
 * message before it reaches the agent.
 */
export class MessageInterceptors {
  private readonly all: MessageInterceptor[] = [];

  register(interceptor: MessageInterceptor): void {
    this.all.push(interceptor);
  }

  /** A command or a confirm word is the operator's to give, so a message the console or an agent wrote is left alone. */
  handle(session: SessionRow, text: string, byOperator: boolean, queuedAt: string | null): Intercepted | null {
    if (!byOperator) return null;
    for (const interceptor of this.all) {
      const done = interceptor(session, text, queuedAt);
      if (done !== null) return done;
    }
    return null;
  }
}
