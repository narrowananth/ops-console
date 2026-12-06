import { type MigrationNotice, migrationNoticeSchema } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { settings } from '../db/schema';
import type { Store, Tx } from '../db/store';

/**
 * What the upgrade from Playbooks left in `settings` (migration 0060). Neither key is a registered setting: `GET
 * /settings` does not list them, and only the Triggers page and the Skills page read them.
 */
const PLAYBOOK_SKILLS = 'triggers.playbook_skills';
const NOTICE = 'triggers.migration_notice';

const playbookSkillsSchema = z.record(z.string(), z.string());

function read(db: Store['db'], key: string): unknown {
  const row = db.select({ value: settings.value }).from(settings).where(eq(settings.key, key)).get();
  return row ? JSON.parse(row.value) : null;
}

/** Each migrated Playbook's id to the id of the Custom Skill it became; kept for good, so old links keep working. */
export function playbookSkills(db: Store['db']): Record<string, string> {
  const value = read(db, PLAYBOOK_SKILLS);
  return value === null ? {} : playbookSkillsSchema.parse(value);
}

/** The notice of the upgrade, until the operator dismisses it; null after, or when no Playbook was migrated. */
export function migrationNotice(db: Store['db']): MigrationNotice | null {
  const value = read(db, NOTICE);
  return value === null ? null : migrationNoticeSchema.parse(value);
}

export function dismissNotice(tx: Tx): void {
  tx.delete(settings).where(eq(settings.key, NOTICE)).run();
}
