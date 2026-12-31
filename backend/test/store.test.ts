import { cp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, Module } from '@nestjs/common';
import Database from 'better-sqlite3';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { costOf } from '../src/agent/pricing';
import { localDay } from '../src/agent/usage-history';
import { StartupRecovery } from '../src/common/recovery';
import { applyMigrations } from '../src/db/migrate';
import { openSqlite } from '../src/db/open';
import { freePort, MIGRATIONS_DIR, startTestDaemon, tempDir } from './helpers';

function tables(dataDir: string): string[] {
  const db = new Database(path.join(dataDir, 'state.db'), { readonly: true });
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as {
    name: string;
  }[];
  db.close();
  return names.map((row) => row.name);
}

/** A copy of the real migrations plus one extra, as Drizzle Kit would write it. */
async function migrationsWith(extra: { tag: string; sql: string }): Promise<string> {
  const dir = await tempDir('migrations-');
  await cp(MIGRATIONS_DIR, dir, { recursive: true });
  const journalFile = path.join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(await readFile(journalFile, 'utf8'));
  const last = journal.entries.at(-1);
  // Branches merged together leave the journal's times out of order; the runner applies what is newer than all of them.
  const newest = Math.max(...journal.entries.map((entry: { when: number }) => entry.when));
  journal.entries.push({ ...last, idx: last.idx + 1, tag: extra.tag, when: newest + 1 });
  await writeFile(journalFile, JSON.stringify(journal));
  await writeFile(path.join(dir, `${extra.tag}.sql`), extra.sql);
  return dir;
}

/** The agent platform migration's `agent` for a Session row: Claude Code's once it has run, else none. */
const agentAfterMigration = (row: Row) => (row.sdk_session_id != null || row.run_started_at != null ? 'claude' : null);

/**
 * The Session lifecycle migration's new columns, as a Session row has them after it: not pinned, ordered, settled or
 * archived, and settled on its own when it goes quiet.
 */
/** The unread migration marks a Session read as of its last run's end, and a Session no agent started has no task. */
const laterColumns = (row: Row): Row => ({
  read_at: row.run_finished_at ?? row.created_at ?? null,
  spawn: null,
});

const LIFECYCLE_AFTER_MIGRATION = {
  pinned_at: null,
  pin_order: null,
  active_order: null,
  settled_at: null,
  settled_by: null,
  reopened_at: null,
  archived_at: null,
  auto_settle: 1,
};

/** Columns a later migration drops from `sessions`. */
const DROPPED_LATER = ['run_blocked_hosts', 'group_id', 'spawn_call_id', 'trusted_clis'];

/** Later migrations give `sessions` the columns of a PR action Session and drop `DROPPED_LATER`. */
const withoutPrAction = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([name]) => !name.startsWith('pr_action') && !DROPPED_LATER.includes(name)),
  );

describe('state.db migrations', () => {
  it('creates state.db with every migration on an empty folder, and keeps rows on a later start', async () => {
    const dataDir = await tempDir();
    const first = await startTestDaemon({ dataDir });
    expect(tables(dataDir)).toContain('settings');
    await first.stop();

    const db = new Database(path.join(dataDir, 'state.db'));
    db.prepare("INSERT INTO settings (key, value) VALUES ('kept', '1')").run();
    db.close();

    const migrations = await migrationsWith({
      tag: '0001_notes',
      sql: 'CREATE TABLE `notes` (`id` text PRIMARY KEY NOT NULL) STRICT;',
    });
    const second = await startTestDaemon({ dataDir, migrationsDir: migrations });
    await second.stop();

    expect(tables(dataDir)).toContain('notes');
    const reopened = new Database(path.join(dataDir, 'state.db'), { readonly: true });
    expect(reopened.prepare("SELECT value FROM settings WHERE key = 'kept'").get()).toEqual({ value: '1' });
    reopened.close();
  });

  it('rolls back a failing migration, exits and names it in the log', async () => {
    const dataDir = await tempDir();
    await (await startTestDaemon({ dataDir })).stop();
    const before = tables(dataDir);

    const migrations = await migrationsWith({
      tag: '0001_broken',
      sql: 'CREATE TABLE `half_done` (`id` text PRIMARY KEY NOT NULL) STRICT;\n--> statement-breakpoint\nCREATE TABLE oops (;',
    });
    const log: string[] = [];
    await expect(startTestDaemon({ dataDir, migrationsDir: migrations, log })).rejects.toThrow(/0001_broken/);

    expect(log.join('\n')).toMatch(/migration 0001_broken failed/);
    expect(tables(dataDir)).toEqual(before);
    await (await startTestDaemon({ dataDir })).stop();
  });
});

type Row = Record<string, string | number | null>;

/** Inserts `values`, filling every other NOT NULL column that has no default so a fixture names only what it tests. */
function insert(db: Database.Database, table: string, values: Row): void {
  const columns = db.pragma(`table_info(${table})`) as {
    name: string;
    type: string;
    notnull: number;
    dflt_value: unknown;
  }[];
  const row: Row = { ...values };
  for (const { name, type, notnull, dflt_value } of columns) {
    if (notnull && dflt_value === null && !(name in row)) row[name] = type.toLowerCase() === 'integer' ? 0 : 'x';
  }
  const names = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(
    ...Object.values(row),
  );
}

const dump = (db: Database.Database, table: string): unknown[] =>
  db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all();

describe('migration that drops the connector CHECK', () => {
  it('keeps every row of the three tables and of what hangs off them, with foreign keys on', async () => {
    const before = await tempDir('migrations-');
    await cp(MIGRATIONS_DIR, before, { recursive: true });
    const journalFile = path.join(before, 'meta', '_journal.json');
    const journal = JSON.parse(await readFile(journalFile, 'utf8')) as { entries: { tag: string }[] };
    const index = journal.entries.findIndex((entry) => entry.tag === '0043_cloudwatch_log_source');
    journal.entries.length = index;
    await writeFile(journalFile, JSON.stringify(journal));

    const dataDir = await tempDir();
    const db = openSqlite(dataDir);
    applyMigrations(db, before, () => {});
    expect(() => insert(db, 'services', { id: 'bad', name: 'x', env: 'x', connector: 'cloudwatch_logs' })).toThrow(
      /CHECK/,
    );

    insert(db, 'services', { id: 's-dd', name: 'shop-api', env: 'prod', connector: 'datadog' });
    insert(db, 'services', { id: 's-ot', name: 'shop-api', env: 'prod', connector: 'otel_logs' });
    insert(db, 'routes', { id: 'r-dd', service_id: 's-dd', method: 'GET', path: '/a' });
    insert(db, 'routes', { id: 'r-ot', service_id: 's-ot', method: 'GET', path: '/a' });
    insert(db, 'scans', { id: 'sc-dd', service_id: 's-dd', connector: 'datadog' });
    insert(db, 'scans', { id: 'sc-ot', service_id: null, connector: 'otel_logs' });
    insert(db, 'scan_route_results', {
      scan_id: 'sc-dd',
      route_id: 'r-dd',
      scanned_at: 'x',
      error_count: 3,
      state: 'failing',
    });
    insert(db, 'alerts', {
      id: 'a-dd',
      route_id: 'r-dd',
      connector: 'datadog',
      fingerprint: 'f1',
      status: 'verified',
      samples: '[{"id":"1"}]',
    });
    insert(db, 'alerts', {
      id: 'a-ot',
      route_id: 'r-ot',
      connector: 'otel_logs',
      fingerprint: 'f2',
      status: 'open',
      regression_count: 2,
    });
    insert(db, 'alert_events', { id: 'e1', alert_id: 'a-dd', kind: 'verified', actor: 'agent' });
    insert(db, 'reports', { id: 'rep1', alert_id: 'a-dd', version: 1 });
    insert(db, 'reviews', { id: 'rev1', report_id: 'rep1', decision: 'rejected' });
    insert(db, 'sessions', { id: 'ses1', alert_id: 'a-dd' });
    insert(db, 'action_log', { id: 'act1', alert_id: 'a-ot' });

    const tables = [
      'services',
      'routes',
      'scans',
      'scan_route_results',
      'alerts',
      'alert_events',
      'reports',
      'reviews',
      'sessions',
      'action_log',
    ];
    const rows = Object.fromEntries(tables.map((table) => [table, dump(db, table)]));
    // A later migration moves these columns out of `sessions`, another drops `run_blocked_hosts`, another moves
    // every Session to Full access, the agent platform migration names the agent of a Session that has run, and the
    // cross-agent migration takes that agent as its last run's, and the harness migration its program. The plan mode
    // migration puts every Session in default, the side chats migration makes none a side chat, and the goals
    // migration sets no goal.
    // The queue migration moves `queued_text` into `queued_messages`, and the lifecycle migration adds its columns.
    rows.sessions = (rows.sessions as Row[]).map(
      ({
        opened_pr_number,
        opened_pr_url,
        opened_pr_branch,
        run_blocked_hosts,
        queued_text,
        spawn_call_id,
        trusted_clis,
        ...rest
      }) => ({
        ...rest,
        ...LIFECYCLE_AFTER_MIGRATION,
        ...laterColumns(rest),
        access_mode: 'full',
        agent: agentAfterMigration(rest),
        codex_thread_id: null,
        cursor_session_id: null,
        last_run_agent: agentAfterMigration(rest),
        interaction_mode: 'default',
        harness: agentAfterMigration(rest),
        last_run_harness: agentAfterMigration(rest),
        context_tokens: null,
        goal: null,
        side_chat_of: null,
        workspace_mode: 'worktree',
        model_options: null,
      }),
    );
    // The Trigger skills migration drops a Report's Playbook id and branches and adds `skill`. The Playbook leftovers
    // migration drops the Playbook name, rules and Skills a job kept.
    rows.reports = (rows.reports as Row[]).map(
      ({ playbook_id, playbook_branches, playbook_name, playbook_rules, playbook_skills, ...rest }) => ({
        ...rest,
        skill: null,
      }),
    );
    // The shared tables migration moves an Alert's Samples and source query into `alert_samples`.
    const samples = (rows.alerts as Row[]).map(({ id, samples, source_query }) => ({
      alert_id: id,
      source_query,
      samples,
    }));
    rows.alerts = (rows.alerts as Row[]).map(({ samples, source_query, ...rest }) => rest);
    // The Connections everywhere migration drops the PROD mark of an Action Log row, a later one its Alert.
    rows.action_log = (rows.action_log as Row[]).map(({ is_prod, alert_id, ...rest }) => rest);

    applyMigrations(db, MIGRATIONS_DIR, () => {});

    for (const table of tables) {
      const after = dump(db, table);
      expect(table === 'sessions' ? (after as Row[]).map(withoutPrAction) : after, table).toEqual(rows[table]);
    }
    expect(dump(db, 'alert_samples')).toEqual(samples);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);

    // The unique key still holds, and a third source is accepted.
    expect(() => insert(db, 'services', { id: 'dup', name: 'shop-api', env: 'prod', connector: 'otel_logs' })).toThrow(
      /UNIQUE/,
    );
    expect(() => insert(db, 'alerts', { id: 'dup', route_id: 'r-dd', fingerprint: 'f1' })).toThrow(/UNIQUE/);
    insert(db, 'services', { id: 's-cw', name: 'shop-api', env: 'prod', connector: 'cloudwatch_logs' });

    // The children still point at the rebuilt tables: a Service's delete still cascades.
    db.prepare("DELETE FROM services WHERE id = 's-dd'").run();
    expect(db.prepare('SELECT id FROM alerts').all()).toEqual([{ id: 'a-ot' }]);
    expect(db.prepare('SELECT id FROM sessions').all()).toEqual([{ id: 'ses1' }]);
    expect(db.prepare('SELECT alert_id FROM sessions').get()).toEqual({ alert_id: null });
    db.close();
  });
});

describe('migration that moves the opened pull request into a list', () => {
  it('gives a Session that remembered one pull request one entry, and changes nothing else', async () => {
    const before = await tempDir('migrations-');
    await cp(MIGRATIONS_DIR, before, { recursive: true });
    const journalFile = path.join(before, 'meta', '_journal.json');
    const journal = JSON.parse(await readFile(journalFile, 'utf8')) as { entries: { tag: string }[] };
    const index = journal.entries.findIndex((entry) => entry.tag === '0046_session_pull_requests');
    journal.entries.length = index;
    await writeFile(journalFile, JSON.stringify(journal));

    const db = openSqlite(await tempDir());
    applyMigrations(db, before, () => {});
    insert(db, 'sessions', {
      id: 'remembered',
      title: 'Fix totals',
      branch: 'fix-total',
      created_at: '2026-10-01T10:00:00.000Z',
      opened_pr_number: 41,
      opened_pr_url: 'https://github.com/acme/orders-api/pull/41',
      opened_pr_branch: 'fix-total',
    });
    insert(db, 'sessions', { id: 'plain', title: 'Look around' });
    insert(db, 'sessions', { id: 'half', opened_pr_number: 9, queued_text: 'then the tests' });
    const sessionsBefore = db.prepare('SELECT * FROM sessions ORDER BY id').all() as Row[];

    applyMigrations(db, MIGRATIONS_DIR, () => {});

    expect(db.prepare('SELECT session_id, number, url, branch, created_at FROM session_pull_requests').all()).toEqual([
      {
        session_id: 'remembered',
        number: 41,
        url: 'https://github.com/acme/orders-api/pull/41',
        branch: 'fix-total',
        created_at: '2026-10-01T10:00:00.000Z',
      },
    ]);
    // The queue migration moves a Session's one held message into the queue, first in it.
    expect(db.prepare('SELECT session_id, text, position FROM queued_messages').all()).toEqual([
      { session_id: 'half', text: 'then the tests', position: 0 },
    ]);
    const dropped = ['opened_pr_number', 'opened_pr_url', 'opened_pr_branch', 'queued_text', ...DROPPED_LATER];
    const sessionsAfter = (db.prepare('SELECT * FROM sessions ORDER BY id').all() as Row[]).map(withoutPrAction);
    // A later migration moves every Session to Full access, another names the agent of a Session that has run, the
    // plan mode migration puts every Session in default, the lifecycle migration adds its columns, and the goals
    // migration sets no goal.
    expect(sessionsAfter).toEqual(
      sessionsBefore.map((row) => ({
        ...Object.fromEntries(Object.entries(row).filter(([name]) => !dropped.includes(name))),
        ...LIFECYCLE_AFTER_MIGRATION,
        ...laterColumns(row),
        access_mode: 'full',
        agent: agentAfterMigration(row),
        codex_thread_id: null,
        cursor_session_id: null,
        last_run_agent: agentAfterMigration(row),
        interaction_mode: 'default',
        harness: agentAfterMigration(row),
        last_run_harness: agentAfterMigration(row),
        context_tokens: null,
        goal: null,
        side_chat_of: null,
        workspace_mode: 'worktree',
        model_options: null,
      })),
    );
    expect(db.pragma('foreign_key_check')).toEqual([]);
    // The list goes with its Session.
    db.prepare("DELETE FROM sessions WHERE id = 'remembered'").run();
    expect(db.prepare('SELECT session_id, number, url, branch, created_at FROM session_pull_requests').all()).toEqual(
      [],
    );
    db.close();
  });
});

type Json = Record<string, unknown>;
type Migrated = { id: string; status: string; status_detail: string | null; config: Json };

describe('migration that drops the typed log source fields', () => {
  const OLD_LOKI = {
    url: 'https://loki.example.com',
    org_id: 'tenant-1',
    auth: 'bearer',
    username: '',
    service_label: 'service_name',
    env_label: 'deployment_environment_name',
    selector: 'cluster="prod-1"',
    format: 'json',
    environments: ['prod', 'staging'],
    daily_scan_time: '06:30',
    default_interval: '12h',
    rapid_errors_per_10m: 50,
    failing_errors_per_hour: 3,
    ignore: [{ kind: 'route', value: '/health' }],
    reports_folder: 'reports',
  };
  const OLD_NEW_RELIC = {
    account_id: '1234567',
    region: 'EU',
    service_attribute: 'service.name',
    env_attribute: 'environment',
    filter: "cluster = 'prod-1'",
    environments: ['prod'],
    daily_scan_time: '09:00',
    default_interval: '24h',
    rapid_errors_per_10m: 100,
    failing_errors_per_hour: 5,
    ignore: [],
    reports_folder: 'reports',
  };

  /** A state.db at migration 0046 with the two log source rows set as `loki` and `newRelic` say, then migrated. */
  async function migrated(
    loki: { status: string; config: Json },
    newRelic: { status: string; config: Json },
  ): Promise<Record<string, Migrated>> {
    const before = await tempDir('migrations-');
    await cp(MIGRATIONS_DIR, before, { recursive: true });
    const journalFile = path.join(before, 'meta', '_journal.json');
    const journal = JSON.parse(await readFile(journalFile, 'utf8')) as { entries: { tag: string }[] };
    const index = journal.entries.findIndex((entry) => entry.tag === '0047_one_click_log_sources');
    journal.entries.length = index;
    await writeFile(journalFile, JSON.stringify(journal));
    const db = openSqlite(await tempDir());
    applyMigrations(db, before, () => {});
    const set = db.prepare('UPDATE connectors SET status = ?, status_detail = NULL, config = ? WHERE id = ?');
    set.run(loki.status, JSON.stringify(loki.config), 'loki_logs');
    set.run(newRelic.status, JSON.stringify(newRelic.config), 'new_relic_logs');
    applyMigrations(db, MIGRATIONS_DIR, () => {});
    const rows = db
      .prepare("SELECT id, status, status_detail, config FROM connectors WHERE id IN ('loki_logs', 'new_relic_logs')")
      .all() as {
      id: string;
      status: string;
      status_detail: string | null;
      config: string;
    }[];
    db.close();
    return Object.fromEntries(rows.map((row) => [row.id, { ...row, config: JSON.parse(row.config) }]));
  }

  it('moves a connected Grafana Cloud Loki and a connected New Relic to needs auth, and keeps their other settings', async () => {
    const rows = await migrated(
      { status: 'ok', config: { ...OLD_LOKI, url: 'https://logs-prod-012.grafana.net' } },
      { status: 'ok', config: OLD_NEW_RELIC },
    );
    expect(rows.loki_logs).toMatchObject({ status: 'auth', status_detail: 'Sign in again to use Grafana Cloud.' });
    expect(rows.loki_logs?.config).toEqual({
      datasource_uid: '',
      environments: ['prod', 'staging'],
      daily_scan_time: '06:30',
      default_interval: '12h',
      rapid_errors_per_10m: 50,
      failing_errors_per_hour: 3,
      ignore: [{ kind: 'route', value: '/health' }],
      reports_folder: 'reports',
    });
    expect(rows.new_relic_logs).toMatchObject({
      status: 'auth',
      status_detail: 'Sign in again to use the New Relic MCP server.',
    });
    expect(rows.new_relic_logs?.config).toEqual({
      account_id: '1234567',
      region: 'EU',
      environments: ['prod'],
      daily_scan_time: '09:00',
      default_interval: '24h',
      rapid_errors_per_10m: 100,
      failing_errors_per_hour: 5,
      ignore: [],
      reports_folder: 'reports',
    });
  });

  it('says a Loki that held a self-hosted URL reads Grafana Cloud only, and treats a never-set URL like Grafana Cloud', async () => {
    const hosted = await migrated({ status: 'fail', config: OLD_LOKI }, { status: 'off', config: OLD_NEW_RELIC });
    expect(hosted.loki_logs).toMatchObject({
      status: 'auth',
      status_detail: 'Loki on Grafana Cloud only: the self-hosted URL is no longer read.',
    });
    const unset = await migrated(
      { status: 'auth', config: { ...OLD_LOKI, url: '' } },
      { status: 'off', config: OLD_NEW_RELIC },
    );
    expect(unset.loki_logs).toMatchObject({ status: 'auth', status_detail: 'Sign in again to use Grafana Cloud.' });
  });

  it('reads a Loki row with no url key like one with an empty url', async () => {
    const { url: _url, ...noUrl } = OLD_LOKI;
    const rows = await migrated({ status: 'ok', config: noUrl }, { status: 'off', config: OLD_NEW_RELIC });
    expect(rows.loki_logs).toMatchObject({ status: 'auth', status_detail: 'Sign in again to use Grafana Cloud.' });
  });

  it('leaves a Connector that is off off, and still drops its typed fields so the config reads', async () => {
    const rows = await migrated({ status: 'off', config: OLD_LOKI }, { status: 'off', config: OLD_NEW_RELIC });
    expect(rows.loki_logs).toMatchObject({ status: 'off', status_detail: null });
    expect(rows.new_relic_logs).toMatchObject({ status: 'off', status_detail: null });
    expect(Object.keys(rows.loki_logs?.config as Json)).not.toContain('url');
    expect(Object.keys(rows.new_relic_logs?.config as Json)).not.toContain('filter');
  });
});

describe('start-up recovery', () => {
  it('runs every registered function in order, before the port opens', async () => {
    const order: string[] = [];
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    @Injectable()
    class Recoveries {
      constructor(@Inject(StartupRecovery) recovery: StartupRecovery) {
        recovery.register('first', async () => {
          order.push('first');
          await gate;
        });
        recovery.register('second', () => {
          order.push('second');
        });
      }
    }
    @Module({ providers: [Recoveries] })
    class RecoveryFixtureModule {}

    const port = await freePort();
    const starting = startTestDaemon({ port, modules: [{ module: RecoveryFixtureModule }] });
    await vi.waitUntil(() => order.length > 0, 10_000);
    expect(order).toEqual(['first']);
    await expect(fetch(`http://127.0.0.1:${port}/api/health`)).rejects.toThrow();

    release();
    const daemon = await starting;
    expect(order).toEqual(['first', 'second']);
    const health = await request(daemon.url).get('/api/health').set('Authorization', `Bearer ${daemon.token}`);
    expect(health.status).toBe(200);
    await daemon.stop();
  });
});

describe('migration that ends the pull request jobs', () => {
  it('drops the old job rows, and keeps Sessions and comment records', async () => {
    const before = await tempDir('migrations-');
    await cp(MIGRATIONS_DIR, before, { recursive: true });
    const journalFile = path.join(before, 'meta', '_journal.json');
    const journal = JSON.parse(await readFile(journalFile, 'utf8')) as { entries: { tag: string }[] };
    const index = journal.entries.findIndex((entry) => entry.tag === '0049_rainy_stark_industries');
    journal.entries.length = index;
    await writeFile(journalFile, JSON.stringify(journal));

    const db = openSqlite(await tempDir());
    applyMigrations(db, before, () => {});
    // The rows these hang off are beside the point here.
    db.pragma('foreign_keys = OFF');
    insert(db, 'sessions', { id: 'ses', title: 'Keep me' });
    insert(db, 'pr_comment_passes', {
      id: 'cp1',
      repo_id: 'r1',
      pr_number: 1,
      head_sha: 'x',
      branch: 'b',
      threads: '[]',
    });
    insert(db, 'pr_reply_checks', { id: 'rc1', repo_id: 'r1', pr_number: 1, comment_id: 'c', head_sha: 'x' });
    insert(db, 'pr_agent_reviews', { id: 'ar1', repo_id: 'r1', pr_number: 1, head_sha: 'x' });
    insert(db, 'agent_comments', { repo_id: 'r1', pr_number: 1, comment_id: 'c1', agent_review_id: 'ar1' });
    db.pragma('foreign_keys = ON');

    applyMigrations(db, MIGRATIONS_DIR, () => {});

    const names = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => (row as { name: string }).name);
    expect(names).not.toContain('pr_comment_passes');
    expect(names).not.toContain('pr_reply_checks');
    expect(db.prepare('SELECT id FROM pr_agent_reviews').all()).toEqual([]);
    expect(db.prepare('SELECT comment_id, agent_review_id FROM agent_comments').all()).toEqual([
      { comment_id: 'c1', agent_review_id: null },
    ]);
    expect(db.prepare('SELECT id, title FROM sessions').all()).toEqual([{ id: 'ses', title: 'Keep me' }]);
    expect(db.prepare('SELECT * FROM session_rounds').all()).toEqual([]);
    // Sessions from before one PR Session per pull request are kept, so the rows of one pull request may repeat.
    db.pragma('foreign_keys = OFF');
    for (const id of ['a1', 'a2']) {
      insert(db, 'sessions', { id, repo_id: 'r1', pr_number: 1 });
      insert(db, 'session_rounds', { session_id: id, action: 'review', head_sha: 'x' });
    }
    expect(db.prepare('SELECT session_id FROM session_rounds').all()).toHaveLength(2);
    db.close();
  });
});

describe('migration that keeps the run detail past its Session and starts the Usage history', () => {
  it('keeps every run row, drops the cascade, and fills the Usage history from the runs still kept', async () => {
    const before = await tempDir('migrations-');
    await cp(MIGRATIONS_DIR, before, { recursive: true });
    const journalFile = path.join(before, 'meta', '_journal.json');
    const journal = JSON.parse(await readFile(journalFile, 'utf8')) as { entries: { tag: string }[] };
    journal.entries.length = journal.entries.findIndex((entry) => entry.tag === '0059_usage_history');
    await writeFile(journalFile, JSON.stringify(journal));
    const db = openSqlite(await tempDir());
    applyMigrations(db, before, () => {});

    const finished = '2026-11-05T12:00:00.000Z';
    const main = {
      agent_id: null,
      model: 'claude-sonnet-5-5',
      input: 1000,
      output: 100,
      cache_read: 50,
      cache_write: 0,
    };
    const sub = {
      agent_id: 't1',
      agent_type: 'Explore',
      model: 'claude-haiku-5-5',
      input: 200,
      output: 0,
      cache_read: 0,
      cache_write: 0,
    };
    insert(db, 'sessions', { id: 's1', kind: 'repo' });
    insert(db, 'run_usage', {
      id: 'u1',
      session_id: 's1',
      run_started_at: 'r1',
      finished_at: finished,
      account_id: 'a1',
      purpose: 'chat',
      cost_usd: 9,
      tokens: 1350,
      breakdown: JSON.stringify([main, sub]),
    });
    insert(db, 'run_usage', {
      id: 'u2',
      session_id: 's1',
      run_started_at: 'r2',
      finished_at: finished,
      cost_usd: 0.25,
      tokens: 500,
    });
    insert(db, 'run_agents', {
      id: 'g1',
      session_id: 's1',
      run_started_at: 'r1',
      task_id: 't1',
      type: 'Explore',
      status: 'failed',
      started_at: '2026-11-05T11:00:00.000Z',
      finished_at: '2026-11-05T11:00:30.000Z',
    });
    insert(db, 'run_steps', { id: 'st1', session_id: 's1', run_started_at: 'r1', started_at: finished });
    // A run still going when the daemon stopped for the upgrade: the next start counts it, as interrupted.
    insert(db, 'sessions', { id: 's2', kind: 'repo', state: 'working', run_started_at: 'r3' });
    insert(db, 'run_usage', {
      id: 'u3',
      session_id: 's2',
      run_started_at: 'r3',
      finished_at: finished,
      cost_usd: 4,
      tokens: 70,
    });
    const kept = Object.fromEntries(['run_usage', 'run_agents', 'run_steps'].map((table) => [table, dump(db, table)]));

    applyMigrations(db, MIGRATIONS_DIR, () => {});

    // A later migration keeps a run in one row, which its steps and subagents point at.
    const ofRun = (table: string) =>
      db
        .prepare(
          `SELECT t.*, r.session_id, r.started_at AS run_started_at FROM ${table} t JOIN runs r ON r.id = t.run_id ORDER BY t.id`,
        )
        .all()
        .map((row) => {
          const { run_id, ...rest } = row as Row;
          return rest;
        });
    const usage = db
      .prepare(
        'SELECT id, session_id, started_at AS run_started_at, finished_at, account_id, purpose, cost_usd, tokens, breakdown FROM runs ORDER BY id',
      )
      .all();
    expect(usage).toEqual(kept.run_usage);
    expect(ofRun('run_steps')).toEqual(kept.run_steps);
    // Later migrations add a failed subagent's error and the call that started a subagent.
    expect(ofRun('run_agents')).toEqual(
      (kept.run_agents as Row[]).map((row) => ({ ...row, error: null, tool_use_id: null })),
    );
    const history = db
      .prepare(
        'SELECT day, sum(tokens) tokens, sum(cost_usd) cost, sum(agents_run) agents, sum(agents_failed) failed, sum(agent_ms) ms FROM usage_daily GROUP BY day',
      )
      .all();
    expect(history).toEqual([
      {
        day: localDay(new Date(finished)),
        tokens: 1350 + 500,
        cost: expect.closeTo(costOf(main, main.model) + costOf(sub, sub.model) + 0.25, 10),
        agents: 3,
        failed: 1,
        ms: 30_000,
      },
    ]);
    expect(
      db
        .prepare(
          "SELECT agent_type, sum(agents_run) agents, sum(tokens) tokens FROM usage_daily WHERE agent_type <> '' GROUP BY 1",
        )
        .all(),
    ).toEqual([{ agent_type: 'Explore', agents: 1, tokens: 200 }]);
    expect(db.prepare('SELECT account_id, purpose, outcome, runs, subagents FROM run_daily ORDER BY 1').all()).toEqual([
      { account_id: '', purpose: '', outcome: '', runs: 1, subagents: 0 },
      { account_id: 'a1', purpose: 'chat', outcome: '', runs: 1, subagents: 1 },
    ]);

    // A deleted Session leaves its runs.
    db.prepare("DELETE FROM sessions WHERE id = 's1'").run();
    for (const table of ['runs', 'run_agents', 'run_steps'])
      expect(dump(db, table), table).toHaveLength(table === 'runs' ? 3 : 1);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    db.close();
  });
});

describe('migration that makes Full access the default', () => {
  it('moves the stored default and every Session to Full, and keeps the rest of the default', async () => {
    const before = await tempDir('migrations-');
    await cp(MIGRATIONS_DIR, before, { recursive: true });
    const journalFile = path.join(before, 'meta', '_journal.json');
    const journal = JSON.parse(await readFile(journalFile, 'utf8')) as { entries: { tag: string }[] };
    journal.entries.length = journal.entries.findIndex((entry) => entry.tag === '0061_runs_never_blocked');
    await writeFile(journalFile, JSON.stringify(journal));
    const db = openSqlite(await tempDir());
    applyMigrations(db, before, () => {});
    db.prepare("UPDATE settings SET value = ? WHERE key = 'session_defaults'").run(
      JSON.stringify({ model: 'claude-opus-5-5', effort: 'max', access_mode: 'supervised' }),
    );
    insert(db, 'sessions', { id: 'auto', title: 'Look around', access_mode: 'auto' });
    insert(db, 'sessions', { id: 'supervised', title: 'Fix it', access_mode: 'supervised' });

    applyMigrations(db, MIGRATIONS_DIR, () => {});

    const defaults = db.prepare("SELECT value FROM settings WHERE key = 'session_defaults'").get() as { value: string };
    expect(JSON.parse(defaults.value)).toEqual({ model: 'claude-opus-5-5', effort: 'max', access_mode: 'full' });
    expect(db.prepare('SELECT id, access_mode FROM sessions ORDER BY id').all()).toEqual([
      { id: 'auto', access_mode: 'full' },
      { id: 'supervised', access_mode: 'full' },
    ]);
    db.close();
  });
});

describe('migration that makes every Connection reachable everywhere', () => {
  it('drops the Session scopes, the Environment and the PROD marks, and keeps every Connection, Action Log row and Approval', async () => {
    const before = await tempDir('migrations-');
    await cp(MIGRATIONS_DIR, before, { recursive: true });
    const journalFile = path.join(before, 'meta', '_journal.json');
    const journal = JSON.parse(await readFile(journalFile, 'utf8')) as { entries: { tag: string }[] };
    journal.entries.length = journal.entries.findIndex((entry) => entry.tag === '0062_connections_everywhere');
    await writeFile(journalFile, JSON.stringify(journal));
    const db = openSqlite(await tempDir());
    applyMigrations(db, before, () => {});
    insert(db, 'connections', { id: 'c1', name: 'pg-orders', type: 'postgres', env: 'prod', access: 'write' });
    insert(db, 'sessions', { id: 's1', title: 'Look around' });
    insert(db, 'session_connections', { session_id: 's1', connection_id: 'c1' });
    insert(db, 'action_log', { id: 'act1', session_id: 's1', connection_id: 'c1', is_prod: 1, command: 'select 1' });
    insert(db, 'approvals', { id: 'ap1', action_log_id: 'act1', session_id: 's1', kind: 'command', summary: 'Run it' });
    db.prepare("INSERT INTO settings (key, value) VALUES ('prod_kube_contexts', '[\"prod-cluster\"]')").run();
    const kept = Object.fromEntries(
      ['connections', 'action_log', 'approvals'].map((table) => [table, dump(db, table)]),
    );

    applyMigrations(db, MIGRATIONS_DIR, () => {});

    const names = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => (row as { name: string }).name);
    expect(names).not.toContain('session_connections');
    expect(dump(db, 'connections')).toEqual(
      (kept.connections as Row[]).map(({ env, ...rest }) => ({ ...rest, server_id: null, container: null })),
    );
    expect(dump(db, 'action_log')).toEqual((kept.action_log as Row[]).map(({ is_prod, alert_id, ...rest }) => rest));
    // The rebuilt Action Log keeps the Approval that points at its row.
    expect(dump(db, 'approvals')).toEqual((kept.approvals as Row[]).map(({ trust_cli, ...rest }) => rest));
    expect(db.prepare("SELECT key FROM settings WHERE key = 'prod_kube_contexts'").all()).toEqual([]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    // A deleted Action Log row still takes its Approval with it.
    db.prepare("DELETE FROM action_log WHERE id = 'act1'").run();
    expect(dump(db, 'approvals')).toEqual([]);
    db.close();
  });
});

describe('migration that links a subagent to the call that started it', () => {
  it("links each subagent to its run's Agent call when exactly one call has its description, and leaves the rest unlinked", async () => {
    const before = await tempDir('migrations-');
    await cp(MIGRATIONS_DIR, before, { recursive: true });
    const journalFile = path.join(before, 'meta', '_journal.json');
    const journal = JSON.parse(await readFile(journalFile, 'utf8')) as { entries: { tag: string }[] };
    journal.entries.length = journal.entries.findIndex((entry) => entry.tag === '0072_subagent_tool_use');
    await writeFile(journalFile, JSON.stringify(journal));
    const db = openSqlite(await tempDir());
    applyMigrations(db, before, () => {});
    const run = { session_id: 's1', run_started_at: '2026-12-11T17:31:35.378Z' };
    const step = (id: string, tool: string, summary: string) =>
      insert(db, 'run_steps', { id, ...run, tool, summary, phase: 'agents', started_at: run.run_started_at });
    const agent = (id: string, description: string) =>
      insert(db, 'run_agents', {
        id: `row-${id}`,
        ...run,
        task_id: id,
        description,
        status: 'done',
        started_at: run.run_started_at,
      });
    step('toolu_ship', 'Agent', 'Agent Ship nginx Local tool');
    agent('a-ship', 'Ship nginx Local tool');
    // Two subagents with one description: which call started which is not known.
    step('toolu_review1', 'Agent', 'Agent Review the diff');
    step('toolu_review2', 'Agent', 'Agent Review the diff');
    agent('a-review1', 'Review the diff');
    agent('a-review2', 'Review the diff');
    step('toolu_read', 'Read', 'Read Find reducers');
    agent('a-other', 'Find reducers');
    // A subagent keeps 200 characters of its description, its call's step 300 of the summary.
    const long = `Trace the checkout ${'step '.repeat(60)}`;
    step('toolu_long', 'Task', `Task ${long}`.slice(0, 300));
    agent('a-long', long.slice(0, 200));

    applyMigrations(db, MIGRATIONS_DIR, () => {});

    expect(db.prepare('SELECT task_id, tool_use_id FROM run_agents ORDER BY task_id').all()).toEqual([
      { task_id: 'a-long', tool_use_id: 'toolu_long' },
      { task_id: 'a-other', tool_use_id: null },
      { task_id: 'a-review1', tool_use_id: null },
      { task_id: 'a-review2', tool_use_id: null },
      { task_id: 'a-ship', tool_use_id: 'toolu_ship' },
    ]);
    db.close();
  });
});

describe('migration that keeps a run in one row and the Samples in their own table', () => {
  it('joins what each run used with how it ended, keeps every step, Alert and checkpoint, and adds up the tool calls', async () => {
    const before = await tempDir('migrations-');
    await cp(MIGRATIONS_DIR, before, { recursive: true });
    const journalFile = path.join(before, 'meta', '_journal.json');
    const journal = JSON.parse(await readFile(journalFile, 'utf8')) as { entries: { tag: string }[] };
    journal.entries.length = journal.entries.findIndex((entry) => entry.tag === '0108_shared_tables');
    await writeFile(journalFile, JSON.stringify(journal));
    const db = openSqlite(await tempDir());
    applyMigrations(db, before, () => {});

    const at = (second: number) => `2026-12-20T10:00:0${second}.000Z`;
    const of = (start: number) => ({ session_id: 's1', run_started_at: at(start) });
    insert(db, 'sessions', { id: 's1', title: 'Fix cart' });
    // One run that ended, one that saved its usage only, and one that has only a step.
    const usage = { account_id: 'a1', purpose: 'chat', cost_usd: 2, tokens: 30, breakdown: '[]' };
    insert(db, 'run_usage', { id: 'u1', ...of(0), finished_at: at(4), ...usage });
    insert(db, 'run_outcomes', {
      id: 'o1',
      ...of(0),
      session_title: 'Fix cart',
      session_kind: 'repo',
      ended_at: at(5),
      account_id: 'a1',
      purpose: 'chat',
      outcome: 'failed',
      failure_class: 'tool',
      message: 'exit 1',
      failed_tool: 'Bash',
    });
    insert(db, 'run_usage', { id: 'u2', ...of(6), finished_at: at(7), cost_usd: 1, tokens: 5 });
    const bash = { tool: 'Bash', summary: '$ make', phase: 'commands' };
    insert(db, 'run_steps', { id: 'st1', ...of(0), ...bash, started_at: at(1), finished_at: at(2), ok: 1 });
    insert(db, 'run_steps', {
      id: 'st2',
      ...of(0),
      ...bash,
      started_at: at(2),
      finished_at: at(4),
      waited_ms: 500,
      ok: 0,
      error: 'exit 1',
    });
    insert(db, 'run_steps', { id: 'st3', ...of(8), ...bash, started_at: at(8) });
    insert(db, 'run_agents', { id: 'g1', ...of(0), task_id: 't1', status: 'done', started_at: at(1) });
    insert(db, 'services', { id: 'svc', name: 'orders-api', env: 'prod' });
    insert(db, 'routes', { id: 'route', service_id: 'svc', method: 'POST', path: '/orders' });
    insert(db, 'scans', { id: 'scan', triggered_by: 'schedule', window_size: '24h', status: 'ok' });
    insert(db, 'scan_route_results', { scan_id: 'scan', route_id: 'route', scanned_at: at(1), state: 'failing' });
    insert(db, 'alerts', {
      id: 'alert',
      route_id: 'route',
      fingerprint: 'f',
      severity: 'low',
      log_line: 'timeout',
      samples: '[{"message":"timeout"}]',
      source_query: 'status:error',
    });
    insert(db, 'alert_events', { id: 'event', alert_id: 'alert', kind: 'detected', actor: 'scan' });
    insert(db, 'repos', { id: 'repo' });
    insert(db, 'session_checkpoints', { id: 'own', session_id: 's1', ordinal: 1, status: 'ready' });
    insert(db, 'opened_repo_checkpoints', {
      id: 'opened',
      session_id: 's1',
      repo_id: 'repo',
      ordinal: 1,
      status: 'ready',
      commit_sha: 'abc',
    });

    applyMigrations(db, MIGRATIONS_DIR, () => {});

    const runs = db.prepare('SELECT * FROM runs ORDER BY started_at').all() as Row[];
    expect(runs).toEqual([
      expect.objectContaining({
        ...usage,
        started_at: at(0),
        finished_at: at(4),
        ended_at: at(5),
        outcome: 'failed',
        session_title: 'Fix cart',
        failure_class: 'tool',
        failure: expect.stringContaining('"failedTool":"Bash"'),
      }),
      expect.objectContaining({ started_at: at(6), finished_at: at(7), tokens: 5, ended_at: null, tool_calls: null }),
      expect.objectContaining({ started_at: at(8), finished_at: null, tokens: 0, ended_at: null, tool_calls: null }),
    ]);
    const tally = { agentId: null, tool: 'Bash', calls: 2, failed: 1, waitedCalls: 1, waitedMs: 500 };
    expect(JSON.parse(String(runs[0]?.tool_calls))).toEqual([{ ...tally, ms: expect.closeTo(2500, 0) }]);
    expect(db.prepare('SELECT id, run_id FROM run_steps ORDER BY id').all()).toEqual([
      { id: 'st1', run_id: runs[0]?.id },
      { id: 'st2', run_id: runs[0]?.id },
      { id: 'st3', run_id: runs[2]?.id },
    ]);
    expect(db.prepare('SELECT id, run_id FROM run_agents').all()).toEqual([{ id: 'g1', run_id: runs[0]?.id }]);
    expect(dump(db, 'alert_samples')).toEqual([
      { alert_id: 'alert', source_query: 'status:error', samples: '[{"message":"timeout"}]' },
    ]);
    expect(db.prepare('SELECT id, log_line FROM alerts').all()).toEqual([{ id: 'alert', log_line: 'timeout' }]);
    // The rebuilt Alerts and Route results keep what points at them and what they point at.
    expect(dump(db, 'alert_events')).toHaveLength(1);
    expect(db.prepare('SELECT scan_id, route_id, state FROM scan_route_results').all()).toEqual([
      { scan_id: 'scan', route_id: 'route', state: 'failing' },
    ]);
    expect(db.prepare('SELECT id, repo_id, commit_sha FROM session_checkpoints ORDER BY id').all()).toEqual([
      { id: 'opened', repo_id: 'repo', commit_sha: 'abc' },
      { id: 'own', repo_id: null, commit_sha: null },
    ]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    // A deleted Alert takes its Samples along.
    db.prepare("DELETE FROM alerts WHERE id = 'alert'").run();
    expect(dump(db, 'alert_samples')).toEqual([]);
    db.close();
  });
});

describe('migration that names accounts after providers and folds what no query reads', () => {
  it('keeps every value of an account, a Repo, a Spawned Session and an MCP server', async () => {
    const before = await tempDir('migrations-');
    await cp(MIGRATIONS_DIR, before, { recursive: true });
    const journalFile = path.join(before, 'meta', '_journal.json');
    const journal = JSON.parse(await readFile(journalFile, 'utf8')) as { entries: { tag: string }[] };
    journal.entries.length = journal.entries.findIndex((entry) => entry.tag === '0109_provider_accounts');
    await writeFile(journalFile, JSON.stringify(journal));
    const db = openSqlite(await tempDir());
    applyMigrations(db, before, () => {});

    const at = '2026-12-20T10:00:00.000Z';
    insert(db, 'claude_accounts', { id: 'plain', label: 'Work', position: 0, config_dir: null });
    insert(db, 'claude_accounts', {
      id: 'own',
      agent: 'codex',
      label: 'Lab',
      position: 1,
      config_dir: '/tmp/lab',
      five_hour_pct: 40,
      five_hour_resets_at: at,
      usage_seen_at: at,
      check_timeout_s: 30,
      endpoint_base_url: 'https://models.example.com/v1',
      endpoint_has_key: 1,
      read_usage: 0,
    });
    insert(db, 'account_models', {
      account_id: 'own',
      model: 'lab-1',
      name: 'Lab 1',
      position: 0,
      efforts: '["high"]',
    });
    insert(db, 'account_models', { account_id: 'own', model: 'lab-2', name: null, position: 1, efforts: null });
    insert(db, 'account_variables', { account_id: 'own', name: 'REGION', value: 'eu', secret: 0, position: 0 });
    insert(db, 'repos', { id: 'shop', name: 'shop', color: 'blue', auto_pull: 1, actions: '[{"name":"Dev"}]' });
    insert(db, 'repos', { id: 'api', name: 'api', path: '/work/api' });
    insert(db, 'repo_session_defaults', { repo_id: 'shop', model: 'claude-opus-5-5', effort: null });
    insert(db, 'sessions', { id: 'parent', account_id: 'own' });
    insert(db, 'sessions', {
      id: 'child',
      spawned_by_session_id: 'parent',
      spawn_call_id: 'toolu_1',
      spawn_result: 'Done.',
      spawn_result_at: at,
    });
    insert(db, 'removed_mcp_servers', {
      name: 'both',
      scope: 'user',
      transport: 'http',
      target: 'https://example.com',
    });
    insert(db, 'disabled_mcp_servers', { name: 'both' });
    insert(db, 'disabled_mcp_servers', { name: 'off' });

    applyMigrations(db, MIGRATIONS_DIR, () => {});

    const json = (sql: string) => (db.prepare(sql).all() as Row[]).map((row) => JSON.parse(String(row.value)));
    expect(json('SELECT usage AS value FROM provider_accounts ORDER BY position')).toEqual([
      { windows: {} },
      { seenAt: at, windows: { five_hour: { pct: 40, resetsAt: at } } },
    ]);
    expect(json('SELECT setup AS value FROM provider_accounts ORDER BY position')).toEqual([
      {},
      {
        checkTimeoutS: 30,
        endpointBaseUrl: 'https://models.example.com/v1',
        endpointHasKey: true,
        readUsage: false,
        models: [
          { id: 'lab-1', name: 'Lab 1', efforts: ['high'] },
          { id: 'lab-2', name: null, efforts: null },
        ],
      },
    ]);
    expect(db.prepare('SELECT account_id, name, value FROM provider_variables').all()).toEqual([
      { account_id: 'own', name: 'REGION', value: 'eu' },
    ]);
    expect(json('SELECT preferences AS value FROM repos ORDER BY id')).toEqual([
      {},
      { color: 'blue', autoPull: true, actions: [{ name: 'Dev' }] },
    ]);
    expect(db.prepare('SELECT repo_id, setting_id, value FROM repo_setting_overrides').all()).toEqual([
      { repo_id: 'shop', setting_id: 'session_defaults.model', value: '"claude-opus-5-5"' },
    ]);
    expect(json("SELECT spawn AS value FROM sessions WHERE id = 'child'")).toEqual([
      { callId: 'toolu_1', role: null, result: 'Done.', resultAt: at },
    ]);
    expect(db.prepare('SELECT name, disabled, removed FROM mcp_server_states ORDER BY name').all()).toEqual([
      { name: 'both', disabled: 1, removed: '{"scope":"user","transport":"http","target":"https://example.com"}' },
      { name: 'off', disabled: 1, removed: null },
    ]);
    // What pointed at an account still does.
    expect(db.prepare("SELECT account_id FROM sessions WHERE id = 'parent'").get()).toEqual({ account_id: 'own' });
    expect(db.pragma('foreign_key_check')).toEqual([]);
    db.prepare("DELETE FROM sessions WHERE id = 'parent'").run();
    db.prepare("DELETE FROM provider_accounts WHERE id = 'own'").run();
    expect(dump(db, 'provider_variables')).toEqual([]);
    db.close();
  });
});

describe('migration that gives a Round its own row', () => {
  it('keeps every Session and what hangs off it, and moves the Round of those that have one', async () => {
    const before = await tempDir('migrations-');
    await cp(MIGRATIONS_DIR, before, { recursive: true });
    const journalFile = path.join(before, 'meta', '_journal.json');
    const journal = JSON.parse(await readFile(journalFile, 'utf8')) as { entries: { tag: string }[] };
    journal.entries.length = journal.entries.findIndex((entry) => entry.tag === '0110_session_rounds');
    await writeFile(journalFile, JSON.stringify(journal));
    const db = openSqlite(await tempDir());
    applyMigrations(db, before, () => {});

    insert(db, 'repos', { id: 'r1', name: 'apis', path: '/r1' });
    const round = {
      pr_action: 'address_comments',
      pr_action_head_sha: 'abc',
      pr_action_threads: '[]',
      pr_action_commit_sha: 'def',
      pr_action_submitted_at: '2026-12-01T10:00:00.000Z',
    };
    insert(db, 'sessions', {
      id: 'pr',
      repo_id: 'r1',
      pr_number: 7,
      settled_at: '2026-12-02T10:00:00.000Z',
      settled_by: 'operator',
      pin_order: 1.5,
      spawn: '{"callId":"c","role":null}',
      ...round,
    });
    insert(db, 'sessions', { id: 'side', side_chat_of: 'pr', spawned_by_session_id: 'pr', auto_settle: 0 });
    insert(db, 'queued_messages', { id: 'q1', session_id: 'side', text: 'next' });
    const sessionsBefore = dump(db, 'sessions') as Row[];
    const queued = dump(db, 'queued_messages');

    applyMigrations(db, MIGRATIONS_DIR, () => {});

    expect(dump(db, 'sessions')).toEqual(
      sessionsBefore.map((row) =>
        Object.fromEntries(Object.entries(row).filter(([name]) => !name.startsWith('pr_action'))),
      ),
    );
    expect(dump(db, 'queued_messages')).toEqual(queued);
    expect(dump(db, 'session_rounds')).toEqual([
      {
        session_id: 'pr',
        action: 'address_comments',
        head_sha: 'abc',
        threads: '[]',
        commit_sha: 'def',
        submitted_at: '2026-12-01T10:00:00.000Z',
      },
    ]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    db.prepare("DELETE FROM sessions WHERE id = 'pr'").run();
    expect(dump(db, 'session_rounds')).toEqual([]);
    expect(dump(db, 'queued_messages')).toEqual([]);
    db.close();
  });
});

describe('migration that moves Repo overrides into one table', () => {
  it('drops the old Repo stores, and keeps none of the settings the console no longer has', async () => {
    const before = await tempDir('migrations-');
    await cp(MIGRATIONS_DIR, before, { recursive: true });
    const journalFile = path.join(before, 'meta', '_journal.json');
    const journal = JSON.parse(await readFile(journalFile, 'utf8')) as { entries: { tag: string }[] };
    journal.entries.length = journal.entries.findIndex((entry) => entry.tag === '0096_repo_setting_overrides');
    await writeFile(journalFile, JSON.stringify(journal));
    const db = openSqlite(await tempDir());
    applyMigrations(db, before, () => {});
    const repo = (id: string, cleanup: string | null, submodules: string | null) =>
      insert(db, 'repos', {
        id,
        name: id,
        path: `/work/${id}`,
        host: 'local',
        default_branch: 'main',
        worktree_cleanup: cleanup,
        worktree_submodules: submodules,
      });
    repo('shop', '{"mode":"off"}', null);
    repo('api', null, 'none');
    insert(db, 'repo_text_generation', {
      repo_id: 'api',
      generator_id: 'default',
      source_control_generator_id: null,
      style: 'custom',
      custom_instructions: 'Say "why".',
      title_instructions: null,
    });

    applyMigrations(db, MIGRATIONS_DIR, () => {});

    expect(
      db.prepare('SELECT repo_id, setting_id, value FROM repo_setting_overrides ORDER BY repo_id, setting_id').all(),
    ).toEqual([]);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'repo_text_generation'").all()).toEqual([]);
    const columns = (db.pragma('table_info(repos)') as { name: string }[]).map((column) => column.name);
    expect(columns).not.toContain('worktree_cleanup');
    expect(columns).not.toContain('worktree_submodules');
    db.close();
  });
});
