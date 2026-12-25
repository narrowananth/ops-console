import { type ChildProcess, spawn } from 'node:child_process';
import { appendFile, readdir, readFile } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { Controller, Get, Logger, Module } from '@nestjs/common';
import {
  childProcessesSchema,
  logsPageSchema,
  otlpExportSchema,
  ProcessKind,
  RunOutcome,
  resourceHistorySchema,
  SessionState,
  spansPageSchema,
  summarizeTraceLines,
  systemFootprintSchema,
  traceFileStateSchema,
  traceFilesOldestFirst,
  traceSummarySchema,
} from '@ops-console/shared';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { DaemonLogger } from '../src/common/logger';
import { WsHub } from '../src/common/ws-hub';
import { OtlpExporter } from '../src/diagnostics/otlp-exporter';
import { ResourceMonitor } from '../src/diagnostics/resource-monitor';
import { TraceFile } from '../src/diagnostics/trace-file';
import { SpanKind } from '../src/diagnostics/trace-spans';
import { startTestDaemon, type TestDaemon, tempDir } from './helpers';

@Controller('broken')
class BrokenController {
  @Get()
  fail(): never {
    throw new Error('boom');
  }
}

@Module({ controllers: [BrokenController] })
class BrokenModule {}

const running: TestDaemon[] = [];
const children: ChildProcess[] = [];
const servers: Server[] = [];

async function start(otlpEnv: NodeJS.ProcessEnv = {}): Promise<TestDaemon> {
  const daemon = await startTestDaemon({ modules: [{ module: BrokenModule }], otlpEnv });
  running.push(daemon);
  return daemon;
}

async function startIn(dataDir: string): Promise<TestDaemon> {
  const daemon = await startTestDaemon({ dataDir });
  running.push(daemon);
  return daemon;
}

afterEach(async () => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  for (const daemon of running.splice(0)) await daemon.stop();
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

const auth = (daemon: TestDaemon) => ({ Authorization: `Bearer ${daemon.token}` });
const get = (daemon: TestDaemon, path: string) => request(daemon.url).get(`/api${path}`).set(auth(daemon));

type Received = { path: string; headers: IncomingHttpHeaders; body: unknown };

/** A local OTLP receiver: keeps what it is sent and answers `status`. */
async function receiver(status = 200): Promise<{ url: string; received: Received[] }> {
  const received: Received[] = [];
  const server = createServer((req, res) => {
    let text = '';
    req.on('data', (chunk) => {
      text += chunk;
    });
    req.on('end', () => {
      received.push({ path: req.url ?? '', headers: req.headers, body: JSON.parse(text) });
      res.statusCode = status;
      res.end('{}');
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received };
}

describe('daemon log', () => {
  it('tails the lines it writes, from a cursor, at a level and above, with known secrets masked', async () => {
    const daemon = await start();
    const first = logsPageSchema.parse((await get(daemon, '/diagnostics/logs')).body);
    const cursor = Number(first.meta.next_cursor);
    const logger = new Logger('diagnostics-test');
    logger.log('an info line');
    logger.warn('a warning line');
    logger.error('an error line');

    const all = logsPageSchema.parse((await get(daemon, `/diagnostics/logs?after=${cursor}`)).body);
    expect(all.data.map((line) => [line.level, line.context, line.message])).toEqual([
      ['info', 'diagnostics-test', 'an info line'],
      ['warn', 'diagnostics-test', 'a warning line'],
      ['error', 'diagnostics-test', 'an error line'],
    ]);
    const warnings = logsPageSchema.parse((await get(daemon, `/diagnostics/logs?after=${cursor}&level=warn`)).body);
    expect(warnings.data.map((line) => line.message)).toEqual(['a warning line', 'an error line']);
    // The cursor is the newest line written, so a filtered tail does not ask again for the info line it skipped.
    expect(Number(warnings.meta.next_cursor)).toBe(all.data.at(-1)?.seq);
    const after = logsPageSchema.parse(
      (await get(daemon, `/diagnostics/logs?after=${warnings.meta.next_cursor}&level=warn`)).body,
    );
    expect(after.data).toEqual([]);
    expect(after.meta.started_at).toBe(first.meta.started_at);

    expect((await get(daemon, '/diagnostics/logs?level=loud')).status).toBe(400);
  });

  it('writes a control character as its code, and keeps the lines of a stack', () => {
    const written: string[] = [];
    const logger = new DaemonLogger((line) => written.push(line));
    logger.error('branch \u001b]0;pwned\u0007\u009b2J\rgone\n    at run (a.ts:1)', 'git\u001b[2J');
    expect(written[0]).toMatch(
      / ERROR \[git\\u001b\[2J\] branch \\u001b\]0;pwned\\u0007\\u009b2J\\u000dgone\n {4}at run \(a\.ts:1\)$/,
    );
  });

  it('leaves out lines below the level the operator set, and logs pushed events while asked to', async () => {
    const daemon = await start();
    expect((await get(daemon, '/diagnostics/daemon-log')).body.data).toEqual({
      level: 'info',
      websocket_events: false,
    });
    const put = (body: object) => request(daemon.url).put('/api/diagnostics/daemon-log').set(auth(daemon)).send(body);
    await put({ level: 'warn', websocket_events: false }).expect(200);
    const logger = new Logger('diagnostics-test');
    logger.log('quiet info line');
    logger.warn('loud warning line');
    expect(daemon.log.some((line) => line.includes('quiet info line'))).toBe(false);
    expect(daemon.log.some((line) => line.includes('loud warning line'))).toBe(true);

    await put({ level: 'info', websocket_events: true }).expect(200);
    // Saving a setting pushes settings.updated, which is now logged by name and size.
    await put({ level: 'info', websocket_events: true }).expect(200);
    expect(daemon.log.some((line) => /\[WsHub\] pushed settings\.updated \(\d+ bytes\)/.test(line))).toBe(true);
    await put({ level: 'loud', websocket_events: true }).expect(400);
  });
});

describe('trace spans', () => {
  it('records requests by route pattern, failures by code, and leaves out its own polling', async () => {
    const daemon = await start();
    await get(daemon, '/settings').expect(200);
    await get(daemon, '/settings').expect(200);
    await get(daemon, '/broken').expect(500);
    await get(daemon, '/diagnostics/logs').expect(200);

    const summary = traceSummarySchema.parse((await get(daemon, '/diagnostics/traces')).body.data);
    const names = summary.top_spans.map((span) => span.name);
    expect(summary.top_spans.find((span) => span.name === 'GET /api/settings')?.count).toBe(2);
    expect(names.some((name) => name.includes('diagnostics'))).toBe(false);
    expect(summary.latest_failures).toEqual([expect.objectContaining({ name: 'GET /api/broken', cause: 'internal' })]);
    expect(summary.common_failures).toEqual([
      expect.objectContaining({ name: 'GET /api/broken', cause: 'internal', count: 1 }),
    ]);
    expect(summary.failure_count).toBe(1);
  });

  it('searches the spans by text, status and one failure, latest first', async () => {
    const daemon = await start();
    await get(daemon, '/settings').expect(200);
    await get(daemon, '/broken').expect(500);
    await get(daemon, '/broken').expect(500);
    const find = async (query: string) =>
      spansPageSchema.parse((await get(daemon, `/diagnostics/spans?${query}`).expect(200)).body);

    const settings = await find('q=API/Settings');
    expect(settings.data.map((span) => [span.name, span.cause])).toEqual([['GET /api/settings', null]]);
    expect((await find(`q=${settings.data[0]?.trace_id}`)).data).toHaveLength(1);

    const failed = await find('status=failed&kind=http&limit=1');
    expect(failed.meta.matched).toBe(2);
    expect(failed.data[0]?.attributes['http.response.status_code']).toBe(500);
    const one = `name=${encodeURIComponent('GET /api/broken')}&cause=`;
    expect((await find(`${one}internal`)).data).toHaveLength(2);
    expect((await find(`${one}other`)).data).toHaveLength(0);
    await get(daemon, '/diagnostics/spans?status=nope').expect(400);
  });

  it('keeps the heap growth of each request and the mean per name', async () => {
    const daemon = await start();
    await get(daemon, '/settings').expect(200);
    const summary = traceSummarySchema.parse((await get(daemon, '/diagnostics/traces')).body.data);
    expect(typeof summary.top_spans.find((span) => span.name === 'GET /api/settings')?.average_heap_delta_bytes).toBe(
      'number',
    );
  });

  it('keeps spans the web client sends as browser spans', async () => {
    const daemon = await start();
    const now = Date.now();
    await request(daemon.url)
      .post('/api/diagnostics/browser-spans')
      .set(auth(daemon))
      .send({
        spans: [
          { name: 'view /settings', start_ms: now - 40, end_ms: now, attributes: { 'page.route': '/settings' } },
          { name: 'fetch GET /api/sessions', start_ms: now - 900, end_ms: now - 10, failure: 'HTTP 500' },
        ],
      })
      .expect(204);
    const summary = traceSummarySchema.parse((await get(daemon, '/diagnostics/traces')).body.data);
    expect(summary.top_spans.map((span) => span.name)).toEqual(
      expect.arrayContaining(['view /settings', 'fetch GET /api/sessions']),
    );
    expect(summary.latest_failures).toEqual([
      expect.objectContaining({ name: 'fetch GET /api/sessions', cause: 'HTTP 500' }),
    ]);
    await request(daemon.url)
      .post('/api/diagnostics/browser-spans')
      .set(auth(daemon))
      .send({ spans: [{ name: '', start_ms: 0, end_ms: 1 }] })
      .expect(400);
  });

  it('names a request by its pattern, never its ids', async () => {
    const daemon = await start();
    await get(daemon, '/sessions/not-a-real-session-id/output');
    await get(daemon, '/no-such-route/not-a-real-id').expect(404);
    const summary = traceSummarySchema.parse((await get(daemon, '/diagnostics/traces')).body.data);
    expect(JSON.stringify(summary)).not.toContain('not-a-real');
    // A path no route matches is named by Nest's catch-all pattern.
    expect(summary.top_spans.map((span) => span.name)).toContain('GET /api*path');
  });

  it('records an agent run from working to finished, and a failed one with its error code', async () => {
    const daemon = await start();
    const hub = daemon.app.get(WsHub);
    const at = new Date().toISOString();
    const updated = (state: SessionState) => ({
      event: 'session.updated' as const,
      at,
      data: { session_id: 's1', title: 't', state, account_id: null, branch: null },
    });
    hub.publish(updated(SessionState.Working));
    await new Promise((resolve) => setTimeout(resolve, 30));
    hub.publish({
      event: 'session.finished',
      at,
      data: {
        session_id: 's1',
        message_id: 'm1',
        status: 'failed',
        state: SessionState.Failed,
        error_code: 'usage_limit',
        started_by: 'operator',
        outcome: RunOutcome.RateLimited,
      },
    });
    const summary = traceSummarySchema.parse((await get(daemon, '/diagnostics/traces')).body.data);
    const failure = summary.latest_failures.find((span) => span.name === 'run');
    expect(failure?.cause).toBe('usage_limit');
    expect(failure?.duration_ms).toBeGreaterThanOrEqual(25);
  });
});

describe('trace files', () => {
  it('writes each span to the trace file, which the trace summary reads', async () => {
    const dataDir = await tempDir();
    const daemon = await startTestDaemon({ dataDir, modules: [{ module: BrokenModule }] });
    await get(daemon, '/settings').expect(200);
    await get(daemon, '/broken').expect(500);
    await daemon.stop();

    const text = await readFile(path.join(dataDir, 'traces', 'daemon.trace.ndjson'), 'utf8');
    const summary = summarizeTraceLines(text.split('\n'), { now: Date.now(), sinceMs: 60_000, limit: 25 });
    expect(summary.skipped).toBe(0);
    expect(summary.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'GET /api/settings', count: 1, failed: 0 }),
        expect.objectContaining({ name: 'GET /api/broken', count: 1, failed: 1 }),
      ]),
    );
  });

  it('reports the file on disk with the lines that are no span as parse errors', async () => {
    const dataDir = await tempDir();
    const daemon = await startIn(dataDir);
    expect((await get(daemon, '/diagnostics/trace-file')).body.data).toBeNull();
    await get(daemon, '/settings').expect(200);
    const first = traceFileStateSchema.parse((await get(daemon, '/diagnostics/trace-file')).body.data);
    expect(first).toMatchObject({ files: 1, parse_errors: 0 });
    expect(first.spans).toBeGreaterThanOrEqual(1);
    expect(first.path).toBe(path.join(dataDir, 'traces', 'daemon.trace.ndjson'));
    await appendFile(first.path, 'not json\n{"name":"half"}\n');
    const after = traceFileStateSchema.parse((await get(daemon, '/diagnostics/trace-file')).body.data);
    expect(after.parse_errors).toBe(2);
    expect(after.bytes).toBeGreaterThan(first.bytes);
  });

  it('rotates at its size: the file moves to .1, older ones up, and the oldest drops off', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'daemon.trace.ndjson');
    const traces = new TraceFile({ file, maxBytes: 50, maxFiles: 2 });
    const span = (name: string, failure: string | null = null) => ({
      name,
      kind: SpanKind.Http,
      traceId: 't',
      spanId: 's',
      startMs: Date.now() - 5,
      endMs: Date.now(),
      attributes: {},
      failure,
    });
    for (const name of ['a', 'b', 'c', 'd']) {
      traces.add(span(name));
      await traces.flush();
    }
    traces.add(span('e', 'aborted'));
    await traces.flush();

    expect((await readdir(dir)).sort()).toEqual([
      'daemon.trace.ndjson',
      'daemon.trace.ndjson.1',
      'daemon.trace.ndjson.2',
    ]);
    const lines: string[] = [];
    for (const one of traceFilesOldestFirst(file, 2)) lines.push(...(await readFile(one, 'utf8')).split('\n'));
    const summary = summarizeTraceLines(lines, { now: Date.now(), sinceMs: null, limit: 25 });
    // Each line is past the limit, so each write rotates: the active file and two older ones are left.
    expect(summary.rows.map((row) => row.name).sort()).toEqual(['c', 'd', 'e']);
    expect(summary.rows.find((row) => row.name === 'e')).toMatchObject({ interrupted: 1, failed: 0 });
  });
});

describe('child processes', () => {
  it('lists a process the daemon started by name, and signals it only while it is the one picked', async () => {
    const daemon = await start();
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', 'secret-argument'], {
      stdio: 'ignore',
    });
    children.push(child);
    const pid = child.pid ?? 0;

    // The list shows the latest reading; the monitor's timer takes them, the test takes one now.
    await daemon.app.get(ResourceMonitor).sample();
    const list = childProcessesSchema.parse((await get(daemon, '/diagnostics/processes')).body.data);
    expect(list.signals).toEqual(process.platform === 'win32' ? ['SIGKILL'] : ['SIGINT', 'SIGKILL']);
    const found = list.processes.find((p) => p.pid === pid);
    expect(found).toMatchObject({ kind: ProcessKind.Other, depth: 1, label: null });
    expect(list.processes[0]).toMatchObject({ pid: process.pid, kind: ProcessKind.Daemon, depth: 0 });
    expect(JSON.stringify(list)).not.toContain('secret-argument');
    if (!found) return;

    const signal = (target: number, body: object) =>
      request(daemon.url).post(`/api/diagnostics/processes/${target}/signals`).set(auth(daemon)).send(body);
    const own = await signal(process.pid, { signal: list.signals[0], start_time_ms: 0 });
    expect([own.status, own.body.error.code]).toEqual([403, 'not_console_process']);
    const stale = await signal(pid, { signal: 'SIGKILL', start_time_ms: found.start_time_ms - 60_000 });
    expect([stale.status, stale.body.error.code]).toEqual([404, 'not_found']);
    expect(child.exitCode).toBeNull();

    const exited = new Promise((resolve) => child.once('exit', (_code, by) => resolve(by)));
    const sent = await signal(pid, { signal: 'SIGKILL', start_time_ms: found.start_time_ms });
    expect(sent.status).toBe(200);
    if (process.platform !== 'win32') expect(await exited).toBe('SIGKILL');
    else await exited;
  });

  it.skipIf(process.platform === 'win32')('refuses a process the daemon did not start', async () => {
    const daemon = await start();
    const response = await request(daemon.url)
      .post('/api/diagnostics/processes/1/signals')
      .set(auth(daemon))
      .send({ signal: 'SIGINT', start_time_ms: 0 });
    expect([response.status, response.body.error.code]).toEqual([403, 'not_console_process']);
  });
});

describe('system', () => {
  it('reports the machine, the daemon, the readings and the logs folder', async () => {
    const dataDir = await tempDir();
    const daemon = await startIn(dataDir);
    const system = systemFootprintSchema.parse((await get(daemon, '/diagnostics/system')).body.data);
    expect(system.cpus).toBeGreaterThan(0);
    expect(system.total_memory_bytes).toBeGreaterThan(0);
    expect(system.data_folder).toBe(dataDir);
    expect(system.daemon.pid).toBe(process.pid);
    expect(system.collector.interval_ms).toBeGreaterThan(0);
    expect(system.logs_folder.length).toBeGreaterThan(0);

    const retried = await request(daemon.url).post('/api/diagnostics/resources/samples').set(auth(daemon));
    expect(retried.status).toBe(200);
    expect(retried.body.data.samples).toBeGreaterThanOrEqual(1);
  });
});

describe('resources', () => {
  it('draws the readings of the daemon and its children into buckets', async () => {
    const daemon = await start();
    const monitor = daemon.app.get(ResourceMonitor);
    await monitor.sample();
    await monitor.sample();
    const history = resourceHistorySchema.parse(
      (await get(daemon, '/diagnostics/resources?window_ms=300000&bucket_ms=60000')).body.data,
    );
    expect(history.buckets.length).toBeGreaterThan(0);
    expect(history.buckets[0]?.max_rss_bytes).toBeGreaterThan(0);
    expect(history.top_processes.find((p) => p.pid === process.pid)).toMatchObject({
      kind: ProcessKind.Daemon,
      sample_count: 2,
    });
    expect((await get(daemon, '/diagnostics/resources?window_ms=7200000')).status).toBe(400);
  });
});

describe('OTLP export', () => {
  it('sends nothing and refuses a change when the Managed policy turns export off', async () => {
    const collector = await receiver();
    const daemon = await startTestDaemon({
      modules: [{ module: BrokenModule }],
      otlpEnv: { OPS_CONSOLE_OTLP_TRACES_URL: `${collector.url}/v1/traces` },
      policy: { schemaVersion: 1, organization: 'Example Corp', limits: { otlpExport: false } },
    });
    running.push(daemon);
    const state = otlpExportSchema.parse((await get(daemon, '/diagnostics/otlp')).body.data);
    expect(state.traces).toMatchObject({ url: null, source: 'off' });
    expect(state.policy_denied).toBe("Example Corp's policy does not allow OTLP export.");
    const put = await request(daemon.url)
      .put('/api/diagnostics/otlp')
      .set(auth(daemon))
      .send({ traces_url: `${collector.url}/v1/traces`, logs_url: null });
    expect(put.status).toBe(403);
    const check = await request(daemon.url)
      .post('/api/diagnostics/otlp/checks')
      .set(auth(daemon))
      .send({ signal: 'traces' });
    expect(check.status).toBe(403);
  });

  it('sends spans to a saved URL with no headers, and counts what went', async () => {
    const collector = await receiver();
    const daemon = await start({ OPS_CONSOLE_OTLP_HEADERS: 'x-api-key=only-for-env-urls' });
    const put = (body: object) => request(daemon.url).put('/api/diagnostics/otlp').set(auth(daemon)).send(body);

    const refused = await put({ traces_url: `${collector.url}/v1/traces?api_key=abc`, logs_url: null });
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toContain('OPS_CONSOLE_OTLP_HEADERS');
    expect((await put({ traces_url: 'http://user:pw@127.0.0.1:1/v1/traces', logs_url: null })).status).toBe(400);

    const saved = otlpExportSchema.parse(
      (await put({ traces_url: `${collector.url}/v1/traces`, logs_url: null })).body.data,
    );
    expect(saved.traces).toMatchObject({ source: 'settings', url: `${collector.url}/v1/traces`, header_names: [] });
    expect(saved.logs.source).toBe('off');

    await get(daemon, '/settings').expect(200);
    await daemon.app.get(OtlpExporter).flush();
    expect(collector.received).toHaveLength(1);
    const sent = collector.received[0];
    expect(sent?.path).toBe('/v1/traces');
    expect(sent?.headers['x-api-key']).toBeUndefined();
    expect(JSON.stringify(sent?.body)).toContain('GET /api/settings');

    const state = otlpExportSchema.parse((await get(daemon, '/diagnostics/otlp')).body.data);
    expect(state.traces.sent).toBeGreaterThan(0);
    expect(state.traces.last_sent_at).not.toBeNull();
  });

  it('takes the URL and headers from the environment, shows header names only, and counts a rejected send', async () => {
    const collector = await receiver(503);
    const daemon = await start({
      OPS_CONSOLE_OTLP_LOGS_URL: `${collector.url}/v1/logs?token=hidden-value`,
      OPS_CONSOLE_OTLP_HEADERS: 'x-api-key=secret-header-value',
    });
    const state = await get(daemon, '/diagnostics/otlp');
    expect(JSON.stringify(state.body)).not.toContain('secret-header-value');
    expect(JSON.stringify(state.body)).not.toContain('hidden-value');
    expect(state.body.data.logs).toMatchObject({
      source: 'environment',
      variable: 'OPS_CONSOLE_OTLP_LOGS_URL',
      header_names: ['x-api-key'],
      url: `${collector.url}/v1/logs?token=REDACTED`,
    });

    new Logger('diagnostics-test').warn('a line for the collector');
    await daemon.app.get(OtlpExporter).flush();
    const sent = collector.received.at(-1);
    expect(sent?.headers['x-api-key']).toBe('secret-header-value');
    expect(JSON.stringify(sent?.body)).toContain('a line for the collector');
    const after = otlpExportSchema.parse((await get(daemon, '/diagnostics/otlp')).body.data);
    expect(after.logs).toMatchObject({ last_error: 'HTTP 503', sent: 0 });
    expect(after.logs.failed).toBeGreaterThan(0);
  });

  it('tests a URL with an empty export: accepted, rejected or unreachable', async () => {
    const ok = await receiver(200);
    const denied = await receiver(401);
    const daemon = await start({ OPS_CONSOLE_OTLP_TRACES_URL: `${ok.url}/v1/traces`, OPS_CONSOLE_OTLP_HEADERS: 'k=v' });
    const check = (body: object) =>
      request(daemon.url).post('/api/diagnostics/otlp/checks').set(auth(daemon)).send(body);

    const running = await check({ signal: 'traces' });
    expect(running.body.data.result).toBe('accepted');
    expect(ok.received.at(-1)).toMatchObject({ body: { resourceSpans: [] } });
    expect(ok.received.at(-1)?.headers.k).toBe('v');

    const typed = await check({ signal: 'logs', url: `${denied.url}/v1/logs` });
    expect(typed.body.data).toEqual({ result: 'rejected', status: 401 });
    expect(denied.received.at(-1)?.headers.k).toBeUndefined();

    const closed = await check({ signal: 'logs', url: 'http://127.0.0.1:1/v1/logs' });
    expect(closed.body.data).toEqual({ result: 'unreachable', timed_out: false });
  });

  it('sends nothing while no URL is set', async () => {
    const daemon = await start({});
    await get(daemon, '/settings').expect(200);
    const exporter = daemon.app.get(OtlpExporter);
    await exporter.flush();
    const state = exporter.state();
    expect([state.traces.source, state.traces.sent, state.logs.source, state.logs.sent]).toEqual(['off', 0, 'off', 0]);
    expect([state.metrics.source, state.metrics.sent]).toEqual(['off', 0]);
  });

  it('sends metrics only to the URL the operator saved: memory, the event loop, requests by status class', async () => {
    const collector = await receiver();
    const daemon = await start({});
    const put = (body: object) => request(daemon.url).put('/api/diagnostics/otlp').set(auth(daemon)).send(body);
    // A setting saved before metrics existed still reads, with metrics off.
    expect((await put({ traces_url: null, logs_url: null })).body.data.metrics.source).toBe('off');
    await put({ traces_url: null, logs_url: null, metrics_url: `${collector.url}/v1/metrics` }).expect(200);

    await get(daemon, '/settings').expect(200);
    await get(daemon, '/no-such-route').expect(404);
    await daemon.app.get(OtlpExporter).flush();

    const sent = collector.received.at(-1);
    expect(sent?.path).toBe('/v1/metrics');
    const body = sent?.body as {
      resourceMetrics: { scopeMetrics: { metrics: { name: string; sum?: { dataPoints: unknown[] } }[] }[] }[];
    };
    const metrics = body.resourceMetrics[0]?.scopeMetrics[0]?.metrics ?? [];
    const names = metrics.map((metric) => metric.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'process.memory.rss',
        'process.cpu.utilization',
        'nodejs.eventloop.utilization',
        'nodejs.eventloop.delay.p99',
        'http.server.requests',
        'ops_console.otlp.export.failures',
      ]),
    );
    const requests = JSON.stringify(metrics.find((metric) => metric.name === 'http.server.requests'));
    expect(requests).toContain('2xx');
    expect(requests).toContain('4xx');
    expect(requests).not.toContain('/api/settings');
    const state = otlpExportSchema.parse((await get(daemon, '/diagnostics/otlp')).body.data);
    expect(state.metrics).toMatchObject({ source: 'settings', failed: 0 });
    expect(state.metrics.sent).toBeGreaterThan(0);
  });
});
