import { Controller, Get, Inject, Injectable, Query } from '@nestjs/common';
import { type Message, type MessageMatch, type MessageSearch, messageSearchQuerySchema } from '@ops-console/shared';
import { desc, isNull } from 'drizzle-orm';
import { parseInput } from '../common/errors';
import { mapLimit } from '../common/map-limit';
import { sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { maskSecrets } from '../secrets/secret-values';
import { AgentRuntime } from './runtime';

/** The most recently active Sessions whose transcripts a search reads. */
const SESSIONS_READ = 100;
/** Sessions a search returns, best first. */
const MATCH_LIMIT = 10;
/** Characters a snippet keeps before the match, and in all. */
const BEFORE = 40;
const SNIPPET = 160;

/** The words a message shows, its secrets masked: its text, steers, code, questions and plans, as the find bar reads them. */
function textOf(message: Message): string {
  const text = message.parts.map((part) => ('text' in part && typeof part.text === 'string' ? part.text : ''));
  return maskSecrets(text.join('\n'));
}

/** The match with some text around it, on one line. */
function snippetAt(text: string, at: number): string {
  const start = Math.max(0, at - BEFORE);
  const cut = text
    .slice(start, start + SNIPPET)
    .replace(/\s+/g, ' ')
    .trim();
  return `${start > 0 ? '…' : ''}${cut}${start + SNIPPET < text.length ? '…' : ''}`;
}

/**
 * The command palette's "In messages": Sessions whose messages hold the words of a query, any case. It reads the
 * transcripts of the 100 most recently active Sessions that are not archived; in each, the newest message the operator
 * wrote wins over the agent's.
 */
@Injectable()
export class MessageSearchService {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
  ) {}

  async search(q: string): Promise<MessageSearch> {
    const needle = q.toLowerCase();
    const ids = this.store.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(isNull(sessions.archivedAt))
      .orderBy(desc(sessions.lastActiveAt))
      .limit(SESSIONS_READ)
      .all()
      .map((row) => row.id);
    const found = await mapLimit(ids, 4, async (id): Promise<MessageMatch | null> => {
      let messages: Message[];
      try {
        messages = await this.runtime.messages(id);
      } catch {
        // A Session whose transcript cannot be read (none yet, a removed folder) has nothing to match.
        return null;
      }
      let agentMatch: MessageMatch | null = null;
      for (const message of messages.toReversed()) {
        const text = textOf(message);
        const at = text.toLowerCase().indexOf(needle);
        if (at < 0) continue;
        const match: MessageMatch = {
          session_id: id,
          message_id: message.id,
          source: message.role,
          snippet: snippetAt(text, at),
        };
        if (message.role === 'user') return match;
        agentMatch ??= match;
      }
      return agentMatch;
    });
    return { matches: found.filter((match) => match !== null).slice(0, MATCH_LIMIT) };
  }
}

@Controller('message-search')
export class MessageSearchController {
  constructor(@Inject(MessageSearchService) private readonly messages: MessageSearchService) {}

  @Get()
  async search(@Query() query: unknown): Promise<{ data: MessageSearch }> {
    return { data: await this.messages.search(parseInput(messageSearchQuerySchema, query, 'query').q) };
  }
}
