import { Worker } from 'node:worker_threads';
import { Logger } from '@nestjs/common';
import type { ErrorCode } from '@ops-console/shared';
import { ApiError } from '../common/errors';
import type { Store } from '../db/store';
import { type HeavyReads, heavyReads, type ReadName, type ReadQuery } from './heavy-reads';

/** What the read thread gets for one read, and what it answers with. */
export type ReadRequest = { id: number; name: ReadName; query: unknown };
export type ReadAnswer =
  | { id: number; json: string }
  | { id: number; error: { message: string; api: { status: number; code: ErrorCode } | null } };

/** Runs a heavy read and answers its response body as JSON text, ready to send. */
export abstract class Reader {
  abstract read<N extends ReadName>(name: N, query: ReadQuery<N>): Promise<string>;
  abstract close(): Promise<void>;
}

/** Reads on the daemon's own thread and connection. */
export class InlineReader extends Reader {
  private readonly reads: HeavyReads;

  constructor(store: Store) {
    super();
    this.reads = heavyReads(store);
  }

  async read<N extends ReadName>(name: N, query: ReadQuery<N>): Promise<string> {
    return JSON.stringify(this.reads[name](query as never));
  }

  async close(): Promise<void> {}
}

type Waiting = { resolve(json: string): void; reject(error: Error): void };

/**
 * Reads on a second thread with its own read-only connection, so requests, runs and terminals go on meanwhile. The
 * thread starts at the first read. One that dies fails the reads it held, and the next read starts another.
 */
export class ThreadReader extends Reader {
  private readonly log = new Logger('reader');
  private worker: Worker | null = null;
  private readonly waiting = new Map<number, Waiting>();
  private lastId = 0;

  constructor(private readonly file: string) {
    super();
  }

  read<N extends ReadName>(name: N, query: ReadQuery<N>): Promise<string> {
    const id = ++this.lastId;
    return new Promise((resolve, reject) => {
      this.worker ??= this.start();
      this.waiting.set(id, { resolve, reject });
      this.worker.postMessage({ id, name, query } satisfies ReadRequest);
    });
  }

  async close(): Promise<void> {
    await this.worker?.terminate();
  }

  private start(): Worker {
    // From source the thread needs the TypeScript loader the daemon itself runs under.
    const fromSource = import.meta.url.endsWith('.ts');
    const worker = new Worker(new URL(fromSource ? './read-worker.ts' : './read-worker.js', import.meta.url), {
      workerData: { file: this.file },
      execArgv: fromSource ? ['--import', 'tsx'] : [],
    });
    worker.on('message', (answer: ReadAnswer) => this.settle(answer));
    worker.on('error', (error) => this.log.error(error));
    worker.on('exit', () => {
      if (this.worker === worker) this.worker = null;
      for (const { reject } of this.waiting.values()) reject(new Error('the read thread ended during a read'));
      this.waiting.clear();
    });
    return worker;
  }

  private settle(answer: ReadAnswer): void {
    const waiting = this.waiting.get(answer.id);
    this.waiting.delete(answer.id);
    if ('json' in answer) {
      waiting?.resolve(answer.json);
      return;
    }
    const { message, api } = answer.error;
    waiting?.reject(api ? new ApiError(api.status, api.code, message) : new Error(message));
  }
}
