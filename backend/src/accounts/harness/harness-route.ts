import type { Agent, AgentModel } from '@ops-console/shared';
import type { ProviderTokens } from '../sign-in/provider-sign-in';
import type { UsageReading } from '../usage-source';
import type { AnthropicEvent, Json } from './anthropic';

/** Why a provider would not serve a request on an account. */
export type RouteFailure =
  /** The account is at a rate or usage limit until `until` (epoch ms): the request moves to the next account. */
  | { kind: 'limited'; until: number; reason: string }
  /**
   * The provider refused the account's sign-in: the relay skips the account, as it skips a refused Claude account.
   * `stale`: the access token may only have run out, so the relay refreshes it once and tries the account again first.
   */
  | { kind: 'refused'; reason: string; stale?: boolean }
  /** Anything else: Claude Code reads it as the API error it is, with its status. */
  | { kind: 'other'; status: number; reason: string };

/** The provider's answer to one Messages request. */
export type RouteAnswer =
  | {
      ok: true;
      /** The answer as Anthropic's streamed Messages events, translated as the provider's chunks arrive. */
      events: AsyncIterable<AnthropicEvent>;
      /** The account's usage windows as the provider's answer states them; `null` for a provider that names none. */
      windows: Omit<UsageReading, 'email'> | null;
    }
  | { ok: false; failure: RouteFailure };

/**
 * How the Console relay reaches one harness agent's provider (ADR 0012): each Messages request Claude Code sends for a
 * run of the agent goes on the account's own sign-in, translated to the provider's API, and the answer comes back as
 * Anthropic's. One route per harness agent; the relay picks the account and moves between accounts.
 */
export interface HarnessRoute {
  readonly agent: Agent;
  /** The model Claude Code's small, fast requests (titles, summaries, its Haiku alias) go to. */
  readonly smallModel: string;
  /** One Messages request, `request` as Claude Code sent it, on the account's `tokens`. */
  messages(request: Json, tokens: ProviderTokens, signal: AbortSignal): Promise<RouteAnswer>;
  /** Claude Code's `count_tokens` for `request`. */
  countTokens(request: Json): number;
  /** The models the account may run, from the provider's own list. Throws when the provider does not answer. */
  models(tokens: ProviderTokens, signal: AbortSignal): Promise<AgentModel[]>;
  /**
   * The account's usage windows read outside any run, for a provider that names them (Antigravity's quota); null when
   * it names none. Throws when the provider does not answer.
   */
  limits?(tokens: ProviderTokens, signal: AbortSignal): Promise<Omit<UsageReading, 'email'> | null>;
}

/** A provider that names no wait for a rate limit is tried again after this long. */
export const DEFAULT_LIMIT_MS = 60_000;

/** When a rate limit lifts, from `Retry-After` (seconds or an HTTP date); `DEFAULT_LIMIT_MS` from now when absent. */
export function retryAfter(header: string | null, now: number): number {
  if (header !== null && header.trim() !== '') {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return now + seconds * 1000;
    const at = Date.parse(header);
    if (Number.isFinite(at) && at > now) return at;
  }
  return now + DEFAULT_LIMIT_MS;
}
