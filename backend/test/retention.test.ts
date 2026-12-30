import { mkdir, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Agent } from '@ops-console/shared';
import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountsService } from '../src/accounts/accounts.service';
import { BATCH_ROWS, KEEP_DAYS, ORPHAN_TRANSCRIPT_DAYS, Retention } from '../src/agent/retention';
import { STORE, type Store } from '../src/db/store';
import { type AgentDaemon, api, gate, startAgentDaemon } from './agent-fixtures';
import { tempDir } from './helpers';

const FAKE_CODEX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fakes', 'codex-app-server.mjs');

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

const DAY = 86_400_000;

async function start() {
  const codexState = await tempDir();
  const daemon = await startAgentDaemon({ codex: { command: process.execPath, args: [FAKE_CODEX, codexState] } });
  running.push(daemon);
  return { daemon, store: daemon.app.get<Store>(STORE), retention: daemon.app.get(Retention), codexState };
}

const count = (store: Store, table: string) =>
  store.db.get<{ c: number }>(sql`select count(*) c from ${sql.identifier(table)}`).c;

/** A run that began, saved its usage and ended at `at`. */
function insertRun(store: Store, id: string, sessionId: string, at: string) {
  store.write((tx) =>
    tx.run(
      sql`insert into runs (id, session_id, session_title, session_kind, started_at, finished_at, ended_at, purpose, outcome, cost_usd, tokens)
          values (${id}, ${sessionId}, 'Fix cart', 'repo', ${at}, ${at}, ${at}, 'chat', 'done', 1, 1)`,
    ),
  );
}

function insertSteps(store: Store, sessionId: string, prefix: string, n: number, at: string) {
  insertRun(store, prefix, sessionId, at);
  store.write((tx) => {
    for (let i = 0; i < n; i++) {
      tx.run(
        sql`insert into run_steps (id, run_id, tool, summary, phase, started_at, waited_ms)
            values (${`${prefix}-${i}`}, ${prefix}, 'Bash', 's', 'commands', ${at}, 0)`,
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
    for (const [name, when] of [
      ['r-old-1', at(100)],
      ['r-old-2', at(91)],
      ['r-new', at(5)],
    ] as const)
      insertRun(store, name, id, when);
    store.write((tx) => {
      for (const [name, run, when] of [
        ['a-old', 'r-old-1', at(95)],
        ['a-new', 'r-new', at(2)],
      ] as const) {
        tx.run(
          sql`insert into run_agents (id, run_id, task_id, description, status, started_at)
              values (${name}, ${run}, ${name}, 'x', 'done', ${when})`,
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

    // The old steps, the one old subagent and the three old runs.
    expect(deleted).toBe(700 + 1 + 3);
    expect(count(store, 'run_steps')).toBe(20);
    expect(count(store, 'run_agents')).toBe(1);
    expect(count(store, 'runs')).toBe(2);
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

    expect(sizes.filter((size) => size > 0)).toEqual([250, 250, 250, 250, 1]);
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
    insertRun(store, 'big', daemon.createSession(), old);
    store.write((tx) => {
      for (let i = 0; i < 3000; i++) {
        tx.run(
          sql`insert into run_steps (id, run_id, tool, summary, phase, started_at, waited_ms)
              values (${`big-${i}`}, 'big', 'Bash', ${'x'.repeat(1000)}, 'commands', ${old}, 0)`,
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

  it('rebuilds a file with free pages when nothing was old enough to delete', async () => {
    const { daemon, store, retention } = await start();
    fillOld(daemon, store);
    store.write((tx) => tx.run(sql`delete from run_steps`));
    expect(pages(store).free).toBeGreaterThan(0);

    expect(await retention.run({ now: new Date(0), pauseMs: 0 })).toBe(0);

    expect(pages(store).free).toBe(0);
  });

  it('waits for a run going, and looks again every 10 minutes until it has rebuilt', async () => {
    const { daemon, store, retention } = await start();
    fillOld(daemon, store);
    store.write((tx) => tx.run(sql`delete from run_steps`));
    const hold = gate();
    daemon.sdk.script({ wait: hold.promise });
    await api(daemon).post(`/sessions/${daemon.createSession()}/messages`, { text: 'work' });

    // Time still passes on its own, so the run's own timers go on.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      await retention.run({ now: new Date(0), pauseMs: 0 });
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(pages(store).free).toBeGreaterThan(0);

      hold.open();
      await vi.waitFor(async () => {
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(pages(store).free).toBe(0);
      });
    } finally {
      vi.useRealTimers();
    }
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

describe('sweeping Codex threads no Session holds', () => {
  it('deletes an old orphan, and keeps a recent one and one a Session, a cleared conversation or a held thread has', async () => {
    const { daemon, store, retention, codexState } = await start();
    const { account } = await daemon.app.get(AccountsService).add(Agent.Codex);
    const session = daemon.createSession();
    const threadId = (n: number) => `019b0000-0000-7000-8000-00000000000${n}`;
    const held = threadId(1);
    const cleared = threadId(2);
    const subagent = threadId(3);
    const nested = threadId(4);
    const orphan = threadId(5);
    const orphanSubagent = threadId(6);
    const fresh = threadId(7);
    const unreadable = threadId(8);
    store.write((tx) => {
      tx.run(sql`update sessions set codex_thread_id = ${held} where id = ${session}`);
      tx.run(
        sql`insert into cleared_conversations (id, session_id, messages, codex_thread_id, cleared_at)
            values ('closed', ${session}, '[]', ${cleared}, ${new Date().toISOString()})`,
      );
    });
    const old = new Date(Date.now() - (ORPHAN_TRANSCRIPT_DAYS + 1) * DAY);
    const homes = [path.join(daemon.dataDir, 'codex-home'), path.join(daemon.dataDir, 'accounts', account.id)];
    const days = homes.map((home) => path.join(home, 'sessions', '2026', '12', '01'));
    const name = (id: string) => `rollout-2026-12-01T10-00-00-${id}.jsonl`;
    const main = (id: string) => ({ type: 'session_meta', payload: { id, source: 'vscode' } });
    const spawned = (id: string, parent: string) => ({
      type: 'session_meta',
      payload: { id, source: { subagent: { thread_spawn: { parent_thread_id: parent, depth: 1 } } } },
    });
    for (const day of days) {
      await mkdir(day, { recursive: true });
      const write = async (id: string, text: string, at = old) => {
        await writeFile(path.join(day, name(id)), text);
        await utimes(path.join(day, name(id)), at, at);
      };
      for (const id of [held, cleared, orphan]) await write(id, `${JSON.stringify(main(id))}\n{}\n`);
      await write(subagent, `${JSON.stringify(spawned(subagent, held))}\n`);
      await write(nested, `${JSON.stringify(spawned(nested, subagent))}\n`);
      await write(orphanSubagent, `${JSON.stringify(spawned(orphanSubagent, orphan))}\n`);
      await write(fresh, `${JSON.stringify(main(fresh))}\n`, new Date());
      await write(unreadable, 'not JSON\n');
      await writeFile(path.join(day, 'notes.jsonl'), '{}\n');
      await utimes(path.join(day, 'notes.jsonl'), old, old);
    }
    const known = path.join(codexState, 'threads.json');
    await writeFile(known, JSON.stringify(Object.fromEntries([held, orphan, orphanSubagent].map((id) => [id, []]))));
    expect(await retention.sweepTranscripts()).toBe(4);
    // Codex deletes them from its own database too.
    expect(Object.keys(JSON.parse(await readFile(known, 'utf8')))).toEqual([held]);
    const left = [held, cleared, subagent, nested, fresh, unreadable].map(name);
    for (const day of days) expect((await readdir(day)).sort()).toEqual(['notes.jsonl', ...left].sort());
  });
});

describe('sweeping Cursor conversations no Session holds', () => {
  it('deletes an old orphan, and keeps one a Session has, a recent one and a folder of another name', async () => {
    const { daemon, store, retention } = await start();
    const { account } = await daemon.app.get(AccountsService).add(Agent.Cursor);
    const root = path.join(daemon.dataDir, 'accounts', account.id, '.cursor', 'acp-sessions');
    const sessionId = (n: number) => `0b9c0000-0000-4000-8000-00000000000${n}`;
    const [held, orphan, written] = [1, 2, 3].map(sessionId) as [string, string, string];
    store.write((tx) =>
      tx.run(sql`update sessions set cursor_session_id = ${held} where id = ${daemon.createSession()}`),
    );
    const old = new Date(Date.now() - (ORPHAN_TRANSCRIPT_DAYS + 1) * DAY);
    for (const name of [held, orphan, written, 'notes']) {
      const folder = path.join(root, name);
      await mkdir(folder, { recursive: true });
      await writeFile(path.join(folder, 'store.db'), 'the conversation');
      // Writing to a file leaves its folder's own time as it was.
      if (name !== written) await utimes(path.join(folder, 'store.db'), old, old);
      await utimes(folder, old, old);
    }
    expect(await retention.sweepTranscripts()).toBe(1);
    expect((await readdir(root)).sort()).toEqual([held, written, 'notes'].sort());
  });
});

describe('sweeping the Skill folders of crashed runs', () => {
  it('deletes one older than a day from the data folder and keeps a recent one', async () => {
    const { daemon, retention } = await start();
    const root = path.join(daemon.dataDir, 'skill-runs');
    for (const name of ['crashed', 'recent']) await mkdir(path.join(root, name), { recursive: true });
    const old = new Date(Date.now() - 2 * DAY);
    await utimes(path.join(root, 'crashed'), old, old);
    await retention.sweepSkillFolders();
    expect(await readdir(root)).toEqual(['recent']);
  });
});
