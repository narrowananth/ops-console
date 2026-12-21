import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { OtlpSignal, ProcessKind } from '@ops-console/shared';
import { describe, expect, it } from 'vitest';
import { otlpEnvironment, parseHeaders, redactUrl, resolveEndpoint } from '../src/diagnostics/otlp-config';
import {
  type ProcessReading,
  parseCimResources,
  parsePsResources,
  procStatCpuMs,
  psDuration,
} from '../src/diagnostics/process-readings';
import { formatElapsed, kindOf, procOomRaise, ResourceMonitor } from '../src/diagnostics/resource-monitor';
import { type Span, SpanKind, summarize } from '../src/diagnostics/trace-spans';
import { SessionProcessPids } from '../src/processes/session-process-pids';
import { tempDir } from './helpers';

describe('process readings', () => {
  it('reads ps durations as macOS and Linux print them', () => {
    expect(psDuration('0:00.12')).toBe(120);
    expect(psDuration('01:02')).toBe(62_000);
    expect(psDuration('1:02:03')).toBe(3_723_000);
    expect(psDuration('2-00:00:01')).toBe(172_801_000);
    expect(psDuration('nonsense')).toBeNull();
  });

  it('reads the ps table, names without their folder, even with spaces in the path', () => {
    const now = 10_000_000;
    const text = [
      '  100     1  20480   1.5   0:03.50    01:40 Ss   /usr/local/bin/node',
      '  200   100   1024   0.0   0:00.01    00:10 S    /Users/a/Library/Application Support/x/claude',
      'garbage line',
    ].join('\n');
    expect(parsePsResources(text, now)).toEqual([
      expect.objectContaining({
        pid: 100,
        ppid: 1,
        name: 'node',
        rssBytes: 20480 * 1024,
        cpuTimeMs: 3500,
        startTimeMs: now - 100_000,
      }),
      expect.objectContaining({ pid: 200, ppid: 100, name: 'claude', status: 'S', cpuPercent: 0, command: null }),
    ]);
  });

  it("reads Windows' CIM table, CPU time from 100 ns units", () => {
    const json = JSON.stringify([
      {
        ProcessId: 5,
        ParentProcessId: 4,
        Name: 'node.exe',
        CommandLine: 'node mcp-server.js',
        WorkingSetSize: 4096,
        UserModeTime: 20_000_000,
        KernelModeTime: 10_000_000,
        Created: 1234,
      },
    ]);
    expect(parseCimResources(json)).toEqual([
      expect.objectContaining({
        pid: 5,
        name: 'node',
        cpuTimeMs: 3000,
        rssBytes: 4096,
        startTimeMs: 1234,
        command: 'node mcp-server.js',
      }),
    ]);
  });
});

describe('Linux CPU time', () => {
  it('reads user and system ticks from /proc/<pid>/stat, a name with spaces and parentheses included', () => {
    const stat = '4242 (node (worker) x) S 1 4242 4242 0 -1 4194560 100 0 0 0 150 25 0 0 20 0 11 0 12345 0 0';
    expect(procStatCpuMs(stat)).toBe(1750);
    expect(procStatCpuMs('4242 (x) S 1')).toBeNull();
  });
});

describe('process kinds', () => {
  it('sorts processes under the daemon', () => {
    expect(kindOf({ name: 'node', command: '' }, null, false)).toBe(ProcessKind.Daemon);
    expect(kindOf({ name: 'zsh', command: '-zsh' }, ProcessKind.Daemon, true)).toBe(ProcessKind.Terminal);
    expect(kindOf({ name: 'npm', command: 'npm run dev' }, ProcessKind.Terminal, false)).toBe(ProcessKind.Terminal);
    expect(kindOf({ name: 'claude', command: 'claude --mcp-config {}' }, ProcessKind.Daemon, false)).toBe(
      ProcessKind.Agent,
    );
    expect(
      kindOf(
        { name: 'node', command: 'node /x/@anthropic-ai/claude-agent-sdk/cli.js --mcp-config {}' },
        ProcessKind.Daemon,
        false,
      ),
    ).toBe(ProcessKind.Agent);
    expect(
      kindOf(
        { name: 'node', command: 'node /x/@modelcontextprotocol/server-filesystem/dist/index.js' },
        ProcessKind.Agent,
        false,
      ),
    ).toBe(ProcessKind.McpServer);
    expect(kindOf({ name: 'bash', command: 'bash -c ls' }, ProcessKind.Agent, false)).toBe(ProcessKind.Agent);
    expect(kindOf({ name: 'git', command: 'git fetch' }, ProcessKind.Daemon, false)).toBe(ProcessKind.Other);
  });

  it('shows how long a process has run as t3code does', () => {
    expect(formatElapsed(65_000)).toBe('1:05');
    expect(formatElapsed(3_723_000)).toBe('1:02:03');
  });
});

describe('OOM score of agents', () => {
  it('raises each process under the daemon to 300 once, never the daemon and never one already higher', async () => {
    const proc = await tempDir();
    const score = async (pid: number, value?: string) => {
      const file = path.join(proc, String(pid), 'oom_score_adj');
      if (value === undefined) return (await readFile(file, 'utf8')).trim();
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, value);
      return value;
    };
    await score(10, '-900');
    await score(20, '0');
    await score(30, '500');
    const table = [
      {
        pid: 10,
        ppid: 1,
        startTimeMs: 1000,
        name: 'node',
        status: 'S',
        cpuTimeMs: 0,
        rssBytes: 1,
        cpuPercent: 0,
        command: 'node',
      },
      {
        pid: 20,
        ppid: 10,
        startTimeMs: 2000,
        name: 'claude',
        status: 'S',
        cpuTimeMs: 0,
        rssBytes: 1,
        cpuPercent: 0,
        command: 'claude',
      },
      {
        pid: 30,
        ppid: 10,
        startTimeMs: 2000,
        name: 'zsh',
        status: 'S',
        cpuTimeMs: 0,
        rssBytes: 1,
        cpuPercent: 0,
        command: 'zsh',
      },
    ];
    const raise = procOomRaise(proc);
    const raised: number[] = [];
    const monitor = new ResourceMonitor(
      new SessionProcessPids(),
      { read: async () => table, commandLines: async () => [] },
      10,
      5000,
      async (pid) => {
        raised.push(pid);
        await raise(pid);
      },
    );
    await monitor.sample(10_000);
    await monitor.sample(15_000);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(raised.sort()).toEqual([20, 30]);
    expect(await score(10)).toBe('-900');
    expect(await score(20)).toBe('300');
    expect(await score(30)).toBe('500');
  });
});

describe('resource monitor', () => {
  const reading = (over: Partial<ProcessReading>): ProcessReading => ({
    pid: 1,
    ppid: 0,
    startTimeMs: 1000,
    name: 'node',
    status: 'S',
    cpuTimeMs: 0,
    rssBytes: 100,
    cpuPercent: 7,
    command: null,
    ...over,
  });

  it('keeps one identity across reads, takes CPU from CPU time, and buckets the history', async () => {
    let table: ProcessReading[] = [];
    const commandLinesRead: number[] = [];
    const sessionProcesses = new SessionProcessPids();
    sessionProcesses.mark(30, 'dev server');
    const monitor = new ResourceMonitor(
      sessionProcesses,
      {
        read: async (spawned) => {
          spawned(40);
          return table;
        },
        commandLines: async () => {
          commandLinesRead.push(1);
          return [{ pid: 20, command: 'claude -p' }];
        },
      },
      10,
      5000,
      null,
    );
    table = [
      reading({ pid: 10, ppid: 1, cpuTimeMs: 0, startTimeMs: 10_000 }),
      reading({ pid: 20, ppid: 10, name: 'claude', cpuTimeMs: 0, startTimeMs: 15_000 }),
      reading({ pid: 30, ppid: 10, name: 'zsh', startTimeMs: 16_000 }),
      reading({ pid: 99, ppid: 1, name: 'elsewhere' }),
      // The monitor's own ps read.
      reading({ pid: 40, ppid: 10, name: 'ps', startTimeMs: 50_000 }),
      // A process that took a dead parent's pid: its parent id points at the daemon, which started after it.
      reading({ pid: 50, ppid: 10, name: 'stranger', startTimeMs: 1 }),
    ];
    await monitor.sample(55_000);
    // The next read of ps puts the start a second later: the same process.
    table = [
      reading({ pid: 10, ppid: 1, cpuTimeMs: 2500, rssBytes: 300, startTimeMs: 10_000 }),
      reading({ pid: 20, ppid: 10, name: 'claude', cpuTimeMs: 5000, startTimeMs: 16_000 }),
      reading({ pid: 30, ppid: 10, name: 'zsh', startTimeMs: 16_000 }),
    ];
    const sample = await monitor.sample(65_000);
    expect(sample.processes.map((p) => [p.pid, p.kind, p.label, p.cpuPercent, p.startTimeMs])).toEqual([
      [10, ProcessKind.Daemon, null, 25, 10_000],
      [20, ProcessKind.Agent, null, 50, 15_000],
      [30, ProcessKind.Terminal, 'dev server', 0, 16_000],
    ]);
    expect(commandLinesRead).toHaveLength(1);

    const history = monitor.history(60_000, 10_000, 66_000);
    expect(history.buckets).toEqual([
      expect.objectContaining({ max_cpu_percent: 21, max_rss_bytes: 300, max_process_count: 3 }),
      expect.objectContaining({ avg_cpu_percent: 75, max_cpu_percent: 75, max_rss_bytes: 500 }),
    ]);
    expect(history.top_processes[0]).toMatchObject({
      pid: 20,
      process_key: '20:15000',
      sample_count: 2,
      max_cpu_percent: 50,
    });
  });

  it('keeps the history and the error when a read fails', async () => {
    let fail = false;
    const monitor = new ResourceMonitor(
      new SessionProcessPids(),
      {
        read: async () => {
          if (fail) throw new Error('ps went away');
          return [reading({ pid: 10, ppid: 1 })];
        },
        commandLines: async () => [],
      },
      10,
    );
    await monitor.sample(1000);
    fail = true;
    await expect(monitor.sample(2000)).rejects.toThrow('ps went away');
    const listed = await monitor.processes(2000);
    expect(listed.error).toContain('ps went away');
    expect(listed.processes.map((p) => p.pid)).toEqual([10]);
    const history = monitor.history(60_000, 1000, 2000);
    expect(history.buckets).toHaveLength(1);
    expect(history.error).toContain('ps went away');
  });
});

describe('trace summary', () => {
  const span = (name: string, startMs: number, endMs: number, failure: string | null = null): Span => ({
    name,
    kind: SpanKind.Http,
    traceId: `t${startMs}`,
    spanId: `s${startMs}`,
    startMs,
    endMs,
    attributes: {},
    failure,
  });

  it('counts, ranks the busiest and slowest, and groups failures by name and cause', () => {
    const summary = summarize(
      [
        span('GET /a', 0, 10),
        span('GET /a', 100, 1200),
        span('GET /b', 200, 260, 'internal'),
        span('GET /b', 300, 2300, 'internal'),
        span('run', 400, 500, 'usage_limit'),
      ],
      5000,
    );
    expect(summary).toMatchObject({
      span_count: 5,
      failure_count: 3,
      slow_count: 2,
      first_span_at: new Date(0).toISOString(),
    });
    expect(summary.top_spans.map((s) => [s.name, s.count, s.failure_count, s.max_ms])).toEqual([
      ['GET /a', 2, 0, 1100],
      ['GET /b', 2, 2, 2000],
      ['run', 1, 1, 100],
    ]);
    expect(summary.slowest_spans[0]).toMatchObject({ name: 'GET /b', duration_ms: 2000 });
    expect(summary.latest_failures.map((f) => f.name)).toEqual(['GET /b', 'run', 'GET /b']);
    expect(summary.common_failures.map((f) => [f.name, f.cause, f.count])).toEqual([
      ['GET /b', 'internal', 2],
      ['run', 'usage_limit', 1],
    ]);
  });

  it('reads an empty set', () => {
    expect(summarize([], 0)).toMatchObject({ span_count: 0, first_span_at: null, top_spans: [] });
  });
});

describe('OTLP environment', () => {
  it("resolves endpoints in t3code's order, headers only with an environment URL", () => {
    const saved = 'http://saved.example.com/v1/traces';
    expect(resolveEndpoint(otlpEnvironment({}), OtlpSignal.Traces, saved)).toEqual({
      url: saved,
      headers: {},
      source: 'settings',
      variable: null,
    });
    expect(
      resolveEndpoint(otlpEnvironment({ OPS_CONSOLE_OTLP_HEADERS: 'a=b' }), OtlpSignal.Traces, saved)?.headers,
    ).toEqual({});
    const env = otlpEnvironment({
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector.example.com:4318/',
      OTEL_EXPORTER_OTLP_HEADERS: 'a=1,b=two%20words',
      OTEL_EXPORTER_OTLP_LOGS_HEADERS: 'b=3',
    });
    expect(resolveEndpoint(env, OtlpSignal.Logs, saved)).toEqual({
      url: 'http://collector.example.com:4318/v1/logs',
      headers: { a: '1', b: '3' },
      source: 'environment',
      variable: 'OTEL_EXPORTER_OTLP_ENDPOINT',
    });
    expect(resolveEndpoint(env, OtlpSignal.Traces, null)?.headers).toEqual({ a: '1', b: 'two words' });
    const own = otlpEnvironment({
      OPS_CONSOLE_OTLP_TRACES_URL: 'http://own.example.com/t',
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'http://otel.example.com/t',
    });
    expect(resolveEndpoint(own, OtlpSignal.Traces, saved)?.variable).toBe('OPS_CONSOLE_OTLP_TRACES_URL');
    expect(
      resolveEndpoint(otlpEnvironment({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: ' ' }), OtlpSignal.Traces, null),
    ).toBeNull();
    expect(
      resolveEndpoint(otlpEnvironment({ ...own, OTEL_SDK_DISABLED: 'true' }), OtlpSignal.Traces, saved),
    ).toBeNull();
  });

  it('redacts credentials and query values', () => {
    expect(redactUrl('https://u:p@collector.example.com/v1/logs?key=abc&x=1')).toBe(
      'https://REDACTED:REDACTED@collector.example.com/v1/logs?key=REDACTED&x=REDACTED',
    );
    expect(parseHeaders('no-equals,=x,k=v')).toEqual({ k: 'v' });
  });
});
