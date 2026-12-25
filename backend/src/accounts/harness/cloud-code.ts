import { createHash } from 'node:crypto';
import { AGENT_MODELS, type Agent, type AgentModel, Effort } from '@ops-console/shared';
import { maskedStart } from '../../secrets/secret-values';
import type { ProviderTokens } from '../sign-in/provider-sign-in';
import type { UsageReading } from '../usage-source';
import { type AnthropicEvent, arr, estimateTokens, isRecord, type Json, parseJson, rec, str } from './anthropic';
import { GoogleContentToAnthropic, type GoogleModel, type ToolNaming, toGoogleContent } from './google-content';
import { DEFAULT_LIMIT_MS, type HarnessRoute, type RouteAnswer, type RouteFailure } from './harness-route';
import { sseEvents } from './sse';

/** A request to Google that moves no byte for this long is given up; a long thought still streams. */
const IDLE_MS = 5 * 60_000;

/** Cloud Code answered a call that is not the chat itself (the project lookup, a model list) with an error. */
export class CloudCodeError extends Error {
  constructor(
    readonly status: number,
    readonly headers: Headers,
    readonly text: string,
    what: string,
  ) {
    super(`${what} answered ${status}`);
  }
}

/** POSTs `body` to Cloud Code's `v1internal:{method}` and reads its JSON; a failed answer throws `CloudCodeError`. */
export async function cloudCodeCall(
  base: string,
  method: string,
  headers: Record<string, string>,
  body: Json,
  signal: AbortSignal,
  what: string,
): Promise<Json> {
  const response = await fetch(`${base.replace(/\/+$/, '')}/v1internal:${method}`, {
    method: 'POST',
    headers: { ...headers, accept: 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  const text = await response.text();
  if (!response.ok) throw new CloudCodeError(response.status, response.headers, text, what);
  return rec(parseJson(text));
}

/** A project field of Cloud Code's answers, a bare id or `{ id }`, as its id; `null` for none. */
export function projectIdOf(value: unknown): string | null {
  const raw = (typeof value === 'string' ? value : str(rec(value).id)).trim();
  if (raw === '') return null;
  return raw.toLowerCase().startsWith('projects/') ? raw.slice('projects/'.length) : raw;
}

/** Go's duration text (`1h2m3.5s`, `500ms`) as milliseconds; `null` when it is not one. */
export function goDuration(text: string): number | null {
  const trimmed = text.trim().toLowerCase();
  if (!/^(\d+(\.\d+)?(ns|us|µs|ms|s|m|h))+$/.test(trimmed)) return null;
  const unit: Record<string, number> = { ns: 1e-6, us: 1e-3, µs: 1e-3, ms: 1, s: 1000, m: 60_000, h: 3_600_000 };
  let total = 0;
  for (const [, amount, , name] of trimmed.matchAll(/(\d+(\.\d+)?)(ns|us|µs|ms|s|m|h)/g)) {
    total += Number(amount) * (unit[name ?? 's'] ?? 0);
  }
  return total;
}

/** A wait Google names in an error message: "Your quota will reset after 2h3m4s." */
const MESSAGE_WAIT = /(?:reset|retry)s? (?:after|in) ((?:\d+(?:\.\d+)?(?:ms|h|m|s))+)/gi;

/**
 * When a Google rate limit lifts, as CLIProxy's Antigravity executor reads it: the longest of the error's RetryInfo
 * delay, its ErrorInfo quota reset (a delay or a time), a wait its message names, and `Retry-After`. A minute from now
 * when Google names none.
 */
export function googleReset(headers: Headers, body: unknown, now: number): number {
  let wait: number | null = null;
  const seen = (ms: number | null) => {
    if (ms !== null && Number.isFinite(ms) && ms >= 0 && (wait === null || ms > wait)) wait = ms;
  };
  const errors = (Array.isArray(body) ? body : [body]).flatMap((one) => [
    rec(rec(one).error),
    rec(rec(rec(one).response).error),
  ]);
  for (const error of errors) {
    for (const raw of arr(error.details)) {
      const detail = rec(raw);
      const type = str(detail['@type']);
      if (type.endsWith('google.rpc.RetryInfo')) seen(goDuration(str(detail.retryDelay)));
      if (type.endsWith('google.rpc.ErrorInfo')) {
        const metadata = rec(detail.metadata);
        seen(goDuration(str(metadata.quotaResetDelay)));
        const at = Date.parse(str(metadata.quotaResetTimeStamp));
        if (Number.isFinite(at)) seen(at - now);
      }
    }
    for (const match of str(error.message).matchAll(MESSAGE_WAIT)) seen(goDuration(match[1] ?? ''));
  }
  const header = headers.get('retry-after');
  if (header !== null && header.trim() !== '') {
    const seconds = Number(header);
    if (Number.isFinite(seconds)) seen(seconds * 1000);
    else if (Number.isFinite(Date.parse(header))) seen(Date.parse(header) - now);
  }
  return now + (wait ?? DEFAULT_LIMIT_MS);
}

/**
 * A failed Cloud Code answer: a 429 or `RESOURCE_EXHAUSTED` is a limit until the reset Google gives, a 401 a sign-in
 * whose token may only have run out (the relay refreshes it once), a 403 a refused sign-in, anything else an error.
 */
export function classifyGoogle(name: string, status: number, headers: Headers, text: string): RouteFailure {
  const body = parseJson(text);
  const error = rec(rec(Array.isArray(body) ? body[0] : body).error);
  const said = maskedStart(str(error.message) || str(error.status), 160);
  const reason = `${name} answered ${status}${said ? `: ${said}` : ''}`;
  if (status === 429 || str(error.status) === 'RESOURCE_EXHAUSTED') {
    return { kind: 'limited', until: googleReset(headers, body, Date.now()), reason };
  }
  if (status === 401) return { kind: 'refused', reason, stale: true };
  if (status === 403) return { kind: 'refused', reason };
  return { kind: 'other', status: status >= 400 ? status : 502, reason };
}

/** A stable session id from Claude Code's `metadata.user_id`, which names its session; none without one. */
export function sessionOf(request: Json, salt: string): string | null {
  const user = str(rec(request.metadata).user_id);
  if (user === '') return null;
  return createHash('sha256').update(`${salt}:${user}`).digest('hex').slice(0, 32);
}

/** `gemini-3.1-pro-preview` as `Gemini 3.1 Pro Preview`: an id the console's list does not name. */
export function titleOf(id: string): string {
  return (
    AGENT_MODELS.find((one) => one.id === id)?.name ??
    id
      .split('-')
      .filter(Boolean)
      .map((word) => (/^gpt$/i.test(word) ? 'GPT' : word.charAt(0).toUpperCase() + word.slice(1)))
      .join(' ')
  );
}

/** The console's efforts for a model: its thinking levels the pickers offer, or low to high for a budget. */
export function effortsOf(spec: GoogleModel): Effort[] {
  const offered = Object.values(Effort) as string[];
  const levels = spec.levels.filter((level): level is Effort => offered.includes(level));
  if (levels.length > 0) return levels;
  return spec.maxBudget > 0 ? [Effort.Low, Effort.Medium, Effort.High] : [Effort.Medium];
}

/** What sets one Cloud Code agent apart: Gemini CLI's Code Assist, or Antigravity. */
export type CloudCodeProvider = {
  agent: Agent;
  /** The provider's name, as failures name it. */
  name: string;
  /** Cloud Code's base, before `/v1internal:…`. */
  baseUrl: string;
  smallModel: string;
  /** The model's thinking levels and ceilings. */
  spec(model: string): GoogleModel;
  /** Tool names the provider renames. */
  naming?: ToolNaming;
  /** The client's own headers, the token included, for a request on `model` (none for a model list). */
  headers(tokens: ProviderTokens, model: string | null): Record<string, string>;
  /** The account's Cloud Code project. Throws `CloudCodeError` when Cloud Code refuses to name it. */
  project(tokens: ProviderTokens, signal: AbortSignal): Promise<string>;
  /** The streamed request around the translated `content`, as the client sends it. */
  envelope(content: Json, model: string, project: string, request: Json): Json;
  /** The account's models, from Cloud Code. */
  models(tokens: ProviderTokens, signal: AbortSignal): Promise<AgentModel[]>;
  /** The account's usage windows, where the provider names them. */
  limits?(tokens: ProviderTokens, signal: AbortSignal): Promise<Omit<UsageReading, 'email'> | null>;
};

/**
 * A harness route to Google's Cloud Code API (`v1internal:streamGenerateContent?alt=sse`) with the account's Google
 * sign-in and its project, as Gemini CLI and CLIProxy's Antigravity executor send a chat: the Messages request
 * translated to generateContent, wrapped in the client's envelope, and each streamed `response` translated back.
 */
export class CloudCodeRoute implements HarnessRoute {
  readonly agent: Agent;
  readonly smallModel: string;

  constructor(private readonly provider: CloudCodeProvider) {
    this.agent = provider.agent;
    this.smallModel = provider.smallModel;
  }

  async messages(request: Json, tokens: ProviderTokens, signal: AbortSignal): Promise<RouteAnswer> {
    const { provider } = this;
    const model = str(request.model) || this.smallModel;
    let project: string;
    try {
      project = await provider.project(tokens, signal);
    } catch (error) {
      if (!(error instanceof CloudCodeError)) throw error;
      return { ok: false, failure: classifyGoogle(provider.name, error.status, error.headers, error.text) };
    }
    const content = toGoogleContent(request, provider.spec(model), provider.naming);
    const body = provider.envelope(content, model, project, request);
    const idle = new AbortController();
    let timer = setTimeout(() => idle.abort(new Error(`${provider.name} stopped answering`)), IDLE_MS);
    const awake = () => {
      clearTimeout(timer);
      timer = setTimeout(() => idle.abort(new Error(`${provider.name} stopped answering`)), IDLE_MS);
    };
    let response: Response;
    try {
      response = await fetch(`${this.base()}/v1internal:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: { ...provider.headers(tokens, model), accept: 'text/event-stream' },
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
      return { ok: false, failure: classifyGoogle(provider.name, response.status, response.headers, text) };
    }
    const translator = new GoogleContentToAnthropic(request, model, provider.naming);
    const stream = response.body;
    async function* events(): AsyncGenerator<AnthropicEvent> {
      try {
        for await (const event of sseEvents(stream, awake)) {
          const chunk = parseJson(event.data);
          if (!isRecord(chunk)) continue;
          yield* translator.push(isRecord(chunk.response) ? chunk.response : chunk);
        }
        yield* translator.end();
      } finally {
        clearTimeout(timer);
      }
    }
    // Cloud Code's chat answers name no usage window.
    return { ok: true, events: events(), windows: null };
  }

  countTokens(request: Json): number {
    return estimateTokens(request);
  }

  async limits(tokens: ProviderTokens, signal: AbortSignal): Promise<Omit<UsageReading, 'email'> | null> {
    return this.provider.limits ? this.provider.limits(tokens, signal) : null;
  }

  models(tokens: ProviderTokens, signal: AbortSignal): Promise<AgentModel[]> {
    return this.provider.models(tokens, signal);
  }

  private base(): string {
    return this.provider.baseUrl.replace(/\/+$/, '');
  }
}
