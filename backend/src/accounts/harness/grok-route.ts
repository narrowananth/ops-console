import { createHash } from 'node:crypto';
import { AGENT_MODELS, Agent, type AgentModel, agentOf, Effort, Model } from '@ops-console/shared';
import { z } from 'zod';
import { maskedStart } from '../../secrets/secret-values';
import type { ProviderTokens, SignInEndpoints } from '../sign-in/provider-sign-in';
import { type AnthropicEvent, estimateTokens, type Json, parseJson, rec, str } from './anthropic';
import { DEFAULT_LIMIT_MS, type HarnessRoute, type RouteAnswer, type RouteFailure, retryAfter } from './harness-route';
import { type ResponsesModel, ResponsesToAnthropic, toResponses } from './openai-responses';
import { sseEvents } from './sse';

/**
 * The Grok CLI's chat proxy, where CLIProxy sends an xAI OAuth sign-in's chat (`CLIChatProxyBaseURL`); the xAI
 * sign-in's `chatBaseUrl` points it at a stand-in in tests.
 */
const CHAT_PROXY_URL = 'https://cli-chat-proxy.grok.com/v1';
/**
 * The Grok CLI version the chat proxy is told: it refuses older clients with a 426. CLIProxy reads the latest from npm
 * and falls back to this one.
 */
const CLIENT_VERSION = '1.0.46';
/** A request to xAI that moves no byte for this long is given up; a long thought still streams. */
const IDLE_MS = 5 * 60_000;
/** xAI's answer when an account's included free usage is spent: CLIProxy rests the account a day. */
const FREE_USAGE_SPENT_MS = 24 * 60 * 60_000;

/** The models' reasoning efforts and output ceilings, from CLIProxy's model list for xAI. */
const MODELS: Record<string, ResponsesModel> = {
  [Model.Grok47]: { efforts: ['low', 'medium', 'high', 'xhigh'], maxOutput: 500_000 },
  [Model.Grok47Fast]: { efforts: ['low', 'medium', 'high', 'xhigh'], maxOutput: 500_000 },
  [Model.Grok46]: { efforts: ['low', 'medium', 'high', 'xhigh'], maxOutput: 65_536 },
  [Model.Grok45]: { efforts: ['low', 'medium', 'high'], maxOutput: 65_536 },
  [Model.Grok43]: { efforts: ['none', 'low', 'medium', 'high'], maxOutput: 65_536 },
  [Model.GrokBuild]: { efforts: [], maxOutput: 256_000 },
  'grok-3-mini': { efforts: ['low', 'medium', 'high'], maxOutput: 32_768 },
  'grok-3-mini-fast': { efforts: ['low', 'medium', 'high'], maxOutput: 32_768 },
};
/** A model the list does not name takes no reasoning setting and the common ceiling. */
const OTHER_MODEL: ResponsesModel = { efforts: [], maxOutput: 65_536 };

/** The console's efforts for a model, from xAI's levels: none is not one the pickers offer. */
const effortsOf = (id: string): Effort[] => {
  const levels = (MODELS[id] ?? OTHER_MODEL).efforts.filter((level): level is Effort =>
    (Object.values(Effort) as string[]).includes(level),
  );
  return levels.length > 0 ? levels : [Effort.Medium];
};

/** Image and video models answer no chat. */
const NOT_CHAT = /imagine/i;

const modelListSchema = z.object({ data: z.array(z.object({ id: z.string().min(1) })) });

/** `grok-4.20-0309-reasoning` as `Grok 4.20 0309 Reasoning`: an id the console's list does not name. */
const nameOf = (id: string): string =>
  AGENT_MODELS.find((one) => one.id === id)?.name ??
  id
    .split('-')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

/**
 * Grok through the Grok CLI's chat proxy with the account's xAI OAuth token, as CLIProxy's xAI executor sends a
 * signed-in account's chat: `POST {base}/responses` (OpenAI's Responses API), streamed, with the Grok CLI's identity
 * headers. A 429 limits the account until its Retry-After (a day when its free usage is spent); a 401 or 403 is xAI
 * refusing the sign-in.
 */
export class GrokRoute implements HarnessRoute {
  readonly agent = Agent.Grok;
  readonly smallModel: string = Model.Grok47Fast;

  constructor(private readonly baseUrl: string) {}

  async messages(request: Json, tokens: ProviderTokens, signal: AbortSignal): Promise<RouteAnswer> {
    const model = str(request.model) || this.smallModel;
    const session = sessionOf(request);
    const body = toResponses(request, model, MODELS[model] ?? OTHER_MODEL, session);
    const idle = new AbortController();
    let timer = setTimeout(() => idle.abort(new Error('xAI stopped answering')), IDLE_MS);
    const awake = () => {
      clearTimeout(timer);
      timer = setTimeout(() => idle.abort(new Error('xAI stopped answering')), IDLE_MS);
    };
    let response: Response;
    try {
      response = await fetch(`${this.base()}/responses`, {
        method: 'POST',
        headers: {
          ...this.headers(tokens),
          accept: 'text/event-stream',
          ...(session ? { 'x-grok-conv-id': session } : {}),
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
      return { ok: false, failure: classify(response.status, response.headers, text) };
    }
    const translator = new ResponsesToAnthropic(request, model);
    const stream = response.body;
    async function* events(): AsyncGenerator<AnthropicEvent> {
      try {
        for await (const event of sseEvents(stream, awake)) yield* translator.push(event.data);
        yield* translator.end();
      } finally {
        clearTimeout(timer);
      }
    }
    // xAI names no usage window in its answers.
    return { ok: true, events: events(), windows: null };
  }

  countTokens(request: Json): number {
    return estimateTokens(request);
  }

  async models(tokens: ProviderTokens, signal: AbortSignal): Promise<AgentModel[]> {
    const response = await fetch(`${this.base()}/models`, {
      headers: { ...this.headers(tokens), accept: 'application/json' },
      signal,
    });
    if (!response.ok) throw new Error(`xAI answered ${response.status} for its model list`);
    const listed = modelListSchema.parse(await response.json());
    return listed.data
      .filter((one) => agentOf(one.id) === Agent.Grok && !NOT_CHAT.test(one.id))
      .map((one) => ({ id: one.id, agent: Agent.Grok, name: nameOf(one.id), efforts: effortsOf(one.id) }));
  }

  /** The Grok CLI's own headers, which the chat proxy asks of a signed-in client. */
  private headers(tokens: ProviderTokens): Record<string, string> {
    return {
      authorization: `Bearer ${tokens.access_token}`,
      'content-type': 'application/json',
      'x-xai-token-auth': 'xai-grok-cli',
      'x-grok-client-version': CLIENT_VERSION,
      'user-agent': `xai-grok-workspace/${CLIENT_VERSION}`,
      'x-grok-client-identifier': 'grok-shell',
      'x-authenticateresponse': 'authenticate-response',
    };
  }

  private base(): string {
    return this.baseUrl.replace(/\/+$/, '');
  }
}

/** A failed answer: 429 a rate limit, 401 or 403 a refused sign-in, or any other error. */
function classify(status: number, headers: Headers, text: string): RouteFailure {
  const body = rec(parseJson(text));
  const error = rec(body.error);
  const said = maskedStart(str(error.message) || str(body.error) || str(body.message), 160);
  const reason = `xAI answered ${status}${said ? `: ${said}` : ''}`;
  if (status === 429) {
    const code = `${str(body.code)} ${str(error.code)} ${said}`.toLowerCase();
    const spent = code.includes('free-usage-exhausted') || code.includes('included free usage');
    const until = headers.get('retry-after')
      ? retryAfter(headers.get('retry-after'), Date.now())
      : Date.now() + (spent ? FREE_USAGE_SPENT_MS : DEFAULT_LIMIT_MS);
    return { kind: 'limited', until, reason };
  }
  if (status === 401 || status === 403) return { kind: 'refused', reason };
  return { kind: 'other', status, reason };
}

/** A stable conversation id from Claude Code's `metadata.user_id`, which names its session; none without one. */
function sessionOf(request: Json): string | null {
  const user = str(rec(request.metadata).user_id);
  if (user === '') return null;
  const hex = createHash('sha256').update(`xai:${user}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The Grok route; the sign-in's `chatBaseUrl` endpoint replaces the chat proxy. */
export function grokRoute(endpoints: SignInEndpoints | undefined): GrokRoute {
  const base = endpoints?.chatBaseUrl;
  return new GrokRoute(typeof base === 'string' ? base : CHAT_PROXY_URL);
}
