// The read thread: answers the daemon's heavy reads, one at a time, on a read-only connection of its own.
import 'reflect-metadata';
import { parentPort, workerData } from 'node:worker_threads';
import Database from 'better-sqlite3';
import { ApiError } from '../common/errors';
import { Store } from '../db/store';
import { heavyReads } from './heavy-reads';
import type { ReadAnswer, ReadRequest } from './reader';

const sqlite = new Database((workerData as { file: string }).file, { readonly: true });
sqlite.pragma('cache_size = -16384');
sqlite.pragma('temp_store = MEMORY');
sqlite.pragma('busy_timeout = 5000');
// The file is not memory-mapped here: Windows cannot shorten a file another connection has mapped, and the clean-up's
// rebuild does.

const store = new Store(sqlite, { publish: () => undefined });
const reads = heavyReads(store);

function answer({ id, name, query }: ReadRequest): ReadAnswer {
  try {
    // One transaction, so every statement of the read sees the same state.
    return { id, json: store.db.transaction(() => JSON.stringify(reads[name](query as never))) };
  } catch (error) {
    const api = error instanceof ApiError ? { status: error.status, code: error.code } : null;
    const message = error instanceof Error ? error.message : String(error);
    return { id, error: { message, api } };
  }
}

parentPort?.on('message', (request: ReadRequest) => parentPort?.postMessage(answer(request)));
