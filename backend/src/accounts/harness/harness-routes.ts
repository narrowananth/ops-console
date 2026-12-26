import { Inject, Injectable, Optional } from '@nestjs/common';
import { Agent, type EndpointAuth } from '@ops-console/shared';
import { SIGN_IN_ENDPOINTS, type SignInEndpointsByAgent } from '../sign-in/agent-sign-ins';
import type { SignInEndpoints } from '../sign-in/provider-sign-in';
import { antigravityRoute } from './antigravity-route';
import { ChatgptRoute, chatgptRoute } from './chatgpt-route';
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
  // Codex's models on Claude Code: a ChatGPT account through the Codex backend (docs/specs/agents-and-accounts.md).
  [Agent.Codex]: chatgptRoute,
};

/**
 * The harness agents whose route can go to a Custom endpoint: DeepSeek to an OpenAI-compatible chat completions API,
 * Codex to one that takes the Responses requests the Codex CLI sends.
 */
const ENDPOINT_ROUTES: Partial<Record<Agent, (baseUrl: string, auth: EndpointAuth) => HarnessRoute>> = {
  [Agent.DeepSeek]: (baseUrl) => deepSeekRoute({ baseUrl }),
  [Agent.Codex]: (baseUrl, auth) => new ChatgptRoute(baseUrl, auth),
};

/** The route of each harness agent; its provider's address is the one its sign-in uses. */
@Injectable()
export class HarnessRoutes {
  private readonly routes = new Map<Agent, HarnessRoute>();
  /** Routes to Custom endpoints, by agent, address and the header the key goes in. */
  private readonly endpoints = new Map<string, HarnessRoute>();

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

  /**
   * The agent's route to an account's Custom endpoint in place of its provider's address; `null` for an agent whose
   * provider has no API such an endpoint could stand in for (`ENDPOINT_AGENTS`).
   */
  atEndpoint(agent: Agent, { baseUrl, auth }: { baseUrl: string; auth: EndpointAuth }): HarnessRoute | null {
    const make = ENDPOINT_ROUTES[agent];
    if (!make) return null;
    const key = `${agent} ${auth} ${baseUrl}`;
    let route = this.endpoints.get(key);
    if (!route) {
      route = make(baseUrl, auth);
      this.endpoints.set(key, route);
    }
    return route;
  }
}
