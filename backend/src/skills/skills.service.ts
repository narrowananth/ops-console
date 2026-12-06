import { Inject, Injectable } from '@nestjs/common';
import {
  BUILTIN_ID_PREFIX,
  type CreateSkill,
  ErrorCode,
  type PackSkill,
  type Skill,
  type SkillCopy,
  SkillKind,
  type SkillList,
  type SkillPack,
  type SkillPackList,
  type SkillPatch,
  type Trigger,
} from '@ops-console/shared';
import { and, eq, ne, sql } from 'drizzle-orm';
import { ApiError } from '../common/errors';
import { installedSkillPacks, skills, triggerHelperSkills } from '../db/schema';
import { STORE, type Store, type Tx } from '../db/store';
import { TRIGGER_OF_SKILL, TRIGGER_SKILLS } from '../triggers/trigger-skills';
import { playbookSkills } from '../triggers/upgrade-records';
import { BUILTIN_SKILL_NAMES, type CatalogPack, SKILL_CATALOG } from './skill-catalog';

type SkillRow = typeof skills.$inferSelect;

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

/** A Built-in skill's id. */
export const builtinSkillId = (packId: string, name: string): string => `${BUILTIN_ID_PREFIX}${packId}/${name}`;

/** The pack and name in a Built-in skill's id, or null for any other id. */
export function parseBuiltinId(id: string): { packId: string; name: string } | null {
  if (!id.startsWith(BUILTIN_ID_PREFIX)) return null;
  const rest = id.slice(BUILTIN_ID_PREFIX.length);
  const slash = rest.indexOf('/');
  return slash > 0 && slash < rest.length - 1 ? { packId: rest.slice(0, slash), name: rest.slice(slash + 1) } : null;
}

const catalogPack = (id: string): CatalogPack | undefined => SKILL_CATALOG.find((pack) => pack.id === id);

/** The pack Discover shows the Trigger skills under, though they belong to none. */
const TRIGGER_SKILLS_SHOWN_UNDER = 'ops-console';

/** The Skills the operator keeps: Custom ones and the Built-in skills of installed packs. */
@Injectable()
export class SkillsService {
  constructor(@Inject(STORE) private readonly store: Store) {}

  list(): SkillList {
    const madeFrom = this.playbookOfSkill();
    const custom = this.store.db
      .select()
      .from(skills)
      .all()
      .map((row) => this.view(row, madeFrom));
    const builtin = this.installedBuiltins().map(({ pack, skill }) => this.builtinView(pack, skill));
    return { items: [...custom, ...builtin].sort(byName) };
  }

  /** Every pack in the catalog, with whether it is installed. */
  packs(): SkillPackList {
    const installed = this.installedIds();
    return { items: SKILL_CATALOG.map((pack) => this.packView(pack, installed.has(pack.id))) };
  }

  /** Installs a pack: its skills join Yours. Installing an installed pack changes nothing. */
  installPack(id: string): SkillPack {
    const pack = catalogPack(id);
    if (!pack) throw new ApiError(404, ErrorCode.NotFound, 'no such Skill pack');
    this.store.write((tx, emit) => {
      const added = tx.insert(installedSkillPacks).values({ packId: id }).onConflictDoNothing().returning().get();
      if (added) emit('skills.changed', {});
    });
    return this.packView(pack, true);
  }

  /** Uninstalls a pack and takes its skills off every Trigger's Helper skills; a job that copied one keeps its copy. */
  uninstallPack(id: string): void {
    if (!catalogPack(id)) throw new ApiError(404, ErrorCode.NotFound, 'no such Skill pack');
    this.store.write((tx, emit) => {
      tx.delete(triggerHelperSkills).where(eq(triggerHelperSkills.packId, id)).run();
      const removed = tx.delete(installedSkillPacks).where(eq(installedSkillPacks.packId, id)).returning().get();
      if (removed) emit('skills.changed', {});
    });
  }

  /** The installed Built-in skill with this name, if any. */
  builtinNamed(name: string): { pack: CatalogPack; skill: PackSkill } | null {
    return this.installedBuiltins().find(({ skill }) => skill.name === name) ?? null;
  }

  /** Every installed skill of one pack, as a run copies them. */
  packCopies(packId: string): SkillCopy[] {
    return this.installedBuiltins()
      .filter(({ pack }) => pack.id === packId)
      .map(({ pack, skill }) => ({ id: builtinSkillId(pack.id, skill.name), kind: SkillKind.Builtin, ...skill }));
  }

  /** The Custom Skill with this name, ignoring case. */
  customNamed(name: string): SkillCopy | null {
    const row = this.store.db.select().from(skills).where(sql`${skills.name} = ${name} COLLATE NOCASE`).get();
    return row ? { ...this.copyOf(row) } : null;
  }

  /** Whether a Built-in skill id names an installed pack's skill. */
  isInstalledBuiltin(id: string): boolean {
    const parsed = parseBuiltinId(id);
    return (
      parsed !== null &&
      this.installedBuiltins().some(({ pack, skill }) => pack.id === parsed.packId && skill.name === parsed.name)
    );
  }

  /** Every Custom Skill and installed Built-in skill, for the menu. */
  menuEntries(): {
    kind: SkillKind.Builtin | SkillKind.Custom;
    name: string;
    description: string;
    pack: string | null;
  }[] {
    return [
      ...this.store.db
        .select()
        .from(skills)
        .all()
        .map((row) => ({ kind: SkillKind.Custom as const, name: row.name, description: row.description, pack: null })),
      ...this.installedBuiltins().map(({ pack, skill }) => ({
        kind: SkillKind.Builtin as const,
        name: skill.name,
        description: skill.description,
        pack: pack.id,
      })),
    ];
  }

  create(input: CreateSkill): Skill {
    const row = this.store.write((tx, emit) => {
      this.requireFreeName(tx, input.name, null);
      const created = tx
        .insert(skills)
        .values({ id: crypto.randomUUID(), ...input })
        .returning()
        .get();
      emit('skills.changed', {});
      return created;
    });
    return this.view(row, this.playbookOfSkill());
  }

  patch(id: string, patch: SkillPatch): Skill {
    this.requireCustom(id);
    const row = this.store.write((tx, emit) => {
      const current = this.row(tx, id);
      if (patch.name !== undefined) this.requireFreeName(tx, patch.name, id);
      const updated = tx
        .update(skills)
        .set({
          name: patch.name ?? current.name,
          description: patch.description ?? current.description,
          instructions: patch.instructions ?? current.instructions,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(skills.id, id))
        .returning()
        .get();
      emit('skills.changed', {});
      return updated;
    });
    return this.view(row, this.playbookOfSkill());
  }

  /**
   * A Trigger that ran the Skill goes back to its built-in Trigger skill, and the Skill leaves every Trigger's Helper
   * skills (the foreign keys do both); jobs that copied it keep their copy.
   */
  remove(id: string): void {
    this.requireCustom(id);
    this.store.write((tx, emit) => {
      this.row(tx, id);
      tx.delete(skills).where(eq(skills.id, id)).run();
      emit('skills.changed', {});
    });
  }

  /** A Custom Skill, as a run copies it; null when there is none with this id. */
  customCopy(id: string): SkillCopy | null {
    const row = this.store.db.select().from(skills).where(eq(skills.id, id)).get();
    return row ? this.copyOf(row) : null;
  }

  /** An installed pack's skill by its Built-in skill id, as a run copies it; null for any other id. */
  builtinCopy(id: string): SkillCopy | null {
    const parsed = parseBuiltinId(id);
    const found =
      parsed === null
        ? undefined
        : this.installedBuiltins().find(({ pack, skill }) => pack.id === parsed.packId && skill.name === parsed.name);
    return found ? { id, kind: SkillKind.Builtin, ...found.skill } : null;
  }

  private copyOf(row: SkillRow): SkillCopy {
    return {
      id: row.id,
      kind: SkillKind.Custom,
      name: row.name,
      description: row.description,
      instructions: row.instructions,
    };
  }

  private installedIds(): Set<string> {
    return new Set(
      this.store.db
        .select({ id: installedSkillPacks.packId })
        .from(installedSkillPacks)
        .all()
        .map((row) => row.id),
    );
  }

  private installedBuiltins(): { pack: CatalogPack; skill: PackSkill }[] {
    const installed = this.installedIds();
    return SKILL_CATALOG.filter((pack) => installed.has(pack.id)).flatMap((pack) =>
      pack.skills.map((skill) => ({ pack, skill })),
    );
  }

  private packView(pack: CatalogPack, installed: boolean): SkillPack {
    const triggerSkills =
      pack.id === TRIGGER_SKILLS_SHOWN_UNDER
        ? Object.values(TRIGGER_SKILLS).map((skill) => ({
            ...skill,
            trigger: TRIGGER_OF_SKILL.get(skill.name) as Trigger,
          }))
        : [];
    return {
      id: pack.id,
      name: pack.name,
      description: pack.description,
      installed,
      skills: pack.skills,
      trigger_skills: triggerSkills,
    };
  }

  private builtinView(pack: CatalogPack, skill: PackSkill): Skill {
    return {
      id: builtinSkillId(pack.id, skill.name),
      kind: SkillKind.Builtin,
      name: skill.name,
      description: skill.description,
      instructions: skill.instructions,
      pack: pack.id,
      playbook_id: null,
    };
  }

  /** A Built-in skill is read-only: only its pack's Uninstall removes it. */
  private requireCustom(id: string): void {
    if (parseBuiltinId(id) !== null) {
      throw new ApiError(409, ErrorCode.ReadOnly, 'A Built-in skill is read-only; uninstall its pack to remove it');
    }
  }

  private view(row: SkillRow, madeFrom: Map<string, string>): Skill {
    return {
      id: row.id,
      kind: SkillKind.Custom,
      name: row.name,
      description: row.description,
      instructions: row.instructions,
      pack: null,
      playbook_id: madeFrom.get(row.id) ?? null,
    };
  }

  /** A Custom Skill's id to the Playbook it was made from at the upgrade. */
  private playbookOfSkill(): Map<string, string> {
    return new Map(Object.entries(playbookSkills(this.store.db)).map(([playbook, skill]) => [skill, playbook]));
  }

  private row(tx: Tx, id: string): SkillRow {
    const row = tx.select().from(skills).where(eq(skills.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such Skill');
    return row;
  }

  private requireFreeName(tx: Tx, name: string, except: string | null): void {
    const taken = tx
      .select({ id: skills.id })
      .from(skills)
      .where(and(sql`${skills.name} = ${name} COLLATE NOCASE`, except === null ? undefined : ne(skills.id, except)))
      .get();
    const lower = name.toLowerCase();
    if (taken || BUILTIN_SKILL_NAMES.has(lower) || TRIGGER_OF_SKILL.has(lower)) {
      throw new ApiError(409, ErrorCode.Duplicate, `Another Skill is named ${name}`);
    }
  }
}
