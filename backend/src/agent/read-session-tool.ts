import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { ReadSessionAnswer, ReadSessionInput } from './handoff';

/**
 * The console's tool that reads a Session's conversation: the run's own (docs/specs/composer-and-conversation.md), or another
 * the operator linked in a message, such as a side chat (docs/specs/composer-and-conversation.md).
 */
export const READ_SESSION_TOOL = 'read_session';

/** Who reads a Session's conversation for the tool: the runtime, which holds every store's turns. */
export type SessionReader = { read(sessionId: string, input: ReadSessionInput): Promise<ReadSessionAnswer> };

export const readSessionInputSchema = z.object({
  session_id: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Another Session to read, by the id in a Session link such as [@Its title](session:<id>); leave out to read this Session.',
    ),
  item_id: z.string().min(1).optional().describe('One item to read, by its id from a handoff or an earlier page.'),
  after: z.string().min(1).optional().describe('List the items after this id; leave out to start at the oldest.'),
  limit: z.number().int().min(1).max(100).optional().describe('How many items a page lists, 1 to 100; 20 by default.'),
  max_chars: z
    .number()
    .int()
    .min(1)
    .max(20_000)
    .optional()
    .describe("Cut each item's text at this many characters, at most 20,000; 4,000 by default."),
  text_offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Start each item's text here: the next_text_offset a cut item gave."),
});

/**
 * `read_session`: the Session's conversation as its page shows it, every agent's turns in time order, an item at a time
 * or a page at a time. A handoff names the items it left out, and the agent reads them here.
 */
export function readSessionTool(reader: SessionReader, sessionId: string) {
  return tool(
    READ_SESSION_TOOL,
    "Reads this Session's earlier conversation, or another Session's, every agent's turns in time order, as the Session page shows them. With no arguments it lists this Session's items from the oldest, each with its id, role, kind and text. Give session_id to read another Session, such as one the operator linked as [@title](session:<id>) or the Session a side chat asks beside; item_id to read one item, such as one a handoff left out; after to page on; text_offset to continue a long item from its next_text_offset. Read only what the request needs.",
    readSessionInputSchema.shape,
    async ({ session_id, ...input }) => {
      try {
        const answer = await reader.read(session_id ?? sessionId, input);
        return { content: [{ type: 'text' as const, text: JSON.stringify(answer) }] };
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        return { content: [{ type: 'text' as const, text: `Could not read that Session: ${why}` }], isError: true };
      }
    },
  );
}
