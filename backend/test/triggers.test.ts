import { cp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../src/db/migrate';
import { openSqlite } from '../src/db/open';
import { MIGRATIONS_DIR, tempDir } from './helpers';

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

/** The migrations a store had before Trigger skills. */
async function migrationsBefore(): Promise<string> {
  const dir = await tempDir('migrations-');
  await cp(MIGRATIONS_DIR, dir, { recursive: true });
  const journalFile = path.join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(await readFile(journalFile, 'utf8')) as { entries: { tag: string }[] };
  journal.entries.length = journal.entries.findIndex((entry) => entry.tag === '0060_trigger_skills');
  await writeFile(journalFile, JSON.stringify(journal));
  return dir;
}

const step = (title: string, instructions: string, writes = false) => ({ block: 'custom', title, instructions, writes });

/**
 * A store at the last migration before Trigger skills, holding the operator's Playbooks on their Triggers, the Skills
 * they hold, and a Report and a Fix that ran one. Returns the open database and the dataDir it lives in.
 */
export async function storeWithPlaybooks(): Promise<{ db: Database.Database; dataDir: string }> {
  const dataDir = await tempDir();
  const db = openSqlite(dataDir);
  applyMigrations(db, await migrationsBefore(), () => {});
  insert(db, 'skills', { id: 'sk-helper', name: 'helper-one', description: 'Helps.', instructions: 'Help.' });
  insert(db, 'skills', { id: 'sk-taken', name: 'checkout-deep-check', description: 'Taken.', instructions: 'Mine.' });
  insert(db, 'skills', { id: 'sk-clash', name: 'pr-review', description: 'Mine.', instructions: 'My review.' });
  insert(db, 'playbooks', {
    id: 'pb-deep',
    name: 'Checkout deep check',
    rules: 'Never touch the orders table.',
    branches: 'production, main',
    jira_ticket: 1,
    steps: JSON.stringify([
      step('Trace the log', 'Find the code that wrote it.'),
      step('Make mock data', 'Write mocks here.', true),
    ]),
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-02T00:00:00.000Z',
  });
  insert(db, 'playbooks', {
    id: 'pb-deep-2',
    name: 'Checkout: deep check!',
    steps: JSON.stringify([step('Only step', 'Do it.')]),
    created_at: '2026-01-03T00:00:00.000Z',
  });
  insert(db, 'playbooks', { id: 'pb-chat', name: 'Chat rules', rules: 'Answer in one line.' });
  insert(db, 'playbooks', { id: 'pb-review', name: 'Review it', rules: 'Look hard.' });
  insert(db, 'playbooks', { id: 'pb-spare', name: 'Ship' });
  for (const [trigger, playbook] of [
    ['verify', 'pb-deep'],
    ['fix', 'pb-deep'],
    ['session_message', 'pb-chat'],
    ['review_pr', 'pb-review'],
    ['thread_reply', 'pb-review'],
  ]) {
    insert(db, 'playbook_triggers', { trigger: trigger as string, playbook_id: playbook as string });
  }
  insert(db, 'playbook_skills', { playbook_id: 'pb-deep', skill_id: 'sk-helper' });
  insert(db, 'playbook_skills', { playbook_id: 'pb-chat', skill_id: 'sk-helper' });
  insert(db, 'playbook_builtin_skills', { playbook_id: 'pb-review', pack_id: 'caveman', skill_name: 'caveman-review' });

  insert(db, 'services', { id: 'svc', name: 'shop-api', env: 'prod', connector: 'datadog' });
  insert(db, 'routes', { id: 'route', service_id: 'svc', method: 'GET', path: '/cart' });
  insert(db, 'alerts', { id: 'alert', route_id: 'route', connector: 'datadog', fingerprint: 'f', status: 'pr_open' });
  insert(db, 'reports', {
    id: 'rep',
    alert_id: 'alert',
    version: 1,
    status: 'ready',
    playbook_id: 'pb-deep',
    playbook_name: 'Checkout deep check',
    playbook_rules: 'Never touch the orders table.',
    playbook_branches: 'production',
  });
  insert(db, 'reviews', { id: 'rev', report_id: 'rep', decision: 'confirmed', kind: 'bug' });
  insert(db, 'fixes', {
    id: 'fix',
    review_id: 'rev',
    status: 'done',
    stage: 'pr',
    playbook_id: 'pb-deep',
    playbook_name: 'Checkout deep check',
    playbook_branches: 'production',
    playbook_jira_ticket: 1,
  });
  insert(db, 'playbook_steps', {
    id: 'st-1',
    report_id: 'rep',
    position: 0,
    title: 'Trace the log',
    instructions: 'Find the code that wrote it.',
    status: 'done',
    summary: 'Found it in cart.ts:12.',
  });
  insert(db, 'playbook_steps', {
    id: 'st-2',
    fix_id: 'fix',
    position: 0,
    title: 'Implement',
    instructions: 'Change it.',
    writes: 1,
    status: 'running',
  });
  return { db, dataDir };
}

const opened: Database.Database[] = [];

afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

describe('the upgrade from Playbooks', () => {
  async function upgraded() {
    const { db, dataDir } = await storeWithPlaybooks();
    opened.push(db);
    applyMigrations(db, MIGRATIONS_DIR, () => {});
    return { db, dataDir };
  }
  const all = (db: Database.Database, sql: string) => db.prepare(sql).all() as Row[];

  it('makes each Playbook a Custom Skill: a free name, where it came from, its Rules and steps in order', async () => {
    const { db } = await upgraded();
    const skills = all(db, 'SELECT id, name, description, instructions, created_at FROM skills ORDER BY name');
    expect(skills.map((skill) => skill.name)).toEqual([
      'chat-rules',
      'checkout-deep-check',
      'checkout-deep-check-2',
      'checkout-deep-check-3',
      'helper-one',
      'pr-review-custom',
      'review-it',
      'ship-2',
    ]);
    const named = (name: string) => skills.find((skill) => skill.name === name) as Row;
    // The oldest of two Playbooks with one name takes the first free one; the Skill that held it keeps it.
    expect(named('checkout-deep-check').id).toBe('sk-taken');
    expect(named('checkout-deep-check-2')).toMatchObject({
      description:
        'Made from the Playbook "Checkout deep check" when Trigger skills replaced Playbooks. It ran on Verify, Fix.',
      instructions:
        'Never touch the orders table.\n\n## 1. Trace the log\n\nFind the code that wrote it.\n\n## 2. Make mock data\n\nWrite mocks here.',
      created_at: '2026-01-01T00:00:00.000Z',
    });
    expect(named('checkout-deep-check-3')).toMatchObject({
      description:
        'Made from the Playbook "Checkout: deep check!" when Trigger skills replaced Playbooks. It ran on no Trigger.',
      instructions: '## 1. Only step\n\nDo it.',
    });
    expect(named('review-it').description).toContain('It ran on Review PR, Reply in thread.');
    expect(named('chat-rules').instructions).toBe('Answer in one line.');
    // A Built-in skill's name is taken too.
    expect(named('ship-2').instructions).toBe('The Playbook "Ship" had no rules and no steps.');
    expect(named('pr-review-custom').id).toBe('sk-clash');
  });

  it('gives a Trigger the Skill its Playbook became, its Branch and Jira ticket, and the Skills it held as Helper skills', async () => {
    const { db } = await upgraded();
    const skillOf = (name: string) =>
      (db.prepare('SELECT id FROM skills WHERE name = ?').get(name) as { id: string }).id;
    expect(all(db, 'SELECT trigger, skill_id, branches, jira_ticket FROM trigger_settings ORDER BY trigger')).toEqual([
      { trigger: 'fix', skill_id: skillOf('checkout-deep-check-2'), branches: 'production, main', jira_ticket: 1 },
      { trigger: 'review_pr', skill_id: skillOf('review-it'), branches: '', jira_ticket: 0 },
      { trigger: 'verify', skill_id: skillOf('checkout-deep-check-2'), branches: 'production, main', jira_ticket: 0 },
    ]);
    // Session message holds no Helper skill; Reply in thread may.
    expect(
      all(db, 'SELECT trigger, skill_id, pack_id, skill_name FROM trigger_helper_skills ORDER BY trigger, pack_id'),
    ).toEqual([
      { trigger: 'fix', skill_id: 'sk-helper', pack_id: null, skill_name: null },
      { trigger: 'review_pr', skill_id: null, pack_id: 'caveman', skill_name: 'caveman-review' },
      { trigger: 'thread_reply', skill_id: null, pack_id: 'caveman', skill_name: 'caveman-review' },
      { trigger: 'verify', skill_id: 'sk-helper', pack_id: null, skill_name: null },
    ]);
  });

  it('keeps the map from each Playbook to its Skill, and the notice, in settings', async () => {
    const { db } = await upgraded();
    const setting = (key: string) =>
      JSON.parse((db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string }).value);
    const skillOf = (name: string) =>
      (db.prepare('SELECT id FROM skills WHERE name = ?').get(name) as { id: string }).id;
    expect(setting('triggers.playbook_skills')).toEqual({
      'pb-deep': skillOf('checkout-deep-check-2'),
      'pb-deep-2': skillOf('checkout-deep-check-3'),
      'pb-chat': skillOf('chat-rules'),
      'pb-review': skillOf('review-it'),
      'pb-spare': skillOf('ship-2'),
    });
    expect(setting('triggers.migration_notice')).toEqual([
      { playbook: 'Chat rules', skill: 'chat-rules', triggers: ['session_message'] },
      { playbook: 'Checkout deep check', skill: 'checkout-deep-check-2', triggers: ['verify', 'fix'] },
      { playbook: 'Checkout: deep check!', skill: 'checkout-deep-check-3', triggers: [] },
      { playbook: 'Review it', skill: 'review-it', triggers: ['review_pr', 'thread_reply'] },
      { playbook: 'Ship', skill: 'ship-2', triggers: [] },
    ]);
  });

  it('keeps a job from before with its Playbook name, step rows, Branch and Jira ticket, and drops the Playbook tables', async () => {
    const { db } = await upgraded();
    expect(all(db, 'SELECT id, report_id, fix_id, title, instructions, writes, status, summary FROM job_steps')).toEqual(
      [
        {
          id: 'st-1',
          report_id: 'rep',
          fix_id: null,
          title: 'Trace the log',
          instructions: 'Find the code that wrote it.',
          writes: 0,
          status: 'done',
          summary: 'Found it in cart.ts:12.',
        },
        {
          id: 'st-2',
          report_id: null,
          fix_id: 'fix',
          title: 'Implement',
          instructions: 'Change it.',
          writes: 1,
          status: 'running',
          summary: null,
        },
      ],
    );
    expect(all(db, 'SELECT playbook_name, branches, skill FROM reports')).toEqual([
      { playbook_name: 'Checkout deep check', branches: 'production', skill: null },
    ]);
    expect(all(db, 'SELECT playbook_name, branches, jira_ticket, skill FROM fixes')).toEqual([
      { playbook_name: 'Checkout deep check', branches: 'production', jira_ticket: 1, skill: null },
    ]);
    const columns = (table: string) => (db.pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name);
    expect(columns('reports')).not.toContain('playbook_id');
    expect(columns('fixes')).not.toContain('playbook_id');
    const tables = all(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'playbook%'");
    expect(tables).toEqual([]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    // The steps still go with their job.
    db.prepare("DELETE FROM reports WHERE id = 'rep'").run();
    expect(all(db, 'SELECT id FROM job_steps')).toEqual([]);
  });

  it('runs on a store with no Playbooks and writes no notice', async () => {
    const dataDir = await tempDir();
    const db = openSqlite(dataDir);
    opened.push(db);
    applyMigrations(db, await migrationsBefore(), () => {});
    applyMigrations(db, MIGRATIONS_DIR, () => {});
    expect(all(db, "SELECT key FROM settings WHERE key LIKE 'triggers.%'")).toEqual([]);
    expect(all(db, 'SELECT * FROM trigger_settings')).toEqual([]);
  });
});
