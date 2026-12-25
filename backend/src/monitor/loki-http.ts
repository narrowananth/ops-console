import type { LogSetup } from '@ops-console/shared';
import { z } from 'zod';
import {
  HostedAuthError,
  HostedFailed,
  HostedRateLimited,
  HostedUnreachable,
  HostedUnreadable,
  reasonOf,
} from '../connectors/hosted-mcp';
import { maskedStart } from '../secrets/secret-values';

/** The Keychain item of the token for a direct Loki, one for each setup. */
export const lokiTokenKey = (setup: LogSetup): string => `connection:loki_logs_token_${setup}`;

const TIMEOUT_MS = 20_000;
const MAX_URL_LENGTH = 500;

/** Who answers: a Loki at its own address, or a Grafana whose data source proxy reaches the Loki. */
export type LokiWho = 'Loki' | 'Grafana';

const NOT_A_LOKI = 'that address is not a Loki';
const NOT_A_GRAFANA = 'that address is not a Grafana';
export const NO_LOKI_SOURCE = 'that Grafana has no Loki data source';
const TOKEN_REFUSED = 'Loki refused the token';
export const GRAFANA_TOKEN_REFUSED = 'Grafana refused the token';
export const tokenRefused = (who: LokiWho): string => (who === 'Grafana' ? GRAFANA_TOKEN_REFUSED : TOKEN_REFUSED);

/** A Loki's own address as the daemon reads it: no query and no trailing slash. Throws the reason it is refused. */
export function lokiAddress(value: string): string {
  const text = value.trim();
  if (text === '') throw new Error('a Loki address is required');
  if (text.length > MAX_URL_LENGTH) throw new Error(`the Loki address is longer than ${MAX_URL_LENGTH} characters`);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error('the Loki address must be a URL such as http://localhost:3100');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('the Loki address must start with http:// or https://');
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error('the Loki address must not hold a user or password: use the Token field');
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

export type LokiTarget = { url: string; orgId: string; token: string | null };

/** What the reader takes from either route: log lines, or metric samples, with the labels of their stream. */
export type LokiAnswer = {
  data: {
    timestamp?: string;
    line?: string;
    labels: Record<string, string>;
    value?: number;
    values?: { timestamp: string; value: number }[];
  }[];
};

const labels = z.record(z.string(), z.string());
const sample = z.tuple([z.number(), z.string()]);
const queryAnswer = z.object({
  status: z.literal('success'),
  data: z.discriminatedUnion('resultType', [
    z.object({ resultType: z.literal('vector'), result: z.array(z.object({ metric: labels, value: sample })) }),
    z.object({
      resultType: z.literal('matrix'),
      result: z.array(z.object({ metric: labels, values: z.array(sample) })),
    }),
    z.object({
      resultType: z.literal('streams'),
      // Loki 3 may add a third element, the line's structured metadata.
      result: z.array(z.object({ stream: labels, values: z.array(z.tuple([z.string(), z.string()], z.unknown())) })),
    }),
  ]),
});
const labelsAnswer = z.object({ status: z.literal('success'), data: z.array(z.string()).optional() });

const count = (value: string): number => (Number.isFinite(Number(value)) ? Number(value) : 0);
const isoOf = (seconds: number): string => new Date(seconds * 1000).toISOString();

function parse(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

type Reply = { status: number; body: string };

/** One GET to the address the operator typed, with the tenant and token when given. A redirect is not followed, so the token goes nowhere else. */
async function fetchReply(url: URL, target: Pick<LokiTarget, 'orgId' | 'token'>, signal?: AbortSignal): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (target.orgId !== '') headers['X-Scope-OrgID'] = target.orgId;
  if (target.token !== null) headers.Authorization = `Bearer ${target.token}`;
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers,
      redirect: 'manual',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    return { status: response.status, body: await response.text() };
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    throw new HostedUnreachable(reasonOf(error));
  }
}

/** A self-hosted Grafana's Loki data sources, listed with a service account token. */
export class GrafanaApi {
  private readonly base: string;

  constructor(
    url: string,
    private readonly token: string,
  ) {
    this.base = lokiAddress(url);
  }

  get host(): string {
    return new URL(this.base).host;
  }

  /** `GET /api/datasources`, the ones of type `loki`. Throws when the token is refused or the address is no Grafana. */
  async lokiSources(): Promise<{ uid: string; name: string }[]> {
    const reply = await fetchReply(new URL(`${this.base}/api/datasources`), { orgId: '', token: this.token });
    if (reply.status === 401 || reply.status === 403) throw new HostedAuthError(GRAFANA_TOKEN_REFUSED);
    if (reply.status === 429) throw new HostedRateLimited('rate limit reached');
    if (reply.status >= 500)
      throw new HostedFailed(`Grafana answered HTTP ${reply.status}: ${maskedStart(reply.body.trim(), 300)}`);
    const parsed = z
      .array(z.looseObject({ uid: z.string(), name: z.string(), type: z.string() }))
      .safeParse(reply.status === 200 ? parse(reply.body) : null);
    if (!parsed.success) throw new HostedUnreadable(NOT_A_GRAFANA);
    return parsed.data.filter((source) => source.type.toLowerCase() === 'loki').map(({ uid, name }) => ({ uid, name }));
  }
}

/**
 * A Loki read through its own HTTP API, or through a Grafana's data source proxy, with the tenant and token the operator
 * gave. Each failure is one of the hosted
 * server errors, so a Scan and the health check read it as they read Grafana's. The answers come back in the rows
 * Grafana's `query_loki_logs` gives.
 */
export class LokiApi {
  private readonly base: string;
  /** Where the Loki API begins: the address itself, or Grafana's proxy to the data source `proxied`. */
  private readonly root: string;
  readonly who: LokiWho;

  /** Throws the reason when the address is refused. `proxied` is the data source uid of a Grafana. */
  constructor(
    private readonly target: LokiTarget,
    proxied?: string,
  ) {
    this.base = lokiAddress(target.url);
    this.root =
      proxied === undefined ? this.base : `${this.base}/api/datasources/proxy/uid/${encodeURIComponent(proxied)}`;
    this.who = proxied === undefined ? 'Loki' : 'Grafana';
  }

  /** `host:port` of the address, for messages. */
  get host(): string {
    return new URL(this.base).host;
  }

  /**
   * `GET /ready`, then `GET /loki/api/v1/labels`: the address is a Loki, it takes the token and it can be read. Through
   * Grafana's proxy only the labels are read: that proves the token, the data source and the Loki behind it.
   */
  async check(): Promise<void> {
    if (this.who === 'Loki') {
      const ready = await this.get('/ready');
      this.refuse(ready);
      if (!/ready/i.test(ready.body)) throw new HostedUnreadable(NOT_A_LOKI);
    }
    const read = await this.get('/loki/api/v1/labels');
    this.refuse(read);
    if (!labelsAnswer.safeParse(parse(read.body)).success) throw new HostedUnreadable(this.notA);
  }

  private get notA(): string {
    return this.who === 'Loki' ? NOT_A_LOKI : NOT_A_GRAFANA;
  }

  /** An instant or range query, answered in the rows of `query_loki_logs`. `args` are that tool's. */
  async query(args: Record<string, unknown>, signal?: AbortSignal): Promise<LokiAnswer> {
    const params: Record<string, string> = { query: String(args.logql) };
    const instant = args.queryType === 'instant';
    if (!instant) {
      if (typeof args.startRfc3339 === 'string') params.start = args.startRfc3339;
      if (typeof args.endRfc3339 === 'string') params.end = args.endRfc3339;
      if (typeof args.stepSeconds === 'number') params.step = `${args.stepSeconds}s`;
    }
    if (typeof args.limit === 'number') params.limit = String(args.limit);
    if (typeof args.direction === 'string') params.direction = args.direction;
    const answered = await this.get(instant ? '/loki/api/v1/query' : '/loki/api/v1/query_range', params, signal);
    if (answered.status >= 400 && answered.status < 500 && ![401, 403, 429].includes(answered.status)) {
      throw new HostedFailed(`${this.who} answered HTTP ${answered.status}: ${maskedStart(answered.body.trim(), 300)}`);
    }
    this.refuse(answered);
    const parsed = queryAnswer.safeParse(parse(answered.body));
    if (!parsed.success) throw new HostedUnreadable(`${this.who} gave an answer the console cannot read`);
    const { data } = parsed.data;
    if (data.resultType === 'vector') {
      return {
        data: data.result.map(({ metric, value }) => ({
          labels: metric,
          value: count(value[1]),
          timestamp: isoOf(value[0]),
        })),
      };
    }
    if (data.resultType === 'matrix') {
      return {
        data: data.result.map(({ metric, values }) => ({
          labels: metric,
          values: values.map(([at, value]) => ({ timestamp: isoOf(at), value: count(value) })),
        })),
      };
    }
    // A line's time stays in the nanoseconds Loki wrote, so two lines of one millisecond stay two.
    return {
      data: data.result.flatMap(({ stream, values }) =>
        values.map(([timestamp, line]) => ({ timestamp, line, labels: stream })),
      ),
    };
  }

  /** Throws for a reply that is not a Loki's success: a refused token, a limit, a server error, or no Loki at all. */
  private refuse({ status, body }: Reply): void {
    if (status >= 200 && status < 300) return;
    if (status === 401 || status === 403) throw new HostedAuthError(tokenRefused(this.who));
    if (status === 429) throw new HostedRateLimited('rate limit reached');
    if (status >= 500) throw new HostedFailed(`${this.who} answered HTTP ${status}: ${maskedStart(body.trim(), 300)}`);
    throw new HostedUnreadable(this.notA);
  }

  private get(path: string, params: Record<string, string> = {}, signal?: AbortSignal): Promise<Reply> {
    const url = new URL(`${this.root}${path}`);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    return fetchReply(url, this.target, signal);
  }
}
