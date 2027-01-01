import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { SkillCopy } from '@ops-console/shared';
import { DEFAULT_SKILLS } from '../skills/default-skills';
import { SKILL_CATALOG } from '../skills/skill-catalog';

/** The plugin a run loads its skills from. Claude Code names a plugin's skills `<plugin>:<skill>`. */
export const SKILL_PLUGIN = 'ops-console-skills';

/** Where a run's Skill folders live: in the data folder, since any user of the computer can write to `/tmp`. */
export const skillRunsDir = (dataDir: string): string => path.join(dataDir, 'skill-runs');

/** The plugin the default skills load from; its skills are `ops-console-defaults:docs` and so on. */
const DEFAULT_SKILL_PLUGIN = 'ops-console-defaults';

/** The text of a skill the plugin writes. */
type SkillText = Pick<SkillCopy, 'name' | 'description' | 'instructions'>;

/** A Skill's name as the SDK and Claude Code write it, `<plugin>:<name>`, back to the name the operator gave it. */
export const skillNameOf = (qualified: string): string => qualified.replace(/^[^:]+:/, '');

/** The names the SDK's `skills` option takes for these Skills. */
export const skillNames = (skills: SkillCopy[]): string[] => skills.map((skill) => `${SKILL_PLUGIN}:${skill.name}`);

const RUN_PLUGIN = { name: SKILL_PLUGIN, description: 'The skills this run may load' };

/** The skill names of each Built-in skill's pack, by its name. A Custom Skill may not take a Built-in name. */
const PACK_NAMES: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  SKILL_CATALOG.flatMap((pack) => {
    const names = new Set(pack.skills.map((skill) => skill.name));
    return pack.skills.map((skill) => [skill.name, names] as const);
  }),
);

/**
 * A Built-in skill's instructions with each skill of its pack named in backticks as the run knows it, `<plugin>:<name>`,
 * so the call reaches the pack's copy and never a Project, User or Bundled skill of that name. Only names the run holds:
 * a Project skill may share a Built-in name and comes without the pack.
 */
function withRunNames(skill: SkillText, plugin: string, held: ReadonlySet<string>): string {
  const names = PACK_NAMES.get(skill.name);
  if (!names) return skill.instructions;
  return skill.instructions.replace(/`([a-z0-9-]+)`/g, (whole, name: string) =>
    names.has(name) && held.has(name) ? `\`${plugin}:${name}\`` : whole,
  );
}

/**
 * Writes the Skills as a local Claude Code plugin: a manifest and one `SKILL.md` per Skill. JSON strings are valid YAML
 * scalars, so the description needs no escaping of its own.
 */
export async function writeSkillPlugin(
  folder: string,
  skills: SkillText[],
  plugin: { name: string; description: string } = RUN_PLUGIN,
): Promise<void> {
  await mkdir(path.join(folder, '.claude-plugin'), { recursive: true, mode: 0o700 });
  await writeFile(
    path.join(folder, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: plugin.name, version: '1.0.0', description: plugin.description }),
    { mode: 0o600 },
  );
  const held = new Set(skills.map((skill) => skill.name));
  for (const skill of skills) {
    const dir = path.join(folder, 'skills', skill.name);
    await mkdir(dir, { recursive: true });
    const text = `---\nname: ${JSON.stringify(skill.name)}\ndescription: ${JSON.stringify(skill.description)}\n---\n\n${withRunNames(skill, plugin.name, held)}\n`;
    await writeFile(path.join(dir, 'SKILL.md'), text, { mode: 0o600 });
  }
}

/**
 * Where a Session's run keeps its own copy of the default skills. The folder is named by the Session so that a spare
 * Claude Code process started ahead of the message (`warm`) and the run it serves load the same path.
 */
export const defaultSkillsFolder = (dataDir: string, sessionId: string): string =>
  path.join(skillRunsDir(dataDir), `defaults-${sessionId}`);

/** The names the SDK's `skills` option takes for the default skills. */
export const defaultSkillNames = (): string[] => DEFAULT_SKILLS.map((skill) => `${DEFAULT_SKILL_PLUGIN}:${skill.name}`);

/**
 * Writes the default skills afresh: a run can write anywhere, so what an earlier run left in the folder never reaches
 * the next one.
 */
export async function writeDefaultSkills(folder: string): Promise<void> {
  await rm(folder, { recursive: true, force: true });
  await writeSkillPlugin(folder, DEFAULT_SKILLS, {
    name: DEFAULT_SKILL_PLUGIN,
    description: 'The skills the console gives every run for documents and diagrams',
  });
}

/**
 * Bundled skills: the ones Claude Code itself ships. `ship` and `steward` act on the Git host, which ADR 0002 keeps for
 * the console; a Trigger run takes the method of `verify`, `run` and `code-review` from its Trigger skill.
 */
const BUNDLED_SKILLS = ['ship', 'steward', 'verify', 'run', 'code-review'];

/**
 * The deny rules that keep the bundled skills from a Trigger run and its subagents, which the `skills` list does not
 * reach. Claude Code matches `Skill(<name>)` on a plugin's skill of that name too, so a name the run holds stays open.
 */
export function bundledSkillDenials(held: SkillCopy[]): string[] {
  const names = new Set(held.map((skill) => skill.name));
  return BUNDLED_SKILLS.filter((name) => !names.has(name)).map((name) => `Skill(${name})`);
}

/** Cleanup never hides why a run failed: a folder that cannot be removed is left to the start-up sweep. */
export const removeSkillPlugin = (folder: string): Promise<void> =>
  rm(folder, { recursive: true, force: true }).catch(() => {});
