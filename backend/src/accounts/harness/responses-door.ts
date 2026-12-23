import { once } from 'node:events';
import type { IncomingHttpHeaders, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import type { ReadableStream as WebStream } from 'node:stream/web';
import { AGENT_MODELS, AGENT_NAME, Agent } from '@ops-console/shared';
import { openEventStream } from '../../common/event-stream';
import type { AccountsService } from '../accounts.service';
import { type AnthropicEvent, isRecord, type Json, parseJson, str } from './anthropic';
import { backendWindows, type ChatgptRoute, classifyBackend } from './chatgpt-route';
import type { HarnessRelay, Refusal, RelayKey, Served } from './harness-relay';
import { MessagesToResponses, responsesFrame, responsesToMessages } from './responses-messages';

/** How a Claude account's Messages request is served through the relay's Anthropic path. */
export type AnthropicServe = (key: RelayKey, request: Json, signal: AbortSignal) => Promise<Served>;

/**
 * The Console relay's Responses door (docs/specs/relay-shared-accounts.md): a Codex run's app-server sends its model
 * requests here, with the run's key, as to any Responses API. A ChatGPT account's request goes to ChatGPT's Codex
 * backend as the Codex CLI would send it, on the account the relay picks per request; any other account's request
 * becomes a Messages request on that agent's route, and its answer comes back as Responses events.
 */
export class ResponsesDoor {
  constructor(
    private readonly accounts: AccountsService,
    private readonly chatgpt: ChatgptRoute,
    private readonly harness: HarnessRelay,
    private readonly anthropic: AnthropicServe,
  ) {}

  async handle(
    key: RelayKey,
    call: string,
    headers: IncomingHttpHeaders,
    body: Buffer,
    response: ServerResponse,
    signal: AbortSignal,
  ): Promise<void> {
    if (call === 'GET /v1/models') return modelList(response, key.agent);
    const request = parseJson(body.toString('utf8'));
    if (!isRecord(request))
      return openAiError(response, 400, 'invalid_request_error', 'the request is not a JSON object');
    if (key.agent === Agent.Codex) return this.toChatgpt(key, request, headers, response, signal);
    const model = str(request.model);
    const { request: messages, shapes } = responsesToMessages(request, model);
    const served =
      key.agent === Agent.Claude
        ? await this.anthropic(key, messages, signal)
        : await this.harness.serve(key, messages, signal);
    if (!served.ok) return refuse(response, served);
    const translator = new MessagesToResponses(model, shapes);
    openEventStream(response, true);
    const write = async (events: Json[]) => {
      for (const event of events) {
        if (!response.write(responsesFrame(event))) await once(response, 'drain', { signal });
      }
    };
    try {
      for await (const event of served.events as AsyncIterable<AnthropicEvent>) await write(translator.push(event));
    } catch (error) {
      // The provider's stream broke: Codex reads a failed response and retries the request.
      await write(
        translator.push({
          event: 'error',
          data: { type: 'error', error: { type: 'server_error', message: String(error) } },
        }),
      );
    }
    await write(translator.end());
    response.end();
  }

  /**
   * A Codex run's request on a ChatGPT account, unchanged but for the fields the backend refuses: the account the run
   * started on while it has room, else the next ChatGPT account with room. A 401 refreshes the token once; a 429 limits
   * the account until its reset and moves the request on, inside the turn; a refused sign-in is skipped. With none left,
   * ChatGPT's own last answer goes back, so Codex ends the turn as a usage limit or a failed sign-in.
   */
  private async toChatgpt(
    key: RelayKey,
    request: Json,
    headers: IncomingHttpHeaders,
    response: ServerResponse,
    signal: AbortSignal,
  ): Promise<void> {
    const name = AGENT_NAME[Agent.Codex];
    const session = typeof headers.session_id === 'string' ? headers.session_id : null;
    const tried = this.accounts.notServing(str(request.model) || undefined);
    // An account on a Custom endpoint serves only the runs started on it, which the relay sends to that endpoint.
    for (const id of this.accounts.onEndpoints()) tried.add(id);
    let last: { status: number; text: string; type: string } | null = null;
    for (let account = this.harness.pick(key, tried); account !== null; account = this.harness.pick(key, tried)) {
      tried.add(account.id);
      let tokens = await this.harness.tokensOf(Agent.Codex, account);
      if (tokens === 'network')
        return openAiError(response, 503, 'server_error', `${name} could not be reached to renew the sign-in`);
      if (tokens === null) continue;
      let answer = await this.chatgpt.post(request, tokens, session, signal);
      if (answer.status === 401) {
        await answer.body?.cancel().catch(() => {});
        tokens = await this.harness.tokensOf(Agent.Codex, account, true);
        if (tokens === 'network')
          return openAiError(response, 503, 'server_error', `${name} could not be reached to renew the sign-in`);
        if (tokens === null) continue;
        answer = await this.chatgpt.post(request, tokens, session, signal);
      }
      if (!answer.ok || answer.body === null) {
        const text = await answer.text().catch(() => '');
        const failure = classifyBackend(answer.status, answer.headers, text);
        if (failure.kind === 'other') return passOn(response, answer.status, text);
        if (failure.kind === 'limited') {
          this.accounts.noteLimited(account.id, failure.until);
          const windows = backendWindows(answer.headers);
          if (windows) this.accounts.recordWindows(account.id, windows);
          last = { status: 429, text, type: 'usage_limit_reached' };
        } else {
          this.harness.skipAccount(account, failure.reason);
          if (last?.status !== 429) last = { status: answer.status, text, type: 'invalid_api_key' };
        }
        continue;
      }
      const windows = backendWindows(answer.headers);
      if (windows) this.accounts.recordWindows(account.id, windows);
      key.served.set(account.id, (key.served.get(account.id) ?? 0) + 1);
      // Piped as the upstream sends it: no pings, which could land inside an event.
      openEventStream(response, false);
      // An upstream failure ends the answer, and an answer that ends early closes the upstream.
      await new Promise<void>((resolve) => {
        const stream = Readable.fromWeb(answer.body as WebStream<Uint8Array>);
        stream.once('error', () => {
          response.destroy();
          resolve();
        });
        stream.once('end', resolve);
        stream.pipe(response);
      });
      return;
    }
    if (last !== null)
      return passOn(
        response,
        last.status,
        last.text || JSON.stringify({ error: { type: last.type, message: `every ${name} account was refused` } }),
      );
    return openAiError(response, 401, 'invalid_api_key', `no ${name} account is signed in and enabled`);
  }
}

function openAiError(response: ServerResponse, status: number, type: string, message: string, extra: Json = {}): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ error: { type, code: type, message, ...extra } }));
}

function passOn(response: ServerResponse, status: number, text: string): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(text);
}

/** A Messages-path refusal as OpenAI answers one: a limit as ChatGPT's usage limit, with when the first has room. */
function refuse(response: ServerResponse, refusal: Refusal): void {
  if (refusal.until !== undefined) {
    const seconds = Math.max(1, Math.ceil((refusal.until - Date.now()) / 1000));
    openAiError(response, 429, 'usage_limit_reached', refusal.message, {
      resets_at: Math.ceil(refusal.until / 1000),
      resets_in_seconds: seconds,
    });
    return;
  }
  const type =
    refusal.status === 401 || refusal.status === 403
      ? 'invalid_api_key'
      : refusal.status >= 500
        ? 'server_error'
        : 'invalid_request_error';
  openAiError(response, refusal.status, type, refusal.message);
}

/** OpenAI's model list naming the agent's models, for a Codex run that asks. */
function modelList(response: ServerResponse, agent: Agent): void {
  const models = AGENT_MODELS.filter((one) => one.agent === agent);
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(
    JSON.stringify({
      object: 'list',
      data: models.map((one) => ({ id: one.id, object: 'model', created: 1_767_225_600, owned_by: agent })),
    }),
  );
}
