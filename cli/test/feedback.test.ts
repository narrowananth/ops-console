import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Runtime } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { feedback, triage } from '../src/feedback';

type Call = { method: string; url: string; body: unknown };

const REPORT = {
  id: 'fb_one',
  created_at: '2026-12-22T10:00:00.000Z',
  source: 'cli',
  session_id: null,
  kind: 'bug',
  subject: 'ops-console pair',
  expected: '',
  actual: 'the QR code is cut off',
  workaround: '',
  version: '1.0.0',
  platform: 'linux',
  trace: [],
  issue_url: 'https://github.com/example/ops-console/issues/new?title=Bug',
};

/** A daemon with the Feedback and Triage routes, recording each call. */
async function fakeDaemon(report = REPORT) {
  const calls: Call[] = [];
  const server: Server = createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => {
      raw += chunk;
    });
    request.on('end', () => {
      const body: unknown = raw === '' ? undefined : JSON.parse(raw);
      calls.push({ method: request.method ?? '', url: request.url ?? '', body });
      const send = (status: number, value: unknown) => {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(value));
      };
      const key = `${request.method} ${request.url}`;
      if (key === 'POST /api/feedback') return send(201, { data: { ...REPORT, ...(body as object) } });
      if (key === 'GET /api/feedback') return send(200, { data: [report] });
      if (key === 'POST /api/triage')
        return send(201, { data: { session_id: 'ses_9', title: 'Triage an Ops Console problem' } });
      send(404, { error: { code: 'not_found', message: 'no' } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const runtime: Runtime = {
    pid: process.pid,
    port: (server.address() as AddressInfo).port,
    version: '1.0.0',
    started_at: '',
    token: 't0ken',
  };
  return { calls, runtime };
}

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

function capture() {
  const lines = { out: [] as string[], err: [] as string[] };
  return {
    lines,
    out: (text: string) => lines.out.push(text),
    err: (text: string) => lines.err.push(text),
  };
}

describe('ops-console feedback and triage', () => {
  it('keeps a report through the daemon and prints the issue link, sending nothing else', async () => {
    const { calls, runtime } = await fakeDaemon();
    const io = capture();
    const code = await feedback(
      runtime,
      ['--kind', 'confusing', '--about', 'ops-console pair', 'the', 'QR', 'code', 'is', 'cut', 'off'],
      io.out,
      io.err,
    );
    expect(code).toBe(0);
    expect(calls).toEqual([
      {
        method: 'POST',
        url: '/api/feedback',
        body: {
          source: 'cli',
          kind: 'confusing',
          subject: 'ops-console pair',
          expected: '',
          actual: 'the QR code is cut off',
          workaround: '',
          session_id: null,
        },
      },
    ]);
    expect(io.lines.out.join('\n')).toContain('nothing was sent');
    expect(io.lines.out.join('\n')).toContain(REPORT.issue_url);
  });

  it('refuses a report with nothing said or an unknown kind, before calling the daemon', async () => {
    const { calls, runtime } = await fakeDaemon();
    const io = capture();
    expect(await feedback(runtime, [], io.out, io.err)).toBe(2);
    expect(await feedback(runtime, ['--kind', 'rant', 'it broke'], io.out, io.err)).toBe(2);
    expect(await feedback(runtime, ['it broke', '--about'], io.out, io.err)).toBe(2);
    expect(calls).toEqual([]);
  });

  it('lists the kept reports, as JSON for scripts', async () => {
    const { runtime } = await fakeDaemon();
    const io = capture();
    expect(await feedback(runtime, ['list'], io.out, io.err)).toBe(0);
    expect(io.lines.out[0]).toContain('ops-console pair');
    expect(await feedback(runtime, ['list', '--json'], io.out, io.err)).toBe(0);
    expect(JSON.parse(io.lines.out[1] ?? '')).toEqual([REPORT]);
  });

  it('prints a control character in a report as text, and accents and emoji as they are', async () => {
    const report = { ...REPORT, subject: 'Aperçu 🚀 \u001b]0;pwned\u0007\u009b2J\nmore' };
    const { runtime } = await fakeDaemon(report);
    const io = capture();
    expect(await feedback(runtime, ['list'], io.out, io.err)).toBe(0);
    expect(io.lines.out[0]).toContain('Aperçu 🚀 \\u001b]0;pwned\\u0007\\u009b2J more');
    expect(await feedback(runtime, ['list', '--json'], io.out, io.err)).toBe(0);
    expect(io.lines.out.join('\n')).not.toMatch(/[^\P{Cc}\n]/u);
    expect(JSON.parse(io.lines.out[1] ?? '')).toEqual([report]);
  });

  it('starts a Triage Session with what went wrong and prints where to open it', async () => {
    const { calls, runtime } = await fakeDaemon();
    const io = capture();
    expect(await triage(runtime, ['pairing', 'fails'], io.out, io.err)).toBe(0);
    expect(calls).toEqual([{ method: 'POST', url: '/api/triage', body: { description: 'pairing fails' } }]);
    expect(io.lines.out[0]).toContain(`http://127.0.0.1:${runtime.port}/sessions?session=ses_9`);
  });
});
