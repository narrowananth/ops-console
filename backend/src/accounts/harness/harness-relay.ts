import { once } from 'node:events';
import type { ServerResponse } from 'node:http';
import { AGENT_MODELS, AGENT_NAME, Agent } from '@ops-console/shared';
import { openEventStream } from '../../common/event-stream';
import type { AccountSettingsStore } from '../account-settings';
import type { AccountRow, AccountsService } from '../accounts.service';
import { isNetwork } from '../network-error';
import type { AgentSignIns, ConsoleAgent } from '../sign-in/agent-sign-ins';
import { ClientSecretMissingError, type ProviderTokens } from '../sign-in/provider-sign-in';
import {
  type AnthropicEvent,
  collectMessage,
  frame,
  isRecord,
  type Json,
  markedThinking,
  parseJson,
} from './anthropic';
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

/**
 * A live relay key: its run's Session, the agent whose accounts serve it, the account the run was started on, the
 * program the run is (Claude Code or Codex) and what each account served.
 */
export type RelayKey = {
  sessionId: string;
  agent: Agent;
  accountId: string | null;
  /** The run was started on a Custom endpoint: its requests go to the one its account has now, or nowhere without one. */
  endpoint: boolean;
  served: Map<string, number>;
  program: Agent;
};

/** What the Console relay lends its harness path: the accounts it skips now, and how to skip one. */
export type RelayHooks = {
  skipped(): Set<string>;
  skip(account: AccountRow, reason: string): void;
  /** Why the relay skips the account now; null when it does not. */
  skipReason(accountId: string): string | null;
};

/** Why no account served a request: Anthropic's error, with its status and, for a limit, when the first has room. */
export type Refusal = { ok: false; status: number; type: string; message: string; until?: number };
export type Served = { ok: true; events: AsyncIterable<AnthropicEvent> } | Refusal;

/**
 * The Console relay's path for a harness agent's run (ADR 0012): each request goes on an account of the run's agent,
 * through the agent's route, and the answer comes back as Anthropic's, as it streams. The account the run started on
 * goes first. A rate limit moves the request to the next account of the agent with room, and the limited one is skipped
 * until its wait passes; a refused key is skipped as a refused Claude account is. With none left the answer is
 * Anthropic's own for a used-up or refused account, so the run ends as a limit or a sign-in failure. A run started on
 * an account with a Custom endpoint stays on it.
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
    const route = this.routes.of(key.agent);
    if (route === null || !this.signIns.handles(key.agent)) {
      return deny(response, 404, 'not_found_error', `the relay has no route for ${AGENT_NAME[key.agent]}`);
    }
    if (call === 'GET /v1/models') return modelList(response, key.agent);
    const request = parseJson(body.toString('utf8'));
    if (!isRecord(request)) return deny(response, 400, 'invalid_request_error', 'the request is not a JSON object');
    if (call === 'POST /v1/messages/count_tokens') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ input_tokens: route.countTokens(request) }));
      return;
    }
    const served = await this.serve(key, request, signal);
    if (!served.ok) return refuse(response, served);
    const events = markedThinking(served.events);
    if (request.stream !== true) {
      const collected: AnthropicEvent[] = [];
      for await (const event of events) collected.push(event);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(collectMessage(collected)));
      return;
    }
    openEventStream(response, true);
    for await (const event of events) {
      if (!response.write(frame(event))) await once(response, 'drain', { signal });
    }
    response.end();
  }

  /**
   * One Messages request of a run of `key`'s agent, on the account the run started on while it can take it, else the
   * agent's next with room: Anthropic's streamed events, or why no account would serve it. A rate limit moves the
   * request on and limits the account until its wait passes; a refused sign-in is skipped; a token that may only have
   * run out is refreshed once first. A refresh the network cut is no refusal: the account stays, and the request fails
   * as an overloaded one, for the agent program to retry. A run on a Custom endpoint has no next account.
   */
  async serve(key: RelayKey, request: Json, signal: AbortSignal): Promise<Served> {
    const agent = key.agent;
    const route = this.routes.of(agent);
    const name = AGENT_NAME[agent];
    if (route === null || !this.signIns.handles(agent)) {
      return { ok: false, status: 404, type: 'not_found_error', message: `the relay has no route for ${name}` };
    }
    // A request on a Custom model goes only on the accounts that list it.
    const tried = this.accounts.notServing(typeof request.model === 'string' ? request.model : undefined);
    const pinned = this.pinned(key);
    let limitedUntil: number | null = null;
    let refused: string | null = null;
    for (let account = this.pick(key, tried); ; account = this.pick(key, tried)) {
      if (account === null) {
        if (limitedUntil !== null) {
          const who = pinned === null ? `Every ${name} account` : `The Custom endpoint of ${pinned.label}`;
          return limitedAnswer(who, limitedUntil);
        }
        // The provider's own reason ends the run at once: Claude Code retries a 401 for minutes, and a refusal such as
        // an empty balance or a retired client is no sign-in it could mend.
        const reason = refused ?? this.skippedReason(agent, pinned);
        if (reason !== null) {
          return {
            ok: false,
            status: 400,
            type: 'invalid_request_error',
            message: `${name} refused the request: ${reason}`,
          };
        }
        return {
          ok: false,
          status: 401,
          type: 'authentication_error',
          message:
            pinned === null
              ? `no ${name} account is signed in and enabled`
              : `${pinned.label}, the account of this run, is signed out, off or does not list the model`,
        };
      }
      tried.add(account.id);
      const endpoint = await this.settings.endpointFor(account);
      const accountRoute = endpoint === null ? route : this.routes.atEndpoint(agent, endpoint);
      if (accountRoute === null) {
        // Never the provider's own address: the endpoint's key and the run's prompts are not for it (ADR 0005).
        return {
          ok: false,
          status: 400,
          type: 'invalid_request_error',
          message: `${name} models on Claude Code cannot use the Custom endpoint of ${account.label}`,
        };
      }
      // An endpoint gets its own key. With none saved it gets the account's own key, except a ChatGPT sign-in, which is
      // no key and goes to ChatGPT alone.
      const tokens =
        endpoint !== null && (endpoint.key !== null || agent === Agent.Codex)
          ? endpointTokens(endpoint.key ?? '', account)
          : await this.tokensOf(agent, account);
      if (tokens === 'network') return networkDown(name);
      if (tokens === null) continue;
      let answer = await accountRoute.messages(request, tokens, signal);
      if (!answer.ok && answer.failure.kind === 'refused' && answer.failure.stale && endpoint === null) {
        // A token the provider no longer takes is refreshed once; refused again, the account is skipped.
        const renewed = await this.tokensOf(agent, account, true);
        if (renewed === 'network') return networkDown(name);
        if (renewed !== null) answer = await accountRoute.messages(request, renewed, signal);
      }
      if (!answer.ok) {
        const { failure } = answer;
        if (failure.kind === 'other') {
          return {
            ok: false,
            status: failure.status,
            type: failure.status >= 500 ? 'api_error' : 'invalid_request_error',
            message: failure.reason,
          };
        }
        if (failure.kind === 'limited') {
          this.accounts.noteLimited(account.id, failure.until);
          limitedUntil = limitedUntil === null ? failure.until : Math.min(limitedUntil, failure.until);
        } else {
          // A Custom endpoint's run has no other account to go to, so its next request tries the key again.
          if (pinned === null) this.hooks.skip(account, failure.reason);
          refused = `${account.label}: ${failure.reason}`;
        }
        continue;
      }
      if (answer.windows) this.accounts.recordWindows(account.id, answer.windows);
      key.served.set(account.id, (key.served.get(account.id) ?? 0) + 1);
      return { ok: true, events: answer.events };
    }
  }

  /**
   * The account's tokens, fresh: `null` when it has none or its sign-in cannot be renewed (the account is skipped, with
   * why), `network` when the provider could not be reached to renew them.
   */
  async tokensOf(agent: ConsoleAgent, account: AccountRow, force = false): Promise<ProviderTokens | null | 'network'> {
    const unread = `its ${AGENT_NAME[agent]} sign-in could not be read from the Keychain`;
    try {
      const tokens = await this.signIns.fresh(agent, account.id, force);
      if (tokens === null) this.hooks.skip(account, unread);
      return tokens;
    } catch (error) {
      if (isNetwork(error)) return 'network';
      // A sign-in that cannot be renewed says why, such as a Google client secret this machine does not hold yet.
      this.hooks.skip(account, error instanceof ClientSecretMissingError ? error.message : unread);
      return null;
    }
  }

  /** The provider refused the account's sign-in: the relay skips it for the cool-off. */
  skipAccount(account: AccountRow, reason: string): void {
    this.hooks.skip(account, reason);
  }

  /** The reason of an account of `agent` the relay skips now, as the provider gave it; of `only` when it is given. */
  private skippedReason(agent: Agent, only: AccountRow | null): string | null {
    for (const id of this.hooks.skipped()) {
      if (only !== null && id !== only.id) continue;
      const account = this.accounts.get(id);
      const reason = this.hooks.skipReason(id);
      if (account.agent === agent && reason !== null) return `${account.label}: ${reason}`;
    }
    return null;
  }

  /** The account the run started on when it sends to a Custom endpoint; null for every other run. */
  private pinned(key: RelayKey): AccountRow | null {
    const bound = key.accountId === null ? null : this.accounts.find(key.accountId);
    return bound?.agent === key.agent && bound.endpointBaseUrl !== null ? bound : null;
  }

  /**
   * The account a request goes on: the one the run started on while it can take requests, else the agent's best other
   * one with room, without making it active. A run started on a Custom endpoint stays on it, limited or not, and no
   * other run lands on one (ADR 0005).
   */
  pick(key: RelayKey, tried: ReadonlySet<string>): AccountRow | null {
    const pinned = this.pinned(key);
    if (pinned !== null) return pinned.signedIn && pinned.enabled && !tried.has(pinned.id) ? pinned : null;
    const skip = new Set([...tried, ...this.hooks.skipped()]);
    const bound = key.accountId === null ? null : this.accounts.find(key.accountId);
    if (bound?.agent === key.agent && bound.signedIn && bound.enabled && !skip.has(bound.id)) {
      if (!this.accounts.isLimited(bound.id)) return bound;
    }
    return this.accounts.bestOther(new Set([...skip, ...this.accounts.onEndpoints()]), key.agent);
  }
}

/** `who`, every account the run could use, is at its rate limit, with when the first one has room. */
const limitedAnswer = (who: string, until: number): Refusal => ({
  ok: false,
  status: 429,
  type: 'rate_limit_error',
  message: `${who} is at its rate limit`,
  until,
});

/** The provider could not be reached to renew a sign-in: an overloaded answer, which the agent program retries. */
export const networkDown = (name: string): Refusal => ({
  ok: false,
  status: 503,
  type: 'overloaded_error',
  message: `${name} could not be reached to renew the sign-in; try again`,
});

function deny(response: ServerResponse, status: number, type: string, message: string): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ type: 'error', error: { type, message } }));
}

/**
 * A refusal as Anthropic answers it. A limit carries when the first account has room and no retry, so Claude Code ends
 * the run as a usage limit.
 */
function refuse(response: ServerResponse, refusal: Refusal): void {
  if (refusal.until === undefined) {
    deny(response, refusal.status, refusal.type, refusal.message);
    return;
  }
  const seconds = Math.max(1, Math.ceil((refusal.until - Date.now()) / 1000));
  response.writeHead(429, {
    'content-type': 'application/json',
    'anthropic-ratelimit-unified-status': 'rejected',
    'anthropic-ratelimit-unified-reset': String(Math.ceil(refusal.until / 1000)),
    'retry-after': String(seconds),
    'x-should-retry': 'false',
  });
  response.end(JSON.stringify({ type: 'error', error: { type: refusal.type, message: refusal.message } }));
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
