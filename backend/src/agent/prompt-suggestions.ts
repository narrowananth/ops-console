import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { PromptSuggestion } from '@ops-console/shared';
import { WsHub } from '../common/ws-hub';
import { TextGenerationService } from '../text-generation/text-generation.service';
import { AgentRuntimeSettings } from './agent-runtime-settings';
import { conversationText } from './conversation-text';
import { isOperatorChat } from './runs';
import { AgentRuntime } from './runtime';
import type { SessionRow } from './sessions.service';

/**
 * Prompt suggestions (t3code's `promptSuggestionsEnabled`): after a turn the operator started ends well, the text
 * generator that writes the Session's titles predicts the next message, and the composer offers it. Kept in memory
 * per Session, for the turn that produced it; the next turn makes it stale.
 */
@Injectable()
export class PromptSuggestions implements OnModuleDestroy {
  private readonly logger = new Logger(PromptSuggestions.name);
  private readonly latest = new Map<string, PromptSuggestion>();
  /** Set as the daemon stops: a suggestion still being written reads nothing from the database it closes. */
  private stopped = false;

  constructor(
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
    @Inject(AgentRuntimeSettings) private readonly settings: AgentRuntimeSettings,
    @Inject(TextGenerationService) private readonly textGeneration: TextGenerationService,
    @Inject(WsHub) private readonly hub: WsHub,
  ) {
    runtime.afterRuns((session, done, run) => {
      if (!done || !isOperatorChat(run)) return;
      void this.suggest(session).catch((error: unknown) => {
        if (this.stopped) return;
        this.logger.warn(
          `No prompt suggestion for Session ${session.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    });
  }

  onModuleDestroy(): void {
    this.stopped = true;
  }

  /** The suggestion after the Session's last finished turn; null when there is none. */
  get(sessionId: string): PromptSuggestion | null {
    return this.latest.get(sessionId) ?? null;
  }

  /** Writes and publishes a suggestion after the Session's last turn, unless the setting is off. */
  async suggest(session: SessionRow): Promise<PromptSuggestion | null> {
    this.latest.delete(session.id);
    if (this.stopped || !this.settings.read().prompt_suggestions || session.sideChatOf !== null) return null;
    const messages = conversationText(await this.runtime.messages(session.id));
    const text = await this.textGeneration.promptSuggestion(messages, session.repoId).catch(() => null);
    if (text === null || this.stopped) return null;
    const suggestion = { at: new Date().toISOString(), text };
    this.latest.set(session.id, suggestion);
    this.hub.publish({
      event: 'session.prompt_suggested',
      at: new Date().toISOString(),
      data: { session_id: session.id, ...suggestion },
    });
    return suggestion;
  }
}
