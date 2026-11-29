import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FakeGrafana } from './loki-logs';

type Labels = Record<string, string>;
type Behavior = 'notALoki' | 'notReady' | 'throttle' | null;

/** What the fake received: the path, the query string and the headers. */
export type LokiRequest = { path: string; query: URLSearchParams; headers: IncomingHttpHeaders };

type Source = { uid: string; name: string; type: string };

/**
 * A stand-in for a Loki's own HTTP API on loopback: `/ready`, `/loki/api/v1/labels`, `query` and `query_range`. With
 * `grafana()` it is a self-hosted Grafana in front of that Loki instead: `GET /api/datasources` and the data source proxy
 * `/api/datasources/proxy/uid/<uid>/loki/api/v1/...`. It
 * evaluates LogQL with the same engine as `FakeGrafana`, over the streams a test wrote, and answers in Loki's own
 * shapes (a vector, a matrix, streams) instead of the MCP tool's rows.
 */
export class FakeLoki {
  readonly requests: LokiRequest[] = [];
  private behavior: Behavior = null;
  private token: string | null = null;
  private org: string | null = null;
  private sources: Source[] | null = null;

  private constructor(
    private readonly engine: FakeGrafana,
    private readonly server: Server,
  ) {}

  static async start(): Promise<FakeLoki> {
    const engine = await FakeGrafana.start();
    const holder: { loki?: FakeLoki } = {};
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://fake');
      const reply = holder.loki?.answer({ path: url.pathname, query: url.searchParams, headers: request.headers });
      void Promise.resolve(reply).then((answered) => {
        response.writeHead(answered?.status ?? 500, { 'content-type': answered?.type ?? 'text/plain' });
        response.end(answered?.body ?? '');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    holder.loki = new FakeLoki(engine, server);
    return holder.loki;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  /** A stream with these labels holding `entries` (time in ms, and the JSON or plain line). */
  stream(labels: Labels, entries: { at: number; line: string | object }[] = []): this {
    this.engine.stream(labels, entries);
    return this;
  }

  /** Every request needs this bearer token, else 401. */
  requireToken(token: string): this {
    this.token = token;
    return this;
  }

  /** Every request needs this tenant in `X-Scope-OrgID`, else 401. */
  requireOrg(org: string): this {
    this.org = org;
    return this;
  }

  /** Answers as a Grafana with these data sources; the Loki behind the one named `loki` is this fake's streams. */
  grafana(sources: Source[] = [{ uid: 'loki-main', name: 'Loki (prod)', type: 'loki' }]): this {
    this.sources = sources;
    return this;
  }

  /** The server is some other web server (404 for every path), is not ready yet (503), or throttles queries (429). */
  behave(behavior: Behavior): this {
    this.behavior = behavior;
    return this;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
    await this.engine.close();
  }

  private async answer(request: LokiRequest): Promise<{ status: number; type?: string; body: string }> {
    this.requests.push(request);
    if (this.behavior === 'notALoki') return { status: 404, type: 'text/html', body: '<html>not here</html>' };
    if (this.token !== null && request.headers.authorization !== `Bearer ${this.token}`) {
      return { status: 401, body: 'Unauthorized' };
    }
    if (this.org !== null && request.headers['x-scope-orgid'] !== this.org) {
      return { status: 401, body: 'no org id' };
    }
    if (this.sources !== null) {
      if (request.path === '/api/datasources')
        return json(this.sources.map((source, id) => ({ id: id + 1, ...source })));
      const proxied = /^\/api\/datasources\/proxy\/uid\/([^/]+)(\/.*)$/.exec(request.path);
      const source = this.sources.find((one) => one.uid === proxied?.[1]);
      if (!proxied || !source || source.type !== 'loki') return { status: 404, body: 'Data source not found' };
      return this.lokiAnswer({ ...request, path: proxied[2] as string });
    }
    return this.lokiAnswer(request);
  }

  private async lokiAnswer(request: LokiRequest): Promise<{ status: number; type?: string; body: string }> {
    if (request.path === '/ready') {
      return this.behavior === 'notReady'
        ? { status: 503, body: 'Ingester not ready: waiting for 15s after being ready\n' }
        : { status: 200, body: 'ready\n' };
    }
    if (request.path === '/loki/api/v1/labels') {
      return json({ status: 'success', data: ['service_name', 'deployment_environment_name'] });
    }
    const instant = request.path === '/loki/api/v1/query';
    if (!instant && request.path !== '/loki/api/v1/query_range') return { status: 404, body: '404 page not found' };
    if (this.behavior === 'throttle') return { status: 429, body: 'too many outstanding requests' };
    return this.query(request.query, instant);
  }

  private async query(params: URLSearchParams, instant: boolean) {
    const logql = params.get('query') ?? '';
    const step = Number.parseInt(params.get('step') ?? '', 10);
    const limit = Number(params.get('limit'));
    const result = await this.engine.queryLogs({
      datasourceUid: 'loki-main',
      logql,
      queryType: instant ? 'instant' : 'range',
      ...(params.has('start') ? { startRfc3339: params.get('start') } : {}),
      ...(params.has('end') ? { endRfc3339: params.get('end') } : {}),
      ...(Number.isNaN(step) ? {} : { stepSeconds: step }),
      ...(limit > 0 ? { limit } : {}),
      ...(params.has('direction') ? { direction: params.get('direction') } : {}),
    });
    const text = result.content[0]?.text ?? '';
    if (result.isError) return { status: 400, body: text };
    const { data } = JSON.parse(text) as {
      data: {
        labels: Labels;
        value?: number;
        timestamp?: string;
        line?: string;
        values?: { timestamp: string; value: number }[];
      }[];
    };
    const seconds = (stamp: string) => Date.parse(stamp) / 1000;
    if (/^\s*sum/.test(logql) && instant) {
      return json({
        status: 'success',
        data: {
          resultType: 'vector',
          result: data.map((row) => ({
            metric: row.labels,
            value: [seconds(row.timestamp ?? ''), String(row.value)],
          })),
        },
      });
    }
    if (/^\s*sum/.test(logql)) {
      return json({
        status: 'success',
        data: {
          resultType: 'matrix',
          result: data.map((row) => ({
            metric: row.labels,
            values: (row.values ?? []).map((point) => [seconds(point.timestamp), String(point.value)]),
          })),
        },
      });
    }
    const streams = new Map<string, [string, string][]>();
    for (const row of data) {
      const key = JSON.stringify(row.labels);
      const nanoseconds = (BigInt(Date.parse(row.timestamp ?? '')) * 1_000_000n).toString();
      streams.set(key, [...(streams.get(key) ?? []), [nanoseconds, row.line ?? '']]);
    }
    return json({
      status: 'success',
      data: {
        resultType: 'streams',
        result: [...streams].map(([key, values]) => ({ stream: JSON.parse(key) as Labels, values })),
      },
    });
  }
}

const json = (value: unknown) => ({ status: 200, type: 'application/json', body: JSON.stringify(value) });
