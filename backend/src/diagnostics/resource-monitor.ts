import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type ChildProcesses, ErrorCode, ProcessKind, ProcessSignal, type ResourceHistory } from '@ops-console/shared';
import { ApiError, validationFailed } from '../common/errors';
import { commandLines } from '../processes/process-tree';
import type { SessionProcessPids } from '../processes/session-process-pids';
import { type ProcessReading, readProcessResources } from './process-readings';

/** How often the table is read: each read on Windows starts PowerShell, so it reads less often there. */
export const SAMPLE_INTERVAL_MS = process.platform === 'win32' ? 15_000 : 5_000;
/** Readings kept: t3code's longest window. */
export const HISTORY_MS = 60 * 60_000;
/** `ps` gives elapsed time to the second: two reads of one process agree on its start within this. */
const SAME_START_MS = 2000;
const TOP_PROCESSES = 20;

/** Windows has no interrupt Node can send: its SIGINT ends the process at once, as SIGKILL does. */
export const SIGNALS: ProcessSignal[] =
  process.platform === 'win32' ? [ProcessSignal.Kill] : [ProcessSignal.Interrupt, ProcessSignal.Kill];

/** An agent's CLI, by its program name. */
const AGENT_NAMES = /^(claude|codex|cursor-agent|gemini|grok|qwen|opencode|deepseek|antigravity|droid|amp|copilot)$/i;
/** An agent's CLI run as a script (`node …/claude-code/cli.js`). */
const AGENT_SCRIPTS = /claude-agent-sdk|@anthropic-ai[\\/]claude-code|@openai[\\/]codex|cursor-agent|gemini-cli/i;
const MCP_COMMAND = /mcp|modelcontextprotocol/i;

/** What agents and every other process under the daemon get, so the OOM killer takes them before the daemon. */
export const AGENT_OOM_SCORE_ADJ = 300;

/** Raises one process's OOM score; errors (a process gone, a score it cannot lower back) are ignored. */
export type OomRaise = (pid: number) => Promise<void>;

/** Linux: writes `oom_score_adj` under `procRoot` when the process's own is lower. Raising needs no privilege. */
export function procOomRaise(procRoot = '/proc'): OomRaise {
  return async (pid) => {
    const file = path.join(procRoot, String(pid), 'oom_score_adj');
    try {
      const current = Number.parseInt((await readFile(file, 'utf8')).trim(), 10);
      if (Number.isInteger(current) && current >= AGENT_OOM_SCORE_ADJ) return;
      await writeFile(file, String(AGENT_OOM_SCORE_ADJ));
    } catch {
      // The process ended, or this kernel has no such file.
    }
  };
}

/** One process under the daemon in one reading. */
export type SampledProcess = {
  pid: number;
  ppid: number;
  startTimeMs: number;
  name: string;
  kind: ProcessKind;
  label: string | null;
  status: string;
  cpuPercent: number;
  rssBytes: number;
  cpuTimeMs: number;
  depth: number;
};

export type Sample = { atMs: number; processes: SampledProcess[] };

export type ResourceSources = {
  /** The whole table; `spawned` hears the pid of each program the read starts, so the tree leaves it out. */
  read: (spawned: (pid: number) => void) => Promise<ProcessReading[]>;
  /** Command lines, read only to sort a new process into its kind. */
  commandLines: () => Promise<{ pid: number; command: string }[]>;
};

const DEFAULT_SOURCES: ResourceSources = { read: readProcessResources, commandLines: () => commandLines() };

const key = (pid: number, startTimeMs: number) => `${pid}:${startTimeMs}`;

/** Both start times are known and the parent's is later than the child's, beyond what a read's rounding explains. */
const startedAfter = (parent: ProcessReading, child: ProcessReading) =>
  parent.startTimeMs > 0 && child.startTimeMs > 0 && parent.startTimeMs - child.startTimeMs > SAME_START_MS;

/** `12:04` or `1:02:03`, as t3code shows how long a process has run. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

/**
 * A process's kind: the daemon; a terminal and everything under it; an agent's CLI; a command line that names MCP
 * (after the agent test: an agent's own command line names its MCP config); else its parent's kind, or other straight
 * under the daemon.
 */
export function kindOf(
  reading: { name: string; command: string },
  parent: ProcessKind | null,
  isTerminal: boolean,
): ProcessKind {
  if (parent === null) return ProcessKind.Daemon;
  if (isTerminal || parent === ProcessKind.Terminal) return ProcessKind.Terminal;
  if (AGENT_NAMES.test(reading.name) || AGENT_SCRIPTS.test(reading.command)) return ProcessKind.Agent;
  if (MCP_COMMAND.test(reading.command)) return ProcessKind.McpServer;
  return parent === ProcessKind.Daemon ? ProcessKind.Other : parent;
}

/**
 * Reads the process table on a timer and keeps the daemon's own tree for an hour: its CPU, memory and kind per
 * process. Signals a process in the tree after a fresh read shows it is still the one picked.
 */
export class ResourceMonitor {
  private readonly samples: Sample[] = [];
  private timer: NodeJS.Timeout | undefined;
  private lastError: string | null = null;
  /** Kinds by process identity: a command line is read once per process. */
  private readonly kinds = new Map<string, ProcessKind>();
  private reading = false;

  constructor(
    private readonly sessionProcesses: SessionProcessPids,
    private readonly sources: ResourceSources = DEFAULT_SOURCES,
    readonly daemonPid: number = process.pid,
    readonly intervalMs: number = SAMPLE_INTERVAL_MS,
    private readonly raiseOom: OomRaise | null = process.platform === 'linux' ? procOomRaise() : null,
  ) {}

  /** The first reading comes one interval after the start, so a short-lived daemon reads nothing. */
  start(): void {
    this.timer = setInterval(() => {
      // One reading at a time: a slow PowerShell must not stack readings up behind it.
      if (this.reading) return;
      this.reading = true;
      void this.sample()
        .catch(() => {})
        .finally(() => {
          this.reading = false;
        });
    }, this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** The newest reading, if one was taken. */
  latest(): Sample | undefined {
    return this.samples.at(-1);
  }

  /** The process table, without the programs the read itself started. */
  private async read(): Promise<{ table: ProcessReading[]; all: Set<number> }> {
    const own = new Set<number>();
    try {
      const table = await this.sources.read((pid) => own.add(pid));
      this.lastError = null;
      return { table: table.filter((entry) => !own.has(entry.pid)), all: new Set(table.map((entry) => entry.pid)) };
    } catch (error) {
      this.lastError = `Could not read the process table: ${error instanceof Error ? error.message : String(error)}`;
      throw new ApiError(502, ErrorCode.UpstreamFailed, this.lastError);
    }
  }

  /**
   * Reads the table and keeps the reading. The timer calls it, so CPU spans one interval; a failed read keeps its
   * error and the history as it was.
   */
  async sample(now = Date.now()): Promise<Sample> {
    const { table } = await this.read();
    const sample = { atMs: now, processes: await this.tree(table, now) };
    this.samples.push(sample);
    while (this.samples.length > 0 && (this.samples[0]?.atMs ?? now) < now - HISTORY_MS) this.samples.shift();
    return sample;
  }

  private previousOf(pid: number, startTimeMs: number): SampledProcess | undefined {
    const last = this.samples.at(-1);
    return last?.processes.find((p) => p.pid === pid && Math.abs(p.startTimeMs - startTimeMs) <= SAME_START_MS);
  }

  /** The daemon and every process under it, parents first, with kinds, depth and CPU since the last reading. */
  private async tree(table: ProcessReading[], now: number): Promise<SampledProcess[]> {
    const children = new Map<number, ProcessReading[]>();
    for (const entry of table) {
      if (entry.pid === entry.ppid) continue;
      const list = children.get(entry.ppid) ?? [];
      list.push(entry);
      children.set(entry.ppid, list);
    }
    const root = table.find((entry) => entry.pid === this.daemonPid);
    if (!root) return [];
    const ordered: { reading: ProcessReading; depth: number; parent: number | null }[] = [];
    const walk = (reading: ProcessReading, depth: number, parent: number | null) => {
      ordered.push({ reading, depth, parent });
      for (const child of children.get(reading.pid) ?? []) {
        // A parent that started after its child took a dead parent's pid (Windows reuses pids and keeps a child's
        // parent id): the child is not the daemon's.
        if (startedAfter(reading, child)) continue;
        walk(child, depth + 1, reading.pid);
      }
    };
    walk(root, 0, null);

    const previous = new Map(
      ordered.map(({ reading }) => [reading.pid, this.previousOf(reading.pid, reading.startTimeMs)]),
    );
    const unknown = ordered.filter(({ reading }) => {
      const before = previous.get(reading.pid);
      return before === undefined && reading.command === null && reading.pid !== this.daemonPid;
    });
    const lines =
      unknown.length > 0
        ? new Map((await this.sources.commandLines().catch(() => [])).map((l) => [l.pid, l.command]))
        : new Map<number, string>();

    const result: SampledProcess[] = [];
    const kindByPid = new Map<number, ProcessKind>();
    const elapsed = now - (this.samples.at(-1)?.atMs ?? now);
    for (const { reading, depth, parent } of ordered) {
      const before = previous.get(reading.pid);
      // Keep the first start time seen, so the identity stays one key across reads.
      const startTimeMs = before?.startTimeMs ?? reading.startTimeMs;
      const identity = key(reading.pid, startTimeMs);
      const parentKind = parent === null ? null : (kindByPid.get(parent) ?? ProcessKind.Other);
      const label = this.sessionProcesses.label(reading.pid) ?? null;
      if (!this.kinds.has(identity) && reading.pid !== this.daemonPid) void this.raiseOom?.(reading.pid);
      const kind =
        this.kinds.get(identity) ??
        kindOf(
          { name: reading.name, command: reading.command ?? lines.get(reading.pid) ?? '' },
          parentKind,
          label !== null,
        );
      this.kinds.set(identity, kind);
      kindByPid.set(reading.pid, kind);
      const cpuPercent =
        before && elapsed > 0
          ? Math.max(0, ((reading.cpuTimeMs - before.cpuTimeMs) / elapsed) * 100)
          : reading.cpuPercent;
      result.push({
        pid: reading.pid,
        ppid: reading.ppid,
        startTimeMs,
        name: reading.name || 'unknown',
        kind,
        label,
        status: reading.status || 'unknown',
        cpuPercent,
        rssBytes: reading.rssBytes,
        cpuTimeMs: reading.cpuTimeMs,
        depth,
      });
    }
    this.forgetGone(result);
    return result;
  }

  private forgetGone(current: SampledProcess[]): void {
    const alive = new Set(current.map((p) => key(p.pid, p.startTimeMs)));
    for (const identity of this.kinds.keys()) if (!alive.has(identity)) this.kinds.delete(identity);
  }

  /** The tree as the latest reading saw it. Before the first reading, it reads once. */
  async processes(now = Date.now()): Promise<ChildProcesses> {
    let sample = this.samples.at(-1);
    let error = this.lastError;
    if (sample === undefined) {
      try {
        sample = await this.sample(now);
        error = null;
      } catch (failure) {
        error = failure instanceof Error ? failure.message : String(failure);
      }
    }
    const base = { daemon_pid: this.daemonPid, signals: SIGNALS, error };
    if (sample === undefined) {
      return { ...base, read_at: new Date(now).toISOString(), total_cpu_percent: 0, total_rss_bytes: 0, processes: [] };
    }
    const at = sample.atMs;
    return {
      ...base,
      read_at: new Date(at).toISOString(),
      total_cpu_percent: sample.processes.reduce((sum, p) => sum + p.cpuPercent, 0),
      total_rss_bytes: sample.processes.reduce((sum, p) => sum + p.rssBytes, 0),
      processes: sample.processes.map((p) => ({
        pid: p.pid,
        ppid: p.ppid,
        start_time_ms: p.startTimeMs,
        name: p.name,
        kind: p.kind,
        label: p.label,
        status: p.status,
        cpu_percent: p.cpuPercent,
        rss_bytes: p.rssBytes,
        elapsed: formatElapsed(at - p.startTimeMs),
        depth: p.depth,
      })),
    };
  }

  /**
   * Sends `signal` to a process under the daemon, after a fresh read shows the pid still belongs to the process picked
   * (t3code's guard): never the daemon, never a process it did not start, never a pid taken by another process since.
   * The fresh read stays out of the history, so the next CPU interval is not cut short.
   */
  async signal(pid: number, startTimeMs: number, signal: ProcessSignal): Promise<void> {
    if (!SIGNALS.includes(signal)) {
      throw validationFailed(`${signal} would end the process at once on Windows; send SIGKILL (Stop) instead.`);
    }
    if (pid === this.daemonPid) {
      throw new ApiError(403, ErrorCode.NotConsoleProcess, 'The console does not signal its own daemon.');
    }
    const { table, all } = await this.read();
    const found = (await this.tree(table, Date.now())).find((p) => p.pid === pid);
    if (!found) {
      if (all.has(pid)) {
        throw new ApiError(403, ErrorCode.NotConsoleProcess, `Process ${pid} was not started by the console.`);
      }
      throw new ApiError(404, ErrorCode.NotFound, `Process ${pid} has ended.`);
    }
    if (Math.abs(found.startTimeMs - startTimeMs) > SAME_START_MS) {
      throw new ApiError(
        404,
        ErrorCode.NotFound,
        `Process ${pid} no longer matches the one picked; read the list again.`,
      );
    }
    try {
      process.kill(pid, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
        throw new ApiError(404, ErrorCode.NotFound, `Process ${pid} has ended.`);
      }
      throw error;
    }
  }

  /** CPU and memory over the last `windowMs`, in buckets of `bucketMs`, and the busiest processes in it. */
  history(windowMs: number, bucketMs: number, now = Date.now()): ResourceHistory {
    const from = now - windowMs;
    const inWindow = this.samples.filter((s) => s.atMs > from && s.atMs <= now);
    const buckets = new Map<number, Sample[]>();
    for (const sample of inWindow) {
      const start = Math.floor(sample.atMs / bucketMs) * bucketMs;
      const list = buckets.get(start) ?? [];
      list.push(sample);
      buckets.set(start, list);
    }
    const total = (s: Sample, pick: (p: SampledProcess) => number) => s.processes.reduce((sum, p) => sum + pick(p), 0);
    const byProcess = new Map<string, { last: SampledProcess; cpu: number[]; maxRss: number }>();
    for (const sample of inWindow) {
      for (const p of sample.processes) {
        const id = key(p.pid, p.startTimeMs);
        const entry = byProcess.get(id) ?? { last: p, cpu: [], maxRss: 0 };
        entry.last = p;
        entry.cpu.push(p.cpuPercent);
        entry.maxRss = Math.max(entry.maxRss, p.rssBytes);
        byProcess.set(id, entry);
      }
    }
    const average = (values: number[]) => (values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length);
    return {
      read_at: new Date(now).toISOString(),
      window_ms: windowMs,
      bucket_ms: bucketMs,
      sample_interval_ms: this.intervalMs,
      buckets: [...buckets.entries()]
        .sort(([a], [b]) => a - b)
        .map(([start, samples]) => {
          const cpu = samples.map((s) => total(s, (p) => p.cpuPercent));
          return {
            started_at: new Date(start).toISOString(),
            ended_at: new Date(start + bucketMs).toISOString(),
            avg_cpu_percent: average(cpu),
            max_cpu_percent: Math.max(...cpu),
            max_rss_bytes: Math.max(...samples.map((s) => total(s, (p) => p.rssBytes))),
            max_process_count: Math.max(...samples.map((s) => s.processes.length)),
          };
        }),
      top_processes: [...byProcess.entries()]
        .map(([id, entry]) => ({
          process_key: id,
          pid: entry.last.pid,
          name: entry.last.name,
          kind: entry.last.kind,
          avg_cpu_percent: average(entry.cpu),
          max_cpu_percent: Math.max(...entry.cpu),
          current_rss_bytes: entry.last.rssBytes,
          max_rss_bytes: entry.maxRss,
          sample_count: entry.cpu.length,
        }))
        .sort((a, b) => b.avg_cpu_percent - a.avg_cpu_percent || b.max_rss_bytes - a.max_rss_bytes)
        .slice(0, TOP_PROCESSES),
      error: this.lastError,
    };
  }
}
