import { mkdir, readdir, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { BATCH_ROWS, KEEP_DAYS, ORPHAN_TRANSCRIPT_DAYS, Retention } from '../src/agent/retention';
import { STORE, type Store } from '../src/db/store';
import { type AgentDaemon, api, gate, startAgentDaemon } from './agent-fixtures';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

const DAY = 86_400_000;

async function start() {
  const daemon = await startAgentDaemon();
  running.push(daemon);
  return { daemon, store: daemon.app.get<Store>(STORE), retention: daemon.app.get(Retention) };
}

const count = (store: Store, table: string) =>
  store.db.get<{ c: number }>(sql`select count(*) c from ${sql.identifier(table)}`).c;

function insertSteps(store: Store, sessionId: string, prefix: string, n: number, at: string) {
  store.write((tx) => {
    for (let i = 0; i < n; i++) {
      tx.run(
        sql`insert into run_steps (id, session_id, run_started_at, tool, summary, phase, started_at, waited_ms)
            values (${`${prefix}-${i}`}, ${sessionId}, ${at}, 'Bash', 's', 'commands', ${at}, 0)`,
      );
    }
  });
}

describe('keeping 90 days of runs', () => {
  it('keeps 90 days and deletes 250 rows at a time', () => {
    expect(KEEP_DAYS).toBe(90);
    expect(BATCH_ROWS).toBe(250);
  });

  it('deletes the run detail past 90 days and keeps the rest, and never deletes the Usage history', async () => {
    const { daemon, store, retention } = await start();
    const id = daemon.createSession();
    const now = new Date();
    const at = (daysAgo: number) => new Date(now.getTime() - daysAgo * DAY).toISOString();
    insertSteps(store, id, 'old', 700, at(120));
    insertSteps(store, id, 'new', 20, at(10));
    store.write((tx) => {
      for (const [name, when] of [
        ['u-old-1', at(100)],
        ['u-old-2', at(91)],
        ['u-new', at(5)],
      ] as const) {
        tx.run(
          sql`insert into run_usage (id, session_id, run_started_at, finished_at, cost_usd, tokens)
              values (${name}, ${id}, ${when}, ${when}, 1, 1)`,
        );
      }
      for (const [name, when] of [
        ['a-old', at(95)],
        ['a-new', at(2)],
      ] as const) {
        tx.run(
          sql`insert into run_agents (id, session_id, run_started_at, task_id, description, status, started_at)
              values (${name}, ${id}, ${when}, ${name}, 'x', 'done', ${when})`,
        );
      }
      for (const [name, when] of [
        ['o-old', at(93)],
        ['o-new', at(1)],
      ] as const) {
        tx.run(
          sql`insert into run_outcomes (id, session_id, session_title, session_kind, run_started_at, ended_at, purpose, outcome)
              values (${name}, ${id}, 'Fix cart', 'repo', ${when}, ${when}, 'chat', 'done')`,
        );
      }
      for (const day of ['2025-01-01', at(1).slice(0, 10)]) {
        tx.run(
          sql`insert into usage_daily (day, account_id, model, purpose, session_kind, agent_type, price_version, tokens, cost_usd)
              values (${day}, '', 'claude-sonnet-5-5', 'chat', 'repo', '', 1, 10, 1)`,
        );
        tx.run(
          sql`insert into run_daily (day, account_id, purpose, session_kind, outcome, runs, subagents)
              values (${day}, '', 'chat', 'repo', 'done', 1, 0)`,
        );
      }
    });

    const deleted = await retention.run({ now, batch: 100, pauseMs: 0 });

    expect(deleted).toBe(700 + 2 + 1 + 1);
    expect(count(store, 'run_steps')).toBe(20);
    expect(count(store, 'run_usage')).toBe(1);
    expect(count(store, 'run_agents')).toBe(1);
    expect(count(store, 'run_outcomes')).toBe(1);
    expect(count(store, 'usage_daily')).toBe(2);
    expect(count(store, 'run_daily')).toBe(2);
    expect((await api(daemon).get('/agent-accounts/usage?range=90d')).status).toBe(200);
  });

  it('never deletes more than one batch per statement, so the daemon is not held by a bulk delete', async () => {
    const { daemon, store, retention } = await start();
    const id = daemon.createSession();
    const now = new Date();
    insertSteps(store, id, 'o', 1000, new Date(now.getTime() - 200 * DAY).toISOString());
    const sizes: number[] = [];
    const target = retention as unknown as { deleteBatch: (...args: unknown[]) => number };
    const original = target.deleteBatch.bind(retention);
    target.deleteBatch = (...args) => {
      const changed = original(...args);
      sizes.push(changed);
      return changed;
    };

    await retention.run({ now, batch: 250, pauseMs: 0 });

    expect(sizes.filter((size) => size > 0)).toEqual([250, 250, 250, 250]);
    expect(count(store, 'run_steps')).toBe(0);
  });

  it('does nothing when nothing is old, and a second call while one runs waits for the first', async () => {
    const { daemon, store, retention } = await start();
    insertSteps(store, daemon.createSession(), 'fresh', 5, new Date().toISOString());
    const first = retention.run({ pauseMs: 0 });
    const second = retention.run({ pauseMs: 0 });
    expect(second).toBe(first);
    expect(await first).toBe(0);
    expect(count(store, 'run_steps')).toBe(5);
  });
});

describe('giving the pruned space back', () => {
  const pages = (store: Store) => ({
    total: store.db.get<{ n: number }>(sql`select page_count n from pragma_page_count()`).n,
    free: store.db.get<{ n: number }>(sql`select freelist_count n from pragma_freelist_count()`).n,
  });
  /** Old steps with long summaries, so their delete frees a good share of the file. */
  const fillOld = (daemon: AgentDaemon, store: Store) => {
    const old = new Date(Date.now() - 120 * DAY).toISOString();
    const id = daemon.createSession();
    store.write((tx) => {
      for (let i = 0; i < 3000; i++) {
        tx.run(
          sql`insert into run_steps (id, session_id, run_started_at, tool, summary, phase, started_at, waited_ms)
              values (${`big-${i}`}, ${id}, ${old}, 'Bash', ${'x'.repeat(1000)}, 'commands', ${old}, 0)`,
        );
      }
    });
  };

  it('rebuilds the file after a prune that freed a good share of it, so it shrinks', async () => {
    const { daemon, store, retention } = await start();
    fillOld(daemon, store);
    const before = pages(store);

    await retention.run({ pauseMs: 0 });

    const after = pages(store);
    expect(after.free).toBe(0);
    expect(after.total).toBeLessThan(before.total / 2);
  });

  it('leaves the free pages for the next daily pass while an agent run goes', async () => {
    const { daemon, store, retention } = await start();
    fillOld(daemon, store);
    const hold = gate();
    daemon.sdk.script({ wait: hold.promise });
    await api(daemon).post(`/sessions/${daemon.createSession()}/messages`, { text: 'work' });

    await retention.run({ pauseMs: 0 });

    expect(pages(store).free).toBeGreaterThan(0);
    hold.open();
  });
});

describe('sweeping transcripts no Session holds', () => {
  it("deletes an old orphan from the Console relay's home and an account folder, and keeps a held or recent one", async () => {
    const { daemon, store, retention } = await start();
    const id = daemon.createSession();
    store.write((tx) => tx.run(sql`update sessions set sdk_session_id = 'held' where id = ${id}`));
    const old = new Date(Date.now() - (ORPHAN_TRANSCRIPT_DAYS + 1) * DAY);
    const folders = [path.join(daemon.dataDir, 'claude-home'), daemon.home].map((home) =>
      path.join(home, 'projects', '-repo'),
    );
    for (const folder of folders) {
      await mkdir(folder, { recursive: true });
      for (const name of ['held', 'orphan', 'fresh']) await writeFile(path.join(folder, `${name}.jsonl`), '{}\n');
      for (const name of ['held', 'orphan']) await utimes(path.join(folder, `${name}.jsonl`), old, old);
    }
    expect(await retention.sweepTranscripts()).toBe(2);
    for (const folder of folders) expect((await readdir(folder)).sort()).toEqual(['fresh.jsonl', 'held.jsonl']);
  });
});
