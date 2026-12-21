import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { ReadSessionAnswer, ReadSessionInput } from './handoff';

/** The console's tool that reads the run's own Session's conversation (docs/specs/handoff-token-budget.md). */
export const READ_SESSION_TOOL = 'read_session';

/** Who reads a Session's conversation for the tool: the runtime, which holds every store's turns. */
export type SessionReader = { read(sessionId: string, input: ReadSessionInput): Promise<ReadSessionAnswer> };

export const readSessionInputSchema = z.object({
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
    "Reads this Session's earlier conversation, every agent's turns in time order, as the Session page shows them. With no arguments it lists items from the oldest, each with its id, role, kind and text. Give item_id to read one item, such as one a handoff left out; after to page on; text_offset to continue a long item from its next_text_offset. Read only what the request needs.",
    readSessionInputSchema.shape,
    async (input) => {
      const answer = await reader.read(sessionId, input);
      return { content: [{ type: 'text' as const, text: JSON.stringify(answer) }] };
    },
  );
}
