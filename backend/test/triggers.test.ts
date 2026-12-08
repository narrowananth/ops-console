import { cp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Trigger } from '@ops-console/shared';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { ADDRESS_COMMIT_RULE } from '../src/agent/pull-request-tool';
import { applyMigrations } from '../src/db/migrate';
import { openSqlite } from '../src/db/open';
import { type SkillTrigger, TRIGGER_SKILLS } from '../src/triggers/trigger-skills';
import { type CopiedSkill, parseCopiedSkill, skillCopies, TriggersService } from '../src/triggers/triggers.service';
import { type AgentDaemon, api, startAgentDaemon } from './agent-fixtures';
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

/** The migrations a store had before `tag`: before Trigger skills unless named. */
async function migrationsBefore(tag = '0060_trigger_skills'): Promise<string> {
  const dir = await tempDir('migrations-');
  await cp(MIGRATIONS_DIR, dir, { recursive: true });
  const journalFile = path.join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(await readFile(journalFile, 'utf8')) as { entries: { tag: string }[] };
  journal.entries.length = journal.entries.findIndex((entry) => entry.tag === tag);
  await writeFile(journalFile, JSON.stringify(journal));
  return dir;
}

const step = (title: string, instructions: string, writes = false) => ({
  block: 'custom',
  title,
  instructions,
  writes,
});

/**
 * A store at the last migration before Trigger skills, holding the operator's Playbooks on their Triggers, the Skills
 * they hold, and a Report and a Fix that ran one. Returns the open database and the dataDir it lives in.
 */
async function storeWithPlaybooks(): Promise<{ db: Database.Database; dataDir: string }> {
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
    playbook_branches: 'production',
  });
  insert(db, 'reviews', { id: 'rev', report_id: 'rep', decision: 'confirmed', kind: 'bug' });
  insert(db, 'fixes', {
    id: 'fix',
    review_id: 'rev',
    status: 'done',
    stage: 'pr',
    playbook_id: 'pb-deep',
    playbook_branches: 'production',
    playbook_jira_ticket: 1,
  });
  return { db, dataDir };
}

const opened: Database.Database[] = [];
const running: AgentDaemon[] = [];

afterEach(async () => {
  for (const db of opened.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function daemonOn(dataDir?: string) {
  const daemon = await startAgentDaemon(dataDir ? { dataDir } : {});
  running.push(daemon);
  return api(daemon);
}

describe('the Triggers', () => {
  it('answers 404 on the Triggers, Playbook, step Retry, step Skip and upgrade notice routes', async () => {
    const http = await daemonOn();
    for (const response of [
      await http.get('/triggers'),
      await http.patch('/triggers/fix', { jira_ticket: true }),
      await http.get('/playbooks'),
      await http.post('/playbooks', { name: 'x' }),
      await http.put('/playbook-triggers/verify', { playbook_id: null }),
      await http.post('/jobs/report/r1/skip-step'),
      await http.post('/reports/r1/retry', { skip: true }),
      await http.delete('/triggers/notice'),
    ]) {
      expect(response.status).toBe(404);
    }
  });

  it("copy the console's own Trigger skill for each Trigger that runs one", () => {
    const triggers = new TriggersService();
    for (const trigger of Object.keys(TRIGGER_SKILLS) as SkillTrigger[]) {
      expect(triggers.copyFor(trigger), trigger).toEqual({ ...TRIGGER_SKILLS[trigger], source: 'builtin' });
    }
  });

  it("load a job's Trigger skill alone, even from a copy that held Helper skills", () => {
    const copied = parseCopiedSkill(
      JSON.stringify({
        name: 'deep-check',
        source: 'custom',
        description: 'Use it.',
        instructions: 'Look deep.',
        helpers: [{ name: 'helper-one', source: 'custom', description: 'Helps.', instructions: 'Help.' }],
      }),
    );
    expect(skillCopies(copied as CopiedSkill)).toEqual([
      { id: 'deep-check', kind: 'custom', name: 'deep-check', description: 'Use it.', instructions: 'Look deep.' },
    ]);
  });
});

/** The steps of each built-in Trigger skill, in order. */
const SKILL_STEPS: Record<SkillTrigger, string[]> = {
  [Trigger.Verify]: [
    'Investigate the logs',
    'Map the logs to the code',
    'Analyse consumers and impact',
    'Reproduce it locally',
    'Check the database, read only',
    'Check Shopify and external dependencies',
    'Look for an existing fix',
    'Decide the root cause and the stable fix',
  ],
  [Trigger.Fix]: [
    'Confirm the root cause and look for an existing fix',
    'Check dependent services and contracts',
    'Learn the code standards',
    'Implement the stable fix',
    'Test with mocked data and dependencies',
    'Run the full test suite and build',
    'Review the diff',
  ],
  [Trigger.ReviewPr]: [
    'Read the pull request and its description',
    'Compare with the production baseline',
    'Trace the change through the codebase',
    'Check consumers and dependencies',
    'Review the database and data flow',
    'Check correctness and production risk',
    'Run the tests and build',
    'Classify the findings and decide the verdict',
  ],
  [Trigger.CheckReply]: [
    'Read the whole discussion',
    'Prepare the code context',
    'Check the reply against the code',
    'Cross-check dependencies and behaviour',
  ],
  [Trigger.AddressComments]: [
    'Read the selected threads',
    'Prepare the code context',
    'Weigh each comment and decide',
    'Implement the agreed changes',
    'Run the tests',
    'Validate each thread and review the diff',
  ],
};

describe('the Trigger skills', () => {
  const textOf = (trigger: SkillTrigger) => TRIGGER_SKILLS[trigger].instructions;
  /** The checklist's items and the step sections, each as `<number>. <title>`. */
  const checklist = (text: string) => [...text.matchAll(/^- \[ \] (\d+\. .+)$/gm)].map((match) => match[1] ?? '');
  const sections = (text: string) =>
    [...text.matchAll(/^## (\d+\. .+?)(?: \((?:reads only|may write)\))?$/gm)].map((match) => match[1] ?? '');
  /** The text of one step's section, up to the next heading. */
  const section = (trigger: SkillTrigger, number: number) =>
    textOf(trigger)
      .split(/^## /m)
      .find((part) => part.startsWith(`${number}. `)) ?? '';

  it('carry every step, in order, as a checklist item and a section of the same title', () => {
    for (const [trigger, steps] of Object.entries(SKILL_STEPS) as [SkillTrigger, string[]][]) {
      const items = checklist(textOf(trigger));
      const titles = sections(textOf(trigger));
      expect(titles.slice(0, steps.length), trigger).toEqual(steps.map((title, index) => `${index + 1}. ${title}`));
      // Every section, the last one that ends the run too, is an item of the checklist under the same title.
      expect(
        items.map((item, index) => item.slice(0, titles[index]?.length)),
        trigger,
      ).toEqual(titles);
    }
  });

  it('name no step recording, and say how a step that cannot go on ends', () => {
    for (const trigger of Object.keys(SKILL_STEPS) as SkillTrigger[]) {
      expect(textOf(trigger), trigger).not.toMatch(/record_step|\brecord\b/i);
      expect(textOf(trigger), trigger).toMatch(/done, (with what you (found|did), or skipped|or skipped with why)/);
    }
    expect(textOf(Trigger.Verify)).toContain(
      'When the console then asks for the Report, still hand over what you found',
    );
    expect(textOf(Trigger.Fix)).toContain('stop there, make no commit, and say why');
    expect(textOf(Trigger.ReviewPr)).toContain('still end the Round with `submit_review`');
    expect(textOf(Trigger.CheckReply)).toContain('still give it a verdict in `submit_reply_verdicts`');
    expect(textOf(Trigger.AddressComments)).toContain('still end the Round with `submit_thread_results`');
  });

  it('read the logs through the brief, the commits for the Timeline, and gather user impact and Prod parity', () => {
    expect(section(Trigger.Verify, 1)).toContain("the log tool the brief names for this Alert's log source");
    expect(textOf(Trigger.Verify)).not.toMatch(/Datadog/);
    expect(section(Trigger.Verify, 2)).toContain('Note that commit for the Report.');
    expect(section(Trigger.Verify, 2)).toContain(
      "Read the commits to the failing code from around when the failures started, for the Report's Timeline.",
    );
    expect(section(Trigger.Verify, 3)).toContain("Gather the user impact for the Report's Blast radius");
    expect(section(Trigger.Verify, 4)).toContain(
      "Note where the local run differs from production in configuration and environment (settings, environment variables, versions, data), for the Report's Prod parity.",
    );
  });

  it('make no commit for a Fix that cannot go on: an existing fix, failing tests or a diff not ready', () => {
    expect(section(Trigger.Fix, 1)).toContain('the Fix cannot go on: stop, make no commit, and give its link');
    expect(section(Trigger.Fix, 6)).toContain('When tests still fail, the Fix cannot go on: stop, make no commit');
    expect(section(Trigger.Fix, 7)).toContain('the Fix cannot go on: stop, make no commit, and say what is wrong');
    expect(textOf(Trigger.Fix)).toContain('commit nothing and answer that turn with why');
  });

  it("put review findings on their lines where they have one, and read what the operator's note names", () => {
    const review = textOf(Trigger.ReviewPr);
    expect(review).toContain('with actionable findings on their lines where they have one');
    expect(review).not.toContain('tied to lines');
    expect(review).toContain(
      'read what it names (for example a related pull request, through the run_integration tool) before you decide',
    );
    expect(review).not.toMatch(/\bfetch what/);
  });

  it("check a reply against the service's logs through the log source Connections", () => {
    expect(section(Trigger.CheckReply, 4)).toContain(
      "the service's logs, through the log source Connections the console gives you, when runtime behaviour matters",
    );
  });

  it('say the one commit rule in Address comments, and clean the folder before the console commits it', () => {
    const address = textOf(Trigger.AddressComments);
    expect(address.split(ADDRESS_COMMIT_RULE)).toHaveLength(3);
    expect(section(Trigger.AddressComments, 6)).toContain(
      'Before the end, undo every change whose validation failed, and delete mocks and scratch files. Check `git status` as well as the diff: the console commits everything left in this folder.',
    );
    expect(address).toContain('each ending as done, already addressed or declined');
  });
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

  it('keeps a job from before, and drops the Playbook and Trigger settings tables and their columns', async () => {
    const { db } = await upgraded();
    expect(all(db, 'SELECT id, skill FROM reports')).toEqual([{ id: 'rep', skill: null }]);
    expect(all(db, 'SELECT id, stage, skill FROM fixes')).toEqual([{ id: 'fix', stage: 'pr', skill: null }]);
    const columns = (table: string) => (db.pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name);
    expect(columns('reports')).not.toContain('playbook_id');
    expect(columns('reports')).not.toContain('branches');
    expect(columns('fixes')).not.toContain('playbook_id');
    expect(columns('fixes')).not.toContain('branches');
    expect(columns('fixes')).not.toContain('jira_ticket');
    const tables = all(
      db,
      "SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'playbook%' OR name LIKE 'trigger%')",
    );
    expect(tables).toEqual([]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });

  it('runs on a store with no Playbooks', async () => {
    const dataDir = await tempDir();
    const db = openSqlite(dataDir);
    opened.push(db);
    applyMigrations(db, await migrationsBefore(), () => {});
    applyMigrations(db, MIGRATIONS_DIR, () => {});
    expect(all(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'trigger%'")).toEqual([]);
  });
});

describe('the upgrade to Trigger skills of their own', () => {
  it('moves a Fix at the Ticket stage to Branch, drops its Jira columns, and keeps only the Jira site', async () => {
    const dataDir = await tempDir();
    const db = openSqlite(dataDir);
    opened.push(db);
    applyMigrations(db, await migrationsBefore('0064_trigger_runs_its_own_skill'), () => {});
    db.prepare("UPDATE connectors SET config = json(?) WHERE id = 'jira'").run(
      JSON.stringify({
        site: 'example.atlassian.net',
        project_key: 'OPS',
        issue_types: { bug: 'Bug', improvement: 'Improvement' },
        in_review_status: 'In Review',
        create_tickets: true,
      }),
    );
    insert(db, 'services', { id: 'svc', name: 'shop-api', env: 'prod', connector: 'datadog' });
    insert(db, 'routes', { id: 'route', service_id: 'svc', method: 'GET', path: '/cart' });
    insert(db, 'alerts', {
      id: 'alert',
      route_id: 'route',
      connector: 'datadog',
      fingerprint: 'f',
      status: 'verified',
    });
    insert(db, 'reports', { id: 'rep', alert_id: 'alert', version: 1, status: 'ready', branches: 'production' });
    insert(db, 'reviews', { id: 'rev', report_id: 'rep', decision: 'confirmed', kind: 'bug' });
    insert(db, 'fixes', {
      id: 'fix',
      review_id: 'rev',
      status: 'failed',
      stage: 'ticket',
      jira_key: 'OPS-1',
      branches: 'production',
      jira_ticket: 1,
    });
    insert(db, 'trigger_settings', { trigger: 'fix', branches: 'production', jira_ticket: 1 });

    applyMigrations(db, MIGRATIONS_DIR, () => {});
    expect(db.prepare('SELECT * FROM fixes').all()).toEqual([
      expect.objectContaining({ id: 'fix', stage: 'branch', status: 'failed', branch: null }),
    ]);
    const columns = db.pragma('table_info(fixes)') as { name: string; dflt_value: string | null }[];
    for (const gone of ['jira_key', 'jira_url', 'ticket_skipped', 'branches', 'jira_ticket']) {
      expect(columns.map((column) => column.name)).not.toContain(gone);
    }
    expect(columns.find((column) => column.name === 'stage')?.dflt_value).toBe("'branch'");
    const jira = db.prepare("SELECT config FROM connectors WHERE id = 'jira'").get() as { config: string };
    expect(JSON.parse(jira.config)).toEqual({ site: 'example.atlassian.net' });
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });
});
