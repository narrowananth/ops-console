import { once } from 'node:events';
import type { ServerResponse } from 'node:http';
import { AGENT_MODELS, AGENT_NAME, type Agent } from '@ops-console/shared';
import type { AccountSettingsStore } from '../account-settings';
import type { AccountRow, AccountsService } from '../accounts.service';
import type { AgentSignIns } from '../sign-in/agent-sign-ins';
import { ClientSecretMissingError, type ProviderTokens } from '../sign-in/provider-sign-in';
import { type AnthropicEvent, collectMessage, frame, isRecord, markedThinking, parseJson } from './anthropic';
import type { HarnessRoutes } from './harness-routes';

/** An endpoint's key as the route reads a sign-in: an API key that does not end. */
function endpointTokens(key: string, account: AccountRow): ProviderTokens {
  return {
    access_token: key,
    refresh_token: null,
    expires_at: null,
    email: account.email ?? account.label,
    plan: null,
    account_id: null,
    extra: {},
  };
}

/** A live relay key: its run's Session and agent, the account the run was started on, and what each account served. */
export type RelayKey = { sessionId: string; agent: Agent; accountId: string | null; served: Map<string, number> };

/** What the Console relay lends its harness path: the accounts it skips now, and how to skip one. */
export type RelayHooks = {
  skipped(): Set<string>;
  skip(account: AccountRow, reason: string): void;
  /** Why the relay skips the account now; null when it does not. */
  skipReason(accountId: string): string | null;
};

/**
 * The Console relay's path for a harness agent's run (ADR 0012): each request Claude Code sends goes on an account of
 * the run's agent, through the agent's route, and the answer comes back as Anthropic's, as it streams. The account the
 * run started on goes first. A rate limit moves the request to the next account of the agent with room, and the limited
 * one is skipped until its wait passes; a refused key is skipped as a refused Claude account is. With none left the
 * answer is Anthropic's own for a used-up or refused account, so the run ends as a limit or a sign-in failure.
 */
export class HarnessRelay {
  constructor(
    private readonly accounts: AccountsService,
    private readonly signIns: AgentSignIns,
    private readonly routes: HarnessRoutes,
    private readonly settings: AccountSettingsStore,
    private readonly hooks: RelayHooks,
  ) {}

  async handle(
    key: RelayKey,
    call: string,
    body: Buffer,
    response: ServerResponse,
    signal: AbortSignal,
  ): Promise<void> {
    const agent = key.agent;
    const route = this.routes.of(agent);
    const name = AGENT_NAME[agent];
    if (route === null || !this.signIns.handles(agent)) {
      return deny(response, 404, 'not_found_error', `the relay has no route for ${name}`);
    }
    if (call === 'GET /v1/models') return modelList(response, key.agent);
    const request = parseJson(body.toString('utf8'));
    if (!isRecord(request)) return deny(response, 400, 'invalid_request_error', 'the request is not a JSON object');
    if (call === 'POST /v1/messages/count_tokens') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ input_tokens: route.countTokens(request) }));
      return;
    }

    // A request on a Custom model goes only on the accounts that list it.
    const tried = this.accounts.notServing(typeof request.model === 'string' ? request.model : undefined);
    let limitedUntil: number | null = null;
    let refused: string | null = null;
    for (let account = this.pick(key, tried); ; account = this.pick(key, tried)) {
      if (account === null) {
        if (limitedUntil !== null) return limited(response, name, limitedUntil);
        // The provider's own reason ends the run at once: Claude Code retries a 401 for minutes, and a refusal such as
        // an empty balance or a retired client is no sign-in it could mend.
        const reason = refused ?? this.skippedReason(agent);
        if (reason !== null)
          return deny(response, 400, 'invalid_request_error', `${name} refused the request: ${reason}`);
        return deny(response, 401, 'authentication_error', `no ${name} account is signed in and enabled`);
      }
      tried.add(account.id);
      // An account on a Custom endpoint sends to that address, with the endpoint's key, else with its own sign-in's.
      const endpoint = await this.settings.endpointFor(account);
      const accountRoute = endpoint === null ? route : (this.routes.atEndpoint(agent, endpoint.baseUrl) ?? route);
      // A sign-in that cannot be renewed says why, such as a Google client secret this machine does not hold yet.
      let unread = `its ${name} sign-in could not be read from the Keychain`;
      const tokens: ProviderTokens | null =
        endpoint?.key != null
          ? endpointTokens(endpoint.key, account)
          : await this.signIns.fresh(agent, account.id).catch((error: unknown) => {
              if (error instanceof ClientSecretMissingError) unread = error.message;
              return null;
            });
      if (tokens === null) {
        this.hooks.skip(account, unread);
        continue;
      }
      let answer = await accountRoute.messages(request, tokens, signal);
      if (!answer.ok && answer.failure.kind === 'refused' && answer.failure.stale && endpoint === null) {
        // A token Google no longer takes is refreshed once; refused again, the account is skipped.
        const renewed = await this.signIns.fresh(agent, account.id, true).catch(() => null);
        if (renewed !== null) answer = await accountRoute.messages(request, renewed, signal);
      }
      if (!answer.ok) {
        const { failure } = answer;
        if (failure.kind === 'other') {
          return deny(
            response,
            failure.status,
            failure.status >= 500 ? 'api_error' : 'invalid_request_error',
            failure.reason,
          );
        }
        if (failure.kind === 'limited') {
          this.accounts.noteLimited(account.id, failure.until);
          limitedUntil = limitedUntil === null ? failure.until : Math.min(limitedUntil, failure.until);
        } else {
          this.hooks.skip(account, failure.reason);
          refused = `${account.label}: ${failure.reason}`;
        }
        continue;
      }
      if (answer.windows) this.accounts.recordWindows(account.id, answer.windows);
      key.served.set(account.id, (key.served.get(account.id) ?? 0) + 1);
      const events = markedThinking(answer.events);
      if (request.stream !== true) {
        const collected: AnthropicEvent[] = [];
        for await (const event of events) collected.push(event);
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(collectMessage(collected)));
        return;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      for await (const event of events) {
        if (!response.write(frame(event))) await once(response, 'drain', { signal });
      }
      response.end();
      return;
    }
  }

  /**
   * The account a request goes on: the one the run started on while it can take requests, else the agent's best other
   * one with room, without making it active.
   */
  /** The reason of an account of `agent` the relay skips now, as the provider gave it. */
  private skippedReason(agent: Agent): string | null {
    for (const id of this.hooks.skipped()) {
      const account = this.accounts.get(id);
      const reason = this.hooks.skipReason(id);
      if (account.agent === agent && reason !== null) return `${account.label}: ${reason}`;
    }
    return null;
  }

  private pick(key: RelayKey, tried: ReadonlySet<string>): AccountRow | null {
    const skip = new Set([...tried, ...this.hooks.skipped()]);
    const bound = key.accountId === null ? null : this.accounts.find(key.accountId);
    if (bound?.agent === key.agent && bound.signedIn && bound.enabled && !skip.has(bound.id)) {
      if (!this.accounts.isLimited(bound.id)) return bound;
    }
    return this.accounts.bestOther(skip, key.agent);
  }
}

function deny(response: ServerResponse, status: number, type: string, message: string): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ type: 'error', error: { type, message } }));
}

/**
 * Every account of the agent is at its rate limit: answered as Anthropic answers for a used-up account, with when the
 * first one has room, and no retry, so Claude Code ends the run as a usage limit.
 */
function limited(response: ServerResponse, name: string, until: number): void {
  const seconds = Math.max(1, Math.ceil((until - Date.now()) / 1000));
  response.writeHead(429, {
    'content-type': 'application/json',
    'anthropic-ratelimit-unified-status': 'rejected',
    'anthropic-ratelimit-unified-reset': String(Math.ceil(until / 1000)),
    'retry-after': String(seconds),
    'x-should-retry': 'false',
  });
  response.end(
    JSON.stringify({
      type: 'error',
      error: { type: 'rate_limit_error', message: `Every ${name} account is at its rate limit` },
    }),
  );
}

/** Anthropic's model list naming the agent's models, for Claude Code's check of the run's model. */
function modelList(response: ServerResponse, agent: Agent): void {
  const models = AGENT_MODELS.filter((one) => one.agent === agent);
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(
    JSON.stringify({
      data: models.map((one) => ({
        type: 'model',
        id: one.id,
        display_name: one.name,
        created_at: '2026-01-01T00:00:00Z',
      })),
      has_more: false,
      first_id: models[0]?.id ?? null,
      last_id: models.at(-1)?.id ?? null,
    }),
  );
}
