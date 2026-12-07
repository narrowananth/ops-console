import { cp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Trigger } from '@ops-console/shared';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { ADDRESS_COMMIT_RULE } from '../src/agent/pull-request-tool';
import { applyMigrations } from '../src/db/migrate';
import { openSqlite } from '../src/db/open';
import { type SkillTrigger, TRIGGER_SKILLS } from '../src/triggers/trigger-skills';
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

describe('the Triggers API', () => {
  const viewOf = (list: { trigger: string }[], trigger: string) => list.find((view) => view.trigger === trigger);

  it('lists the seven Triggers in order, each on its built-in Trigger skill or none, with no notice', async () => {
    const http = await daemonOn();
    const listed = await http.get('/triggers');
    expect(listed.status).toBe(200);
    expect(listed.body.notice).toBeNull();
    expect(listed.body.data.map((view: { trigger: string }) => view.trigger)).toEqual(Object.values(Trigger));
    expect(viewOf(listed.body.data, 'verify')).toEqual({
      trigger: 'verify',
      skill: {
        id: null,
        name: 'monitor-log-verify',
        source: 'builtin',
        description: TRIGGER_SKILLS[Trigger.Verify].description,
      },
      helpers: [],
      branches: '',
      jira_ticket: false,
      updated_at: null,
    });
    for (const chat of ['thread_reply', 'session_message']) {
      expect(viewOf(listed.body.data, chat)).toMatchObject({ skill: null, helpers: [] });
    }
  });

  it('saves a Custom Skill, Branch and the Jira ticket at once, and puts back the built-in on null', async () => {
    const http = await daemonOn();
    const mine = (
      await http.post('/skills', { name: 'deep-check', description: 'Use it.', instructions: 'Look deep.' })
    ).body.data;
    const fix = await http.patch('/triggers/fix', {
      skill_id: mine.id,
      branches: 'production, main',
      jira_ticket: true,
    });
    expect(fix.status).toBe(200);
    expect(fix.body.data).toMatchObject({
      trigger: 'fix',
      skill: { id: mine.id, name: 'deep-check', source: 'custom', description: 'Use it.' },
      branches: 'production, main',
      jira_ticket: true,
      updated_at: expect.any(String),
    });
    // A patch keeps what it leaves out.
    expect((await http.patch('/triggers/fix', { helper_ids: [] })).body.data).toMatchObject({
      skill: { id: mine.id },
      branches: 'production, main',
      jira_ticket: true,
    });
    const back = await http.patch('/triggers/fix', { skill_id: null });
    expect(back.body.data.skill).toMatchObject({ id: null, name: 'monitor-log-fix', source: 'builtin' });
    expect(viewOf((await http.get('/triggers')).body.data, 'fix')).toMatchObject({ branches: 'production, main' });
  });

  it('refuses what a Trigger does not take, and an unknown Trigger', async () => {
    const http = await daemonOn();
    const mine = (await http.post('/skills', { name: 'mine', description: 'Use it.', instructions: 'Do it.' })).body
      .data;
    const unknown = await http.patch('/triggers/no_such_trigger', {});
    expect([unknown.status, unknown.body.error.code]).toEqual([404, 'not_found']);
    for (const [trigger, body] of [
      ['thread_reply', { skill_id: mine.id }],
      ['session_message', { skill_id: mine.id }],
      ['verify', { skill_id: 'no-such-skill' }],
      ['verify', { skill_id: 'builtin:ops-console/ship' }],
      ['review_pr', { branches: 'main' }],
      ['verify', { jira_ticket: true }],
      ['verify', { branches: 'main, -x' }],
      ['fix', { branches: 'main..production' }],
      ['verify', { helper_ids: [mine.id, mine.id] }],
      ['verify', { rules: 'Old Playbook field.' }],
    ] as const) {
      const refused = await http.patch(`/triggers/${trigger}`, body);
      expect([refused.status, refused.body.error.code], `${trigger} ${JSON.stringify(body)}`).toEqual([
        400,
        'validation_failed',
      ]);
    }
    // Nothing was saved.
    expect(
      (await http.get('/triggers')).body.data.every((view: { updated_at: null }) => view.updated_at === null),
    ).toBe(true);
  });

  it('answers 404 on the Playbook, step Retry and step Skip routes', async () => {
    const http = await daemonOn();
    for (const response of [
      await http.get('/playbooks'),
      await http.post('/playbooks', { name: 'x' }),
      await http.put('/playbook-triggers/verify', { playbook_id: null }),
      await http.post('/jobs/report/r1/skip-step'),
      await http.post('/reports/r1/retry', { skip: true }),
    ]) {
      expect(response.status).toBe(404);
    }
  });

  it('shows what the upgrade made of the Playbooks, and the notice until it is dismissed', async () => {
    const { db, dataDir } = await storeWithPlaybooks();
    db.close();
    const http = await daemonOn(dataDir);
    const listed = (await http.get('/triggers')).body;
    expect(listed.notice).toEqual([
      { playbook: 'Chat rules', skill: 'chat-rules', triggers: ['session_message'] },
      { playbook: 'Checkout deep check', skill: 'checkout-deep-check-2', triggers: ['verify', 'fix'] },
      { playbook: 'Checkout: deep check!', skill: 'checkout-deep-check-3', triggers: [] },
      { playbook: 'Review it', skill: 'review-it', triggers: ['review_pr', 'thread_reply'] },
      { playbook: 'Ship', skill: 'ship-2', triggers: [] },
    ]);
    expect(viewOf(listed.data, 'verify')).toMatchObject({
      skill: { name: 'checkout-deep-check-2', source: 'custom' },
      helpers: [{ name: 'helper-one', source: 'custom' }],
      branches: 'production, main',
    });
    expect(viewOf(listed.data, 'fix')).toMatchObject({ jira_ticket: true });
    expect(viewOf(listed.data, 'session_message')).toMatchObject({ skill: null, helpers: [] });
    // The Skills page links each migrated Skill to the Playbook it was made from.
    const skills = (await http.get('/skills')).body.data.items;
    expect(skills.find((item: { name: string }) => item.name === 'checkout-deep-check-2')).toMatchObject({
      playbook_id: 'pb-deep',
    });

    expect((await http.delete('/triggers/notice')).status).toBe(204);
    expect((await http.get('/triggers')).body.notice).toBeNull();
  });
});

/** The steps of each Built-in Playbook as it stood before Trigger skills, in order. */
const PLAYBOOK_STEPS: Record<SkillTrigger, string[]> = {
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

  it('carry every step of their Built-in Playbook, in order, as a checklist item and a section of the same title', () => {
    for (const [trigger, steps] of Object.entries(PLAYBOOK_STEPS) as [SkillTrigger, string[]][]) {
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
    for (const trigger of Object.keys(PLAYBOOK_STEPS) as SkillTrigger[]) {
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
    expect(
      all(db, 'SELECT id, report_id, fix_id, title, instructions, writes, status, summary FROM job_steps'),
    ).toEqual([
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
    ]);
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
