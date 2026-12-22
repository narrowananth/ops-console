import { z } from 'zod';

/**
 * Idle compaction (t3code's "Compact idle threads"): `before_cache_expires` compacts an idle Claude Code conversation
 * over `IDLE_COMPACTION_MIN_TOKENS` two minutes before its prompt cache expires, so the next message does not pay to
 * cache the whole conversation again; `off` leaves it to `/compact` and Claude Code's own auto-compact.
 */
export enum IdleCompaction {
  Off = 'off',
  BeforeCacheExpires = 'before_cache_expires',
}

/** Idle compaction leaves a conversation under this many tokens alone. */
export const IDLE_COMPACTION_MIN_TOKENS = 200_000;

/** The bounds of the Auto-compact window, in tokens (Claude Code's `autoCompactWindow`). */
export const AUTO_COMPACT_MIN = 100_000;
export const AUTO_COMPACT_MAX = 1_000_000;

/** `PATCH /settings` key `agent_runtime`: how runs recover from limits, compact and suggest a next message. */
export const agentRuntimeSettingSchema = z.object({
  /** A run every account's usage limit stopped starts again a minute after the reset (Resume at reset). */
  auto_resume_limited: z.boolean(),
  idle_compaction: z.enum(IdleCompaction),
  /**
   * Background compaction: once a Claude Code conversation reaches 65% of the point where it compacts, a compacted copy
   * is prepared beside it, and the run that would compact starts on the copy instead.
   */
  background_compaction: z.boolean(),
  /** Claude Code compacts after this many tokens; null keeps Claude Code's own window for the model. */
  auto_compact_window: z
    .number()
    .int()
    .min(AUTO_COMPACT_MIN, 'at least 100,000 tokens')
    .max(AUTO_COMPACT_MAX, 'at most 1,000,000 tokens')
    .nullable(),
  /** Prompt suggestions: the empty composer offers the next message the agent predicts, Tab to take it. */
  prompt_suggestions: z.boolean(),
});

export type AgentRuntimeSetting = z.infer<typeof agentRuntimeSettingSchema>;

export const AGENT_RUNTIME_SETTING = 'agent_runtime';

export const AGENT_RUNTIME_DEFAULTS: AgentRuntimeSetting = {
  auto_resume_limited: true,
  idle_compaction: IdleCompaction.Off,
  background_compaction: false,
  auto_compact_window: null,
  prompt_suggestions: true,
};

/**
 * `GET /sessions/:id/prompt-suggestion`: the next message predicted after the Session's last turn, written `at`. The
 * composer offers it while the box is empty and no message of the operator's is newer.
 */
export const promptSuggestionSchema = z.object({ at: z.string(), text: z.string() });
export type PromptSuggestion = z.infer<typeof promptSuggestionSchema>;
