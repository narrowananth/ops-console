import { cp, mkdir, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { Retention } from '../src/agent/retention';
import { applyMigrations } from '../src/db/migrate';
import { openSqlite } from '../src/db/open';
import { STORE, type Store } from '../src/db/store';
import { sweepKeptCopies } from '../src/updates/kept-copy';
import { type AgentDaemon, api, startAgentDaemon } from './agent-fixtures';
import { MIGRATIONS_DIR, tempDir } from './helpers';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start(dataDir: string): Promise<AgentDaemon> {
  const daemon = await startAgentDaemon({ dataDir, signedIn: false });
  running.push(daemon);
  return daemon;
}

const AT = '2026-12-20T10:00:00.000Z';

/** A data folder as 3.1.4 left it when its update to 3.2.0 began: its tables with rows, and the update's copy. */
async function updatingFrom314(): Promise<{ dataDir: string; copyDir: string }> {
  const migrations = await tempDir('migrations-');
  await cp(MIGRATIONS_DIR, migrations, { recursive: true });
  const journalFile = path.join(migrations, 'meta', '_journal.json');
  const journal = JSON.parse(await readFile(journalFile, 'utf8')) as { entries: { tag: string }[] };
  journal.entries.length = journal.entries.findIndex((entry) => entry.tag === '0108_shared_tables');
  await writeFile(journalFile, JSON.stringify(journal));

  const dataDir = await tempDir();
  const db = openSqlite(dataDir);
  applyMigrations(db, migrations, () => {});
  db.prepare(
    `INSERT INTO sessions (id, kind, title, model, effort, access_mode, created_at, last_active_at)
     VALUES ('ses', 'chat', 'Fix cart', 'claude-sonnet-5-5', 'high', 'full', ?, ?)`,
  ).run(AT, AT);
  db.prepare(
    `INSERT INTO run_usage (id, session_id, run_started_at, finished_at, account_id, purpose, cost_usd, tokens, breakdown)
     VALUES ('run', 'ses', ?, ?, NULL, 'chat', 1.5, 1200, '[]')`,
  ).run(AT, AT);
  const step = db.prepare(
    `INSERT INTO run_steps (id, session_id, run_started_at, tool, summary, phase, started_at, waited_ms)
     VALUES (?, 'ses', ?, 'Bash', ?, 'commands', ?, 0)`,
  );
  db.transaction(() => {
    for (let i = 0; i < 2000; i++) step.run(`step-${i}`, AT, 'x'.repeat(1000), AT);
  })();

  const copyDir = path.join(dataDir, 'db-backup', `${Date.now()}-3.2.0`);
  await mkdir(copyDir, { recursive: true });
  await db.backup(path.join(copyDir, 'state.db'));
  await writeFile(path.join(copyDir, '.restore-pending'), JSON.stringify({ from: '3.1.4', to: '3.2.0', at: AT }));
  db.close();
  return { dataDir, copyDir };
}

describe('the first start on a version that changes the tables', () => {
  it('keeps the database from before the update once the update deletes its own copy, and gives the free pages back', async () => {
    const { dataDir, copyDir } = await updatingFrom314();

    const daemon = await start(dataDir);
    const sessions = await api(daemon).get('/sessions');
    expect(sessions.body.data).toMatchObject([{ id: 'ses', title: 'Fix cart' }]);
    // What the update's watcher does once the new version answers.
    await rm(copyDir, { recursive: true });

    const kept = new Database(path.join(dataDir, 'db-backup', 'before-3.2.0', 'state.db'), { readonly: true });
    expect(kept.prepare('SELECT session_id, tokens FROM run_usage').all()).toEqual([
      { session_id: 'ses', tokens: 1200 },
    ]);
    expect(kept.prepare('SELECT count(*) AS n FROM run_steps').get()).toEqual({ n: 2000 });
    kept.close();

    const store = daemon.app.get<Store>(STORE);
    expect(store.pages().free).toBeGreaterThan(0);
    expect(await daemon.app.get(Retention).run({ now: new Date(AT) })).toBe(0);
    expect(store.pages().free).toBe(0);
  });

  it('keeps nothing on a start that changes no table, nor on a first install', async () => {
    const { dataDir, copyDir } = await updatingFrom314();
    await (await start(dataDir)).stop();
    running.pop();
    await rm(path.join(dataDir, 'db-backup', 'before-3.2.0'), { recursive: true });

    await start(dataDir);
    expect(await readdir(path.join(dataDir, 'db-backup'))).toEqual([path.basename(copyDir)]);

    const fresh = await tempDir();
    await start(fresh);
    await expect(stat(path.join(fresh, 'db-backup'))).rejects.toThrow(/ENOENT/);
  });

  it('starts all the same when the copy cannot be kept, and says so', async () => {
    const { dataDir, copyDir } = await updatingFrom314();
    await rm(path.join(copyDir, 'state.db'));

    const daemon = await start(dataDir);
    expect((await api(daemon).get('/health')).status).toBe(200);
    expect(daemon.log.join('\n')).toMatch(/could not keep the database from before this update/);
  });
});

describe('sweeping kept copies', () => {
  it('deletes one once it is 3 days old, and never the copy an update holds', async () => {
    const dataDir = await tempDir();
    const now = Date.now();
    for (const [name, days] of [
      ['before-3.2.0', 4],
      ['before-3.3.0', 2],
      ['1790000000000-3.3.0', 30],
    ] as const) {
      const dir = path.join(dataDir, 'db-backup', name);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'state.db'), 'x');
      const at = new Date(now - days * 86_400_000);
      await utimes(path.join(dir, 'state.db'), at, at);
    }

    await sweepKeptCopies(dataDir, now);

    expect((await readdir(path.join(dataDir, 'db-backup'))).sort()).toEqual(['1790000000000-3.3.0', 'before-3.3.0']);
  });
});
