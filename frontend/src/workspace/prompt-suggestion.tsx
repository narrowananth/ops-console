import { AGENT_RUNTIME_DEFAULTS, type Message } from '@ops-console/shared';
import { useSyncExternalStore } from 'react';
import { useAgentSettings, usePromptSuggestion } from '../lib/queries';

/** Suggestions the operator dismissed, by Session and when each was written; kept while the page lives. */
let dismissed: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const keyOf = (sessionId: string, at: string) => `${sessionId}\u0000${at}`;

/**
 * Prompt suggestions (Settings › Text generation): the next message predicted after the Session's last turn, offered
 * while `open` (the box empty, the agent not working) and no message of the operator's is newer than it, until they
 * dismiss it.
 */
export function useOfferedSuggestion(
  sessionId: string,
  messages: Message[],
  open: boolean,
): { text: string; dismiss: () => void } | null {
  const settings = useAgentSettings();
  const on = (settings.data?.data.agent_runtime ?? AGENT_RUNTIME_DEFAULTS).prompt_suggestions;
  const suggestion = usePromptSuggestion(sessionId, on).data ?? null;
  const gone = useSyncExternalStore(subscribe, () => dismissed);
  if (!on || !open || suggestion === null) return null;
  const lastAsked = messages.findLast((message) => message.role === 'user')?.created_at;
  if (lastAsked !== undefined && lastAsked > suggestion.at) return null;
  const key = keyOf(sessionId, suggestion.at);
  if (gone.has(key)) return null;
  return {
    text: suggestion.text,
    dismiss: () => {
      dismissed = new Set(dismissed).add(key);
      for (const listener of listeners) listener();
    },
  };
}

/** Above the empty composer: the suggested next message, which a click or Tab puts in the box, and × to dismiss it. */
export function SuggestionChip({
  text,
  onAccept,
  onDismiss,
}: {
  text: string;
  onAccept: () => void;
  onDismiss: () => void;
}) {
  return (
    <div data-prompt-suggestion className="flex items-center gap-1.5 self-start">
      <button
        type="button"
        aria-label={`Suggested next message: ${text}`}
        title="Tab puts it in the box; edit it before you send"
        onClick={onAccept}
        className="flex max-w-[min(640px,80vw)] cursor-pointer items-center gap-2 rounded-full border border-accent-200 bg-accent-100 px-3 py-1 text-left text-xs text-accent-900 hover:border-accent-300"
      >
        <span className="flex-none font-semibold">Suggested</span>
        <span className="min-w-0 truncate">{text}</span>
        <kbd className="flex-none rounded border border-accent-200 bg-card px-1 font-mono text-[10px] text-neutral-700">
          Tab
        </kbd>
      </button>
      <button
        type="button"
        aria-label="Dismiss the suggestion"
        title="Dismiss (Escape)"
        onClick={onDismiss}
        className="cursor-pointer rounded-full border-0 bg-transparent px-1.5 text-sm text-neutral-600 hover:text-text"
      >
        ×
      </button>
    </div>
  );
}
