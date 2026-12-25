import { createHash } from 'node:crypto';
import { AGENT_MODELS, Agent, type AgentModel, agentOf, Effort, EndpointAuth, Model } from '@ops-console/shared';
import { z } from 'zod';
import { maskedStart } from '../../secrets/secret-values';
import type { ProviderTokens, SignInEndpoints } from '../sign-in/provider-sign-in';
import type { UsageReading } from '../usage-source';
import { type AnthropicEvent, estimateTokens, type Json, num, parseJson, rec, str } from './anthropic';
import { DEFAULT_LIMIT_MS, type HarnessRoute, type RouteAnswer, type RouteFailure, retryAfter } from './harness-route';
import { type ResponsesModel, ResponsesToAnthropic, toResponses } from './openai-responses';
import { sseEvents } from './sse';

/**
 * ChatGPT's Codex backend, where the Codex CLI sends a ChatGPT sign-in's requests and CLIProxy's Codex executor sends
 * one; the Codex sign-in's `apiBase` endpoint points it at a stand-in in tests.
 */
export const CODEX_BACKEND = 'https://chatgpt.com/backend-api/codex';
/** The Codex CLI version the backend is told, the pinned `@openai/codex`. */
const CLIENT_VERSION = '0.178.0';
/** A request that moves no byte for this long is given up; a long thought still streams. */
const IDLE_MS = 5 * 60_000;

/** The request fields the Codex backend takes; it refuses others, such as `max_output_tokens`. */
const KEPT = new Set([
  'model',
  'instructions',
  'input',
  'tools',
  'tool_choice',
  'parallel_tool_calls',
  'reasoning',
  'include',
  'prompt_cache_key',
  'text',
  'client_metadata',
]);

/** Every GPT model the console lists takes these efforts. */
const SPEC: ResponsesModel = { efforts: ['low', 'medium', 'high', 'xhigh'], maxOutput: 128_000 };

/**
 * A Responses request as the Codex backend takes it, as CLIProxy's Codex executor sends one: only the fields it knows,
 * streamed, nothing stored, encrypted reasoning asked back.
 */
export function forBackend(request: Json): Json {
  const out: Json = {};
  for (const [key, value] of Object.entries(request)) if (KEPT.has(key)) out[key] = value;
  out.instructions = str(request.instructions);
  out.stream = true;
  out.store = false;
  const include = new Set(Array.isArray(request.include) ? request.include.map(String) : []);
  include.add('reasoning.encrypted_content');
  out.include = [...include];
  return out;
}

/** The headers the Codex CLI sends with a ChatGPT sign-in. */
export function backendHeaders(tokens: ProviderTokens, session: string | null): Record<string, string> {
  return {
    authorization: `Bearer ${tokens.access_token}`,
    'chatgpt-account-id': tokens.account_id ?? '',
    'content-type': 'application/json',
    accept: 'text/event-stream',
    'openai-beta': 'responses=experimental',
    originator: 'codex_cli_rs',
    version: CLIENT_VERSION,
    'user-agent': `codex_cli_rs/${CLIENT_VERSION}`,
    ...(session ? { session_id: session, conversation_id: session } : {}),
  };
}

/** The headers a Custom endpoint gets: its own key the way it takes one, none when none is saved, and no ChatGPT name. */
function endpointHeaders(key: string, auth: EndpointAuth): Record<string, string> {
  const headers = { 'content-type': 'application/json', accept: 'text/event-stream' };
  if (key === '') return headers;
  return auth === EndpointAuth.ApiKey
    ? { ...headers, 'x-api-key': key }
    : { ...headers, authorization: `Bearer ${key}` };
}

/** One window from the backend's `x-codex-<which>-*` headers; null when it names none. */
function windowOf(headers: Headers, which: 'primary' | 'secondary'): UsageReading['fiveHour'] {
  const used = headers.get(`x-codex-${which}-used-percent`);
  if (used === null || !Number.isFinite(Number(used))) return null;
  const at = Number(headers.get(`x-codex-${which}-reset-at`));
  const after = Number(headers.get(`x-codex-${which}-reset-after-seconds`));
  const resetsAt =
    Number.isFinite(at) && at > 0 ? at * 1000 : Number.isFinite(after) && after > 0 ? Date.now() + after * 1000 : null;
  return { pct: Number(used), resetsAt: resetsAt === null ? null : new Date(resetsAt).toISOString() };
}

/** The account's 5-hour and weekly windows as the backend's headers state them; null when they name none. */
export function backendWindows(headers: Headers): Omit<UsageReading, 'email'> | null {
  const fiveHour = windowOf(headers, 'primary');
  const weekly = windowOf(headers, 'secondary');
  return fiveHour === null && weekly === null ? null : { fiveHour, weekly };
}

/**
 * A failed answer from the backend, or from the Custom endpoint `name`: 429 a usage limit until the reset it names, 401
 * a token that may only have run out (refreshed once), 403 a refused sign-in, anything else as it is.
 */
export function classifyBackend(status: number, headers: Headers, text: string, name = 'ChatGPT'): RouteFailure {
  const body = rec(parseJson(text));
  const error = rec(body.error);
  const said = maskedStart(str(error.message) || str(body.detail) || str(body.message), 160);
  const reason = `${name} answered ${status}${said ? `: ${said}` : ''}`;
  if (status === 429) {
    const resetsAt = num(error.resets_at);
    const resetsIn = num(error.resets_in_seconds);
    const until =
      resetsAt > 0
        ? resetsAt * 1000
        : resetsIn > 0
          ? Date.now() + resetsIn * 1000
          : headers.get('retry-after')
            ? retryAfter(headers.get('retry-after'), Date.now())
            : Date.now() + DEFAULT_LIMIT_MS;
    return { kind: 'limited', until, reason };
  }
  if (status === 401) return { kind: 'refused', reason, stale: true };
  if (status === 403) return { kind: 'refused', reason };
  return { kind: 'other', status: status >= 400 ? status : 502, reason };
}

const modelListSchema = z.object({
  models: z.array(
    z.object({
      slug: z.string().min(1),
      display_name: z.string().optional(),
      visibility: z.string().optional(),
      supported_reasoning_levels: z.array(z.object({ effort: z.string() })).optional(),
    }),
  ),
});

const EFFORTS = Object.values(Effort) as string[];

/**
 * Codex's models on a ChatGPT account through the Claude Code harness (docs/specs/agents-and-accounts.md): each
 * Messages request Claude Code sends becomes a Responses request to the Codex backend with the account's token, and
 * the answer comes back as Anthropic's. The Responses door uses the same backend for a Codex run, unchanged. With
 * `endpoint` the address is an account's Custom endpoint, which takes the same request with its own key in that header.
 */
export class ChatgptRoute implements HarnessRoute {
  readonly agent = Agent.Codex;
  readonly smallModel: string = Model.GptLuna;

  /** Who answers, for the reasons a run shows. */
  private readonly name: string;

  constructor(
    private readonly baseUrl: string,
    private readonly endpoint: EndpointAuth | null = null,
  ) {
    this.name = endpoint === null ? 'ChatGPT' : new URL(baseUrl).host;
  }

  /** POSTs a Responses request to the backend on the account; the caller reads the answer. */
  async post(body: Json, tokens: ProviderTokens, session: string | null, signal: AbortSignal): Promise<Response> {
    return fetch(`${this.base()}/responses`, {
      method: 'POST',
      headers:
        this.endpoint === null ? backendHeaders(tokens, session) : endpointHeaders(tokens.access_token, this.endpoint),
      body: JSON.stringify(forBackend(body)),
      // A followed redirect takes `x-api-key` along to any host.
      redirect: 'manual',
      signal,
    });
  }

  async messages(request: Json, tokens: ProviderTokens, signal: AbortSignal): Promise<RouteAnswer> {
    const model = str(request.model) || this.smallModel;
    const session = sessionOf(request);
    const body = toResponses(request, model, SPEC, session);
    const idle = new AbortController();
    let timer = setTimeout(() => idle.abort(new Error(`${this.name} stopped answering`)), IDLE_MS);
    const awake = () => {
      clearTimeout(timer);
      timer = setTimeout(() => idle.abort(new Error(`${this.name} stopped answering`)), IDLE_MS);
    };
    let response: Response;
    try {
      response = await this.post(body, tokens, session, AbortSignal.any([signal, idle.signal]));
    } catch (error) {
      clearTimeout(timer);
      throw error;
    }
    if (!response.ok || response.body === null) {
      clearTimeout(timer);
      const text = await response.text().catch(() => '');
      return { ok: false, failure: classifyBackend(response.status, response.headers, text, this.name) };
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
    return { ok: true, events: events(), windows: this.endpoint === null ? backendWindows(response.headers) : null };
  }

  countTokens(request: Json): number {
    return estimateTokens(request);
  }

  async models(tokens: ProviderTokens, signal: AbortSignal): Promise<AgentModel[]> {
    const response = await fetch(`${this.base()}/models?client_version=${CLIENT_VERSION}`, {
      headers: { ...backendHeaders(tokens, null), accept: 'application/json' },
      signal,
    });
    if (!response.ok) throw new Error(`ChatGPT answered ${response.status} for its model list`);
    const listed = modelListSchema.parse(await response.json());
    return listed.models
      .filter((one) => agentOf(one.slug) === Agent.Codex && one.visibility !== 'hide')
      .map((one) => {
        const efforts = (one.supported_reasoning_levels ?? [])
          .map((level) => level.effort)
          .filter((effort): effort is Effort => EFFORTS.includes(effort));
        return {
          id: one.slug,
          agent: Agent.Codex,
          name: AGENT_MODELS.find((model) => model.id === one.slug)?.name ?? one.display_name ?? one.slug,
          efforts: efforts.length > 0 ? efforts : [Effort.Low, Effort.Medium, Effort.High],
        };
      });
  }

  private base(): string {
    return this.baseUrl.replace(/\/+$/, '');
  }
}

/** A stable conversation id from Claude Code's `metadata.user_id`, which names its session; none without one. */
function sessionOf(request: Json): string | null {
  const user = str(rec(request.metadata).user_id);
  if (user === '') return null;
  const hex = createHash('sha256').update(`codex:${user}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The ChatGPT route; the Codex sign-in's `apiBase` endpoint replaces the backend. */
export function chatgptRoute(endpoints: SignInEndpoints | undefined): ChatgptRoute {
  const base = endpoints?.apiBase;
  return new ChatgptRoute(typeof base === 'string' ? base : CODEX_BACKEND);
}
