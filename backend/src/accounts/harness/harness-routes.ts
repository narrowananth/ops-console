import { Inject, Injectable, Optional } from '@nestjs/common';
import { Agent } from '@ops-console/shared';
import { SIGN_IN_ENDPOINTS, type SignInEndpointsByAgent } from '../sign-in/agent-sign-ins';
import type { SignInEndpoints } from '../sign-in/provider-sign-in';
import { antigravityRoute } from './antigravity-route';
import { type ChatgptRoute, chatgptRoute } from './chatgpt-route';
import { deepSeekRoute } from './deepseek-route';
import { geminiRoute } from './gemini-route';
import { grokRoute } from './grok-route';
import type { HarnessRoute } from './harness-route';

/**
 * The route of each harness agent, made from the endpoints its sign-in uses. A new harness agent is one entry here and
 * its place in `HARNESS_AGENTS`.
 */
const ROUTES: Partial<Record<Agent, (endpoints: SignInEndpoints | undefined) => HarnessRoute>> = {
  [Agent.Gemini]: geminiRoute,
  [Agent.Grok]: grokRoute,
  [Agent.DeepSeek]: deepSeekRoute,
  [Agent.Antigravity]: antigravityRoute,
  // Codex's models on Claude Code: a ChatGPT account through the Codex backend (docs/specs/relay-shared-accounts.md).
  [Agent.Codex]: chatgptRoute,
};

/** The route of each harness agent; its provider's address is the one its sign-in uses. */
@Injectable()
export class HarnessRoutes {
  private readonly routes = new Map<Agent, HarnessRoute>();

  constructor(@Optional() @Inject(SIGN_IN_ENDPOINTS) endpoints: SignInEndpointsByAgent = {}) {
    for (const [agent, make] of Object.entries(ROUTES) as [Agent, (typeof ROUTES)[Agent]][]) {
      if (make) this.routes.set(agent, make(endpoints[agent]));
    }
  }

  /** The agent's route; `null` for an agent the relay reaches no other way (Claude's go to Anthropic, Cursor's nowhere). */
  of(agent: Agent): HarnessRoute | null {
    return this.routes.get(agent) ?? null;
  }

  /** ChatGPT's Codex backend, which a Codex run's requests reach unchanged. */
  chatgpt(): ChatgptRoute {
    return this.routes.get(Agent.Codex) as ChatgptRoute;
  }
}
