import { cp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, Module } from '@nestjs/common';
import Database from 'better-sqlite3';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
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
/** The unread migration marks a Session read as of its last run's end, and the delegation migration adds a role and a result. */
const laterColumns = (row: Row): Row => ({
  read_at: row.run_finished_at ?? row.created_at ?? null,
  spawn_role: null,
  spawn_result: null,
  spawn_result_at: null,
  spawn_delivered_at: null,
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

/** Later migrations give `sessions` the columns of a PR action Session and drop `run_blocked_hosts`. */
const withoutPrAction = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([name]) => !name.startsWith('pr_action') && name !== 'run_blocked_hosts'),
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
    // migration puts every Session in default, the Session groups migration in none, and the side chats migration
    // makes none a side chat, and the goals migration sets no goal.
    // The queue migration moves `queued_text` into `queued_messages`, and the lifecycle migration adds its columns.
    rows.sessions = (rows.sessions as Row[]).map(
      ({ opened_pr_number, opened_pr_url, opened_pr_branch, run_blocked_hosts, queued_text, ...rest }) => ({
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
        group_id: null,
        group_order: null,
        side_chat_of: null,
        workspace_mode: 'worktree',
        model_options: null,
        prepared_from: null,
        prepared_copy: null,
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
    // The Connections everywhere migration drops the PROD mark of an Action Log row.
    rows.action_log = (rows.action_log as Row[]).map(({ is_prod, ...rest }) => rest);

    applyMigrations(db, MIGRATIONS_DIR, () => {});

    for (const table of tables) {
      const after = dump(db, table);
      expect(table === 'sessions' ? (after as Row[]).map(withoutPrAction) : after, table).toEqual(rows[table]);
    }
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
    const dropped = ['opened_pr_number', 'opened_pr_url', 'opened_pr_branch', 'run_blocked_hosts', 'queued_text'];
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
        group_id: null,
        group_order: null,
        side_chat_of: null,
        workspace_mode: 'worktree',
        model_options: null,
        prepared_from: null,
        prepared_copy: null,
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
    await new Promise((resolve) => setTimeout(resolve, 200));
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
    expect(db.prepare('SELECT id, title, pr_action FROM sessions').all()).toEqual([
      { id: 'ses', title: 'Keep me', pr_action: null },
    ]);
    // Sessions from before one PR Session per pull request are kept, so the rows of one pull request may repeat.
    db.pragma('foreign_keys = OFF');
    insert(db, 'sessions', { id: 'a1', repo_id: 'r1', pr_number: 1, pr_action: 'review' });
    insert(db, 'sessions', { id: 'a2', repo_id: 'r1', pr_number: 1, pr_action: 'review' });
    expect(db.prepare('SELECT id FROM sessions WHERE pr_action IS NOT NULL ORDER BY id').all()).toEqual([
      { id: 'a1' },
      { id: 'a2' },
    ]);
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

    expect(dump(db, 'run_usage')).toEqual(kept.run_usage);
    expect(dump(db, 'run_steps')).toEqual(kept.run_steps);
    // Later migrations add a failed subagent's error and the call that started a subagent.
    expect(dump(db, 'run_agents')).toEqual(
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
    for (const table of ['run_usage', 'run_agents', 'run_steps'])
      expect(dump(db, table), table).toHaveLength(table === 'run_usage' ? 3 : 1);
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
    expect(dump(db, 'connections')).toEqual((kept.connections as Row[]).map(({ env, ...rest }) => rest));
    expect(dump(db, 'action_log')).toEqual((kept.action_log as Row[]).map(({ is_prod, ...rest }) => rest));
    // The rebuilt Action Log keeps the Approval that points at its row.
    // The agent runtime migration adds `remember`, null for an Approval decided before it.
    expect(dump(db, 'approvals')).toEqual((kept.approvals as Row[]).map((row) => ({ ...row, remember: null })));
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

describe('migration that moves Repo overrides into one table', () => {
  it("keeps each Repo's text generation fields, Worktree cleanup and Submodules as overrides, and drops the old stores", async () => {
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
    ).toEqual([
      { repo_id: 'api', setting_id: 'text_generation.custom_instructions', value: '"Say \\"why\\"."' },
      { repo_id: 'api', setting_id: 'text_generation.generator_id', value: '"default"' },
      { repo_id: 'api', setting_id: 'text_generation.style', value: '"custom"' },
      { repo_id: 'api', setting_id: 'worktree_submodules', value: '"none"' },
      { repo_id: 'shop', setting_id: 'worktree_cleanup', value: '{"mode":"off"}' },
    ]);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'repo_text_generation'").all()).toEqual([]);
    const columns = (db.pragma('table_info(repos)') as { name: string }[]).map((column) => column.name);
    expect(columns).not.toContain('worktree_cleanup');
    expect(columns).not.toContain('worktree_submodules');
    db.close();
  });
});
