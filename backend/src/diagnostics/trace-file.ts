import { appendFile, mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  summarizeTraceLines,
  TRACE_DIR,
  TRACE_FILE,
  TRACE_MAX_BYTES,
  TRACE_MAX_FILES,
  type TraceFileState,
  type TraceLine,
  traceFilesOldestFirst,
} from '@ops-console/shared';
import { z } from 'zod';
import type { Span } from './trace-spans';

/** Where the trace file goes and when it rotates; the environment can move it and change both limits. */
export type TraceFileConfig = { file: string; maxBytes: number; maxFiles: number };

export function traceFileConfig(dataDir: string, env: NodeJS.ProcessEnv): TraceFileConfig {
  const positive = z.coerce.number().int().positive();
  const read = (value: string | undefined, fallback: number) => {
    const parsed = positive.safeParse(value);
    return value !== undefined && parsed.success ? parsed.data : fallback;
  };
  return {
    file: env.OPS_CONSOLE_TRACE_FILE || path.join(dataDir, TRACE_DIR, TRACE_FILE),
    maxBytes: read(env.OPS_CONSOLE_TRACE_MAX_BYTES, TRACE_MAX_BYTES),
    maxFiles: read(env.OPS_CONSOLE_TRACE_MAX_FILES, TRACE_MAX_FILES),
  };
}

const nanos = (ms: number) => (BigInt(Math.round(ms)) * 1_000_000n).toString();

/** A span as one line of the trace file. A connection closed before the answer is an interruption, not a failure. */
export function traceLine(span: Span): TraceLine {
  const interrupted = span.failure === 'aborted';
  return {
    name: span.name,
    kind: span.kind,
    traceId: span.traceId,
    spanId: span.spanId,
    startTimeUnixNano: nanos(span.startMs),
    endTimeUnixNano: nanos(span.endMs),
    durationMs: span.endMs - span.startMs,
    exit: { _tag: span.failure === null ? 'Success' : interrupted ? 'Interrupted' : 'Failure' },
    ...(span.failure !== null && !interrupted ? { status: { code: '2', message: span.failure } } : {}),
    attributes: span.attributes,
  };
}

/** How long lines wait before they are written together. */
const FLUSH_MS = 1000;

/**
 * Appends spans to the trace file a batch at a time, off the request path. A write that would take the file past
 * `maxBytes` first rotates it: `.N-1` to `.N` and so on, the file to `.1`, and `.N` drops off.
 */
export class TraceFile {
  private pending: string[] = [];
  private timer: NodeJS.Timeout | null = null;
  private writing: Promise<void> = Promise.resolve();
  private size: number | null = null;

  constructor(
    private readonly config: TraceFileConfig,
    private readonly warn: (message: string) => void = () => {},
  ) {}

  /** Where the active file is. */
  get path(): string {
    return this.config.file;
  }

  /**
   * The files on disk as `ops-console trace summary` reads them: how many, their bytes, the spans in them and the lines
   * that are no span. Null while no file is written yet.
   */
  async state(): Promise<TraceFileState | null> {
    await this.flush();
    const files = traceFilesOldestFirst(this.config.file, this.config.maxFiles);
    let found = 0;
    let bytes = 0;
    const lines: string[] = [];
    for (const one of files) {
      const text = await readFile(one, 'utf8').catch(() => null);
      if (text === null) continue;
      found += 1;
      bytes += Buffer.byteLength(text);
      lines.push(...text.split('\n'));
    }
    if (found === 0) return null;
    const summary = summarizeTraceLines(lines, { now: Date.now(), sinceMs: null, limit: 0 });
    return { path: this.config.file, files: found, bytes, spans: summary.spans, parse_errors: summary.skipped };
  }

  add(span: Span): void {
    this.pending.push(`${JSON.stringify(traceLine(span))}\n`);
    this.timer ??= setTimeout(() => void this.flush(), FLUSH_MS);
    this.timer.unref?.();
  }

  /** Writes what waits; resolves once it is on disk. */
  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const batch = this.pending.join('');
    this.pending = [];
    if (batch === '') return this.writing;
    this.writing = this.writing.then(() =>
      this.write(batch).catch((error: unknown) => {
        this.warn(`could not write the trace file: ${error instanceof Error ? error.message : error}`);
      }),
    );
    return this.writing;
  }

  private async write(batch: string): Promise<void> {
    const { file, maxBytes } = this.config;
    if (this.size === null) {
      await mkdir(path.dirname(file), { recursive: true });
      this.size = await stat(file).then(
        (info) => info.size,
        () => 0,
      );
    }
    const bytes = Buffer.byteLength(batch);
    if (this.size > 0 && this.size + bytes > maxBytes) await this.rotate();
    await appendFile(file, batch);
    this.size += bytes;
  }

  private async rotate(): Promise<void> {
    const { file, maxFiles } = this.config;
    await rm(`${file}.${maxFiles}`, { force: true });
    for (let at = maxFiles - 1; at >= 1; at--) {
      await rename(`${file}.${at}`, `${file}.${at + 1}`).catch(() => {});
    }
    // Something outside the daemon may have moved the file already; the next append starts a new one either way.
    this.size = 0;
    await rename(file, `${file}.1`).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}
