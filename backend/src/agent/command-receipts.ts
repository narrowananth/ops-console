import { Inject, Injectable } from '@nestjs/common';
import { ErrorCode } from '@ops-console/shared';
import { eq, lt } from 'drizzle-orm';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { commandReceipts } from '../db/schema';
import { STORE, type Store } from '../db/store';

/** How long a Command receipt answers a repeat: a client retries within seconds, a reload within the day. */
export const RECEIPT_TTL_MS = 24 * 60 * 60 * 1000;

/** What a receipt keeps: the answer, or the refusal the first try met, so a repeat is refused the same way. */
const storedSchema = z.union([
  z.object({ error: z.object({ status: z.number().int(), code: z.enum(ErrorCode), message: z.string() }) }),
  z.object({ data: z.unknown() }),
]);

/**
 * Command receipts: a Session command that carries the client's Command id runs once. A repeat of the same id for the
 * same command gets the first answer (or the first refusal); one for another command is refused `duplicate`. A repeat
 * that lands while the first is still running waits for it. A first try that failed for a reason other than a refusal
 * (the daemon's own error) keeps no receipt, so a retry runs it again.
 */
@Injectable()
export class CommandReceipts {
  private readonly running = new Map<string, { command: string; answer: Promise<unknown> }>();

  constructor(@Inject(STORE) private readonly store: Store) {}

  /** Runs `work` for `command` once per `commandId`; with no id it always runs. */
  async once<T>(commandId: string | undefined, command: string, work: () => Promise<T> | T): Promise<T> {
    if (commandId === undefined) return await work();
    const inFlight = this.running.get(commandId);
    if (inFlight !== undefined) {
      if (inFlight.command !== command) throw reused(commandId);
      return (await inFlight.answer) as T;
    }
    const kept = this.store.db.select().from(commandReceipts).where(eq(commandReceipts.id, commandId)).get();
    if (kept !== undefined) {
      if (kept.command !== command) throw reused(commandId);
      const stored = storedSchema.parse(JSON.parse(kept.response));
      if ('error' in stored) throw new ApiError(stored.error.status, stored.error.code, stored.error.message);
      return stored.data as T;
    }
    const answer = (async () => work())();
    this.running.set(commandId, { command, answer });
    try {
      const data = await answer;
      this.keep(commandId, command, { data: data ?? null });
      return data;
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) {
        this.keep(commandId, command, { error: { status: error.status, code: error.code, message: error.message } });
      }
      throw error;
    } finally {
      this.running.delete(commandId);
    }
  }

  private keep(id: string, command: string, stored: z.infer<typeof storedSchema>): void {
    const cutoff = new Date(Date.now() - RECEIPT_TTL_MS).toISOString();
    this.store.write((tx) => {
      tx.delete(commandReceipts).where(lt(commandReceipts.createdAt, cutoff)).run();
      tx.insert(commandReceipts)
        .values({ id, command, response: JSON.stringify(stored) })
        .onConflictDoNothing()
        .run();
    });
  }
}

function reused(commandId: string): ApiError {
  return new ApiError(409, ErrorCode.Duplicate, `the command id ${commandId} was already used for another command`);
}
