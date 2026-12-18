import { AGENT_NAME, Agent } from '@ops-console/shared';
import { AGENT_BRAND, BrandIcon } from './brand-icon';
import { BRANDS } from './brands';

/** The agent's name on a badge: short, as accounts of several agents share an email. */
export const AGENT_SHORT: Record<Agent, string> = {
  [Agent.Claude]: 'Claude Code',
  [Agent.Codex]: 'Codex',
  [Agent.Gemini]: 'Gemini',
  [Agent.Grok]: 'Grok',
  [Agent.DeepSeek]: 'DeepSeek',
  [Agent.Antigravity]: 'Antigravity',
  [Agent.Cursor]: 'Cursor',
};

/**
 * The agent an account belongs to, as a small pill after its email: the agent's mark and short name, tinted with its
 * brand colour over the theme's own surface, so it reads in light and dark alike.
 */
export function AgentBadge({ agent, compact = false }: { agent: Agent; compact?: boolean }) {
  const hex = BRANDS[AGENT_BRAND[agent]].hex;
  return (
    <span
      title={compact ? AGENT_NAME[agent] : undefined}
      className={`inline-flex flex-none items-center gap-1 rounded-full border py-px font-sans text-[11px] leading-4 font-semibold text-text ${compact ? 'px-0.5' : 'pr-1.5 pl-0.5'}`}
      style={{
        background: `color-mix(in oklab, ${hex} 12%, var(--color-card))`,
        borderColor: `color-mix(in oklab, ${hex} 40%, var(--color-line))`,
      }}
    >
      <span aria-hidden className="inline-flex">
        <BrandIcon brand={AGENT_BRAND[agent]} size="xxs" />
      </span>
      <span className={compact ? 'sr-only' : undefined}>{AGENT_SHORT[agent]}</span>
    </span>
  );
}

/** An account in a sentence or a picker that takes text only: `dev@example.com · Codex`. */
export const accountText = (account: { email: string | null; label: string; agent: Agent }): string =>
  `${account.email ?? account.label} · ${AGENT_SHORT[account.agent]}`;

/** An account as a line names it: its email, then its agent's badge; `compact`, the mark alone, for a narrow cell. */
export function AccountName({
  account,
  compact = false,
}: {
  account: { email: string | null; label: string; agent: Agent };
  compact?: boolean;
}) {
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-1.5">
      <span className="min-w-0 break-all">{account.email ?? account.label}</span>
      <AgentBadge agent={account.agent} compact={compact} />
    </span>
  );
}
