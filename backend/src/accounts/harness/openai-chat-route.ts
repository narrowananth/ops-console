import { type Agent, type AgentModel, agentOf, type Effort } from '@ops-console/shared';
import { z } from 'zod';
import { maskedStart } from '../../secrets/secret-values';
import type { ProviderTokens } from '../sign-in/provider-sign-in';
import { type AnthropicEvent, estimateTokens, type Json, parseJson, rec, str } from './anthropic';
import type { HarnessRoute, RouteAnswer, RouteFailure } from './harness-route';
import { retryAfter } from './harness-route';
import { type ChatOptions, OpenAiChatToAnthropic, toOpenAiChat } from './openai-chat';
import { sseEvents } from './sse';

/** A request to the provider that moves no byte for this long is given up; a long thought still streams. */
const IDLE_MS = 5 * 60_000;
/** A 401 or 403 is the provider refusing the key; 402 is DeepSeek's empty balance, which no retry mends. */
const REFUSED = new Set([401, 402, 403]);

const modelListSchema = z.object({ data: z.array(z.object({ id: z.string().min(1) })) });

/** What sets one OpenAI-compatible provider apart. */
export type OpenAiChatProvider = {
  agent: Agent;
  /** The provider's name, as failures name it. */
  name: string;
  /** The API's base, before `/chat/completions` and `/models`. */
  baseUrl: string;
  smallModel: string;
  /** How the provider's chat completions differ from OpenAI's, for `model`. */
  options(model: string): ChatOptions;
  /** The provider's own limits on a translated request, such as a lower `max_tokens` ceiling. */
  adjust(body: Json, model: string): void;
  /** The name the pickers show for a model id of the provider's list. */
  nameOf(id: string): string;
  efforts: Effort[];
};

/**
 * A harness route to an OpenAI-compatible chat completions API with an API key, as CLIProxyAPI's OpenAI-compatible
 * executor sends one: `POST {base}/chat/completions`, `Authorization: Bearer <key>`, streamed with usage.
 */
export class OpenAiChatRoute implements HarnessRoute {
  readonly agent: Agent;
  readonly smallModel: string;

  constructor(private readonly provider: OpenAiChatProvider) {
    this.agent = provider.agent;
    this.smallModel = provider.smallModel;
  }

  async messages(request: Json, tokens: ProviderTokens, signal: AbortSignal): Promise<RouteAnswer> {
    const model = str(request.model) || this.smallModel;
    const body = toOpenAiChat(request, model, this.provider.options(model));
    this.provider.adjust(body, model);
    const idle = new AbortController();
    let timer = setTimeout(() => idle.abort(new Error(`${this.provider.name} stopped answering`)), IDLE_MS);
    const awake = () => {
      clearTimeout(timer);
      timer = setTimeout(() => idle.abort(new Error(`${this.provider.name} stopped answering`)), IDLE_MS);
    };
    let response: Response;
    try {
      response = await fetch(`${this.base()}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${tokens.access_token}`,
          'content-type': 'application/json',
          accept: 'text/event-stream',
          'cache-control': 'no-cache',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.any([signal, idle.signal]),
      });
    } catch (error) {
      clearTimeout(timer);
      throw error;
    }
    if (!response.ok || response.body === null) {
      clearTimeout(timer);
      const text = await response.text().catch(() => '');
      return { ok: false, failure: this.classify(response.status, response.headers, text) };
    }
    const translator = new OpenAiChatToAnthropic(request, model);
    const stream = response.body;
    async function* events(): AsyncGenerator<AnthropicEvent> {
      try {
        for await (const event of sseEvents(stream, awake)) yield* translator.push(event.data);
        yield* translator.end();
      } finally {
        clearTimeout(timer);
      }
    }
    return { ok: true, events: events(), windows: null };
  }

  countTokens(request: Json): number {
    return estimateTokens(request);
  }

  async models(tokens: ProviderTokens, signal: AbortSignal): Promise<AgentModel[]> {
    const response = await fetch(`${this.base()}/models`, {
      headers: { authorization: `Bearer ${tokens.access_token}`, accept: 'application/json' },
      signal,
    });
    if (!response.ok) throw new Error(`${this.provider.name} answered ${response.status} for its model list`);
    const listed = modelListSchema.parse(await response.json());
    // An id the console would read as another agent's model cannot run here.
    return listed.data
      .filter((one) => agentOf(one.id) === this.agent)
      .map((one) => ({
        id: one.id,
        agent: this.agent,
        name: this.provider.nameOf(one.id),
        efforts: this.provider.efforts,
      }));
  }

  /** A failed answer: 429 a rate limit until its `Retry-After`, a refused key, or any other error. */
  private classify(status: number, headers: Headers, text: string): RouteFailure {
    const said = maskedStart(str(rec(rec(parseJson(text)).error).message), 160);
    const reason = `${this.provider.name} answered ${status}${said ? `: ${said}` : ''}`;
    if (status === 429) return { kind: 'limited', until: retryAfter(headers.get('retry-after'), Date.now()), reason };
    if (REFUSED.has(status)) return { kind: 'refused', reason };
    return { kind: 'other', status, reason };
  }

  private base(): string {
    return this.provider.baseUrl.replace(/\/+$/, '');
  }
}
