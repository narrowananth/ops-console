import { GoalStatus, type SessionGoal, sessionGoalSchema } from '@ops-console/shared';
import { z } from 'zod';

/** The Session's goal as its row keeps it; null with none, or one that no longer parses. */
export function goalOf(raw: string | null): SessionGoal | null {
  if (raw === null) return null;
  try {
    const parsed = sessionGoalSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** A goal as its row keeps it. */
export const goalRow = (goal: SessionGoal | null): string | null => (goal === null ? null : JSON.stringify(goal));

const goal = (objective: string, status: GoalStatus, more: Partial<SessionGoal> = {}): SessionGoal => ({
  objective,
  status,
  tokens_used: null,
  token_budget: null,
  time_used_seconds: null,
  checks: null,
  last_check: null,
  ...more,
});

// Claude Code reports `/goal` only in its replies: the command's output names the goal, and the Stop hook that checks it
// at each turn's end says what is missing (t3code `nextClaudeGoal`).
const GOAL_SET = 'Goal set: ';
const GOAL_ACTIVE = /^Goal active: ([\s\S]+?) \((?:not yet evaluated|(\d+) turns?)\)/;
const STOP_HOOK = 'Stop hook feedback:\n';

const contentSchema = z.union([z.string(), z.array(z.looseObject({ type: z.string(), text: z.string().optional() }))]);
const textOf = (content: unknown): string => {
  const parsed = contentSchema.safeParse(content);
  if (!parsed.success) return '';
  return typeof parsed.data === 'string'
    ? parsed.data
    : parsed.data.flatMap((block) => (block.type === 'text' && block.text !== undefined ? [block.text] : [])).join('');
};

const claudeMessageSchema = z.looseObject({
  type: z.string(),
  subtype: z.string().optional(),
  content: z.unknown().optional(),
  parent_tool_use_id: z.string().nullable().optional(),
  isSynthetic: z.boolean().optional(),
  message: z.looseObject({ model: z.string().optional(), content: z.unknown().optional() }).optional(),
});

/**
 * The goal after one of Claude Code's messages: the new goal, null once it is cleared, or undefined when the message
 * says nothing of it. A synthetic reply sets, clears or reports it; a Stop hook's feedback counts a check.
 */
export function nextClaudeGoal(current: SessionGoal | null, raw: unknown): SessionGoal | null | undefined {
  const parsed = claudeMessageSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const message = parsed.data;
  // Claude Code drops a goal on a context-limit, sign-in or billing failure and says so only here.
  if (
    message.type === 'system' &&
    message.subtype === 'informational' &&
    typeof message.content === 'string' &&
    message.content.startsWith('Goal cleared after an unrecoverable error (')
  ) {
    return null;
  }
  if (message.type === 'assistant') {
    if (message.parent_tool_use_id || message.message?.model !== '<synthetic>') return undefined;
    const text = textOf(message.message.content).trim();
    if (text.startsWith(GOAL_SET)) {
      const objective = text.slice(GOAL_SET.length).trim();
      return objective === '' ? undefined : goal(objective, GoalStatus.Active, { checks: 0 });
    }
    if (text.startsWith('Goal cleared: ') || text.startsWith('No goal set')) return null;
    const active = GOAL_ACTIVE.exec(text);
    if (active?.[1] === undefined) return undefined;
    const checks = Number(active[2] ?? 0);
    return current?.objective === active[1]
      ? { ...current, status: GoalStatus.Active, checks }
      : goal(active[1], GoalStatus.Active, { checks });
  }
  if (current === null || message.type !== 'user' || message.parent_tool_use_id || message.isSynthetic !== true) {
    return undefined;
  }
  const said = textOf(message.message?.content);
  if (!said.startsWith(STOP_HOOK)) return undefined;
  const feedback = said.slice(STOP_HOOK.length);
  const prefix = `[${current.objective}]: `;
  if (!feedback.startsWith(prefix)) return undefined;
  return {
    ...current,
    status: GoalStatus.Active,
    checks: (current.checks ?? 0) + 1,
    last_check: feedback.slice(prefix.length).trim(),
  };
}

/** Whether a synthetic reply of Claude Code only acknowledges a goal change, which the goal row shows instead. */
export function isGoalAcknowledgement(raw: unknown): boolean {
  const parsed = claudeMessageSchema.safeParse(raw);
  if (!parsed.success || parsed.data.type !== 'assistant' || parsed.data.message?.model !== '<synthetic>') return false;
  const text = textOf(parsed.data.message.content).trim();
  return text.startsWith(GOAL_SET) || text.startsWith('Goal cleared: ');
}

const CODEX_STATUSES: Record<string, GoalStatus> = {
  active: GoalStatus.Active,
  paused: GoalStatus.Paused,
  blocked: GoalStatus.Blocked,
  usageLimited: GoalStatus.UsageLimited,
  budgetLimited: GoalStatus.BudgetLimited,
  complete: GoalStatus.Complete,
};

export const codexGoalSchema = z.looseObject({
  objective: z.string(),
  status: z.string(),
  tokensUsed: z.number().optional(),
  tokenBudget: z.number().nullable().optional(),
  timeUsedSeconds: z.number().optional(),
});

/** Codex's `ThreadGoal` as the Session keeps it; null for one with no objective. */
export function goalFromCodex(raw: z.infer<typeof codexGoalSchema>): SessionGoal | null {
  const objective = raw.objective.trim();
  if (objective === '') return null;
  return goal(objective, CODEX_STATUSES[raw.status] ?? GoalStatus.Active, {
    tokens_used: Math.max(0, Math.round(raw.tokensUsed ?? 0)),
    token_budget: raw.tokenBudget ?? null,
    time_used_seconds: Math.max(0, Math.round(raw.timeUsedSeconds ?? 0)),
  });
}
