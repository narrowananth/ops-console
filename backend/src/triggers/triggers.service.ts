import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  type HelperSkill,
  PR_ACTION_TRIGGER,
  SessionKind,
  SKILL_TRIGGERS,
  type SkillCopy,
  SkillKind,
  SkillSource,
  TRIGGERS,
  Trigger,
  type TriggerList,
  type TriggerPatch,
  type TriggerView,
} from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { ApiError, validationFailed } from '../common/errors';
import { type sessions, skills, triggerHelperSkills, triggerSettings } from '../db/schema';
import { STORE, type Store, type Tx } from '../db/store';
import { builtinSkillId, parseBuiltinId, SkillsService } from '../playbooks/skills.service';
import { triggerLines } from './trigger-lines';
import { type SkillTrigger, TRIGGER_SKILLS } from './trigger-skills';
import { dismissNotice, migrationNotice } from './upgrade-records';

type SessionRow = typeof sessions.$inferSelect;
type SettingsRow = typeof triggerSettings.$inferSelect;

const copiedTextSchema = z.object({
  name: z.string(),
  source: z.enum(SkillSource),
  description: z.string(),
  instructions: z.string(),
});

/** The Trigger skill and Helper skills a job copied when it started, as its `skill` column keeps them. */
export const copiedSkillSchema = copiedTextSchema.extend({ helpers: z.array(copiedTextSchema) });

export type CopiedSkill = z.infer<typeof copiedSkillSchema>;

export const parseCopiedSkill = (json: string | null): CopiedSkill | null =>
  json === null ? null : copiedSkillSchema.parse(JSON.parse(json));

/** The skills a run loads from a copy: its Trigger skill first, then each Helper skill not of the same name. */
export function skillCopies(copied: CopiedSkill): SkillCopy[] {
  const of = (skill: z.infer<typeof copiedTextSchema>): SkillCopy => ({
    id: skill.name,
    kind: skill.source === SkillSource.Builtin ? SkillKind.Builtin : SkillKind.Custom,
    name: skill.name,
    description: skill.description,
    instructions: skill.instructions,
  });
  return [of(copied), ...copied.helpers.filter((helper) => helper.name !== copied.name).map(of)];
}

/** What a job copies when it starts: its Trigger skill with the Helper skills, and the Trigger's settings. */
export type TriggerCopy = { skill: CopiedSkill; branches: string; jiraTicket: boolean };

/** What a run in a Session reads at each turn: the console's lines for its Trigger, and the skills it may load. */
export type SessionRun = { lines: string | null; skills: SkillCopy[] };

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

const isSkillTrigger = (trigger: Trigger): trigger is SkillTrigger => SKILL_TRIGGERS.includes(trigger);

/** A Trigger's own choices: the skill it runs, its Helper skills, Branch and Jira ticket, and the upgrade's notice. */
@Injectable()
export class TriggersService {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SkillsService) private readonly skills: SkillsService,
  ) {}

  list(): TriggerList {
    return { data: TRIGGERS.map((trigger) => this.view(trigger)), notice: migrationNotice(this.store.db) };
  }

  /** Saves at once; a job or Round already going keeps what it copied. */
  patch(trigger: Trigger, patch: TriggerPatch): TriggerView {
    if (patch.skill_id != null && !isSkillTrigger(trigger)) {
      throw validationFailed(`${trigger} runs no Trigger skill`);
    }
    if (patch.helper_ids !== undefined && trigger === Trigger.SessionMessage) {
      throw validationFailed('Session message holds no Helper skills: it sees every skill');
    }
    if (patch.branches !== undefined && trigger !== Trigger.Verify && trigger !== Trigger.Fix) {
      throw validationFailed('Branch is for Verify and Fix only');
    }
    if (patch.jira_ticket !== undefined && trigger !== Trigger.Fix) {
      throw validationFailed('The Jira ticket is for Fix only');
    }
    this.store.write((tx) => {
      if (patch.skill_id != null && this.customRow(tx, patch.skill_id) === undefined) {
        throw validationFailed(`no Custom Skill ${patch.skill_id}`);
      }
      const current = tx.select().from(triggerSettings).where(eq(triggerSettings.trigger, trigger)).get();
      const values = {
        skillId: patch.skill_id === undefined ? (current?.skillId ?? null) : patch.skill_id,
        branches: patch.branches ?? current?.branches ?? '',
        jiraTicket: patch.jira_ticket ?? current?.jiraTicket ?? false,
        updatedAt: new Date().toISOString(),
      };
      tx.insert(triggerSettings)
        .values({ trigger, ...values })
        .onConflictDoUpdate({ target: triggerSettings.trigger, set: values })
        .run();
      if (patch.helper_ids !== undefined) this.holdHelpers(tx, trigger, patch.helper_ids);
    });
    return this.view(trigger);
  }

  dismissNotice(): void {
    this.store.write((tx) => dismissNotice(tx));
  }

  /** What a job or a Round copies when it starts: the skill the Trigger runs now, its Helper skills and settings. */
  copyFor(trigger: SkillTrigger): TriggerCopy {
    const row = this.row(trigger);
    const custom = row?.skillId ? this.skills.customCopy(row.skillId) : null;
    const main = custom
      ? { ...custom, source: SkillSource.Custom }
      : { ...TRIGGER_SKILLS[trigger], source: SkillSource.Builtin };
    return {
      skill: {
        name: main.name,
        source: main.source,
        description: main.description,
        instructions: main.instructions,
        helpers: this.helperCopies(trigger).map((helper) => ({
          name: helper.name,
          source: helper.kind === SkillKind.Builtin ? SkillSource.Builtin : SkillSource.Custom,
          description: helper.description,
          instructions: helper.instructions,
        })),
      },
      branches: row?.branches ?? '',
      jiraTicket: row?.jiraTicket ?? false,
    };
  }

  /**
   * The console's lines and the skills of a run in this Session, read at each turn. A PR Session's turns, its Rounds and
   * the operator's steering between them, run the Round's Trigger skill with its Helper skills; a pull request reply
   * Session runs Reply in thread's Helper skills; any other Session, an Alert's included, takes Session messages and
   * loads no skill of its own: it sees every skill. A `devtools` Session has no Trigger: its own instructions cover
   * Connections and PROD.
   */
  forSession(session: SessionRow): SessionRun {
    if (session.prAction !== null) {
      const trigger = PR_ACTION_TRIGGER[session.prAction] as SkillTrigger;
      return { lines: triggerLines(trigger), skills: skillCopies(this.copyFor(trigger).skill) };
    }
    if (session.kind === SessionKind.PrReview) {
      return { lines: triggerLines(Trigger.ThreadReply), skills: this.helperCopies(Trigger.ThreadReply) };
    }
    if (session.kind === SessionKind.Devtools) return { lines: null, skills: [] };
    return { lines: triggerLines(Trigger.SessionMessage), skills: [] };
  }

  private view(trigger: Trigger): TriggerView {
    const row = this.row(trigger);
    const helpers = this.helperCopies(trigger).map(
      (skill): HelperSkill => ({
        id: skill.id,
        name: skill.name,
        source: skill.kind === SkillKind.Builtin ? SkillSource.Builtin : SkillSource.Custom,
      }),
    );
    return {
      trigger,
      skill: isSkillTrigger(trigger) ? this.triggerSkill(trigger, row) : null,
      helpers,
      branches: row?.branches ?? '',
      jira_ticket: row?.jiraTicket ?? false,
      updated_at: row?.updatedAt ?? null,
    };
  }

  private triggerSkill(trigger: SkillTrigger, row: SettingsRow | undefined): TriggerView['skill'] {
    const custom = row?.skillId ? this.skills.customCopy(row.skillId) : null;
    if (custom) {
      return { id: custom.id, name: custom.name, source: SkillSource.Custom, description: custom.description };
    }
    const builtin = TRIGGER_SKILLS[trigger];
    return { id: null, name: builtin.name, source: SkillSource.Builtin, description: builtin.description };
  }

  /** The Trigger's Helper skills as a run copies them, A to Z; a Built-in one whose pack is uninstalled drops out. */
  private helperCopies(trigger: Trigger): SkillCopy[] {
    const rows = this.store.db
      .select()
      .from(triggerHelperSkills)
      .where(eq(triggerHelperSkills.trigger, trigger))
      .all();
    return rows
      .flatMap((row) => {
        // The table's CHECK sets the pack and the skill name on every row without a skill id.
        const copy =
          row.skillId !== null
            ? this.skills.customCopy(row.skillId)
            : this.skills.builtinCopy(builtinSkillId(row.packId as string, row.skillName as string));
        return copy ? [copy] : [];
      })
      .sort(byName);
  }

  /** Replaces the Helper skills: each a Custom Skill or a Built-in skill of an installed pack. */
  private holdHelpers(tx: Tx, trigger: Trigger, ids: string[]): void {
    tx.delete(triggerHelperSkills).where(eq(triggerHelperSkills.trigger, trigger)).run();
    for (const id of ids) {
      const builtin = parseBuiltinId(id);
      if (builtin !== null) {
        if (this.skills.builtinCopy(id) === null) {
          throw validationFailed(`no installed Built-in skill ${id}`);
        }
        tx.insert(triggerHelperSkills)
          .values({ id: crypto.randomUUID(), trigger, packId: builtin.packId, skillName: builtin.name })
          .run();
        continue;
      }
      if (this.customRow(tx, id) === undefined) throw validationFailed(`no Custom Skill ${id}`);
      tx.insert(triggerHelperSkills).values({ id: crypto.randomUUID(), trigger, skillId: id }).run();
    }
  }

  private customRow(tx: Tx, id: string) {
    return tx.select({ id: skills.id }).from(skills).where(eq(skills.id, id)).get();
  }

  private row(trigger: Trigger): SettingsRow | undefined {
    return this.store.db.select().from(triggerSettings).where(eq(triggerSettings.trigger, trigger)).get();
  }
}

/** An unknown Trigger in a route answers 404. */
export function triggerParam(value: unknown): Trigger {
  const parsed = z.enum(Trigger).safeParse(value);
  if (!parsed.success) throw new ApiError(404, ErrorCode.NotFound, 'no such Trigger');
  return parsed.data;
}
