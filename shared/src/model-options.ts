import { z } from 'zod';
import { Agent, agentOf, Effort, type ModelCapabilities, type ModelOptions, modelIdSchema } from './agents';

export const NO_CAPABILITIES: ModelCapabilities = { fast: false, thinking: false, context_1m: false, ultracode: false };

/** Claude models with fast mode (t3code's manifest): Opus and Fable. */
const CLAUDE_FAST = /^claude-(opus|fable)-/;
/** Claude models with ultracode: Fable, Opus 5 and later, Sonnet 5.5 and later, Haiku 5.5. */
const CLAUDE_ULTRACODE = /^claude-(fable-|opus-5|sonnet-5-[5-9]|haiku-5-5)/;
/** Claude models whose 1M window is a choice (`[1m]`): the 4.6 models. Later ones always have it. */
const CLAUDE_CONTEXT_CHOICE = /^claude-(opus|sonnet)-4-6/;
/** Claude models that take no Ultrathink keyword in the prompt; their Ultrathink goes as the SDK's `max` effort. */
const NO_PROMPT_ULTRATHINK = /^claude-(opus-4-5|haiku-4-5)/;

/** The Model options `model` takes, from the console's own table. A provider's live list may add to it. */
export function capabilitiesOf(model: string): ModelCapabilities {
  const id = model.replace(/\[1m\]$/i, '');
  switch (agentOf(id)) {
    case Agent.Claude:
      return {
        fast: CLAUDE_FAST.test(id),
        thinking: true,
        context_1m: CLAUDE_CONTEXT_CHOICE.test(id),
        ultracode: CLAUDE_ULTRACODE.test(id),
      };
    case Agent.Codex:
      return { ...NO_CAPABILITIES, fast: true };
    default:
      return NO_CAPABILITIES;
  }
}

/** The options a run of `model` goes with: each one the model does not take is off, thinking on. */
export function effectiveOptions(options: ModelOptions, capabilities: ModelCapabilities): ModelOptions {
  return {
    fast: options.fast && capabilities.fast,
    thinking: capabilities.thinking ? options.thinking : true,
    context_1m: options.context_1m && capabilities.context_1m,
    ultracode: options.ultracode && capabilities.ultracode,
  };
}

/** What the Ultrathink keyword puts before a prompt (t3code `applyClaudePromptEffortPrefix`). */
export const ULTRATHINK_PREFIX = 'Ultrathink:\n';

/** Whether Ultrathink on `model` goes in the prompt as a keyword, with no SDK effort beside it. */
export const ultrathinkInPrompt = (model: string, effort: Effort): boolean =>
  effort === Effort.Ultrathink && agentOf(model) === Agent.Claude && !NO_PROMPT_ULTRATHINK.test(model);

/**
 * `prompt` with the Ultrathink keyword before it, for a model that takes it there. An empty prompt, a slash command and
 * one that already starts with it stay as they are.
 */
export function withUltrathink(prompt: string, model: string, effort: Effort): string {
  if (!ultrathinkInPrompt(model, effort)) return prompt;
  const trimmed = prompt.trimStart();
  if (trimmed === '' || trimmed.startsWith('/') || trimmed.startsWith(ULTRATHINK_PREFIX.trim())) return prompt;
  return `${ULTRATHINK_PREFIX}${prompt}`;
}

/** A transcript's prompt as the operator typed it: the Ultrathink keyword the console put before it taken off. */
export const withoutUltrathink = (prompt: string): string =>
  prompt.startsWith(ULTRATHINK_PREFIX) ? prompt.slice(ULTRATHINK_PREFIX.length) : prompt;

/**
 * `PATCH /settings` key `model_preferences` (t3code's favourite, hidden and ordered models): starred models list
 * first in the picker, hidden ones leave it, and `order` puts models in the operator's order, the rest after them.
 */
export const modelPreferencesSchema = z.object({
  favorites: z.array(modelIdSchema).max(200),
  hidden: z.array(modelIdSchema).max(500),
  order: z.array(modelIdSchema).max(500),
});

export type ModelPreferences = z.infer<typeof modelPreferencesSchema>;

export const MODEL_PREFERENCES = 'model_preferences';

export const NO_MODEL_PREFERENCES: ModelPreferences = { favorites: [], hidden: [], order: [] };

/**
 * `models` as the picker lists them: hidden ones out (the Session's own model stays), favourites first, then the
 * operator's order, then the rest in their own order.
 */
export function arrangeModels<T extends { value: string }>(
  models: T[],
  preferences: ModelPreferences,
  keep: string | null = null,
): T[] {
  const shown = models.filter((one) => one.value === keep || !preferences.hidden.includes(one.value));
  const rank = (one: T) => {
    const favorite = preferences.favorites.indexOf(one.value);
    if (favorite >= 0) return favorite;
    const ordered = preferences.order.indexOf(one.value);
    return ordered >= 0 ? 1000 + ordered : 100_000;
  };
  return shown
    .map((one, index) => ({ one, index }))
    .sort((a, b) => rank(a.one) - rank(b.one) || a.index - b.index)
    .map(({ one }) => one);
}
