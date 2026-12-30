import path from 'node:path';
import { ErrorCode, UsageRange } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiError } from '../src/common/errors';
import { applyMigrations } from '../src/db/migrate';
import { openSqlite } from '../src/db/open';
import { services } from '../src/db/schema';
import { Store } from '../src/db/store';
import { ThreadReader } from '../src/reads/reader';
import { MIGRATIONS_DIR, tempDir } from './helpers';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function open() {
  const dataDir = await tempDir();
  const sqlite = openSqlite(dataDir);
  cleanups.push(() => {
    sqlite.close();
  });
  applyMigrations(sqlite, MIGRATIONS_DIR, () => {});
  const store = new Store(sqlite, { publish: () => undefined });
  const reader = new ThreadReader(path.join(dataDir, 'state.db'));
  cleanups.push(() => reader.close());
  return { store, reader };
}

const addService = (store: Store, name: string) =>
  store.write((tx) => tx.insert(services).values({ id: name, name, env: 'prod' }).run());
const names = async (reader: ThreadReader) =>
  (JSON.parse(await reader.read('services', {})) as { data: { name: string }[] }).data.map((row) => row.name);

describe('the read thread', () => {
  it('answers with everything saved before the read began', async () => {
    const { store, reader } = await open();
    expect(await names(reader)).toEqual([]);
    addService(store, 'orders');
    expect(await names(reader)).toEqual(['orders']);
    store.write((tx) => tx.delete(services).where(eq(services.id, 'orders')).run());
    expect(await names(reader)).toEqual([]);
  });

  it('answers every heavy read', async () => {
    const { reader } = await open();
    const [alerts, overview, insights] = await Promise.all([
      reader.read('alerts', { scope: 'active', limit: 50 }),
      reader.read('alertOverview', {}),
      reader.read('insights', { range: UsageRange.Week }),
    ]);
    expect(JSON.parse(alerts)).toEqual({
      data: [],
      meta: { next_cursor: null, counts: { high: 0, medium: 0, low: 0 } },
    });
    expect(JSON.parse(overview)).toEqual({ data: [] });
    expect(JSON.parse(insights).data).toBeTypeOf('object');
  });

  it('keeps the status and code of a refused read', async () => {
    const { reader } = await open();
    const refused = await reader
      .read('insights', { range: UsageRange.Week, day: '2001-01-01' })
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ApiError);
    expect(refused).toMatchObject({ status: 400, code: ErrorCode.ValidationFailed });
  });

  it('lets the database be rebuilt while its connection is open', async () => {
    const { store, reader } = await open();
    addService(store, 'orders');
    await names(reader);
    store.compact();
    addService(store, 'users');
    expect(await names(reader)).toEqual(['orders', 'users']);
  });

  it('fails the reads it held when it dies, and the next read starts another', async () => {
    const { store, reader } = await open();
    addService(store, 'orders');
    const held = expect(names(reader)).rejects.toThrow('the read thread ended during a read');
    await reader.close();
    await held;
    expect(await names(reader)).toEqual(['orders']);
  });
});
