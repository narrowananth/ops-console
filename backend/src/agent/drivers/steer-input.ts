import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';

const userMessage = (text: string, uuid: ReturnType<typeof crypto.randomUUID>): SDKUserMessage => ({
  type: 'user',
  message: { role: 'user', content: text },
  parent_tool_use_id: null,
  uuid,
});

/** The client uuids of the user messages a Claude Code frame says its turn has read. */
function echoedUuids(message: SDKMessage): string[] {
  const many = 'user_message_uuids' in message ? message.user_message_uuids : undefined;
  if (Array.isArray(many)) return many.filter((uuid): uuid is string => typeof uuid === 'string');
  const one = 'user_message_uuid' in message ? message.user_message_uuid : undefined;
  return typeof one === 'string' ? [one] : [];
}

/**
 * Claude Code's streaming input for one attempt: the prompt, then each Steer with priority `next`, which Claude Code
 * reads at its next step. It stays open until `close`.
 */
export class SteerInput implements AsyncIterable<SDKUserMessage> {
  private readonly waiting: SDKUserMessage[];
  private wake: (() => void) | null = null;
  private closed = false;
  /** Steers sent that no frame has echoed yet, by uuid, oldest first. */
  private readonly unread = new Map<string, string>();

  constructor(prompt: string) {
    this.waiting = [userMessage(prompt, crypto.randomUUID())];
  }

  /** Sends a Steer; its uuid, which its transcript entry keeps, or null once the input has closed. */
  steer(text: string): string | null {
    if (this.closed) return null;
    const uuid = crypto.randomUUID();
    this.unread.set(uuid, text);
    this.waiting.push({ ...userMessage(text, uuid), priority: 'next' });
    this.wake?.();
    return uuid;
  }

  /**
   * Reads a frame from Claude Code: the steers it echoes are read. At a `result`, the input closes unless a steer is
   * still unread and the result echoed its turn's prompts, which says Claude Code answers the steer as its next turn
   * (t3code's held result). A result with no echoes cannot say so, and closes it.
   */
  see(message: SDKMessage): void {
    const echoed = echoedUuids(message);
    for (const uuid of echoed) this.unread.delete(uuid);
    if (message.type === 'result' && (this.unread.size === 0 || echoed.length === 0)) this.close();
  }

  /** Closes the input; the steers still unread, oldest first. */
  close(): string[] {
    this.closed = true;
    // Nothing more goes to Claude Code: a steer it never got is unread.
    this.waiting.length = 0;
    this.wake?.();
    return [...this.unread.values()];
  }

  async *[Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    while (true) {
      const next = this.waiting.shift();
      if (next) {
        yield next;
        continue;
      }
      if (this.closed) return;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
      this.wake = null;
    }
  }
}
